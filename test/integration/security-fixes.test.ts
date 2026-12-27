import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Orchestrator, MCP_SECRET_MASK } from '@kimi-bot/core';
import { runGit } from '@kimi-bot/tools';
import { newId } from '@kimi-bot/storage';
import type { SecretCipher } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const fakeCli = path.resolve(process.cwd(), 'test/helpers/fake-kimi-cli.mjs');
const fixtureMcp = path.resolve(process.cwd(), 'test/helpers/fixture-mcp-server.mjs');
const tmpDirs: string[] = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-secfix-'));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const testCipher: SecretCipher = {
  kind: 'integration-test-cipher',
  isAvailable: () => true,
  encrypt(plain: string) {
    return 'ENC:' + Buffer.from(plain.split('').reverse().join(''), 'utf8').toString('base64');
  },
  decrypt(ct: string) {
    return Buffer.from(ct.slice(4), 'base64').toString('utf8').split('').reverse().join('');
  },
};

async function makeOrch(dir: string, opts?: { secretCipher?: SecretCipher }): Promise<Orchestrator> {
  const gatewayScript = await ensureTestGatewayBuilt();
  const orch = new Orchestrator({
    appDataDir: dir,
    appVersion: '0.1.0-secfix',
    gatewayScriptPath: gatewayScript,
    ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'),
    cuHelperPath: path.resolve(process.cwd(), 'resources/native/kb-cu-helper'),
    secretCipher: opts?.secretCipher,
  });
  await orch.init({ autoProbeEngine: false, startRoutines: false });
  await orch.engineProbe({ overridePath: fakeCli, force: true });
  return orch;
}

async function waitFor(pred: () => boolean, ms = 15000, label = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function socketCall(socketPath: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    let buf = '';
    sock.setEncoding('utf8');
    sock.setTimeout(5000, () => { sock.destroy(); reject(new Error('socket timeout')); });
    sock.on('connect', () => sock.write(JSON.stringify(payload) + '\n'));
    sock.on('data', (d) => {
      buf += String(d);
      const i = buf.indexOf('\n');
      if (i !== -1) { sock.destroy(); resolve(JSON.parse(buf.slice(0, i))); }
    });
    sock.on('error', reject);
  });
}

describe('Issues 1 & 10: Deterministic scheduler slot reservation, cancellation during handshake and resource cleanup', () => {
  function installControlledRuntime(orch: Orchestrator, opts: { openDelayMs: number; turnDurationMs: number }) {
    const te = orch.turnEngine as unknown as {
      openingBySession: Map<string, unknown>; activeBySession: Map<string, unknown>; closed: boolean;
      handleRuntimeSessionClosed(k: string): void;
      handleTurnFinished(sk: string, ev: unknown): void;
    };
    const rt = orch.turnEngine.runtime as unknown as Record<string, unknown>;
    const live = new Map<string, { sessionKey: string; externalSessionId: string; cwd: string }>();
    const metrics = { openInFlight: 0, maxSlotOccupancy: 0, submitCalls: [] as Array<{ sessionKey: string; turnId: string; at: number }>, activePerSession: new Map<string, number>(), maxPerSession: 0 };

    rt.getSessionInfo = (key: string) => live.get(key) ? { ...live.get(key), alive: true, configOptions: [], queue: [], activeTurnId: null, queuedCount: 0, pid: 1234, capabilities: {}, currentModeId: 'default', modes: null, authMethods: [] } : null;
    rt.listLiveSessions = () => [...live.values()].map((s) => ({ ...s, alive: true, configOptions: [], activeTurnId: null, queuedCount: 0, pid: 1234, capabilities: {}, currentModeId: 'default', modes: null, authMethods: [] }));
    rt.openSession = async (input: { sessionKey: string; cwd: string; externalSessionId?: string | null }) => {
      metrics.openInFlight++;
      metrics.maxSlotOccupancy = Math.max(metrics.maxSlotOccupancy, te.openingBySession.size + te.activeBySession.size);
      await new Promise((r) => setTimeout(r, opts.openDelayMs));
      metrics.openInFlight--;
      const info = { sessionKey: input.sessionKey, externalSessionId: `ext-${input.sessionKey.slice(0, 8)}`, cwd: input.cwd };
      live.set(input.sessionKey, info);
      return { ...info, alive: true, configOptions: [], activeTurnId: null, queuedCount: 0, pid: 1234, capabilities: {}, currentModeId: 'default', modes: null, authMethods: [] };
    };
    rt.setContextPreamble = () => undefined;
    rt.cancelTurn = async () => undefined;
    rt.closeSession = async (key: string) => {
      live.delete(key);
      te.handleRuntimeSessionClosed(key);
    };
    rt.submitPrompt = (_key: string, p: { turnId: string }) => {
      const sessionKey = _key;
      const cur = (metrics.activePerSession.get(sessionKey) ?? 0) + 1;
      metrics.activePerSession.set(sessionKey, cur);
      metrics.maxPerSession = Math.max(metrics.maxPerSession, cur);
      metrics.submitCalls.push({ sessionKey, turnId: p.turnId, at: Date.now() });
      setTimeout(() => {
        metrics.activePerSession.set(sessionKey, Math.max(0, (metrics.activePerSession.get(sessionKey) ?? 1) - 1));
        if (!te.closed) {
          te.handleTurnFinished(sessionKey, {
            type: 'turn_finished', turnId: p.turnId, stopReason: 'end_turn', error: null,
          });
        }
      }, opts.turnDurationMs);
      return { turnId: p.turnId, queued: false, position: 0 };
    };
    return metrics;
  }

  it('reserves slots and sessions before awaits so concurrency limit 1 and 2 are never exceeded and same session never overlaps', async () => {
    for (const limit of [1, 2]) {
      const dataDir = tmp();
      const workDir = tmp();
      const orch = await makeOrch(dataDir);
      try {
        orch.settingsUpdate({ concurrencyLimit: limit });
        const p = await orch.projectCreate({ path: workDir });
        const agents = [0, 1, 2, 3].map((i) => orch.agentCreate({ projectId: p.id, name: `Ag${i}`, role: 'backend', instructions: '' }));
        const metrics = installControlledRuntime(orch, { openDelayMs: 90, turnDurationMs: 120 });

        // Two jobs on the same session (same conversation + agent) + jobs on other agents.
        const conv0 = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [agents[0].id] });
        for (let i = 0; i < 4; i++) {
          const ag = i < 2 ? agents[0] : agents[i];
          const c = i === 0 || i === 1 ? conv0 : orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [ag.id] });
          orch.turnEngine.enqueueJob({
            jobId: newId(), conversationId: c.id, agentId: ag.id, projectId: p.id, text: `job-${i}`,
            taskId: null, priority: 50, groupMode: false,
          });
        }

        await waitFor(() => metrics.submitCalls.length === 4, 10000, 'all 4 jobs submitted');
        await waitFor(() => (orch.turnEngine as unknown as { activeJobSummaries(): unknown[] }).activeJobSummaries().length === 0, 10000, 'all jobs settled');
        expect(metrics.maxSlotOccupancy).toBeLessThanOrEqual(limit);
        expect(metrics.maxPerSession).toBe(1);
        // Verify jobs on the same session never started concurrently.
        const sameSessionCalls = metrics.submitCalls.filter((x) => x.sessionKey === metrics.submitCalls[0].sessionKey);
        expect(sameSessionCalls).toHaveLength(2);
        expect(sameSessionCalls[1].at - sameSessionCalls[0].at).toBeGreaterThanOrEqual(110);
      } finally {
        await orch.close();
      }
    }
  }, 30000);

  it('cancel and emergency stop cover opening (mid-handshake) and queued jobs without starting a prompt afterwards', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      orch.settingsUpdate({ concurrencyLimit: 1 });
      const p = await orch.projectCreate({ path: workDir });
      const a1 = orch.agentCreate({ projectId: p.id, name: 'A1', role: 'backend', instructions: '' });
      const a2 = orch.agentCreate({ projectId: p.id, name: 'A2', role: 'backend', instructions: '' });
      const metrics = installControlledRuntime(orch, { openDelayMs: 220, turnDurationMs: 150 });

      const t1 = await orch.taskCreate({ projectId: p.id, agentId: a1.id, brief: 'job opening', priority: 50, dependsOnIds: [], useWorktree: false });
      await waitFor(() => orch.turnEngine.openingJobCount() === 1, 2000, 'opening slot present');
      await new Promise((r) => setTimeout(r, 25));
      const cancelRes = await orch.conversationCancel({ conversationId: t1.conversationId! });
      expect(cancelRes.cancelledTurns).toBeGreaterThanOrEqual(1);
      await new Promise((r) => setTimeout(r, 320));
      expect(metrics.submitCalls).toHaveLength(0);
      expect(orch.store.getTask(t1.id)!.status).toBe('CANCELLED');
      expect(orch.turnEngine.openingJobCount()).toBe(0);

      // Now Emergency Stop with one job opening and one job queued behind concurrencyLimit=1.
      const tb1 = await orch.taskCreate({ projectId: p.id, agentId: a1.id, brief: 'opening task', priority: 50, dependsOnIds: [], useWorktree: false });
      const tb2 = await orch.taskCreate({ projectId: p.id, agentId: a2.id, brief: 'queued task', priority: 50, dependsOnIds: [], useWorktree: false });
      await waitFor(() => orch.turnEngine.openingJobCount() === 1 && orch.turnEngine.queuedJobCount() === 1, 2000, 'one opening and one queued');
      // Register a fake lease & browser lease spy to prove gateway/CU/browser leases are stopped too.
      let browserLeaseStopped = false;
      orch.setBrowserBridge({ agentToolCall: async () => ({ text: '' }), replayWorkflow: async () => ({ ok: true, log: [] }), stopAllAgentLeases: () => { browserLeaseStopped = true; } });

      await orch.securityEmergencyStop({ reason: 'deterministic test' });
      await new Promise((r) => setTimeout(r, 320));
      expect(metrics.submitCalls).toHaveLength(0);
      expect(orch.store.getTask(tb2.id)!.status).toBe('CANCELLED');
      expect(['CANCELLED', 'INTERRUPTED']).toContain(orch.store.getTask(tb1.id)!.status);
      expect(orch.appGetState().queuedJobs).toBe(0);
      expect(orch.appGetState().activeRuns).toBe(0);
      expect(orch.gateway.activeTokenCount()).toBe(0);
      expect(browserLeaseStopped).toBe(true);
      expect(orch.cu.getLease()).toBeNull();

      // Resume after emergency stop restores normal scheduling on fresh prompt.
      await orch.securityResumeAfterStop();
      const tAfter = await orch.taskCreate({ projectId: p.id, agentId: a2.id, brief: 'after resume', priority: 50, dependsOnIds: [], useWorktree: false });
      await waitFor(() => orch.store.getTask(tAfter.id)?.status === 'NEEDS_REVIEW', 8000, 'task runs after resume');
      expect(metrics.submitCalls.length).toBe(1);
    } finally {
      await orch.close();
    }
  }, 30000);
});

describe('Issue 2: Delegation and review avoid deadlock at low concurrency and enforce equal limits', () => {
  it('delegated child runs while parent holds the only root concurrency slot (concurrencyLimit=1) and review checks project/depth/fanout', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      orch.settingsUpdate({ concurrencyLimit: 1 });
      const project = await orch.projectCreate({ path: workDir });
      const otherProj = await orch.projectCreate({ path: tmp() });
      const lead = orch.agentCreate({ projectId: project.id, name: 'Lead', role: 'tech-lead', instructions: '', scope: { allowDelegation: true, maxDelegationDepth: 2, maxFanOut: 4 } });
      const worker = orch.agentCreate({ projectId: project.id, name: 'Worker', role: 'backend', instructions: '' });
      const foreignAgent = orch.agentCreate({ projectId: otherProj.id, name: 'ForeignWorker', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: project.id, kind: 'direct', agentIds: [lead.id] });

      // Prepare foreign-project task first (before parent occupies the single root slot).
      const foreignTask = await orch.taskCreate({ projectId: otherProj.id, agentId: foreignAgent.id, brief: 'FOREIGN SECRET TASK', priority: 50, dependsOnIds: [], useWorktree: false });
      await waitFor(() => orch.store.getTask(foreignTask.id)?.status === 'NEEDS_REVIEW', 15000, 'foreign task finished');

      // Parent holds the single root slot with a slow turn.
      const parentTask = await orch.taskCreate({ projectId: project.id, agentId: lead.id, brief: 'SLOW_TURN hold parent slot', priority: 50, dependsOnIds: [], useWorktree: false, conversationId: conv.id });
      await waitFor(() => orch.store.getTask(parentTask.id)?.status === 'RUNNING' && orch.turnEngine.activeJobSummaries().length === 1, 10000, 'parent running in root slot');

      const sessionRow = orch.store.getEngineSession(conv.id, lead.id)!;
      const makeIdentity = (maxFanOut = 4, maxDepth = 2, depth = 0, taskId: string | null = parentTask.id, engineKey = String(sessionRow.id)) => ({
        token: 't', engineSessionKey: engineKey, projectId: project.id, agentId: lead.id, conversationId: conv.id,
        taskId, rootTaskId: taskId, depth, maxFanOut,
        scope: { allowDelegation: true, allowBrowser: false, allowMemoryWrite: true, maxDelegationDepth: maxDepth, maxFanOut },
        enabledTools: ['list_agents', 'delegate_task', 'get_task', 'read_task_result', 'send_message', 'request_review'],
      });

      // Child must finish in child lane while parent is still running in root slot.
      const del = await orch.executeGatewayTool(makeIdentity(), 'delegate_task', { agentId: worker.id, brief: 'child fast task', waitSeconds: 20 });
      expect(del.isError).toBeFalsy();
      const childParsed = JSON.parse(del.text);
      expect(childParsed.status).toBe('NEEDS_REVIEW');
      expect(orch.store.getTask(parentTask.id)?.status).toBe('RUNNING');

      // request_review runs child too and applies same task depth/project checks.
      const rev = await orch.executeGatewayTool(makeIdentity(), 'request_review', { reviewerAgentId: worker.id, summary: 'review child', taskId: parentTask.id, waitSeconds: 20 });
      expect(rev.isError).toBeFalsy();
      expect(JSON.parse(rev.text).status).toBe('NEEDS_REVIEW');

      // Cross-project task result leak via taskId is blocked.
      const crossReview = await orch.executeGatewayTool(makeIdentity(), 'request_review', { reviewerAgentId: worker.id, summary: 'review that', taskId: foreignTask.id, waitSeconds: 0 });
      expect(crossReview.isError).toBe(true);
      expect(crossReview.text).not.toContain('FOREIGN SECRET TASK');

      // Depth limit enforced equally for review: parent task with depth 1, maxDepth 1.
      const reviewDepth = await orch.executeGatewayTool(makeIdentity(2, 0, 0, null, 'es-non-live'), 'request_review', { reviewerAgentId: worker.id, summary: 'deep review', waitSeconds: 0 });
      expect(reviewDepth.isError).toBe(true);

      // Fan-out limit enforced for review.
      const fanId = { ...makeIdentity(1, 2, 0, null, 'es-fan-check'), conversationId: 'conv-fan-review' };
      const r1 = await orch.executeGatewayTool(fanId, 'request_review', { reviewerAgentId: worker.id, summary: 'r1', waitSeconds: 0 });
      expect(r1.isError).toBeFalsy();
      const r2 = await orch.executeGatewayTool(fanId, 'request_review', { reviewerAgentId: worker.id, summary: 'r2', waitSeconds: 0 });
      expect(r2.isError).toBe(true);
      expect(r2.text).toContain('Fan-out budget');

      await orch.conversationCancel({ conversationId: conv.id });
    } finally {
      await orch.close();
    }
  }, 60000);
});

describe('Issues 4 & 6: Live permission revocation, MCP disable closes sessions, and encrypted MCP secrets in DB and backups', () => {
  it('agent scope update and MCP disable immediately revoke gateway tokens and close live sessions', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: workDir });
      const lead = orch.agentCreate({ projectId: p.id, name: 'RevLead', role: 'tech-lead', instructions: '', scope: { allowDelegation: true } });
      const worker = orch.agentCreate({ projectId: p.id, name: 'RevWorker', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [lead.id] });

      await orch.conversationSend({ conversationId: conv.id, text: 'open session', mentions: [], clientRequestId: 'm1', attachmentIds: [], asTask: false });
      await waitFor(() => orch.turnEngine.runtime.listLiveSessions().some((s) => s.alive), 10000, 'live session open');
      expect(orch.gateway.activeTokenCount()).toBeGreaterThan(0);

      const tokensMap = (orch.gateway as unknown as { tokens: Map<string, { engineSessionKey: string; agentId: string }> }).tokens;
      const entry = [...tokensMap.entries()].find(([, id]) => id.agentId === lead.id)!;
      const token = entry[0];
      const preCall = await socketCall(orch.gateway.socketPath, { id: '1', token, method: 'callTool', name: 'list_agents', arguments: {} });
      expect(preCall.ok).toBe(true);

      // Narrow scope: token must be revoked synchronously before agentUpdate returns.
      orch.agentUpdate({ agentId: lead.id, patch: { scope: { allowDelegation: false } } });
      expect(tokensMap.has(token)).toBe(false);
      const postCall = await socketCall(orch.gateway.socketPath, { id: '2', token, method: 'callTool', name: 'list_agents', arguments: {} });
      expect(postCall.ok).toBe(false);
      await waitFor(() => orch.turnEngine.runtime.listLiveSessions().filter((s) => s.alive).length === 0, 8000, 'live session closed after scope change');

      // MCP disable closes existing sessions that had the MCP server loaded.
      const mcp = orch.mcpUpsert({ name: 'FixtureMcp', scope: 'project', projectId: p.id, transport: { type: 'stdio', command: process.execPath, args: [fixtureMcp], env: {} } });
      await orch.mcpTest({ mcpId: mcp.id });
      orch.mcpSetEnabled({ mcpId: mcp.id, enabled: true, trustConfirmed: true });
      const conv2 = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [worker.id] });
      await orch.conversationSend({ conversationId: conv2.id, text: 'open with mcp', mentions: [], clientRequestId: 'm2', attachmentIds: [], asTask: false });
      await waitFor(() => orch.turnEngine.runtime.listLiveSessions().some((s) => s.alive), 10000, 'worker session open with MCP');
      orch.mcpSetEnabled({ mcpId: mcp.id, enabled: false, trustConfirmed: false });
      await waitFor(() => orch.turnEngine.runtime.listLiveSessions().filter((s) => s.alive).length === 0, 8000, 'sessions closed after MCP disable');
      expect(orch.gateway.activeTokenCount()).toBe(0);
    } finally {
      await orch.close();
    }
  }, 45000);

  it('encrypts MCP secrets in SQLite and backups, masks them in API/stream and redacts test errors', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir, { secretCipher: testCipher });
    try {
      const p = await orch.projectCreate({ path: workDir });
      const secretVal = 'tok_live_supersecret_99887766';
      const mcp = orch.mcpUpsert({
        name: 'SecServer', scope: 'project', projectId: p.id,
        transport: { type: 'stdio', command: process.execPath, args: [fixtureMcp], env: { API_TOKEN: secretVal, SAFE_MODE: 'yes' } },
      });
      expect(mcp.transport.type === 'stdio' && mcp.transport.env.API_TOKEN).toBe(MCP_SECRET_MASK);
      expect(mcp.transport.type === 'stdio' && mcp.transport.env.SAFE_MODE).toBe('yes');

      const rawTransportJson = String(orch.store.db.get('SELECT transport_json FROM mcp_servers WHERE id = ?', mcp.id)!.transport_json);
      expect(rawTransportJson).not.toContain(secretVal);
      expect(JSON.stringify(orch.store.db.all('SELECT * FROM secret_blobs'))).not.toContain(secretVal);
      expect(orch.mcpList({ projectId: p.id })[0].transport).toEqual(mcp.transport);

      // Enable (requires test first) then save masked value -> enabled/trusted preserved and no plaintext stored.
      await orch.mcpTest({ mcpId: mcp.id });
      const enabled = orch.mcpSetEnabled({ mcpId: mcp.id, enabled: true, trustConfirmed: true });
      expect(enabled.enabled).toBe(true);
      const resaved = orch.mcpUpsert({
        id: mcp.id, name: 'SecServer Renamed', scope: 'project', projectId: p.id,
        transport: { type: 'stdio', command: process.execPath, args: [fixtureMcp], env: { API_TOKEN: MCP_SECRET_MASK, SAFE_MODE: 'yes' } },
      });
      expect(resaved.enabled).toBe(true);
      expect(resaved.trusted).toBe(true);
      expect(rawTransportJson).not.toContain(secretVal);

      // Backup SQLite bytes must never contain the plaintext secret.
      const bk = await orch.appCreateBackup({});
      const bkBytes = fs.readFileSync(bk.path);
      expect(bkBytes.includes(Buffer.from(secretVal, 'utf8'))).toBe(false);

      // When cipher is not configured, secret writes are refused (never plaintext).
      const orchNoCipher = await makeOrch(tmp());
      try {
        expect(() => orchNoCipher.mcpUpsert({
          name: 'NoCipher', scope: 'global', projectId: null,
          transport: { type: 'stdio', command: 'node', args: [], env: { API_KEY: 'must-not-store-plaintext' } },
        })).toThrow(/unavailable|plaintext/i);
      } finally {
        await orchNoCipher.close();
      }
    } finally {
      await orch.close();
    }
  }, 45000);
});

describe('Issue 3: Worktree-scoped commit/PR target consistency and no silent fallback', () => {
  it('commits in selected worktree only and never touches worktree B or main checkout; invalid worktree fails without fallback', async () => {
    const dataDir = tmp();
    const repoDir = path.join(tmp(), 'repo');
    fs.mkdirSync(repoDir);
    await runGit(repoDir, ['init', '-b', 'main']);
    await runGit(repoDir, ['config', 'user.email', 'test@example.com']);
    await runGit(repoDir, ['config', 'user.name', 'Tester']);
    fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'base\n');
    await runGit(repoDir, ['add', 'tracked.txt']);
    await runGit(repoDir, ['commit', '-m', 'init']);

    const bareRemote = path.join(tmp(), 'origin.git');
    await runGit(path.dirname(bareRemote), ['init', '--bare', bareRemote]);
    await runGit(repoDir, ['remote', 'add', 'origin', bareRemote]);

    const orch = await makeOrch(dataDir);
    try {
      const project = await orch.projectCreate({ path: repoDir });
      const repo = project.repos[0];
      const mainHead = (await runGit(repoDir, ['rev-parse', 'HEAD'])).stdout.trim();

      const wtA = await orch.worktreeCreate({ repoId: repo.id, branch: 'kb/wt-a' });
      const wtB = await orch.worktreeCreate({ repoId: repo.id, branch: 'kb/wt-b' });
      const otherRepoPath = path.join(tmp(), 'repo2');
      fs.mkdirSync(otherRepoPath);
      await runGit(otherRepoPath, ['init', '-b', 'main']);
      await runGit(otherRepoPath, ['config', 'user.email', 'test@example.com']);
      await runGit(otherRepoPath, ['config', 'user.name', 'Tester']);
      fs.writeFileSync(path.join(otherRepoPath, 'r.txt'), 'r');
      await runGit(otherRepoPath, ['add', 'r.txt']);
      await runGit(otherRepoPath, ['commit', '-m', 'init']);
      const p2 = await orch.projectCreate({ path: otherRepoPath });

      fs.writeFileSync(path.join(wtA.path, 'tracked.txt'), 'worktree-A-change\n');
      fs.writeFileSync(path.join(wtB.path, 'tracked.txt'), 'worktree-B-change\n');
      fs.writeFileSync(path.join(repoDir, 'tracked.txt'), 'main-checkout-change\n');

      const diffA = await orch.repoDiff({ repoId: repo.id, worktreeId: wtA.id });
      expect(diffA.cwd).toBe(fs.realpathSync(wtA.path));
      expect(diffA.diff).toContain('worktree-A-change');

      const commit = await orch.repoCommit({ repoId: repo.id, worktreeId: wtA.id, message: 'commit only in A', includeAllTracked: true, confirmed: true });
      expect(commit.cwd).toBe(fs.realpathSync(wtA.path));
      expect(commit.branch).toBe('kb/wt-a');
      expect((await runGit(wtA.path, ['log', '-1', '--format=%s'])).stdout.trim()).toBe('commit only in A');
      expect(fs.readFileSync(path.join(wtB.path, 'tracked.txt'), 'utf8')).toBe('worktree-B-change\n');
      expect(fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8')).toBe('main-checkout-change\n');
      expect((await runGit(repoDir, ['rev-parse', 'HEAD'])).stdout.trim()).toBe(mainHead);

      // Contradictory cwd + worktreeId and cross-repo worktreeId rejected.
      await expect(orch.repoCommit({ repoId: repo.id, cwd: repoDir, worktreeId: wtA.id, message: 'x', includeAllTracked: true, confirmed: true })).rejects.toThrow(/different directories/i);
      const wtOther = await orch.worktreeCreate({ repoId: p2.repos[0].id, branch: 'kb/other-wt' });
      await expect(orch.repoCommit({ repoId: repo.id, worktreeId: wtOther.id, message: 'x', includeAllTracked: true, confirmed: true })).rejects.toThrow(/does not belong/i);

      // Missing worktree directory never falls back to main checkout.
      await runGit(repoDir, ['worktree', 'remove', '--force', wtA.path]);
      await expect(orch.repoCommit({ repoId: repo.id, worktreeId: wtA.id, message: 'x', includeAllTracked: true, confirmed: true })).rejects.toThrow(/no longer exists/i);
      expect((await runGit(repoDir, ['rev-parse', 'HEAD'])).stdout.trim()).toBe(mainHead);

      // Draft PR on default branch main is refused before any push/network attempt.
      await expect(orch.repoCreateDraftPr({ repoId: repo.id, title: 't', body: '', confirmed: true })).rejects.toThrow(/default|UNSAFE|Refusing/i);
    } finally {
      await orch.close();
    }
  }, 45000);
});

describe('Issue 7: Attachment text + blocks together, task attachments and scope validation', () => {
  it('sends prompt text alongside attachment blocks, supports task attachments, permits scoped reads and rejects invalid attachments', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: workDir });
      const otherP = await orch.projectCreate({ path: tmp() });
      const a = orch.agentCreate({ projectId: p.id, name: 'AttAgent', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });

      const srcFile = path.join(tmp(), 'notes.txt');
      fs.writeFileSync(srcFile, 'ATTACHMENT_CONTENT_BODY');
      const [art] = orch.importAttachments({ projectId: p.id, conversationId: conv.id, paths: [srcFile] });

      await orch.conversationSend({ conversationId: conv.id, text: 'MY_UNIQUE_PROMPT_ABC', mentions: [], clientRequestId: 'att-1', attachmentIds: [art.id], asTask: false });
      await waitFor(() => orch.store.listMessages(conv.id).some((m) => m.senderType === 'agent' && m.content.includes('MY_UNIQUE_PROMPT_ABC')), 15000, 'agent reply mentioning prompt text');

      const lastPrompt = JSON.parse(fs.readFileSync(path.join(workDir, '.fake-last-prompt.json'), 'utf8')) as { blockTypes: string[]; textBlocks: string[] };
      expect(lastPrompt.blockTypes).toContain('text');
      expect(lastPrompt.blockTypes).toContain('resource_link');
      expect(lastPrompt.textBlocks.some((t) => t.includes('MY_UNIQUE_PROMPT_ABC') && t.includes(art.canonicalPath))).toBe(true);

      // Attachment directory is in session fs read roots; other project's attachments are denied.
      const sessionRow = orch.store.getEngineSession(conv.id, a.id)!;
      const te = orch.turnEngine as unknown as { handleClientFsRead(sk: string, p: string): string };
      expect(te.handleClientFsRead(String(sessionRow.id), art.canonicalPath)).toBe('ATTACHMENT_CONTENT_BODY');
      const [otherArt] = orch.importAttachments({ projectId: otherP.id, paths: [srcFile] });
      let code = 0;
      try { te.handleClientFsRead(String(sessionRow.id), otherArt.canonicalPath); } catch (e) { code = (e as { code: number }).code; }
      expect(code).toBe(-32603);

      // asTask passes attachment context and links artifacts to task.
      const { taskIds } = await orch.conversationSend({ conversationId: conv.id, text: 'TASK_WITH_ATTACHMENT', mentions: [], clientRequestId: 'att-2', attachmentIds: [art.id], asTask: true });
      expect(taskIds).toHaveLength(1);
      await waitFor(() => orch.store.getTask(taskIds[0])?.status === 'NEEDS_REVIEW', 15000, 'attachment task NEEDS_REVIEW');
      expect(orch.store.listArtifacts({ taskId: taskIds[0] }).map((x) => x.id)).toContain(art.id);

      // Invalid and cross-project attachment IDs fail explicitly and do not persist a user message.
      const msgCount = orch.store.listMessages(conv.id).length;
      await expect(orch.conversationSend({ conversationId: conv.id, text: 'bad attachment', mentions: [], clientRequestId: 'att-3', attachmentIds: ['missing-artifact-id'], asTask: false })).rejects.toThrow(/does not exist/i);
      await expect(orch.conversationSend({ conversationId: conv.id, text: 'cross attachment', mentions: [], clientRequestId: 'att-4', attachmentIds: [otherArt.id], asTask: false })).rejects.toThrow(/another project/i);
      fs.rmSync(art.canonicalPath, { force: true });
      await expect(orch.conversationSend({ conversationId: conv.id, text: 'deleted attachment', mentions: [], clientRequestId: 'att-5', attachmentIds: [art.id], asTask: false })).rejects.toThrow(/missing on disk/i);
      expect(orch.store.listMessages(conv.id).length).toBe(msgCount);
    } finally {
      await orch.close();
    }
  }, 60000);
});

describe('Issue 9: Routine maxRunMinutes enforcement and single-row manual run claim', () => {
  it('enforces maxRunMinutes by cancelling the running turn and records one claimed run row', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: workDir });
      const a = orch.agentCreate({ projectId: p.id, name: 'RoutineBot', role: 'general', instructions: '' });
      const r = orch.routineCreate({
        projectId: p.id, agentId: a.id, name: 'SlowRoutine', prompt: 'SLOW_TURN routine timeout test',
        cron: '0 9 * * *', timezone: 'UTC', missedPolicy: 'skip', cooldownMinutes: 0, maxRunMinutes: 1, enabled: false,
      });

      const res = await orch.routineRunNow({ routineId: r.id });
      const rows = orch.store.listRoutineRuns({ routineId: r.id });
      expect(rows).toHaveLength(1);
      expect(rows[0].taskId).toBe(res.taskId);

      await waitFor(() => orch.store.getTask(res.taskId)?.status === 'RUNNING', 10000, 'routine task running');
      expect(await orch.checkRoutineDeadline(res.taskId, Date.now() + 30_000)).toBe(false); // not yet past 1 min
      expect(await orch.checkRoutineDeadline(res.taskId, Date.now() + 65_000)).toBe(true);
      const t = orch.store.getTask(res.taskId)!;
      expect(t.status).toBe('INTERRUPTED');
      expect(t.error).toContain('maxRunMinutes');
      const updatedRun = orch.store.listRoutineRuns({ routineId: r.id })[0];
      expect(updatedRun.status).toBe('cancelled');
      expect(updatedRun.reason).toContain('maxRunMinutes');
      await waitFor(() => orch.turnEngine.activeJobSummaries().length === 0, 5000, 'cancelled turn cleaned up');
    } finally {
      await orch.close();
    }
  }, 45000);
});
