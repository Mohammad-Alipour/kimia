import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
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
