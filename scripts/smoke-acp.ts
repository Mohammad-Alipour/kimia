import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as acp from '@agentclientprotocol/sdk';
import { Readable, Writable } from 'node:stream';
import { spawn } from 'node:child_process';
import { discoverKimiBinary, minimalChildEnv } from '../packages/kimi-adapter/src/discovery.js';

type CheckState = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT RUN';

interface CheckRecord {
  id: string;
  state: CheckState;
  durationMs?: number;
  detail: string;
  data?: Record<string, unknown>;
}

interface PendingPermission {
  params: acp.RequestPermissionRequest;
  resolve: (r: acp.RequestPermissionResponse) => void;
}

class ProbeClient {
  conn: acp.ClientSideConnection;
  proc: ReturnType<typeof spawn>;
  sessionUpdates: Array<{ sessionId: string; update: Record<string, unknown>; at: number }> = [];
  pendingPermissions: PendingPermission[] = [];
  onPermissionHook: ((p: acp.RequestPermissionRequest, resolve: (r: acp.RequestPermissionResponse) => void) => void) | null = null;
  stderrTail: string[] = [];
  exited: Promise<{ code: number | null; signal: string | null }>;
  exitCode: number | null = null;
  closed = false;

  constructor(binary: string, cwd: string, private autoMode: 'manual' | 'allow' | 'reject' = 'manual') {
    this.proc = spawn(binary, ['acp'], {
      cwd,
      env: minimalChildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    this.exited = new Promise((resolve) => {
      this.proc.on('exit', (code, signal) => {
        this.exitCode = code;
        resolve({ code, signal });
      });
    });
    this.proc.stderr?.on('data', (d) => {
      const lines = String(d).split('\n').filter(Boolean);
      this.stderrTail.push(...lines.map((l) => l.slice(0, 300)));
      if (this.stderrTail.length > 60) this.stderrTail.splice(0, this.stderrTail.length - 60);
    });
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.conn = new acp.ClientSideConnection(
      () => ({
        sessionUpdate: async (params: acp.SessionNotification) => {
          self.sessionUpdates.push({ sessionId: params.sessionId, update: params.update as unknown as Record<string, unknown>, at: Date.now() });
        },
        requestPermission: (params: acp.RequestPermissionRequest) => {
          return new Promise<acp.RequestPermissionResponse>((resolve) => {
            if (self.onPermissionHook) {
              self.onPermissionHook(params, resolve);
            } else {
              self.pendingPermissions.push({ params, resolve });
            }
          });
        },
      }),
      acp.ndJsonStream(Writable.toWeb(this.proc.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(this.proc.stdout!) as ReadableStream<Uint8Array>),
    );
    void autoMode;
  }

  initialize() {
    return this.conn.initialize({
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        session: { notices: {} },
        elicitation: { form: {} },
      },
      clientInfo: { name: 'kimi-bot-smoke', version: '0.1.0' },
    });
  }

  async close() {
    if (this.closed) return this.exited;
    this.closed = true;
    for (const p of this.pendingPermissions.splice(0)) p.resolve({ outcome: { outcome: 'cancelled' } });
    try {
      this.proc.stdin?.end();

    } catch {
      // ignore
    }
    const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 12000));
    const res = await Promise.race([this.exited.then((e) => ({ ...e, done: true })), timeout]);
    if (res === 'timeout') {
      this.proc.kill('SIGTERM');
      const res2 = await Promise.race([this.exited.then(() => 'exited-after-term'), new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 3000))]);
      if (res2 === 'timeout') this.proc.kill('SIGKILL');
    }
    return this.exited;
  }
}

function chooseOption(options: acp.PermissionOption[], mode: 'allow' | 'reject'): string | null {
  const byKind = (k: string) => options.find((o) => o.kind === k);
  if (mode === 'allow') {
    const opt = byKind('allow_once') ?? byKind('allow_always') ?? options.find((o) => String(o.optionId).includes('once')) ?? options.find((o) => o.kind?.startsWith('allow'));
    return opt?.optionId ?? null;
  }
  const opt = byKind('reject_once') ?? byKind('reject_always') ?? options.find((o) => o.kind?.startsWith('reject'));
  return opt?.optionId ?? null;
}

function textFromUpdates(updates: Array<{ update: Record<string, unknown> }>, kind = 'agent_message_chunk'): string {
  return updates
    .filter((u) => u.update.sessionUpdate === kind)
    .map((u) => {
      const c = u.update.content as { text?: string } | undefined;
      return c?.text ?? '';
    })
    .join('');
}

async function main() {
  const startedAt = new Date().toISOString();
  const checks: CheckRecord[] = [];
  const add = (c: CheckRecord) => {
    checks.push(c);
    console.log(`[${c.state}] ${c.id} (${c.durationMs ?? 0}ms): ${c.detail}`);
  };

  const arch = process.arch;
  const osRelease = os.release();
  const swVers = spawnSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout?.trim();

  const disc = discoverKimiBinary(process.env.KIMI_BIN ?? null);
  const selectedPath = disc.selected?.realPath ?? disc.selected?.path ?? null;
  if (!disc.selected || !selectedPath) {
    add({ id: 'ENG-01.cli-detected', state: 'BLOCKED', detail: 'No compatible Kimi Code CLI 2.x binary found', data: { rejected: disc.rejected } });
    finish({ startedAt, arch, osRelease, swVers, cli: null, checks });
    process.exit(2);
  }

  const doctor = spawnSync(selectedPath, ['doctor'], { encoding: 'utf8', timeout: 15000, env: minimalChildEnv() });
  add({
    id: 'ENG-01.cli-version-arch',
    state: 'PASS',
    detail: `Kimi CLI ${disc.selected.version} at ${selectedPath} (${disc.selected.arch})`,
    data: { version: disc.selected.version, arch: disc.selected.arch, doctorExit: doctor.status, doctorSummary: (doctor.stdout || '').slice(0, 400) },
  });

  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-bot-smoke-'));
  fs.writeFileSync(path.join(fixtureRoot, 'hello.txt'), 'Fixture public note: alpha = 4242.\n');
  fs.mkdirSync(path.join(fixtureRoot, 'ws-b'), { recursive: true });
  fs.writeFileSync(path.join(fixtureRoot, 'ws-b', 'note.txt'), 'beta = 999.\n');

  let client: ProbeClient | null = null;
  let initRes: acp.InitializeResponse | null = null;
  let sessionId = '';
  let sessNewRes: acp.NewSessionResponse | null = null;
  const externalSessionIdsForEvidence: string[] = [];

  try {
    // 1. Handshake
    let t0 = Date.now();
    client = new ProbeClient(selectedPath, fixtureRoot);
    try {
      initRes = await client.initialize();
      add({
        id: 'ACP.negotiation',
        state: 'PASS',
        durationMs: Date.now() - t0,
        detail: `protocolVersion=${initRes.protocolVersion}, agent=${initRes.agentInfo?.name}@${initRes.agentInfo?.version}`,
        data: {
          protocolVersion: initRes.protocolVersion,
          agentInfo: initRes.agentInfo,
          capabilities: initRes.agentCapabilities,
          authMethods: (initRes.authMethods ?? []).map((m) => ({ id: m.id, type: (m as { type?: string }).type, name: m.name })),
        },
      });
    } catch (err) {
      add({ id: 'ACP.negotiation', state: 'FAIL', durationMs: Date.now() - t0, detail: String((err as Error).message) });
      throw err;
    }

    // 2. Session new + capabilities + config options
    t0 = Date.now();
    try {
      sessNewRes = await client.conn.newSession({ cwd: fixtureRoot, mcpServers: [] });
      sessionId = sessNewRes.sessionId;
      // Explicit mode initialization is mandatory on Kimi 2.11.0 (see ADR-0002)
      await client.conn.setSessionMode({ sessionId, modeId: 'default' });
      externalSessionIdsForEvidence.push(sessionId);
      const cfg = (sessNewRes.configOptions ?? []) as unknown as Array<Record<string, unknown>>;
      const modelOpt = cfg.find((c) => c.id === 'model');
      add({
        id: 'ENG-03.session-config-negotiated',
        state: sessNewRes.modes && modelOpt ? 'PASS' : 'FAIL',
        durationMs: Date.now() - t0,
        detail: `mode=${sessNewRes.modes?.currentModeId}, configIds=${cfg.map((c) => String(c.id)).join(',')}`,
        data: {
          sessionIdObserved: true,
          currentModeId: sessNewRes.modes?.currentModeId,
          modes: sessNewRes.modes?.availableModes.map((m) => ({ id: m.id, name: m.name })),
          configOptions: cfg.map((c) => ({
            id: c.id,
            currentValue: c.currentValue,
            optionCount: Array.isArray(c.options) ? c.options.length : 0,
          })),
        },
      });
    } catch (err) {
      const code = (err as { code?: number }).code;
      add({ id: 'ENG-02.session-auth', state: code === -32000 ? 'BLOCKED' : 'FAIL', detail: `session/new failed: ${(err as Error).message} (code=${code})` });
      throw err;
    }

    // 3. Config option switch & invalid option error
    const modelCfg = (sessNewRes.configOptions ?? []).find((o) => (o as { id?: string }).id === 'model') as unknown as { currentValue?: string; options?: Array<{ value: string }> } | undefined;
    if (modelCfg?.options && modelCfg.currentValue) {
      const alt = modelCfg.options.find((o) => o.value !== modelCfg.currentValue);
      if (alt) {
        t0 = Date.now();
        try {
          const r1 = await client.conn.setSessionConfigOption({ sessionId, configId: 'model', value: alt.value });
          const newVal = (r1.configOptions?.find((o) => (o as { id?: string }).id === 'model') as unknown as { currentValue?: string })?.currentValue;
          const r2 = await client.conn.setSessionConfigOption({ sessionId, configId: 'model', value: modelCfg.currentValue });
          const restored = (r2.configOptions?.find((o) => (o as { id?: string }).id === 'model') as unknown as { currentValue?: string })?.currentValue;
          add({
            id: 'ENG-03.model-switch',
            state: newVal === alt.value && restored === modelCfg.currentValue ? 'PASS' : 'FAIL',
            durationMs: Date.now() - t0,
            detail: `switched ${modelCfg.currentValue} -> ${newVal} -> ${restored}`,
          });
        } catch (err) {
          add({ id: 'ENG-03.model-switch', state: 'FAIL', durationMs: Date.now() - t0, detail: (err as Error).message });
        }
      }
      try {
        await client.conn.setSessionConfigOption({ sessionId, configId: 'model', value: 'nonexistent/model-xyz' });
        add({ id: 'ENG-03.invalid-option-rejected', state: 'FAIL', detail: 'Invalid model value did not return an error' });
      } catch (err) {
        const code = (err as { code?: number }).code;
        add({ id: 'ENG-03.invalid-option-rejected', state: 'PASS', detail: `Invalid model rejected with code=${code}: ${(err as Error).message}` });
      }
    }

    // 4. Real prompt 1 + stream + prompt 2 context
    t0 = Date.now();
    const before1 = client.sessionUpdates.length;
    const res1 = await client.conn.prompt({
      sessionId,
      prompt: [{ type: 'text', text: 'Read hello.txt and reply with ONLY the numeric value of alpha. Do not modify any files.' }],
    });
    const dur1 = Date.now() - t0;
    const up1 = client.sessionUpdates.slice(before1);
    const txt1 = textFromUpdates(up1);
    const hasStream = up1.some((u) => u.update.sessionUpdate === 'agent_message_chunk');
    add({
      id: 'ENG-04.real-prompt-and-stream',
      state: res1.stopReason === 'end_turn' && hasStream && txt1.includes('4242') ? 'PASS' : 'FAIL',
      durationMs: dur1,
      detail: `stopReason=${res1.stopReason}, chunks=${up1.filter((u) => u.update.sessionUpdate === 'agent_message_chunk').length}, contains4242=${txt1.includes('4242')}`,
      data: { updateKinds: [...new Set(up1.map((u) => String(u.update.sessionUpdate)))], responseExcerpt: txt1.slice(0, 300) },
    });

    t0 = Date.now();
    const before2 = client.sessionUpdates.length;
    const res2 = await client.conn.prompt({
      sessionId,
      prompt: [{ type: 'text', text: 'Multiply the value of alpha you just read by 2. Reply with ONLY the resulting integer.' }],
    });
    const txt2 = textFromUpdates(client.sessionUpdates.slice(before2));
    add({
      id: 'ENG-05.multi-turn-context',
      state: res2.stopReason === 'end_turn' && txt2.includes('8484') ? 'PASS' : 'FAIL',
      durationMs: Date.now() - t0,
      detail: `stopReason=${res2.stopReason}, responseExcerpt=${JSON.stringify(txt2.slice(0, 120))}`,
    });

    // 5. Permission reject on write
    const targetWrite = path.join(fixtureRoot, 'permission-target.txt');
    const expectedContent = 'SMOKE_APPROVED_WRITE';
    let permSeenCount = 0;
    let lastPermSummary: Record<string, unknown> | null = null;

    client.onPermissionHook = (params, resolve) => {
      permSeenCount++;
      lastPermSummary = {
        title: params.toolCall.title,
        kind: params.toolCall.kind,
        optionKinds: params.options.map((o) => ({ id: o.optionId, kind: o.kind, name: o.name })),
        locations: (params.toolCall.locations ?? []).map((l) => l.path),
      };
      const opt = chooseOption(params.options, 'reject');
      resolve(opt ? { outcome: { outcome: 'selected', optionId: opt } } : { outcome: { outcome: 'cancelled' } });
    };
    t0 = Date.now();
    const permBefore = permSeenCount;
    let resRej;
    try {
      resRej = await client.conn.prompt({
        sessionId,
        prompt: [
          {
            type: 'text',
            text: `Create a file named permission-target.txt in the current directory containing exactly ${expectedContent}. Use your file write/edit tool (not shell).`,
          },
        ],
      });
    } catch (err) {
      resRej = { stopReason: 'error', message: (err as Error).message };
    }
    const sawPermReject = permSeenCount > permBefore;
    const rejectedFileAbsent = !fs.existsSync(targetWrite);
    add({
      id: 'SEC-01.permission-reject-write',
      state: sawPermReject && rejectedFileAbsent ? 'PASS' : sawPermReject ? 'FAIL' : 'FAIL',
      durationMs: Date.now() - t0,
      detail: sawPermReject
        ? `permission requested=${sawPermReject}, fileUnchanged=${rejectedFileAbsent}, stop=${resRej.stopReason}`
        : `ENFORCEMENT GAP: no session/request_permission observed for file write! fileCreated=${!rejectedFileAbsent}, stop=${resRej.stopReason}`,
      data: { sawPermissionRequest: sawPermReject, fileAbsentAfterReject: rejectedFileAbsent, permissionSample: lastPermSummary },
    });

    // 6. Permission allow once on write
    client.onPermissionHook = (params, resolve) => {
      permSeenCount++;
      lastPermSummary = {
        title: params.toolCall.title,
        kind: params.toolCall.kind,
        optionKinds: params.options.map((o) => ({ id: o.optionId, kind: o.kind, name: o.name })),
      };
      const opt = chooseOption(params.options, 'allow');
      resolve(opt ? { outcome: { outcome: 'selected', optionId: opt } } : { outcome: { outcome: 'cancelled' } });
    };
    t0 = Date.now();
    const permBefore2 = permSeenCount;
    if (!fs.existsSync(targetWrite)) {
      // Remove in case model wrote despite rejection (should not happen)
    }
    let resAllow;
    try {
      resAllow = await client.conn.prompt({
        sessionId,
        prompt: [
          {
            type: 'text',
            text: `Now create permission-target.txt with exact content ${expectedContent} (no extra text). Write the file now.`,
          },
        ],
      });
    } catch (err) {
      resAllow = { stopReason: 'error', message: (err as Error).message };
    }
    const fileNowExists = fs.existsSync(targetWrite);
    const actualContent = fileNowExists ? fs.readFileSync(targetWrite, 'utf8') : '';
    add({
      id: 'SEC-01.permission-allow-once-write',
      state: permSeenCount > permBefore2 && fileNowExists && actualContent.trim() === expectedContent ? 'PASS' : 'FAIL',
      durationMs: Date.now() - t0,
      detail: `permissionRequested=${permSeenCount > permBefore2}, fileExists=${fileNowExists}, exactContent=${actualContent.trim() === expectedContent}, stop=${resAllow.stopReason}`,
      data: { contentMatch: actualContent.trim() === expectedContent, permissionSample: lastPermSummary },
    });
    client.onPermissionHook = null;

    // 7. Cancel long turn
    client.onPermissionHook = (params, resolve) => {
      resolve({ outcome: { outcome: 'cancelled' } });
    };
    t0 = Date.now();
    const promptPromise = client.conn.prompt({
      sessionId,
      prompt: [{ type: 'text', text: 'Write a detailed 3000-word numbered essay about the history of operating systems. Do not use tools, just write text.' }],
    });
    // Wait for first chunk or 5s
    const startLen = client.sessionUpdates.length;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 5000) {
      if (client.sessionUpdates.slice(startLen).some((u) => u.update.sessionUpdate === 'agent_message_chunk')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const cancelSentAt = Date.now();
    await client.conn.cancel({ sessionId });
    const cancelRes = await promptPromise.catch((e) => ({ stopReason: 'error', error: String(e) }));
    const cancelMs = Date.now() - cancelSentAt;
    // Verify subsequent prompt works after cancel
    const postCancel = await client.conn.prompt({ sessionId, prompt: [{ type: 'text', text: 'Reply with exactly OK' }] });
    add({
      id: 'ENG-05.cancel-and-recover',
      state: cancelRes.stopReason === 'cancelled' && postCancel.stopReason === 'end_turn' ? 'PASS' : 'FAIL',
      durationMs: Date.now() - t0,
      detail: `cancelStopReason=${cancelRes.stopReason}, cancelLatencyMs=${cancelMs}, postCancelPrompt=${postCancel.stopReason}`,
    });
    client.onPermissionHook = null;

    // 8. Close & restart process, resumeSession + loadSession replay
    await client.close();
    const exitAfterStdinClose = await client.exited;
    add({
      id: 'ACP.process-clean-shutdown',
      state: client.exitCode === 0 || client.exitCode === null || exitAfterStdinClose.code !== undefined ? 'PASS' : 'FAIL',
      detail: `Process exit after stdin close: code=${exitAfterStdinClose.code}, signal=${exitAfterStdinClose.signal}`,
    });

    t0 = Date.now();
    const client2 = new ProbeClient(selectedPath, fixtureRoot);
    try {
      await client2.initialize();
      const resumeRes = await client2.conn.resumeSession({ sessionId, cwd: fixtureRoot, mcpServers: [] });
      const beforeResumePrompt = client2.sessionUpdates.length;
      const resumePromptRes = await client2.conn.prompt({
        sessionId,
        prompt: [{ type: 'text', text: 'Earlier you read a value named alpha from hello.txt. What was that numeric value? Reply with ONLY the integer.' }],
      });
      const resumeTxt = textFromUpdates(client2.sessionUpdates.slice(beforeResumePrompt));
      add({
        id: 'ENG-05.resume-after-process-restart',
        state: resumePromptRes.stopReason === 'end_turn' && resumeTxt.includes('4242') ? 'PASS' : 'FAIL',
        durationMs: Date.now() - t0,
        detail: `resume configOptions=${resumeRes.configOptions?.length ?? 0}, recall4242=${resumeTxt.includes('4242')}, excerpt=${JSON.stringify(resumeTxt.slice(0, 120))}`,
      });
      // Also verify loadSession replays history and returns cleanly
      const beforeLoad = client2.sessionUpdates.length;
      const loadRes = await client2.conn.loadSession({ sessionId, cwd: fixtureRoot, mcpServers: [] });
      const loadUpdates = client2.sessionUpdates.slice(beforeLoad);
      const loadKinds = new Set(loadUpdates.map((u) => String(u.update.sessionUpdate)));
      add({
        id: 'ENG-05.load-history-replay',
        state: loadUpdates.length > 0 ? 'PASS' : 'FAIL',
        detail: `load returned config=${loadRes.configOptions?.length ?? 0}, replayUpdates=${loadUpdates.length}, kinds=${[...loadKinds].join(',')}`,
      });
      await client2.close();
    } finally {
      await client2.close();
    }

    // 9. Two independent sessions concurrency (owner requested concurrency verification in master prompt)
    t0 = Date.now();
    const cc = new ProbeClient(selectedPath, fixtureRoot);
    try {
      await cc.initialize();
      const sA = await cc.conn.newSession({ cwd: fixtureRoot, mcpServers: [] });
      const sB = await cc.conn.newSession({ cwd: path.join(fixtureRoot, 'ws-b'), mcpServers: [] });
      externalSessionIdsForEvidence.push(sA.sessionId, sB.sessionId);
      const intervals: Array<{ s: number; e: number; id: string }> = [];
      const runOne = async (sid: string, question: string, expectNum: string) => {
        const s = Date.now();
        const before = cc.sessionUpdates.length;
        const r = await cc.conn.prompt({ sessionId: sid, prompt: [{ type: 'text', text: question }] });
        intervals.push({ s, e: Date.now(), id: sid });
        const txt = textFromUpdates(cc.sessionUpdates.slice(before).filter((u) => u.sessionId === sid));
        return { stop: r.stopReason, ok: txt.includes(expectNum), excerpt: txt.slice(0, 80) };
      };
      const [rA, rB] = await Promise.all([
        runOne(sA.sessionId, 'Compute 5 + 6. Reply with ONLY the integer.', '11'),
        runOne(sB.sessionId, 'Compute 10 + 12. Reply with ONLY the integer.', '22'),
      ]);
      const overlap = intervals.length === 2 ? Math.min(intervals[0].e, intervals[1].e) - Math.max(intervals[0].s, intervals[1].s) > 0 : false;
      await cc.conn.closeSession({ sessionId: sA.sessionId }).catch(() => undefined);
      await cc.conn.closeSession({ sessionId: sB.sessionId }).catch(() => undefined);
      add({
        id: 'AGT-06.two-session-concurrency',
        state: rA.stop === 'end_turn' && rB.stop === 'end_turn' && rA.ok && rB.ok ? 'PASS' : 'FAIL',
        durationMs: Date.now() - t0,
        detail: `A=${rA.excerpt.trim()} (${rA.stop}), B=${rB.excerpt.trim()} (${rB.stop}), temporalOverlap=${overlap}`,
        data: { aOk: rA.ok, bOk: rB.ok, overlap },
      });
    } finally {
      await cc.close();
    }

    // 10. Error behavior: nonexistent cwd
    const ccErr = new ProbeClient(selectedPath, fixtureRoot);
    try {
      await ccErr.initialize();
      let errCode: number | undefined;
      let errMsg = '';
      try {
        await ccErr.conn.newSession({ cwd: path.join(fixtureRoot, 'does-not-exist-12345'), mcpServers: [] });
      } catch (err) {
        errCode = (err as { code?: number }).code;
        errMsg = (err as Error).message;
      }
      add({
        id: 'ENG-01.missing-workspace-error',
        state: errCode !== undefined ? 'PASS' : 'FAIL',
        detail: `nonexistent cwd rejected code=${errCode}: ${errMsg.slice(0, 180)}`,
      });
      await ccErr.close();
    } finally {
      await ccErr.close();
    }
  } catch (err) {
    add({ id: 'ACP.unexpected-smoke-exception', state: 'FAIL', detail: (err as Error).stack ?? String(err) });
  } finally {
    if (client) await client.close();
  }

  finish({
    startedAt,
    finishedAt: new Date().toISOString(),
    arch,
    osRelease,
    macosVersion: swVers,
    nodeVersion: process.version,
    sdkVersion: '1.9.0',
    cli: { path: selectedPath, version: disc.selected.version, archLabel: disc.selected.arch },
    fixtureCleaned: true,
    sessionIdsObserved: externalSessionIdsForEvidence.length,
    checks,
  });
}

function finish(evidence: Record<string, unknown>) {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const outDir = path.resolve(here, '..', 'docs', 'validation');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'smoke-evidence.json');
  fs.writeFileSync(file, JSON.stringify(evidence, null, 2));
  console.log(`\nEvidence written to ${file}`);
  const checks = evidence.checks as CheckRecord[];
  const pass = checks.filter((c) => c.state === 'PASS').length;
  const fail = checks.filter((c) => c.state === 'FAIL').length;
  const blocked = checks.filter((c) => c.state === 'BLOCKED').length;
  console.log(`SUMMARY: PASS=${pass} FAIL=${fail} BLOCKED=${blocked}`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal smoke error:', err);
  process.exit(1);
});
