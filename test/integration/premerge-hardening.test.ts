import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, MCP_SECRET_MASK } from '@kimi-bot/protocol';
import { AppDatabase, RepositoryStore, newId, nowIso } from '@kimi-bot/storage';
import { Orchestrator, resolveMcpTransportSecrets } from '@kimi-bot/core';
import { runCuHelper } from '@kimi-bot/tools';
import type { SecretCipher } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const fakeCli = path.resolve(process.cwd(), 'test/helpers/fake-kimi-cli.mjs');
const fixtureMcp = path.resolve(process.cwd(), 'test/helpers/fixture-mcp-server.mjs');
const tmpDirs: string[] = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-pm-int-'));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const cipher: SecretCipher = {
  kind: 'premerge-int-cipher',
  isAvailable: () => true,
  encrypt(plain: string) { return 'IC1:' + Buffer.from(plain, 'utf8').toString('base64'); },
  decrypt(ct: string) { return Buffer.from(ct.slice(4), 'base64').toString('utf8'); },
};

async function makeOrch(dir: string, opts?: { secretCipher?: SecretCipher; dbFilePath?: string; cuHelperPath?: string }): Promise<Orchestrator> {
  const gatewayScript = await ensureTestGatewayBuilt();
  const orch = new Orchestrator({
    appDataDir: dir,
    appVersion: '0.1.0-premerge',
    gatewayScriptPath: gatewayScript,
    ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'),
    cuHelperPath: opts?.cuHelperPath ?? path.resolve(process.cwd(), 'resources/native/kb-cu-helper'),
    dbFilePath: opts?.dbFilePath,
    secretCipher: opts?.secretCipher,
  });
  await orch.init({ autoProbeEngine: false, startRoutines: false });
  return orch;
}

async function waitFor(pred: () => boolean, ms = 12000, label = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('Pre-merge items 1 & 2: MCP API key rotate/delete via IPC semantics and legacy plaintext migration at startup', () => {
  it('edits/rotates/deletes keys without duplicate servers, resets trust on rotation and reloads live sessions', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const orch = await makeOrch(dataDir, { secretCipher: cipher });
    try {
      await orch.engineProbe({ overridePath: fakeCli, force: true });
      const p = await orch.projectCreate({ path: ws });
      const a = orch.agentCreate({ projectId: p.id, name: 'McpAgent', role: 'backend', instructions: '' });

      const m1 = orch.mcpUpsert({
        name: 'KeySrv', scope: 'project', projectId: p.id,
        transport: { type: 'stdio', command: process.execPath, args: [fixtureMcp], env: { API_TOKEN: 'token-v1-aaaa', MODE: 'test' } },
      });
      expect(orch.mcpList({ projectId: p.id })).toHaveLength(1);
      const stored1 = orch.store.getMcpServer(m1.id)!.transport as Extract<typeof m1.transport, { type: 'stdio' }>;
      const dec1 = resolveMcpTransportSecrets(stored1, orch.store, cipher) as typeof stored1;
      expect(dec1.env.API_TOKEN).toBe('token-v1-aaaa');
      expect(stored1.env.MODE).toBe('test');

      // Enable after test; then edit name only with masked key -> key/trust/enabled preserved.
      await orch.mcpTest({ mcpId: m1.id });
      orch.mcpSetEnabled({ mcpId: m1.id, enabled: true, trustConfirmed: true });
      const renamed = orch.mcpUpsert({
        id: m1.id, name: 'KeySrv Renamed', scope: 'project', projectId: p.id,
        transport: { type: 'stdio', command: process.execPath, args: [fixtureMcp], env: { API_TOKEN: MCP_SECRET_MASK, MODE: 'test' } },
      });
      expect(renamed.id).toBe(m1.id);
      expect(renamed.enabled).toBe(true);
      expect(renamed.trusted).toBe(true);

      // Open a real live session using this MCP server.
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });
      await orch.conversationSend({ conversationId: conv.id, text: 'hello', mentions: [], clientRequestId: 'km1', attachmentIds: [], asTask: false });
      await waitFor(() => orch.turnEngine.runtime.listLiveSessions().some((s) => s.alive), 10000, 'live session with MCP');
      expect(orch.gateway.activeTokenCount()).toBeGreaterThan(0);
      const blobIdsBeforeRotate = (orch.store.db.all('SELECT ref FROM secret_blobs') as Array<{ ref: string }>).map((x) => x.ref);

      // Rotate API key via id -> SAME server updated (no duplicate), trust/enabled reset, old blob removed, sessions reloaded.
      const rotated = orch.mcpUpsert({
        id: m1.id, name: 'KeySrv Renamed', scope: 'project', projectId: p.id,
        transport: { type: 'stdio', command: process.execPath, args: [fixtureMcp], env: { API_TOKEN: 'token-v2-bbbb', MODE: 'test' } },
      });
      expect(orch.mcpList({ projectId: p.id })).toHaveLength(1);
      expect(rotated.id).toBe(m1.id);
      expect(rotated.enabled).toBe(false);
      expect(rotated.trusted).toBe(false);
      expect(rotated.transport.type === 'stdio' && rotated.transport.env.API_TOKEN).toBe(MCP_SECRET_MASK);
      const stored2 = orch.store.getMcpServer(m1.id)!.transport as typeof stored1;
      expect(resolveMcpTransportSecrets(stored2, orch.store, cipher)).toMatchObject({ env: { API_TOKEN: 'token-v2-bbbb' } });
      const blobIdsAfterRotate = (orch.store.db.all('SELECT ref FROM secret_blobs') as Array<{ ref: string }>).map((x) => x.ref);
      expect(blobIdsAfterRotate).toHaveLength(blobIdsBeforeRotate.length);
      for (const old of blobIdsBeforeRotate) expect(blobIdsAfterRotate).not.toContain(old);
      await waitFor(() => orch.turnEngine.runtime.listLiveSessions().filter((s) => s.alive).length === 0, 8000, 'live sessions closed after key rotation');
      expect(orch.gateway.activeTokenCount()).toBe(0);

      // Delete key via API_TOKEN='' -> key removed and secret blob cleaned up.
      orch.mcpUpsert({
        id: m1.id, name: 'KeySrv Renamed', scope: 'project', projectId: p.id,
        transport: { type: 'stdio', command: process.execPath, args: [fixtureMcp], env: { API_TOKEN: '', MODE: 'test' } },
      });
      const afterClear = orch.store.getMcpServer(m1.id)!.transport as typeof stored1;
      expect(afterClear.env).not.toHaveProperty('API_TOKEN');
      expect(orch.store.db.all('SELECT ref FROM secret_blobs')).toHaveLength(0);

      // Re-add key then delete server -> secret blobs removed with server.
      orch.mcpUpsert({
        id: m1.id, name: 'KeySrv Renamed', scope: 'project', projectId: p.id,
        transport: { type: 'stdio', command: process.execPath, args: [fixtureMcp], env: { API_TOKEN: 'token-v3-cccc' } },
      });
      expect(orch.store.db.all('SELECT ref FROM secret_blobs')).toHaveLength(1);
      orch.mcpDelete({ mcpId: m1.id });
      expect(orch.mcpList({ projectId: p.id })).toHaveLength(0);
      expect(orch.store.db.all('SELECT ref FROM secret_blobs')).toHaveLength(0);
    } finally {
      await orch.close();
    }
  }, 45000);

  it('migrates plaintext secrets from older transport_json at startup transactionally, idempotently and preserves decryptability after restart', async () => {
    const dataDir = tmp();
    const dbPath = path.join(dataDir, 'kimi-bot.sqlite');
    const legacySecrets = {
      stdioToken: 'legacy-stdio-token-998877',
      dbPass: 'legacy-db-password-776655',
      bearer: 'Bearer legacy-bearer-554433',
    };

    // Write legacy pre-encryption schema rows directly as an older app version would have.
    const preDb = new AppDatabase(dbPath);
    const preStore = new RepositoryStore(preDb);
    const legacyProj = preStore.createProject({ name: 'LegacyProj', policy: { permissionMode: 'default', policy: 'always-ask', defaultModel: null, defaultThinking: null, concurrencyLimit: 2, allowBackgroundWork: false } });
    preDb.run(
      'INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'leg-stdio', 'LegacyStdio', 'project', legacyProj.id,
      JSON.stringify({ type: 'stdio', command: 'node', args: ['srv.js'], env: { API_TOKEN: legacySecrets.stdioToken, DB_PASSWORD: legacySecrets.dbPass, SAFE_VAR: 'plain-ok' } }),
      0, 0, 'failed', `connection failed with token ${legacySecrets.stdioToken}`, '[]', nowIso(),
    );
    preDb.run(
      'INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'leg-http', 'LegacyHttp', 'global', null,
      JSON.stringify({ type: 'http', url: 'https://mcp.legacy.example/api', headers: { Authorization: legacySecrets.bearer } }),
      0, 0, 'never-tested', null, '[]', nowIso(),
    );
    preDb.close();

    let orch = await makeOrch(dataDir, { secretCipher: cipher, dbFilePath: dbPath });
    try {
      const rawRows = orch.store.db.all('SELECT id, transport_json, last_error FROM mcp_servers');
      const allRaw = JSON.stringify(rawRows);
      expect(allRaw).not.toContain(legacySecrets.stdioToken);
      expect(allRaw).not.toContain(legacySecrets.dbPass);
      expect(allRaw).not.toContain(legacySecrets.bearer);
      expect(allRaw).toContain('secret-ref:');

      const stdioRow = orch.store.getMcpServer('leg-stdio')!.transport;
      const httpRow = orch.store.getMcpServer('leg-http')!.transport;
      expect(resolveMcpTransportSecrets(stdioRow, orch.store, cipher)).toMatchObject({ env: { API_TOKEN: legacySecrets.stdioToken, DB_PASSWORD: legacySecrets.dbPass, SAFE_VAR: 'plain-ok' } });
      expect(resolveMcpTransportSecrets(httpRow, orch.store, cipher)).toMatchObject({ headers: { Authorization: legacySecrets.bearer } });

      const pubList = JSON.stringify(orch.mcpList());
      expect(pubList).not.toContain(legacySecrets.stdioToken);
      expect(pubList).not.toContain(legacySecrets.bearer);

      // Idempotent second run does not re-encrypt or create extra blobs.
      const again = orch.migrateLegacyMcpSecrets();
      expect(again).toEqual({ migratedServers: 0, migratedSecrets: 0, deferred: false });

      const bk = await orch.appCreateBackup({});
      const bkBuf = fs.readFileSync(bk.path);
      expect(bkBuf.includes(Buffer.from(legacySecrets.stdioToken))).toBe(false);
      expect(bkBuf.includes(Buffer.from(legacySecrets.bearer))).toBe(false);
      expect(bkBuf.includes(Buffer.from(legacySecrets.dbPass))).toBe(false);
      const mainDbBuf = fs.readFileSync(dbPath);
      expect(mainDbBuf.includes(Buffer.from(legacySecrets.bearer))).toBe(false);
      expect(mainDbBuf.includes(Buffer.from(legacySecrets.stdioToken))).toBe(false);
      if (fs.existsSync(dbPath + '-wal')) {
        const walBuf = fs.readFileSync(dbPath + '-wal');
        expect(walBuf.includes(Buffer.from(legacySecrets.bearer))).toBe(false);
        expect(walBuf.includes(Buffer.from(legacySecrets.stdioToken))).toBe(false);
      }

      await orch.close();
      // Reopen with same cipher -> secrets still decrypt to original plaintext after restart.
      orch = await makeOrch(dataDir, { secretCipher: cipher, dbFilePath: dbPath });
      expect(resolveMcpTransportSecrets(orch.store.getMcpServer('leg-stdio')!.transport, orch.store, cipher)).toMatchObject({ env: { API_TOKEN: legacySecrets.stdioToken } });
    } finally {
      await orch.close();
    }

    // Without cipher on a legacy DB: startup completes and mcpList masks sensitive keys rather than exposing plaintext.
    const orchNoCipher = await makeOrch(dataDir, { dbFilePath: dbPath });
    try {
      // Simulate a fresh legacy plaintext row added while no cipher is present.
      orchNoCipher.store.db.run(
        'INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        'leg-unc', 'LegacyNoCipher', 'project', legacyProj.id,
        JSON.stringify({ type: 'stdio', command: 'node', args: [], env: { API_KEY: 'unencrypted-but-must-mask-123' } }),
        0, 0, 'never-tested', null, '[]', nowIso(),
      );
      orchNoCipher.migrateLegacyMcpSecrets();
      const pub = orchNoCipher.mcpList({ projectId: legacyProj.id }).find((s) => s.id === 'leg-unc')!;
      expect(pub.transport.type === 'stdio' && pub.transport.env.API_KEY).toBe(MCP_SECRET_MASK);
    } finally {
      await orchNoCipher.close();
    }
  }, 45000);
});

describe('Pre-merge item 3: Exact turn and content binding of file-write and browser approvals', () => {
  function stubLiveSession(orch: Orchestrator, sessionKey: string) {
    const origGet = orch.turnEngine.runtime.getSessionInfo.bind(orch.turnEngine.runtime);
    orch.turnEngine.runtime.getSessionInfo = (key: string) => {
      if (key === sessionKey) return { sessionKey, externalSessionId: 'ext-bind', cwd: '/tmp', alive: true } as never;
      return origGet(key);
    };
  }

  function setFakeActiveJob(orch: Orchestrator, args: { jobId: string; sessionKey: string; conversationId: string; projectId: string; agentId: string } | null) {
    const map = (orch.turnEngine as unknown as { activeBySession: Map<string, Record<string, unknown>> }).activeBySession;
    if (!args) { map.clear(); return; }
    map.set(args.sessionKey, {
      jobId: args.jobId, conversationId: args.conversationId, agentId: args.agentId, projectId: args.projectId, text: '',
      taskId: null, priority: 50, enqueuedAt: Date.now(), groupMode: false, engineSessionKey: args.sessionKey,
      runId: null, hadSideEffects: false, cancelRequested: false, lastAssistantText: '', startedAt: nowIso(),
    });
  }

  it('never uses wildcard pre-approved writes for content-less permission and never reuses approval across turns or after turn ends', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const orch = await makeOrch(dataDir, { secretCipher: cipher });
    try {
      await orch.engineProbe({ overridePath: fakeCli, force: true });
      const p = await orch.projectCreate({ path: ws });
      const a = orch.agentCreate({ projectId: p.id, name: 'BindBot', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });
      const sessionKey = 'es-bind-file';
      orch.store.upsertEngineSession({ id: sessionKey, projectId: p.id, agentId: a.id, conversationId: conv.id, cwd: ws });
      stubLiveSession(orch, sessionKey);

      const te = orch.turnEngine as unknown as {
        handleClientFsWrite(sk: string, path: string, content: string): Promise<void>;
        handlePermissionRequest(info: Record<string, unknown>): void;
        respondPermission?(key: string, opt: string | null): void;
      };
      const target = path.join(ws, 'exact-bind.txt');

      // 1) Permission rawInput has NO content field -> must not wildcard-approve different content.
      setFakeActiveJob(orch, { jobId: 'turn-A', sessionKey, conversationId: conv.id, projectId: p.id, agentId: a.id });
      te.handlePermissionRequest({
        externalKey: 'perm-nocontent-1', sessionKey, externalSessionId: 'ext-bind', toolCallId: 'tc-1',
        toolTitle: 'Edit file', toolKind: 'edit', rawInput: { path: target, edits: [{ old_string: 'a', new_string: 'b' }] },
        locations: [target], options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }],
      });
      const permCard = orch.approvalsList({ status: 'pending' }).find((x) => x.id === 'perm-nocontent-1')!;
      orch.approvalDecide({ approvalId: permCard.id, optionId: 'allow-once', digest: permCard.digest });

      // Write with content NOT seen in permission input -> must raise fresh app_action card instead of silent write.
      const wp = te.handleClientFsWrite(sessionKey, target, 'UNAPPROVED_DIFFERENT_PAYLOAD');
      wp.catch(() => undefined);
      await waitFor(() => orch.approvalsList({ status: 'pending' }).some((x) => x.kind === 'app_action'), 3000, 'fresh app_action card raised for differing content');
      expect(fs.existsSync(target)).toBe(false);
      const appCard = orch.approvalsList({ status: 'pending' }).find((x) => x.kind === 'app_action')!;
      orch.approvalDecide({ approvalId: appCard.id, optionId: 'reject_once', digest: appCard.digest });
      await expect(wp).rejects.toThrow(/denied/i);

      // 2) Approving app_action bound to turn-A while current active job is turn-B must be rejected and never write.
      setFakeActiveJob(orch, { jobId: 'turn-A', sessionKey, conversationId: conv.id, projectId: p.id, agentId: a.id });
      const wp2 = te.handleClientFsWrite(sessionKey, target, 'TURN_A_CONTENT');
      wp2.catch(() => undefined);
      await waitFor(() => orch.approvalsList({ status: 'pending' }).some((x) => x.kind === 'app_action'), 3000, 'second card open');
      const card2 = orch.approvalsList({ status: 'pending' }).find((x) => x.kind === 'app_action')!;

      // End/switch turn to turn-B before user clicks Allow -> must invalidate.
      setFakeActiveJob(orch, { jobId: 'turn-B', sessionKey, conversationId: conv.id, projectId: p.id, agentId: a.id });
      expect(() => orch.approvalDecide({ approvalId: card2.id, optionId: 'allow_once', digest: card2.digest })).toThrow(/no longer active/i);
      expect(orch.store.getApproval(card2.id)!.status).toBe('cancelled');
      await expect(wp2).rejects.toThrow(/denied|aborted/i);
      expect(fs.existsSync(target)).toBe(false);

      // 3) Turn ended completely (activeJob removed) -> cannot approve stale card even though process still alive.
      setFakeActiveJob(orch, { jobId: 'turn-C', sessionKey, conversationId: conv.id, projectId: p.id, agentId: a.id });
      const wp3 = te.handleClientFsWrite(sessionKey, target, 'TURN_C_CONTENT');
      wp3.catch(() => undefined);
      await waitFor(() => orch.approvalsList({ status: 'pending' }).some((x) => x.kind === 'app_action'), 3000, 'third card open');
      const card3 = orch.approvalsList({ status: 'pending' }).find((x) => x.kind === 'app_action')!;
      setFakeActiveJob(orch, null); // turn finished
      expect(() => orch.approvalDecide({ approvalId: card3.id, optionId: 'allow_once', digest: card3.digest })).toThrow(/no longer active/i);
      await expect(wp3).rejects.toThrow(/denied|aborted/i);
      expect(fs.existsSync(target)).toBe(false);
    } finally {
      setFakeActiveJob(orch, null);
      await orch.close();
    }
  }, 30000);

  it('browser gateway approval requires the same active turn at decision and at execution time', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const orch = await makeOrch(dataDir, { secretCipher: cipher });
    try {
      const p = await orch.projectCreate({ path: ws });
      const agent = orch.agentCreate({ projectId: p.id, name: 'BrBot', role: 'backend', instructions: '', scope: { allowBrowser: true, allowDelegation: true } });
      const sessionKey = 'es-br-bind';
      const identity = {
        token: 'tok-br', engineSessionKey: sessionKey, projectId: p.id, agentId: agent.id, conversationId: 'conv-br',
        taskId: null, rootTaskId: null, depth: 0, maxFanOut: 4,
        scope: { allowDelegation: true, allowBrowser: true, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
        enabledTools: ['browser_click'],
      };
      stubLiveSession(orch, sessionKey);

      let executedCount = 0;
      orch.setBrowserBridge({
        agentToolCall: async (_id, _tool, _args, requestApproval) => {
          const ok = await requestApproval({ title: 'Confirm click on Pay', description: 'Click Pay button', argumentsSummary: JSON.stringify({ amount: '10' }), scope: 'https://shop.example/pay' });
          if (ok) executedCount += 1;
          return { text: ok ? 'ACTION_EXECUTED' : 'ACTION_BLOCKED', isError: !ok };
        },
        replayWorkflow: async () => ({ ok: true, log: [] }),
      });

      // Case A: valid active turn -> approval succeeds and executes once.
      setFakeActiveJob(orch, { jobId: 'turn-1', sessionKey, conversationId: 'conv-br', projectId: p.id, agentId: agent.id });
      const callA = orch.executeGatewayTool(identity, 'browser_click', { selector: '#pay' });
      callA.catch(() => undefined);
      await waitFor(() => orch.approvalsList({ status: 'pending' }).some((x) => x.toolTitle === 'Confirm click on Pay'), 3000, 'browser approval card pending');
      const cardA = orch.approvalsList({ status: 'pending' }).find((x) => x.toolTitle === 'Confirm click on Pay')!;
      orch.approvalDecide({ approvalId: cardA.id, optionId: 'allow_once', digest: cardA.digest });
      const resA = await callA;
      expect(resA.text).toBe('ACTION_EXECUTED');
      expect(executedCount).toBe(1);

      // Case B: turn replaced while approval card open -> approvalDecide refuses and callback blocks action.
      setFakeActiveJob(orch, { jobId: 'turn-2', sessionKey, conversationId: 'conv-br', projectId: p.id, agentId: agent.id });
      const callB = orch.executeGatewayTool(identity, 'browser_click', { selector: '#pay' });
      callB.catch(() => undefined);
      await waitFor(() => orch.approvalsList({ status: 'pending' }).some((x) => x.toolTitle === 'Confirm click on Pay'), 3000, 'second browser card pending');
      const cardB = orch.approvalsList({ status: 'pending' }).find((x) => x.toolTitle === 'Confirm click on Pay')!;
      setFakeActiveJob(orch, { jobId: 'turn-3', sessionKey, conversationId: 'conv-br', projectId: p.id, agentId: agent.id });
      expect(() => orch.approvalDecide({ approvalId: cardB.id, optionId: 'allow_once', digest: cardB.digest })).toThrow(/no longer active/i);
      const resB = await callB;
      expect(resB.text).toBe('ACTION_BLOCKED');
      expect(executedCount).toBe(1);
    } finally {
      setFakeActiveJob(orch, null);
      await orch.close();
    }
  }, 30000);
});

describe('Pre-merge item 4: Computer Use permission revocation and window frame changes', () => {
  interface FakeCuPaths { script: string; dir: string; }

  function writeStatefulFakeCuHelper(): FakeCuPaths {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'bounds.txt'), '100,200,800,600');
    fs.writeFileSync(path.join(dir, 'tcc.txt'), 'granted');
    fs.writeFileSync(path.join(dir, 'winstate.txt'), 'ok');
    fs.writeFileSync(path.join(dir, 'winpid.txt'), '4242');
    fs.writeFileSync(path.join(dir, 'calls.log'), '');

    const script = path.join(dir, 'cu-helper.sh');
    const body = `#!/bin/bash
DIR="${dir}"
cmd="$1"
get_arg() { local name="$1"; shift; while [ $# -gt 0 ]; do if [ "$1" = "$name" ]; then echo "$2"; return; fi; shift; done; }
if [ "$cmd" = "permissions" ]; then
  if [ "$(cat $DIR/tcc.txt)" = "revoked" ]; then echo '{"accessibility":false,"screenRecording":false}'; else echo '{"accessibility":true,"screenRecording":true}'; fi
  exit 0
fi
if [ "$cmd" = "resolve-target" ]; then
  name=$(get_arg --name "$@")
  if [ "$name" = "GhostApp" ]; then echo "not running" >&2; exit 5; fi
  b=$(cat $DIR/bounds.txt); IFS=',' read -r x y w h <<< "$b"
  pid=$(cat $DIR/winpid.txt)
  echo "{\\"pid\\":$pid,\\"windowId\\":777,\\"bounds\\":{\\"x\\":$x,\\"y\\":$y,\\"width\\":$w,\\"height\\":$h},\\"name\\":\\"FakeTarget\\"}"
  exit 0
fi
if [ "$cmd" = "window-info" ]; then
  st=$(cat $DIR/winstate.txt)
  if [ "$st" = "closed" ]; then echo "window not on screen" >&2; exit 7; fi
  b=$(cat $DIR/bounds.txt); IFS=',' read -r x y w h <<< "$b"
  pid=$(cat $DIR/winpid.txt)
  echo "{\\"pid\\":$pid,\\"windowId\\":777,\\"bounds\\":{\\"x\\":$x,\\"y\\":$y,\\"width\\":$w,\\"height\\":$h},\\"frontmost\\":true}"
  exit 0
fi
if [ "$cmd" = "screenshot" ]; then
  out=$(get_arg --out "$@")
  printf 'PNG_BYTES' > "$out"
  exit 0
fi
# input commands: check TCC, window presence, owner pid, expected-bounds frame match, point inside bounds
if [ "$(cat $DIR/tcc.txt)" = "revoked" ]; then echo "accessibility permission is not granted" >&2; exit 3; fi
if [ "$(cat $DIR/winstate.txt)" = "closed" ]; then echo "leased target window is no longer on screen" >&2; exit 7; fi
pid_arg=$(get_arg --pid "$@")
if [ "$pid_arg" != "$(cat $DIR/winpid.txt)" ]; then echo "owner pid changed" >&2; exit 9; fi
eb=$(get_arg --expected-bounds "$@")
cur=$(cat $DIR/bounds.txt)
if [ "$eb" != "$cur" ]; then echo "window moved or resized since last screenshot; capture a fresh screenshot before acting" >&2; exit 8; fi
b=$cur; IFS=',' read -r wx wy ww wh <<< "$b"
x=$(get_arg --x "$@"); y=$(get_arg --y "$@")
if [ "$cmd" = "click" ] || [ "$cmd" = "move" ]; then
  inside=$(awk -v px="$x" -v py="$y" -v ox="$wx" -v oy="$wy" -v bw="$ww" -v bh="$wh" 'BEGIN { print (px >= ox && py >= oy && px <= ox+bw && py <= oy+bh) ? 1 : 0 }')
  if [ "$inside" != "1" ]; then echo "point outside window bounds" >&2; exit 10; fi
fi
echo "$cmd $x,$y eb=$eb" >> "$DIR/calls.log"
exit 0
`;
    fs.writeFileSync(script, body, { mode: 0o755 });
    return { script, dir };
  }

  it('blocks click after window move/resize until fresh screenshot re-anchors bounds, and outside-point error keeps lease', async () => {
    const { ComputerUseBridge } = await import('@kimi-bot/tools');
    const f = writeStatefulFakeCuHelper();
    const bridge = new ComputerUseBridge(f.script);
    await bridge.startLease({ projectId: 'p1', targetName: 'FakeTarget', maxMinutes: 5 });

    // Click within original bounds works.
    const r1 = await bridge.executeStep('click', { x: 150, y: 250 }, tmp());
    expect(r1.ok).toBe(true);

    // Window moves to x=500,y=300 -> stale click at 150,250 must be blocked and NOT executed.
    fs.writeFileSync(path.join(f.dir, 'bounds.txt'), '500,300,800,600');
    await expect(bridge.executeStep('click', { x: 150, y: 250 }, tmp())).rejects.toThrow(/window.*moved|frame|fresh screenshot/i);
    expect(fs.readFileSync(path.join(f.dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean)).toHaveLength(1);
    expect(bridge.getLease()).not.toBeNull(); // moved window keeps lease for re-anchor

    // Fresh screenshot re-anchors bounds to (500,300,...).
    const shot = await bridge.executeStep('screenshot', {}, tmp());
    expect(shot.bounds?.x).toBe(500);
    expect(shot.bounds?.y).toBe(300);
    expect(bridge.getLease()?.bounds.x).toBe(500);

    // Click inside new frame works; click outside new frame (x=20,y=20) fails with exit 10 but keeps lease.
    await expect(bridge.executeStep('click', { x: 520, y: 330 }, tmp())).resolves.toMatchObject({ ok: true });
    await expect(bridge.executeStep('click', { x: 20, y: 20 }, tmp())).rejects.toThrow(/outside.*window/i);
    expect(bridge.getLease()).not.toBeNull();
  });

  it('revokes lease on window close, owner process change, TCC permission loss, failed replacement and Emergency Stop', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const f = writeStatefulFakeCuHelper();
    const orch = await makeOrch(dataDir, { secretCipher: cipher, cuHelperPath: f.script });
    try {
      const p = await orch.projectCreate({ path: ws });

      // Window closes -> lease cleared.
      await orch.cuStartLease({ projectId: p.id, targetName: 'FakeTarget', maxMinutes: 5, confirmed: true });
      fs.writeFileSync(path.join(f.dir, 'winstate.txt'), 'closed');
      await expect(orch.cuStep({ action: 'click', x: 150, y: 250 })).rejects.toThrow(/no longer on screen/i);
      expect(orch.cu.getLease()).toBeNull();

      // Failed replacement startLease must not leave old lease active.
      await orch.cuStartLease({ projectId: p.id, targetName: 'FakeTarget', maxMinutes: 5, confirmed: true });
      await expect(orch.cuStartLease({ projectId: p.id, targetName: 'GhostApp', maxMinutes: 5, confirmed: true })).rejects.toThrow(/not running/i);
      expect(orch.cu.getLease()).toBeNull();

      // Owner process changed -> helper exit 9 revokes lease.
      fs.writeFileSync(path.join(f.dir, 'winstate.txt'), 'ok');
      await orch.cuStartLease({ projectId: p.id, targetName: 'FakeTarget', maxMinutes: 5, confirmed: true });
      fs.writeFileSync(path.join(f.dir, 'winpid.txt'), '9999');
      await expect(orch.cuStep({ action: 'click', x: 150, y: 250 })).rejects.toThrow(/owner pid changed/i);
      expect(orch.cu.getLease()).toBeNull();
      fs.writeFileSync(path.join(f.dir, 'winpid.txt'), '4242');

      // TCC revoked mid-lease -> cuStatus poll itself revokes lease without needing a click.
      await orch.cuStartLease({ projectId: p.id, targetName: 'FakeTarget', maxMinutes: 5, confirmed: true });
      fs.writeFileSync(path.join(f.dir, 'tcc.txt'), 'revoked');
      const st = await orch.cuStatus();
      expect(st.accessibility).toBe(false);
      expect(st.lease).toBeNull();

      // Emergency Stop revokes lease and blocks subsequent cuStep with EMERGENCY_STOP_ACTIVE.
      fs.writeFileSync(path.join(f.dir, 'tcc.txt'), 'granted');
      await orch.cuStartLease({ projectId: p.id, targetName: 'FakeTarget', maxMinutes: 5, confirmed: true });
      await orch.securityEmergencyStop({ reason: 'CU revocation test' });
      expect(orch.cu.getLease()).toBeNull();
      await expect(orch.cuStep({ action: 'click', x: 150, y: 250 })).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' });
    } finally {
      await orch.close();
    }
  }, 30000);

  it('real compiled Swift helper window-info rejects nonexistent window id with exit 7 and no TCC prompt', async () => {
    const helper = path.resolve(process.cwd(), 'resources/native/kb-cu-helper');
    if (!fs.existsSync(helper)) return;
    const r = await runCuHelper(helper, ['window-info', '--window-id', '987654321'], 5000);
    expect(r.code).toBe(7);
  });
});
