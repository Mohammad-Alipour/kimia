import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Orchestrator } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const fakeCli = path.resolve(process.cwd(), 'test/helpers/fake-kimi-cli.mjs');
const tmpDirs: string[] = [];

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-orch-test-'));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function waitFor(pred: () => boolean, ms = 15000, label = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function makeOrch(dir: string): Promise<Orchestrator> {
  const gatewayScript = await ensureTestGatewayBuilt();
  const orch = new Orchestrator({
    appDataDir: dir,
    appVersion: '0.1.0-test',
    gatewayScriptPath: gatewayScript,
    ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'),
    cuHelperPath: path.resolve(process.cwd(), 'resources/native/kb-cu-helper'),
  });
  await orch.init({ autoProbeEngine: false, startRoutines: false });
  await orch.engineProbe({ overridePath: fakeCli, force: true });
  return orch;
}

describe('Orchestrator vertical integration with ACP fixture engine', () => {
  it('persists agents/messages across restart, streams text, handles permission reject & allow and cancel without duplicate history', async () => {
    const dataDir = tmp();
    const workDir = tmp();

    let orch = await makeOrch(dataDir);
    expect(orch.engineGetStatus().authState).toBe('authenticated');
    expect(orch.engineGetStatus().availableModels.length).toBe(2);

    const project = await orch.projectCreate({ name: 'FixtureProj', path: workDir });
    const agent = orch.agentCreate({ projectId: project.id, name: 'Builder', role: 'backend', instructions: 'Build things' });
    const conv = orch.conversationCreate({ projectId: project.id, kind: 'direct', agentIds: [agent.id] });

    await orch.conversationSend({ conversationId: conv.id, text: 'Hello fixture agent', mentions: [], clientRequestId: 'c-1', attachmentIds: [], asTask: false });
    // Duplicate clientRequestId must not trigger second run or duplicate message
    await orch.conversationSend({ conversationId: conv.id, text: 'Hello fixture agent', mentions: [], clientRequestId: 'c-1', attachmentIds: [], asTask: false });
    await waitFor(() => orch.messagesGet({ conversationId: conv.id }).some((m: any) => m.content.includes('Fixture reply: Hello fixture agent')), 15000, 'agent reply');

    // Permission reject -> no file
    await orch.conversationSend({ conversationId: conv.id, text: 'PERMISSION_WRITE', mentions: [], clientRequestId: 'c-2', attachmentIds: [], asTask: false });
    await waitFor(() => orch.approvalsList({ status: 'pending' }).length === 1, 10000, 'permission request');
    const pend1 = orch.approvalsList({ status: 'pending' })[0];
    orch.approvalDecide({ approvalId: pend1.id, optionId: 'reject-once-fix', digest: pend1.digest });
    // Double decision fails safely
    expect(() => orch.approvalDecide({ approvalId: pend1.id, optionId: 'allow-once-fix', digest: pend1.digest })).toThrow();
    await waitFor(() => orch.messagesGet({ conversationId: conv.id }).some((m: any) => m.content.includes('Write rejected')), 10000, 'reject message');
    expect(fs.existsSync(path.join(workDir, 'permission-target.txt'))).toBe(false);

    // Permission allow once -> exact file written
    await orch.conversationSend({ conversationId: conv.id, text: 'PERMISSION_WRITE again', mentions: [], clientRequestId: 'c-3', attachmentIds: [], asTask: false });
    await waitFor(() => orch.approvalsList({ status: 'pending' }).length === 1, 10000, 'second permission');
    const pend2 = orch.approvalsList({ status: 'pending' })[0];
    orch.approvalDecide({ approvalId: pend2.id, optionId: 'allow-once-fix', digest: pend2.digest });
    await waitFor(() => fs.existsSync(path.join(workDir, 'permission-target.txt')), 10000, 'approved file written');
    expect(fs.readFileSync(path.join(workDir, 'permission-target.txt'), 'utf8')).toBe('HELLO_APPROVED');
    await waitFor(() => !orch.turnEngine.hasActiveWork(), 10000, 'turn settled after allow');

    // Slow turn cancel
    await orch.conversationSend({ conversationId: conv.id, text: 'SLOW_TURN', mentions: [], clientRequestId: 'c-4', attachmentIds: [], asTask: false });
    await waitFor(() => orch.turnEngine.hasActiveWork(), 8000, 'slow turn active');
    await orch.conversationCancel({ conversationId: conv.id });
    await waitFor(() => !orch.turnEngine.hasActiveWork(), 10000, 'cancelled turn finished');

    const msgCountBeforeRestart = orch.messagesGet({ conversationId: conv.id, limit: 500 }).length;
    await orch.close();

    // Restart on same appDataDir -> SQLite persistence intact and startup reconciles cleanly
    orch = await makeOrch(dataDir);
    const projects2 = orch.projectsList();
    expect(projects2).toHaveLength(1);
    const convs2 = orch.conversationsList({ projectId: projects2[0].id });
    const conv2 = convs2.find((c) => c.id === conv.id)!;
    expect(conv2).toBeTruthy();
    const msgsAfter = orch.messagesGet({ conversationId: conv.id, limit: 500 });
    expect(msgsAfter.length).toBe(msgCountBeforeRestart);
    // External session resume mapping preserved
    expect(orch.sessionConfigSnapshot(conv.id).externalSessionId).toBeTruthy();
    await orch.close();
  }, 90000);

  it('group mention fan-out: only addressed agent responds; unmentioned stays silent', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const project = await orch.projectCreate({ path: workDir });
      const a1 = orch.agentCreate({ projectId: project.id, name: 'Alpha', role: 'backend', instructions: '' });
      const a2 = orch.agentCreate({ projectId: project.id, name: 'Beta', role: 'qa', instructions: '' });
      const group = orch.conversationCreate({ projectId: project.id, kind: 'group', title: 'Team', agentIds: [a1.id, a2.id] });

      // No mention -> silent agents + notice
      await orch.conversationSend({ conversationId: group.id, text: 'Team context note', mentions: [], clientRequestId: 'g-1', attachmentIds: [], asTask: false });
      await new Promise((r) => setTimeout(r, 400));
      expect(orch.messagesGet({ conversationId: group.id }).filter((m: any) => m.senderType === 'agent')).toHaveLength(0);

      // Mention Beta only -> Beta responds, Alpha stays silent
      await orch.conversationSend({ conversationId: group.id, text: '@Beta please review', mentions: [], clientRequestId: 'g-2', attachmentIds: [], asTask: false });
      await waitFor(() => orch.messagesGet({ conversationId: group.id }).filter((m: any) => m.senderType === 'agent').length >= 1, 15000);
      await new Promise((r) => setTimeout(r, 400));
      const agentMsgs = orch.messagesGet({ conversationId: group.id }).filter((m: any) => m.senderType === 'agent');
      expect(agentMsgs).toHaveLength(1);
      expect(agentMsgs[0].senderId).toBe(a2.id);
    } finally {
      await orch.close();
    }
  }, 60000);

  it('runs durable tasks to NEEDS_REVIEW and accepts to COMPLETED; rate limit becomes RATE_LIMITED with no auto-retry', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const project = await orch.projectCreate({ path: workDir });
      const agent = orch.agentCreate({ projectId: project.id, name: 'Worker', role: 'backend', instructions: '' });
      const t = await orch.taskCreate({ projectId: project.id, agentId: agent.id, brief: 'Do a deterministic task', priority: 50, dependsOnIds: [], useWorktree: false });
      await waitFor(() => orch.store.getTask(t.id)?.status === 'NEEDS_REVIEW', 15000, 'task NEEDS_REVIEW');
      expect(orch.store.getTask(t.id)!.resultSummary).toContain('Fixture reply');

      // Reject DAG cycle
      const t2 = await orch.taskCreate({ projectId: project.id, agentId: agent.id, brief: 'Blocked by first until completed', priority: 40, dependsOnIds: [t.id], useWorktree: false });
      expect(orch.store.getTask(t2.id)!.status).toBe('WAITING_FOR_DEPENDENCY');
      expect(() => orch.taskSetDependencies({ taskId: t.id, dependsOnIds: [t2.id] })).toThrow(/cycle/);

      orch.taskAcceptReview({ taskId: t.id });
      expect(orch.store.getTask(t.id)!.status).toBe('COMPLETED');
      await waitFor(() => orch.store.getTask(t2.id)?.status === 'NEEDS_REVIEW', 15000, 'dependent task runs after completion');
      orch.taskAcceptReview({ taskId: t2.id });

      // Rate limit task
      const tr = await orch.taskCreate({ projectId: project.id, agentId: agent.id, brief: 'RATE_LIMIT_ME', priority: 50, dependsOnIds: [], useWorktree: false });
      await waitFor(() => orch.store.getTask(tr.id)?.status === 'RATE_LIMITED', 15000, 'rate limited state');
      await new Promise((r) => setTimeout(r, 500));
      expect(orch.store.getTask(tr.id)!.attempt).toBe(1);
      expect(orch.store.getTask(tr.id)!.status).toBe('RATE_LIMITED');
      expect(() => orch.taskRetry({ taskId: tr.id, confirmed: false as never })).toThrow();
    } finally {
      await orch.close();
    }
  }, 60000);

  it('scoped MCP gateway enforces identity, scope, self-delegation, cross-project denial, fan-out and memory candidate rules', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const project = await orch.projectCreate({ path: workDir });
      const otherProj = await orch.projectCreate({ path: tmp() });
      const lead = orch.agentCreate({ projectId: project.id, name: 'Lead', role: 'tech-lead', instructions: '', scope: { allowDelegation: true, maxFanOut: 2 } });
      const worker = orch.agentCreate({ projectId: project.id, name: 'Specialist', role: 'backend', instructions: '' });
      const otherAgent = orch.agentCreate({ projectId: otherProj.id, name: 'Foreign', role: 'general', instructions: '' });

      const identityBase = {
        engineSessionKey: 'es-test',
        projectId: project.id,
        agentId: lead.id,
        conversationId: 'conv-test',
        taskId: null,
        rootTaskId: null,
        depth: 0,
        maxFanOut: 2,
        enabledTools: ['list_agents', 'delegate_task', 'propose_memory'],
        token: 'test',
      };

      // No-delegation scope denied
      const noDel = await orch.executeGatewayTool({ ...identityBase, scope: { allowDelegation: false, allowBrowser: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 } }, 'delegate_task', { agentId: worker.id, brief: 'x' });
      expect(noDel.isError).toBe(true);

      const fullScope = { allowDelegation: true, allowBrowser: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 2 };
      // Self delegation rejected
      const selfDel = await orch.executeGatewayTool({ ...identityBase, scope: fullScope }, 'delegate_task', { agentId: lead.id, brief: 'self' });
      expect(selfDel.isError).toBe(true);

      // Cross-project target rejected
      const crossDel = await orch.executeGatewayTool({ ...identityBase, scope: fullScope }, 'delegate_task', { agentId: otherAgent.id, brief: 'cross' });
      expect(crossDel.isError).toBe(true);

      // Real delegation to worker succeeds
      const okDel = await orch.executeGatewayTool({ ...identityBase, scope: fullScope }, 'delegate_task', { agentId: worker.id, brief: 'Delegated fixture job', waitSeconds: 20 });
      expect(okDel.isError).toBeFalsy();
      const parsed = JSON.parse(okDel.text);
      expect(parsed.status).toBe('NEEDS_REVIEW');
      expect(parsed.agentId).toBe(worker.id);

      // Fan-out budget (max 2): one more ok, third rejected
      const fan = (key: string) =>
        orch.executeGatewayTool({ ...identityBase, conversationId: `conv-${key}`, scope: fullScope }, 'delegate_task', { agentId: worker.id, brief: 'f' + key, waitSeconds: 10 });
      // Use distinct budget keys to not collide with previous call; test same conversation budget directly:
      const budgetId = { ...identityBase, conversationId: 'conv-budget-test', scope: fullScope };
      void fan;
      await orch.executeGatewayTool({ ...budgetId }, 'delegate_task', { agentId: worker.id, brief: 'b1', waitSeconds: 0 });
      await orch.executeGatewayTool({ ...budgetId }, 'delegate_task', { agentId: worker.id, brief: 'b2', waitSeconds: 0 });
      const third = await orch.executeGatewayTool({ ...budgetId }, 'delegate_task', { agentId: worker.id, brief: 'b3', waitSeconds: 0 });
      expect(third.isError).toBe(true);
      expect(third.text).toMatch(/Fan-out budget/);

      // Memory proposal creates candidate only (not active until user confirms)
      const memRes = await orch.executeGatewayTool({ ...identityBase, scope: fullScope }, 'propose_memory', { body: 'Project uses Zod for validation', ownerType: 'project', title: 'Zod rule' });
      const memParsed = JSON.parse(memRes.text);
      expect(memParsed.state).toBe('candidate');
      expect(orch.store.retrieveContextMemories(project.id, lead.id, 'Zod validation', 6000).some((m) => m.body.includes('Zod'))).toBe(false);
      orch.memorySetState({ memoryId: memParsed.memoryId, state: 'confirmed' });
      expect(orch.store.retrieveContextMemories(project.id, lead.id, 'Zod validation', 6000).some((m) => m.body.includes('Zod'))).toBe(true);
    } finally {
      await orch.close();
    }
  }, 90000);

  it('gateway stdio process authenticates over Unix socket with per-session token and blocks disabled tools', async () => {
    const gatewayScript = await ensureTestGatewayBuilt();
    const runDir = tmp();
    const { GatewayBridgeServer } = await import('@kimi-bot/core');
    const server = new GatewayBridgeServer(runDir, 'gw-test.sock');
    await server.start();
    server.onToolCall(async (_identity, tool, args) => ({ text: `called:${tool}:${JSON.stringify(args)}` }));

    const reg = server.registerSession({
      engineSessionKey: 'k1',
      projectId: 'p1',
      agentId: 'a1',
      conversationId: 'c1',
      taskId: null,
      rootTaskId: null,
      depth: 0,
      maxFanOut: 2,
      scope: { allowDelegation: false, allowBrowser: false, allowMemoryWrite: true, maxDelegationDepth: 1, maxFanOut: 2 },
      enabledTools: ['propose_memory'],
    });

    const child = spawn(process.execPath, [gatewayScript], {
      env: { ...process.env, KB_GATEWAY_SOCKET: server.socketPath, KB_SESSION_TOKEN: reg.token, KB_GATEWAY_TOOLS: 'propose_memory' },
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;

    const call = (obj: Record<string, unknown>, id: number) =>
      new Promise<any>((resolve) => {
        const handler = (chunk: Buffer | string) => {
          for (const line of String(chunk).split('\n')) {
            if (!line.trim()) continue;
            try {
              const m = JSON.parse(line);
              if (m.id === id) {
                child.stdout.off('data', handler);
                resolve(m);
              }
            } catch {
              // partial chunk
            }
          }
        };
        child.stdout.on('data', handler);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, ...obj }) + '\n');
      });

    try {
      const init = await call({ method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test-client', version: '1' } } }, 1);
      expect(init.result.serverInfo.name).toBe('kimi-bot-teammate-gateway');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

      const list = await call({ method: 'tools/list', params: {} }, 2);
      expect(list.result.tools.map((t: any) => t.name)).toEqual(['propose_memory']);

      const callRes = await call({ method: 'tools/call', params: { name: 'propose_memory', arguments: { body: 'remember this' } } }, 3);
      expect(callRes.result.content[0].text).toContain('propose_memory');
      expect(callRes.result.content[0].text).toContain('remember this');

      // Also verify token revocation blocks subsequent calls immediately
      reg.revoke();
      const afterRevoke = await call({ method: 'tools/call', params: { name: 'propose_memory', arguments: { body: 'after revoke' } } }, 4);
      expect(afterRevoke.result.isError).toBe(true);
    } finally {
      child.kill('SIGKILL');
      await server.close();
    }
    void net;
  }, 30000);

  it('client fs read/write boundary blocks outside-scope reads with non-ENOENT code and gates git-repo writes', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: workDir });
      const a = orch.agentCreate({ projectId: p.id, name: 'FsAgent', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });
      orch.store.upsertEngineSession({ id: 'es-fs', projectId: p.id, agentId: a.id, conversationId: conv.id, cwd: workDir });
      const te = orch.turnEngine as unknown as {
        handleClientFsRead(sk: string, path: string): string;
        handleClientFsWrite(sk: string, path: string, content: string): Promise<void>;
      };

      fs.writeFileSync(path.join(workDir, 'inside.txt'), 'inside-content');
      expect(te.handleClientFsRead('es-fs', path.join(workDir, 'inside.txt'))).toBe('inside-content');

      // Outside-scope read: must throw -32603 (never -32002 which Kimi treats as host fallback not-found)
      const outsideFile = path.join(os.tmpdir(), `kb-outside-${Date.now()}.txt`);
      fs.writeFileSync(outsideFile, 'secret-outside');
      let code = 0;
      try { te.handleClientFsRead('es-fs', outsideFile); } catch (e) { code = (e as { code: number }).code; }
      expect(code).toBe(-32603);
      fs.rmSync(outsideFile, { force: true });

      // Genuine missing inside workspace -> -32002
      try { te.handleClientFsRead('es-fs', path.join(workDir, 'missing-nope.txt')); } catch (e) { code = (e as { code: number }).code; }
      expect(code).toBe(-32002);

      // Outside-scope write prompts app approval card and times out denied (test quick resolution by rejecting via approvals list)
      const writePromise = te.handleClientFsWrite('es-fs', path.join(workDir, 'client-gated.txt'), 'CLIENT_WRITE');
      await new Promise((r) => setTimeout(r, 200));
      const cards = orch.approvalsList({ status: 'pending' }).filter((x) => x.kind === 'app_action');
      expect(cards.length).toBe(1);
      orch.approvalDecide({ approvalId: cards[0].id, optionId: 'reject_once', digest: cards[0].digest });
      await expect(writePromise).rejects.toThrow(/denied/i);
      expect(fs.existsSync(path.join(workDir, 'client-gated.txt'))).toBe(false);

      // Stop/cancel while a client write approval card is open must cancel the write immediately
      const wp2 = te.handleClientFsWrite('es-fs', path.join(workDir, 'after-cancel.txt'), 'LATE');
      await new Promise((r) => setTimeout(r, 150));
      expect(orch.approvalsList({ status: 'pending' }).some((x) => x.kind === 'app_action')).toBe(true);
      const wp2Check = expect(wp2).rejects.toThrow(/denied/i);
      await orch.conversationCancel({ conversationId: conv.id });
      await wp2Check;
      expect(fs.existsSync(path.join(workDir, 'after-cancel.txt'))).toBe(false);
      expect(orch.approvalsList({ status: 'pending' }).filter((x) => x.kind === 'app_action')).toHaveLength(0);
    } finally {
      await orch.close();
    }
  }, 30000);
});

describe('Emergency Stop persistence, scheduler gating and restart safety', () => {
  async function openOrch(dir: string, initOpts?: { startRoutines?: boolean }): Promise<Orchestrator> {
    const gatewayScript = await ensureTestGatewayBuilt();
    const orch = new Orchestrator({
      appDataDir: dir,
      appVersion: '0.6.1-test',
      gatewayScriptPath: gatewayScript,
      ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'),
      cuHelperPath: path.resolve(process.cwd(), 'resources/native/kb-cu-helper'),
    });
    await orch.init({ autoProbeEngine: false, ...initOpts });
    await orch.engineProbe({ overridePath: fakeCli, force: true });
    return orch;
  }

  it('fresh install and legacy profile without key start unstopped and run scheduled work normally', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await openOrch(dataDir, { startRoutines: false });
    try {
      expect(orch.store.getKv('security.emergencyStopped', null)).toBeNull();
      expect(orch.securityGetState().emergencyStopped).toBe(false);
      await orch.init({ autoProbeEngine: false });
      expect((orch.routines as unknown as { timer: unknown }).timer).not.toBeNull();
      const p = await orch.projectCreate({ path: workDir });
      const a = orch.agentCreate({ projectId: p.id, name: 'NormalBot', role: 'general', instructions: '' });
      const r = orch.routineCreate({
        projectId: p.id, agentId: a.id, name: 'DueNow', prompt: 'normal scheduled prompt', cron: '0 * * * *', timezone: 'UTC',
        missedPolicy: 'catch_up_once', cooldownMinutes: 0, maxRunMinutes: 30, enabled: true,
      });
      const nowMs = Date.now();
      orch.store.updateRoutine(r.id, { nextAt: new Date(nowMs - 10_000).toISOString() });
      orch.store.setKv('routines.lastTickAtMs', nowMs - 60_000);
      await orch.routines.tickAt(nowMs);
      expect(orch.store.listTasks({ projectId: p.id })).toHaveLength(1);
    } finally {
      await orch.close();
    }
  }, 30000);

  it('keeps Emergency Stop active across restart with normal startup, blocks manual/scheduled entry points and resumes explicitly with missed policy', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch1 = await openOrch(dataDir, { startRoutines: false });
    let orch2: Orchestrator | null = null;
    let p: { id: string };
    let a: { id: string };
    let catchUpId: string;
    let skipId: string;

    try {
      const project = await orch1.projectCreate({ path: workDir });
      const agent = orch1.agentCreate({ projectId: project.id, name: 'StopBot', role: 'general', instructions: '' });
      p = project;
      a = agent;
      const mk = (name: string, policy: 'skip' | 'catch_up_once') => orch1.routineCreate({
        projectId: p.id, agentId: a.id, name, prompt: `Reply with OK for ${name}`, cron: '0 * * * *', timezone: 'UTC',
        missedPolicy: policy, cooldownMinutes: 0, maxRunMinutes: 30, enabled: true,
      });
      const rCatch = mk('CatchUp', 'catch_up_once');
      const rSkip = mk('SkipLate', 'skip');
      catchUpId = rCatch.id;
      skipId = rSkip.id;
      const pastDue = new Date(Date.now() - 5 * 60_000).toISOString();
      orch1.store.updateRoutine(catchUpId, { nextAt: pastDue });
      orch1.store.updateRoutine(skipId, { nextAt: pastDue });
      orch1.store.setKv('routines.lastTickAtMs', Date.now() - 60_000);

      const stopped = await orch1.securityEmergencyStop({ reason: 'restart persistence test' });
      expect(stopped.emergencyStopped).toBe(true);
    } finally {
      await orch1.close();
    }

    orch2 = new Orchestrator({
      appDataDir: dataDir,
      appVersion: '0.6.1-test',
      gatewayScriptPath: await ensureTestGatewayBuilt(),
      ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'),
      cuHelperPath: path.resolve(process.cwd(), 'resources/native/kb-cu-helper'),
    });
    const enqueueSpy = vi.spyOn(orch2.turnEngine, 'enqueueJob');
    try {
      // Normal startup (default startRoutines = true) on a persisted stopped profile.
      await orch2.init({ autoProbeEngine: false });
      await new Promise((r) => setTimeout(r, 300));

      expect(orch2.securityGetState().emergencyStopped).toBe(true);
      expect(orch2.appGetState().emergencyStopped).toBe(true);
      expect((orch2.routines as unknown as { timer: unknown }).timer).toBeNull();
      expect(enqueueSpy).not.toHaveBeenCalled();
      expect(orch2.store.listTasks({ projectId: p.id })).toHaveLength(0);
      expect(orch2.store.listRoutineRuns({})).toHaveLength(0);
      const expectedPastDue = new Date(Date.now() - 5 * 60_000);
      expect(Math.abs(Date.parse(orch2.store.getRoutine(catchUpId)!.nextAt!) - expectedPastDue.getTime())).toBeLessThan(5000);

      await expect(orch2.routineRunNow({ routineId: catchUpId })).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' });
      await expect(orch2.taskCreate({
        projectId: p.id, agentId: a.id, brief: 'manual task while stopped', priority: 10, dependsOnIds: [], useWorktree: false,
      })).rejects.toMatchObject({ code: 'EMERGENCY_STOP_ACTIVE' });

      const interrupted = orch2.store.createTask({ projectId: p.id, agentId: a.id, brief: 'interrupted work', status: 'INTERRUPTED' });
      expect(() => orch2.taskRetry({ taskId: interrupted.id, confirmed: true })).toThrowError(expect.objectContaining({ code: 'EMERGENCY_STOP_ACTIVE' }));
      expect(orch2.store.getTask(interrupted.id)!.status).toBe('INTERRUPTED');
      expect(orch2.store.listTasks({ projectId: p.id })).toHaveLength(1);
      expect(enqueueSpy).not.toHaveBeenCalled();
      expect(orch2.store.listRoutineRuns({})).toHaveLength(0);

      const [sA, sB] = await Promise.all([
        orch2.securityEmergencyStop({ reason: 'repeat stop A' }),
        orch2.securityEmergencyStop({ reason: 'repeat stop B' }),
      ]);
      expect(sA.emergencyStopped).toBe(true);
      expect(sB.emergencyStopped).toBe(true);
      expect(sA.cleanupErrors).toEqual([]);

      const resumed = await orch2.securityResumeAfterStop();
      expect(resumed.emergencyStopped).toBe(false);
      await waitFor(() => enqueueSpy.mock.calls.length >= 1, 10000, 'catch-up routine dispatched after explicit resume');
      await waitFor(() => !orch2!.turnEngine.hasActiveWork(), 15000, 'catch-up turn settled');
      await new Promise((r) => setTimeout(r, 200));

      const tasksAfterResume = orch2.store.listTasks({ projectId: p.id });
      // Only the interrupted fixture row + at most one catch-up routine task; no burst replay, no skip-policy run, no manual stopped run.
      expect(tasksAfterResume).toHaveLength(2);
      expect(tasksAfterResume.filter((t) => t.brief.includes('CatchUp'))).toHaveLength(1);
      expect(tasksAfterResume.some((t) => t.brief.includes('SkipLate'))).toBe(false);
      expect(orch2.store.listRoutineRuns({ routineId: skipId }).some((r) => r.status === 'missed')).toBe(true);
    } finally {
      await orch2.close();
    }
  }, 45000);

  it('pauses a claimed tick at task creation, stops, releases with zero tasks/dispatch and truthful cancelled outcome; surfaces partial cleanup failure', async () => {
    const dataDir = tmp();
    const workDir = tmp();
    const orch = await openOrch(dataDir, { startRoutines: false });
    try {
      const p = await orch.projectCreate({ path: workDir });
      const a = orch.agentCreate({ projectId: p.id, name: 'RaceBot', role: 'general', instructions: '' });
      const mk = (name: string) => orch.routineCreate({
        projectId: p.id, agentId: a.id, name, prompt: `race prompt ${name}`, cron: '0 * * * *', timezone: 'UTC',
        missedPolicy: 'catch_up_once', cooldownMinutes: 0, maxRunMinutes: 30, enabled: true,
      });
      const r1 = mk('Race1');
      const r2 = mk('Race2');
      const nowMs = Date.now();
      orch.store.updateRoutine(r1.id, { nextAt: new Date(nowMs - 10_000).toISOString() });
      orch.store.updateRoutine(r2.id, { nextAt: new Date(nowMs - 10_000).toISOString() });
      orch.store.setKv('routines.lastTickAtMs', nowMs - 60_000);

      const enqueueSpy = vi.spyOn(orch.turnEngine, 'enqueueJob');
      const origTaskCreate = orch.taskCreate.bind(orch);
      let release!: () => void;
      const gate = new Promise<void>((res) => { release = res; });
      let signalEntered!: () => void;
      const entered = new Promise<void>((res) => { signalEntered = res; });
      const taskCreateSpy = vi.spyOn(orch, 'taskCreate').mockImplementation(async (input) => {
        signalEntered();
        await gate;
        return origTaskCreate(input);
      });

      const tickPromise = orch.routines.tickAt(nowMs);
      await entered;
      await orch.securityEmergencyStop({ reason: 'stop during in-flight claim' });
      expect((orch.routines as unknown as { timer: unknown }).timer).toBeNull();
      release();
      await tickPromise;

      expect(taskCreateSpy).toHaveBeenCalledTimes(1);
      expect(orch.store.listTasks({ projectId: p.id })).toHaveLength(0);
      expect(enqueueSpy).not.toHaveBeenCalled();
      const allRuns = orch.store.listRoutineRuns({});
      expect(allRuns).toHaveLength(1);
      expect(allRuns[0].status).toBe('cancelled');
      expect(allRuns[0].taskId).toBeNull();
      expect(allRuns[0].reason).toMatch(/emergency stop/i);
      const otherRoutineId = allRuns[0].routineId === r1.id ? r2.id : r1.id;
      expect(orch.store.listRoutineRuns({ routineId: otherRoutineId })).toHaveLength(0);
      expect(orch.store.getRoutine(allRuns[0].routineId)!.lastStatus).not.toBe('started');

      // Partial cleanup failure is surfaced while stop state and scheduler halt remain enforced.
      vi.spyOn(orch.cu, 'stopLease').mockImplementationOnce(() => { throw new Error('simulated lease stop failure'); });
      const partial = await orch.securityEmergencyStop({ reason: 'partial cleanup probe' });
      expect(partial.emergencyStopped).toBe(true);
      expect(partial.cleanupErrors.some((e) => e.includes('simulated lease stop failure'))).toBe(true);

      await orch.securityResumeAfterStop();
      taskCreateSpy.mockRestore();
      const manual = await orch.routineRunNow({ routineId: r1.id });
      expect(manual.taskId).toBeTruthy();
      await waitFor(() => !orch.turnEngine.hasActiveWork(), 15000, 'manual routine after resume settled');
    } finally {
      await orch.close();
    }
  }, 45000);
});

describe('Phase 06 — task creation, worktree reservation and routine claim consistency', () => {
  function initGitRepo(): string {
    const dir = tmp();
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'README.md'), 'base\n');
    execFileSync('git', ['add', 'README.md'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
    return dir;
  }

  function listGitWorktrees(repoDir: string): string[] {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repoDir, encoding: 'utf8' });
    return out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length).trim());
  }

  it('validates attachments and repo ownership before creating conversations, tasks or git worktrees', async () => {
    const dataDir = tmp();
    const repoDir = initGitRepo();
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: repoDir });
      const otherP = await orch.projectCreate({ path: initGitRepo() });
      const a = orch.agentCreate({ projectId: p.id, name: 'WTBot', role: 'general', instructions: '' });
      const otherA = orch.agentCreate({ projectId: otherP.id, name: 'OtherBot', role: 'general', instructions: '' });
      const otherConv = orch.conversationCreate({ projectId: otherP.id, kind: 'direct', agentIds: [otherA.id] });

      const beforeConvs = orch.conversationsList({ projectId: p.id }).length;
      const beforeTasks = orch.tasksList({ projectId: p.id }).length;
      const beforeWts = orch.worktreeList({ projectId: p.id }).length;
      const beforeGitWts = listGitWorktrees(repoDir).length;

      await expect(orch.taskCreate({ projectId: p.id, agentId: a.id, brief: 'invalid attachment task', priority: 10, dependsOnIds: [], useWorktree: true, attachmentIds: ['missing-artifact-999'] })).rejects.toMatchObject({ code: 'ATTACHMENT_INVALID' });
      await expect(orch.taskCreate({ projectId: p.id, agentId: a.id, brief: 'missing repo task', priority: 10, dependsOnIds: [], useWorktree: true, repoId: 'no-such-repo' })).rejects.toMatchObject({ code: 'SCOPE_VIOLATION' });

      // Cross-project attachment belonging to another project's attachment dir is rejected pre-side-effects.
      await expect(orch.taskCreate({ projectId: p.id, agentId: a.id, brief: 'cross conv', priority: 10, dependsOnIds: [], useWorktree: true, conversationId: otherConv.id })).rejects.toMatchObject({ code: 'SCOPE_VIOLATION' });

      expect(orch.conversationsList({ projectId: p.id })).toHaveLength(beforeConvs);
      expect(orch.tasksList({ projectId: p.id })).toHaveLength(beforeTasks);
      expect(orch.worktreeList({ projectId: p.id })).toHaveLength(beforeWts);
      expect(listGitWorktrees(repoDir)).toHaveLength(beforeGitWts);
    } finally {
      await orch.close();
    }
  }, 30000);

  it('scopes clientRequestId idempotency per project and coalesces concurrent same-key Git calls without duplicate worktree or job', async () => {
    const dataDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const p1 = await orch.projectCreate({ path: initGitRepo() });
      const p2 = await orch.projectCreate({ path: initGitRepo() });
      const a1 = orch.agentCreate({ projectId: p1.id, name: 'A1', role: 'general', instructions: '' });
      const a2 = orch.agentCreate({ projectId: p2.id, name: 'A2', role: 'general', instructions: '' });

      const tP1 = await orch.taskCreate({ projectId: p1.id, agentId: a1.id, brief: 'same client req in P1', priority: 20, dependsOnIds: [], useWorktree: false, clientRequestId: 'shared-key-1' });
      const tP2 = await orch.taskCreate({ projectId: p2.id, agentId: a2.id, brief: 'same client req in P2', priority: 20, dependsOnIds: [], useWorktree: false, clientRequestId: 'shared-key-1' });
      expect(tP1.id).not.toBe(tP2.id);
      expect(tP1.projectId).toBe(p1.id);
      expect(tP2.projectId).toBe(p2.id);

      // Concurrent same-project same-clientRequestId calls with deferred Git worktree creation.
      const origWtCreate = orch.worktreeCreate.bind(orch);
      let releaseGit!: () => void;
      const gate = new Promise<void>((r) => { releaseGit = r; });
      let signalEntered!: () => void;
      const entered = new Promise<void>((res) => { signalEntered = res; });
      const wtSpy = vi.spyOn(orch, 'worktreeCreate').mockImplementation(async (input) => {
        signalEntered();
        await gate;
        return origWtCreate(input);
      });
      const enqueueSpy = vi.spyOn(orch.turnEngine, 'enqueueJob');

      const c1 = orch.taskCreate({ projectId: p1.id, agentId: a1.id, brief: 'concurrent wt task', priority: 20, dependsOnIds: [], useWorktree: true, clientRequestId: 'concurrent-wt-key' });
      const c2 = orch.taskCreate({ projectId: p1.id, agentId: a1.id, brief: 'concurrent wt task', priority: 20, dependsOnIds: [], useWorktree: true, clientRequestId: 'concurrent-wt-key' });
      await entered;
      releaseGit();
      const [r1, r2] = await Promise.all([c1, c2]);
      wtSpy.mockRestore();

      expect(r1.id).toBe(r2.id);
      const allMatching = orch.store.listTasks({ projectId: p1.id, limit: 1000 }).filter((t) => t.clientRequestId === 'concurrent-wt-key');
      expect(allMatching).toHaveLength(1);
      expect(allMatching[0].status).not.toBe('WAITING_FOR_USER');
      expect(r1.worktreeId).toBeTruthy();
      expect(r1.conversationId).toBeTruthy();
      // Enqueued only after commit with worktree linked, and exactly once for this task.
      const callsForTask = enqueueSpy.mock.calls.filter((args) => args[0].taskId === r1.id);
      expect(callsForTask).toHaveLength(1);
      expect(orch.store.getTask(r1.id)!.status).not.toBe('WAITING_FOR_USER');
      expect(orch.worktreeList({ projectId: p1.id }).filter((w) => w.taskId === r1.id)).toHaveLength(1);
      await waitFor(() => !orch.turnEngine.hasActiveWork(), 15000, 'concurrent wt task settled');

      // Valid retry with same clientRequestId returns existing task without new worktree/job.
      const retry = await orch.taskCreate({ projectId: p1.id, agentId: a1.id, brief: 'concurrent wt task', priority: 20, dependsOnIds: [], useWorktree: true, clientRequestId: 'concurrent-wt-key' });
      expect(retry.id).toBe(r1.id);
    } finally {
      await orch.close();
    }
  }, 45000);

  it('clean Git failure before worktree creation leaves zero reservation rows and preserves files', async () => {
    const dataDir = tmp();
    const emptyRepo = tmp(); // git init but NO commits -> REPO_NO_COMMITS clean failure
    execFileSync('git', ['init', '-b', 'main'], { cwd: emptyRepo });
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: emptyRepo });
      const a = orch.agentCreate({ projectId: p.id, name: 'CleanFail', role: 'general', instructions: '' });
      const beforeConvs = orch.conversationsList({ projectId: p.id }).length;
      await expect(orch.taskCreate({ projectId: p.id, agentId: a.id, brief: 'clean git fail', priority: 10, dependsOnIds: [], useWorktree: true })).rejects.toThrow();
      expect(orch.tasksList({ projectId: p.id })).toHaveLength(0);
      expect(orch.conversationsList({ projectId: p.id })).toHaveLength(beforeConvs);
      expect(orch.worktreeList({ projectId: p.id })).toHaveLength(0);
      expect(listGitWorktrees(emptyRepo)).toHaveLength(1); // only main repo itself
    } finally {
      await orch.close();
    }
  }, 30000);

  it('persistence failure after worktree creation keeps git worktree on disk, marks task INTERRUPTED and enqueues nothing', async () => {
    const dataDir = tmp();
    const repoDir = initGitRepo();
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: repoDir });
      const a = orch.agentCreate({ projectId: p.id, name: 'PersistBot', role: 'general', instructions: '' });
      const enqueueSpy = vi.spyOn(orch.turnEngine, 'enqueueJob');
      const wtStoreSpy = vi.spyOn(orch.store, 'createWorktree').mockImplementationOnce(() => { throw new Error('simulated worktree DB persistence failure'); });

      await expect(orch.taskCreate({ projectId: p.id, agentId: a.id, brief: 'worktree persistence fail brief', priority: 10, dependsOnIds: [], useWorktree: true, clientRequestId: 'wt-persist-fail-1' })).rejects.toThrow();

      const tasks = orch.store.listTasks({ projectId: p.id }).filter((t) => t.clientRequestId === 'wt-persist-fail-1');
      expect(tasks).toHaveLength(1);
      expect(tasks[0].status).toBe('INTERRUPTED');
      expect(tasks[0].error).toMatch(/worktree/i);
      expect(enqueueSpy.mock.calls.filter((args) => args[0].taskId === tasks[0].id)).toHaveLength(0);

      // Git worktree was NOT deleted automatically and branch ref still exists.
      const repoReal = fs.realpathSync(repoDir);
      const gitWts = listGitWorktrees(repoDir).map((p) => fs.realpathSync(p)).filter((p) => fs.existsSync(p));
      expect(gitWts.length).toBeGreaterThan(1);
      const preservedPath = gitWts.find((p) => p !== repoReal)!;
      expect(preservedPath).toBeTruthy();
      expect(tasks[0].error || '').toContain(preservedPath);
    } finally {
      await orch.close();
    }
  }, 30000);

  it('reconciles interrupted routine claims on startup without replay and links deterministic task identities', async () => {
    const dataDir = tmp();
    const repoDir = initGitRepo();
    let orch1 = await makeOrch(dataDir);
    let scheduledA = '';
    let scheduledB = '';
    let routineId = '';
    let taskFromB = '';
    try {
      const p = await orch1.projectCreate({ path: repoDir });
      const a = orch1.agentCreate({ projectId: p.id, name: 'RoutineReconcileBot', role: 'general', instructions: '' });
      const r = orch1.routineCreate({
        projectId: p.id, agentId: a.id, name: 'RR', prompt: 'routine reconcile test', cron: '0 * * * *', timezone: 'UTC',
        missedPolicy: 'skip', cooldownMinutes: 0, maxRunMinutes: 30, enabled: true,
      });
      routineId = r.id;
      scheduledA = new Date(Date.now() - 10_000).toISOString();
      scheduledB = new Date(Date.now() - 20_000).toISOString();

      // Occurrence A: claimed but crashed before task creation (task_id NULL, no task).
      orch1.store.claimRoutineRun({ routineId: r.id, scheduledAt: scheduledA, nextAt: null, status: 'started' });

      // Occurrence B: task row committed with deterministic client_request_id, but crashed before routine_runs.task_id linked.
      orch1.store.claimRoutineRun({ routineId: r.id, scheduledAt: scheduledB, nextAt: null, status: 'started' });
      const tB = orch1.store.createTask({
        projectId: p.id, agentId: a.id, brief: `[Routine: RR]\nroutine reconcile test`, status: 'QUEUED',
        clientRequestId: `routine-occ:${r.id}:${scheduledB}`,
      });
      taskFromB = tB.id;
    } finally {
      await orch1.close();
    }

    const orch2 = await makeOrch(dataDir);
    try {
      await new Promise((r) => setTimeout(r, 200));
      const runs = orch2.store.listRoutineRuns({ routineId });
      const runA = runs.find((x) => x.scheduledAt === scheduledA)!;
      const runB = runs.find((x) => x.scheduledAt === scheduledB)!;
      expect(runA.status).toBe('cancelled');
      expect(runA.taskId).toBeNull();
      expect(runA.reason).toMatch(/not replayed/i);
      expect(runB.status).toBe('cancelled');
      expect(runB.taskId).toBe(taskFromB);
      expect(runB.reason).toMatch(/not replayed/i);
      expect(orch2.store.getTask(taskFromB)!.status).toBe('INTERRUPTED');
      expect(orch2.turnEngine.activeJobSummaries()).toHaveLength(0);
      // Occurrence identity ensures no new task created for run A or duplicate task for run B.
      const routineTasks = orch2.store.listTasks({ projectId: orch2.store.getRoutine(routineId)!.projectId, limit: 1000 }).filter((t) => t.clientRequestId === `routine-occ:${routineId}:${scheduledA}`);
      expect(routineTasks).toHaveLength(0);
      const matchingB = orch2.store.listTasks({ projectId: orch2.store.getRoutine(routineId)!.projectId }).filter((t) => t.clientRequestId === `routine-occ:${routineId}:${scheduledB}`);
      expect(matchingB).toHaveLength(1);
    } finally {
      await orch2.close();
    }
  }, 30000);

  it('taskDetail finds child via parent-scoped query even with 501 newer unrelated tasks and stable order', async () => {
    const dataDir = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: tmp() });
      const a = orch.agentCreate({ projectId: p.id, name: 'ParentChild', role: 'general', instructions: '' });
      const parent = orch.store.createTask({ projectId: p.id, agentId: a.id, brief: 'parent' });
      const child1 = orch.store.createTask({ projectId: p.id, agentId: a.id, brief: 'child 1', parentId: parent.id });
      for (let i = 0; i < 501; i++) orch.store.createTask({ projectId: p.id, agentId: a.id, brief: `unrelated ${i}` });
      const detail = orch.taskDetail({ taskId: parent.id });
      expect(detail.children.map((c) => c.id)).toContain(child1.id);
      expect(detail.children).toHaveLength(1);
    } finally {
      await orch.close();
    }
  }, 30000);
});

describe('Phase 08 — agent presence batching, uncapped badges and bounded preview IPC contract', () => {
  function sqlCountAll(db: unknown, fn: () => unknown): number {
    const target = db as { all: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown; run: (...a: unknown[]) => unknown };
    let n = 0;
    const oa = target.all.bind(target), og = target.get.bind(target), or_ = target.run.bind(target);
    target.all = (...args: unknown[]) => { n++; return oa(...args); };
    target.get = (...args: unknown[]) => { n++; return og(...args); };
    target.run = (...args: unknown[]) => { n++; return or_(...args); };
    try { fn(); return n; } finally { target.all = oa; target.get = og; target.run = or_; }
  }

  function insertPendingApprovals(store: Orchestrator['store'], projectId: string, convIdsByAgent: Array<{ agentId: string; convId: string; count: number }>) {
    const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
    let seq = 0;
    store.db.tx(() => {
      for (const group of convIdsByAgent) {
        for (let i = 0; i < group.count; i++) {
          const id = `ap-${seq}-${crypto.randomBytes(4).toString('hex')}`;
          store.insertApproval({
            id, projectId, conversationId: group.convId, taskId: null, runId: null, engineSessionKey: 'eng',
            kind: 'permission', toolTitle: 't', toolKind: null, actionClass: 'shell_execute', description: 'd', command: null,
            locations: [], argumentsSummary: '{}', rawInput: null, options: [], questions: null, scope: 's', digest: `dg-${id}`,
            expiresAt: new Date(baseMs + 3600_000).toISOString(),
          });
          store.db.run('UPDATE approvals SET created_at = ? WHERE id = ?', new Date(baseMs + seq * 1000).toISOString(), id);
          seq++;
        }
      }
    });
  }

  it('agentsList SQL statement count stays bounded for (10 agents, 100 convs) vs (100 agents, 1000 convs) and preserves status precedence', async () => {
    const orch = await makeOrch(tmp());
    try {
      // Small scale project
      const pSmall = await orch.projectCreate({ name: 'ScaleSmall', path: tmp() });
      const smallAgents = Array.from({ length: 10 }, (_, i) => orch.store.createAgent({
        projectId: pSmall.id, name: `sA${i}`, role: 'general', avatarSeed: 'x', instructions: '', modelPref: null, thinkingPref: null, modePref: null,
        scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
        toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
      }));
      for (let c = 0; c < 100; c++) {
        orch.store.createConversation({ projectId: pSmall.id, kind: 'group', title: `sg${c}`, agentIds: smallAgents.slice(0, 8).map((a) => a.id) });
      }
      const sSmall = sqlCountAll(orch.db, () => orch.agentsList({ projectId: pSmall.id }));

      // Large scale project
      const pLarge = await orch.projectCreate({ name: 'ScaleLarge', path: tmp() });
      const largeAgents = Array.from({ length: 100 }, (_, i) => orch.store.createAgent({
        projectId: pLarge.id, name: `lA${i}`, role: 'general', avatarSeed: 'x', instructions: '', modelPref: null, thinkingPref: null, modePref: null,
        scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
        toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
      }));
      for (let c = 0; c < 1000; c++) {
        orch.store.createConversation({ projectId: pLarge.id, kind: 'group', title: `lg${c}`, agentIds: largeAgents.slice(0, 10).map((a) => a.id) });
      }
      const sLarge = sqlCountAll(orch.db, () => orch.agentsList({ projectId: pLarge.id }));
      console.log(`[P08 metric] agentsList SQL statements small=${sSmall} large=${sLarge}`);
      expect(sLarge).toBeLessThanOrEqual(sSmall + 3);

      // Precedence checks on Large: agent0 idle, agent1 working, agent2 needs_you overrides working, archived agent unavailable.
      const agent1Solo = orch.store.createConversation({ projectId: pLarge.id, kind: 'direct', title: 'solo1', agentIds: [largeAgents[1].id] });
      const agent2Solo = orch.store.createConversation({ projectId: pLarge.id, kind: 'direct', title: 'solo2', agentIds: [largeAgents[2].id] });
      const agentConvMap = [{ a: largeAgents[1], conv: agent1Solo }, { a: largeAgents[2], conv: agent2Solo }];
      const jobsStub = [
        { agentId: agentConvMap[0].a.id, conversationId: agent1Solo.id, jobId: 'j1', startedAt: new Date().toISOString() },
        { agentId: agentConvMap[1].a.id, conversationId: agent2Solo.id, jobId: 'j2', startedAt: new Date().toISOString() },
      ];
      const teAny = orch.turnEngine as unknown as { activeJobSummaries: () => unknown[] };
      const origJobs = teAny.activeJobSummaries.bind(orch.turnEngine);
      teAny.activeJobSummaries = () => jobsStub;
      // One pending approval in agent2's conversation (and many filler approvals so window cap tested elsewhere).
      const onlyAgent2Conv = orch.store.createConversation({ projectId: pLarge.id, kind: 'group', title: 'only-agent2-needs-you', agentIds: [agentConvMap[1].a.id] });
      insertPendingApprovals(orch.store, pLarge.id, [{ agentId: agentConvMap[1].a.id, convId: onlyAgent2Conv.id, count: 1 }]);
      const decorated = orch.agentsList({ projectId: pLarge.id });
      expect(decorated.find((a) => a.id === largeAgents[0].id)!.status).toBe('idle');
      expect(decorated.find((a) => a.id === agentConvMap[0].a.id)!.status).toBe('working');
      expect(decorated.find((a) => a.id === agentConvMap[1].a.id)!.status).toBe('needs_you');
      teAny.activeJobSummaries = origJobs;
    } finally {
      await orch.close();
    }
  }, 45000);

  it('presence and pending badges stay truthful with more than 500 pending approvals and no cross-project leak', async () => {
    const orch = await makeOrch(tmp());
    try {
      const p1 = await orch.projectCreate({ name: 'P1', path: tmp() });
      const p2 = await orch.projectCreate({ name: 'P2', path: tmp() });
      const mkA = (pid: string, name: string) => orch.agentCreate({ projectId: pid, name, role: 'general', instructions: '' });
      const aTarget = mkA(p1.id, 'TargetAgent');
      const aFiller = mkA(p1.id, 'FillerAgent');
      const aOther = mkA(p2.id, 'OtherAgent');
      const convTarget = orch.conversationCreate({ projectId: p1.id, kind: 'direct', agentIds: [aTarget.id] });
      const convFiller = orch.conversationCreate({ projectId: p1.id, kind: 'direct', agentIds: [aFiller.id] });
      const convOther = orch.conversationCreate({ projectId: p2.id, kind: 'direct', agentIds: [aOther.id] });

      // Target approval OLDEST (beyond first 500 when sorted created_at DESC LIMIT 500); 560 approvals on filler + 20 on other project.
      insertPendingApprovals(orch.store, p1.id, [
        { agentId: aTarget.id, convId: convTarget.id, count: 1 },
        { agentId: aFiller.id, convId: convFiller.id, count: 559 },
      ]);
      insertPendingApprovals(orch.store, p2.id, [{ agentId: aOther.id, convId: convOther.id, count: 20 }]);

      const list = orch.agentsList({ projectId: p1.id });
      expect(list.find((a) => a.id === aTarget.id)!.status).toBe('needs_you');
      // Project 2 approvals must never mark Project 1 agents beyond their own conversations — filler's own has approvals so also needs_you, check p2 agent only reflects p2 conv.
      expect(list.find((a) => a.id === aFiller.id)!.status).toBe('needs_you');
      expect(orch.agentsList({ projectId: p2.id }).find((a) => a.id === aOther.id)!.status).toBe('needs_you');
      // A brand new agent in P2 with a conversation in P1 must NOT be needs_you from P1 approvals (create cross conv with same agentId disallowed, instead verify a clean new agent in P1 unaffected by P2 volume).
      const cleanA = mkA(p1.id, 'CleanNoApproval');
      expect(orch.agentsList({ projectId: p1.id }).find((a) => a.id === cleanA.id)!.status).toBe('idle');

      expect(orch.securityGetState().pendingApprovals).toBe(580);
      expect(orch.appGetState().pendingApprovals).toBe(580);
    } finally {
      await orch.close();
    }
  }, 45000);

  it('exposes typed conversationPreviewsList on orchestrator and keeps messagesGet unchanged', async () => {
    const orch = await makeOrch(tmp());
    try {
      const p = await orch.projectCreate({ path: tmp() });
      const a = orch.agentCreate({ projectId: p.id, name: 'PrevA', role: 'general', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });
      await orch.conversationSend({ conversationId: conv.id, text: 'preview-source-message', mentions: [], clientRequestId: 'pm1', attachmentIds: [], asTask: false });
      await waitFor(() => orch.messagesGet({ conversationId: conv.id }).some((m: { content: string }) => m.content.includes('Fixture reply: preview-source-message')), 15000, 'fixture reply');
      const previews = (orch as unknown as { conversationPreviewsList?: (i: { projectId: string }) => Array<{ conversationId: string; text: string; createdAt: string }> }).conversationPreviewsList?.({ projectId: p.id });
      expect(Array.isArray(previews)).toBe(true);
      expect(previews!.some((x) => x.conversationId === conv.id && x.text.includes('preview-source-message'))).toBe(true);
      const full = orch.messagesGet({ conversationId: conv.id, limit: 5 });
      expect(full.length).toBeGreaterThan(1);
      expect(full[0]).toHaveProperty('senderType');
    } finally {
      await orch.close();
    }
  }, 30000);
});
