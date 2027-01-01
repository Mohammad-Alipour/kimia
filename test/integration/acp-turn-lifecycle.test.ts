import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nowIso } from '@kimi-bot/storage';
import { Orchestrator } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const fakeCli = path.resolve(process.cwd(), 'test/helpers/fake-kimi-cli.mjs');
const tmpDirs: string[] = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-turn-lc-'));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function waitFor(pred: () => boolean, ms = 12000, label = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function makeOrch(dir: string): Promise<Orchestrator> {
  const gatewayScript = await ensureTestGatewayBuilt();
  const orch = new Orchestrator({
    appDataDir: dir,
    appVersion: '0.6.1-test',
    gatewayScriptPath: gatewayScript,
    ptyHelperPath: null,
    cuHelperPath: '/nonexistent-cu',
  });
  await orch.init({ autoProbeEngine: false, startRoutines: false });
  await orch.engineProbe({ overridePath: fakeCli, force: true });
  return orch;
}

function setTimeoutOverrides(orch: Orchestrator, opts: { promptTimeoutMs: number; cancelGraceMs: number }): void {
  (orch.turnEngine as unknown as { setPromptTimeoutOverrides?: (o: unknown) => void }).setPromptTimeoutOverrides?.(opts);
}

describe('TurnEngine ACP timeout settlement, authority cleanup and recovery', () => {
  it('settles timed-out task A once as uncertain/interrupted, stops dispatch of queued task B until explicit recovery, then runs B cleanly', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const orch = await makeOrch(dataDir);
    try {
      setTimeoutOverrides(orch, { promptTimeoutMs: 250, cancelGraceMs: 300 });
      const p = await orch.projectCreate({ path: ws });
      const a = orch.agentCreate({ projectId: p.id, name: 'TimeoutBot', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });

      const sentA = await orch.conversationSend({ conversationId: conv.id, text: 'TIMEOUT_IGNORE_CANCEL turn A', mentions: [], clientRequestId: 't-a', attachmentIds: [], asTask: true });
      const sentB = await orch.conversationSend({ conversationId: conv.id, text: 'QUEUED_TASK_B_MARKER', mentions: [], clientRequestId: 't-b', attachmentIds: [], asTask: true });
      const taskAId = sentA.taskIds[0];
      const taskBId = sentB.taskIds[0];

      await waitFor(() => orch.store.getTask(taskAId)?.status === 'INTERRUPTED', 8000, 'task A interrupted on timeout');
      await waitFor(() => fs.existsSync(path.join(ws, '.fake-cancel-received')), 4000, 'session/cancel sent on timeout');
      await new Promise((r) => setTimeout(r, 900));

      // A settled once and uncertainly: task INTERRUPTED, run interrupted (not completed), side effects not claimed none.
      expect(orch.store.getTask(taskAId)!.status).toBe('INTERRUPTED');
      const runA = orch.store.db.get('SELECT status, side_effect_state FROM runs WHERE task_id = ? ORDER BY started_at DESC LIMIT 1', taskAId) as { status: string; side_effect_state: string } | undefined;
      expect(runA?.status).toBe('interrupted');
      expect(runA?.side_effect_state).not.toBe('none');

      const sessionRow = orch.store.db.get('SELECT id, state FROM engine_sessions WHERE conversation_id = ? AND agent_id = ?', conv.id, a.id) as { id: string; state: string } | undefined;
      expect(sessionRow?.state).toBe('needs_recovery');

      // B was never auto-dispatched and has no side effects; gateway token revoked for stale process.
      expect(orch.store.getTask(taskBId)!.status).toBe('QUEUED');
      const promptsLog = fs.readFileSync(path.join(ws, '.fake-prompts.jsonl'), 'utf8');
      expect(promptsLog).toContain('TIMEOUT_IGNORE_CANCEL');
      expect(promptsLog).not.toContain('QUEUED_TASK_B_MARKER');
      expect(orch.gateway.activeTokenCount()).toBe(0);
      expect(orch.turnEngine.getActiveJobForSession(sessionRow!.id)).toBeUndefined();

      // New prompts to same session also cannot silently bypass recovery.
      await orch.conversationSend({ conversationId: conv.id, text: 'NEW_WORK_WHILE_RECOVERY_REQUIRED', mentions: [], clientRequestId: 't-c', attachmentIds: [], asTask: true });
      await new Promise((r) => setTimeout(r, 400));
      expect(fs.readFileSync(path.join(ws, '.fake-prompts.jsonl'), 'utf8')).not.toContain('NEW_WORK_WHILE_RECOVERY_REQUIRED');

      // Explicit recovery unblocks session; queued B then executes on fresh session without any of A's data.
      const prevExternal = orch.sessionConfigSnapshot(conv.id).externalSessionId;
      await orch.conversationRecoverSession({ conversationId: conv.id, mode: 'new' });
      expect(['NEEDS_REVIEW', 'COMPLETED', 'RUNNING', 'QUEUED']).toContain(orch.store.getTask(taskBId)!.status);
      await waitFor(() => ['NEEDS_REVIEW', 'COMPLETED'].includes(orch.store.getTask(taskBId)!.status), 12000, 'queued B completed after explicit recovery');

      const newExternal = orch.sessionConfigSnapshot(conv.id).externalSessionId;
      expect(newExternal).toBeTruthy();
      expect(newExternal).not.toBe(prevExternal);
      const bTask = orch.store.getTask(taskBId)!;
      expect(String(bTask.resultSummary ?? '')).toContain('Fixture reply:');
      expect(String(bTask.resultSummary ?? '')).not.toContain('LATE_TEXT_FROM_A_TIMEOUT');
      expect(orch.store.getTask(taskAId)!.status).toBe('INTERRUPTED');
      const sessionRowAfter = orch.store.db.get('SELECT state FROM engine_sessions WHERE id = ?', sessionRow!.id) as { state: string };
      expect(sessionRowAfter.state).not.toBe('needs_recovery');
      await waitFor(() => (orch.store.db.get('SELECT state FROM engine_sessions WHERE id = ?', sessionRow!.id) as { state: string }).state === 'idle', 12000, 'engine session idle after queued jobs finish');
    } finally {
      await orch.close();
    }
  }, 45000);

  it('removes thought buffers and write hints/grants at settlement and never grants a write on failed delivery or turn mismatch', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const orch = await makeOrch(dataDir);
    try {
      const p = await orch.projectCreate({ path: ws });
      const a = orch.agentCreate({ projectId: p.id, name: 'PermBot', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });
      const sessionKey = 'es-lc-thought';
      orch.store.upsertEngineSession({ id: sessionKey, projectId: p.id, agentId: a.id, conversationId: conv.id, cwd: ws });
      const origGet = orch.turnEngine.runtime.getSessionInfo.bind(orch.turnEngine.runtime);
      orch.turnEngine.runtime.getSessionInfo = (key: string) => (key === sessionKey ? ({ sessionKey, externalSessionId: 'ext-x', cwd: ws, alive: true } as never) : origGet(key));

      const te = orch.turnEngine as unknown as {
        activeBySession: Map<string, Record<string, unknown>>;
        thoughtBuffers: Map<string, string>;
        preApprovedWrites: Map<string, Map<string, unknown>>;
        permissionWriteHints: Map<string, unknown>;
        handleRuntimeEvent(sk: string, ev: Record<string, unknown>): void;
        handlePermissionRequest(info: Record<string, unknown>): void;
      };
      const putActive = (jobId: string) => {
        te.activeBySession.set(sessionKey, {
          jobId, conversationId: conv.id, agentId: a.id, projectId: p.id, text: '',
          taskId: null, priority: 50, enqueuedAt: Date.now(), groupMode: false, engineSessionKey: sessionKey,
          runId: null, hadSideEffects: false, cancelRequested: false, lastAssistantText: '', startedAt: nowIso(),
        });
      };

      // Thought buffers bounded and cleaned when turn settles.
      putActive('turn-th-1');
      te.handleRuntimeEvent(sessionKey, { type: 'thought_delta', text: 'step one', messageId: 'm-th-1', turnId: 'turn-th-1' });
      te.handleRuntimeEvent(sessionKey, { type: 'thought_delta', text: 'step two', messageId: 'm-th-2', turnId: 'turn-th-1' });
      expect(te.thoughtBuffers.size).toBe(2);
      te.handleRuntimeEvent(sessionKey, { type: 'turn_finished', turnId: 'turn-th-1', stopReason: 'end_turn', error: null });
      expect(te.thoughtBuffers.size).toBe(0);

      // Failed delivery to engine must never create a usable preApprovedWrites grant.
      putActive('turn-perm-fail');
      const target = path.join(ws, 'grant-check.txt');
      te.handlePermissionRequest({
        externalKey: 'perm-undelivered', sessionKey, externalSessionId: 'ext-x', toolCallId: 'tc-g1',
        toolTitle: 'Edit grant-check.txt', toolKind: 'edit', rawInput: { path: target, content: 'PAYLOAD_G1' },
        locations: [target], options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }],
      });
      const card = orch.store.getApproval('perm-undelivered')!;
      expect(card.status).toBe('pending');
      const decided = orch.approvalDecide({ approvalId: card.id, optionId: 'allow-once', digest: card.digest });
      expect(decided.status).toBe('approved');
      expect(te.preApprovedWrites.get(sessionKey)?.size ?? 0).toBe(0);
      expect(te.permissionWriteHints.size).toBe(0);

      // Turn replaced while permission card pending: approving under another turn cannot transfer write authority.
      putActive('turn-perm-old');
      te.handlePermissionRequest({
        externalKey: 'perm-cross-turn', sessionKey, externalSessionId: 'ext-x', toolCallId: 'tc-g2',
        toolTitle: 'Edit cross.txt', toolKind: 'edit', rawInput: { path: path.join(ws, 'cross.txt'), content: 'PAYLOAD_CROSS' },
        locations: [path.join(ws, 'cross.txt')], options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }],
      });
      const crossCard = orch.store.getApproval('perm-cross-turn')!;
      putActive('turn-perm-new');
      let crossErr: { code?: string } | null = null;
      try {
        orch.approvalDecide({ approvalId: crossCard.id, optionId: 'allow-once', digest: crossCard.digest });
      } catch (err) {
        crossErr = err as { code?: string };
      }
      expect(crossErr?.code).toBe('APPROVAL_CONTEXT_INACTIVE');
      expect(te.preApprovedWrites.get(sessionKey)?.size ?? 0).toBe(0);
    } finally {
      await orch.close();
    }
  }, 30000);

  it('external ACP path: retires timed-out pool process, blocks auto next turn and cancels unsolicited permission outside a turn', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const fixtureAcp = path.join(ws, 'fixture-ext-acp.mjs');
    fs.writeFileSync(fixtureAcp, `#!/usr/bin/env node
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
const rl = readline.createInterface({ input: process.stdin });
const cwd = process.cwd();
let nextRev = 5000;
const reverse = new Map();
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n'); }
rl.on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && !msg.method) {
    const r = reverse.get(String(msg.id));
    if (r) { reverse.delete(String(msg.id)); r(msg.result); }
    return;
  }
  if (msg.method === 'session/cancel') {
    try { fs.writeFileSync(path.join(cwd, '.ext-cancel-received'), '1'); } catch {}
    return;
  }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'ExtAcpTimeoutFixture', version: '1' }, agentCapabilities: { sessionCapabilities: { close: {} } }, authMethods: [] } });
    return;
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'ext-sess-' + process.pid, configOptions: [{ id: 'model', category: 'model', currentValue: 'fixture-model-pro', options: [{ value: 'fixture-model-pro', name: 'Fixture Model Pro' }] }] } });
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = String((msg.params.prompt || []).filter((b) => b.type === 'text').map((b) => b.text).join('\\n'));
    fs.appendFileSync(path.join(cwd, 'ext-prompts.log'), text + '\\n');
    if (text.includes('EXT_ACP_HANG_TIMEOUT')) return;
    if (text.includes('EXT_ACP_UNSOLICITED_PERM')) {
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      setTimeout(() => {
        const rid = 'ext-late-perm-' + (nextRev++);
        reverse.set(rid, (res) => {
          const opt = res && res.outcome && res.outcome.outcome === 'selected' ? res.outcome.optionId : 'cancelled';
          fs.writeFileSync(path.join(cwd, 'ext-late-perm-outcome.json'), JSON.stringify({ opt }));
        });
        send({ jsonrpc: '2.0', id: rid, method: 'session/request_permission', params: {
          sessionId: msg.params.sessionId,
          toolCall: { toolCallId: 'tc-ext-late', title: 'Late external write', kind: 'edit', rawInput: { path: 'x', content: 'y' } },
          options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }],
        }});
      }, 80);
      return;
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'EXT_OK:' + (text.includes('EXT_ACP_SECOND') ? 'SECOND' : 'FIRST') } } } });
    setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }), 30);
    return;
  }
  if (msg.method === 'session/set_config_option') { send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [] } }); return; }
  if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: {} });
});
`, { mode: 0o755 });
    fs.chmodSync(fixtureAcp, 0o755);

    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: {
      kind: 't', isAvailable: () => true,
      encrypt: (s: string) => 't:' + Buffer.from(s).toString('base64'),
      decrypt: (s: string) => Buffer.from(s.slice(2), 'base64').toString('utf8'),
    } });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const conn = await orch.providers.createConnection({ providerId: 'google', methodOptionId: 'google-gemini-cli-acp', binaryPath: fixtureAcp });
      expect(conn.status).toBe('ready');
      const p = await orch.projectCreate({ name: 'Ext ACP P', path: ws });
      const a = orch.agentCreate({ projectId: p.id, name: 'ExtAcpBot', role: 'general', instructions: '' });
      await orch.setAgentEngineAssignment(a.id, conn.id, 'fixture-model-pro', { contextConfirmed: true, contextMode: 'fresh' });
      const c = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });

      // Unsolicited permission after turn end must be auto-cancelled, never shown as a user card.
      await orch.conversationSend({ conversationId: c.id, text: 'EXT_ACP_UNSOLICITED_PERM', mentions: [], clientRequestId: 'e1', attachmentIds: [], asTask: false });
      await waitFor(() => fs.existsSync(path.join(ws, 'ext-late-perm-outcome.json')), 8000, 'late external permission answered');
      expect(JSON.parse(fs.readFileSync(path.join(ws, 'ext-late-perm-outcome.json'), 'utf8')).opt).toBe('cancelled');
      expect(orch.approvalsList({ status: 'pending' })).toHaveLength(0);

      // External ACP timeout retires pool process and blocks next queued turn until recovery.
      setTimeoutOverrides(orch, { promptTimeoutMs: 250, cancelGraceMs: 200 });
      const extEngineRow = orch.store.getEngineSession(c.id, a.id)!;
      const extSessionKey = String(extEngineRow.id);
      const beforeExtSessions = (orch.turnEngine as unknown as { externalTurnExecutor: { listSessionKeys(): string[] } }).externalTurnExecutor.listSessionKeys();
      expect(beforeExtSessions).toContain(extSessionKey);

      const sA = await orch.conversationSend({ conversationId: c.id, text: 'EXT_ACP_HANG_TIMEOUT', mentions: [], clientRequestId: 'e2', attachmentIds: [], asTask: true });
      const sB = await orch.conversationSend({ conversationId: c.id, text: 'EXT_ACP_SECOND', mentions: [], clientRequestId: 'e3', attachmentIds: [], asTask: true });
      const tA = sA.taskIds[0];
      const tB = sB.taskIds[0];
      await waitFor(() => orch.store.getTask(tA)?.status === 'INTERRUPTED', 10000, 'external task A interrupted on timeout');
      await waitFor(() => fs.existsSync(path.join(ws, '.ext-cancel-received')), 4000, 'external cancel sent');
      await new Promise((r) => setTimeout(r, 500));
      expect(orch.store.getTask(tB)!.status).toBe('QUEUED');
      expect((orch.turnEngine as unknown as { externalTurnExecutor: { listSessionKeys(): string[] } }).externalTurnExecutor.listSessionKeys()).not.toContain(extSessionKey);
      expect(orch.store.db.get('SELECT status FROM runs WHERE task_id = ?', tA)).toMatchObject({ status: 'interrupted' });

      await orch.conversationRecoverSession({ conversationId: c.id, mode: 'new' });
      await waitFor(() => ['NEEDS_REVIEW', 'COMPLETED'].includes(orch.store.getTask(tB)!.status), 12000, 'external B after recovery');
      expect(orch.store.getTask(tB)!.resultSummary).toContain('EXT_OK:SECOND');
    } finally {
      await orch.close();
    }
  }, 45000);
});
