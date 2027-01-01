import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
import { Orchestrator, TurnEngine } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const fakeCli = path.resolve(process.cwd(), 'test/helpers/fake-kimi-cli.mjs');
const tmpDirs: string[] = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-stream-p-'));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function waitFor(pred: () => boolean, ms = 10000, label = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function setIntervalMs(te: TurnEngine, intervalMs: number): void {
  (te as unknown as { configureStreamBatching?: (o: { intervalMs: number }) => void }).configureStreamBatching?.({ intervalMs });
}

function flushNow(te: TurnEngine): void {
  (te as unknown as { flushPendingStreams?: () => void }).flushPendingStreams?.();
}

function makeDirectEngine(dir: string, streamIntervalMs?: number): { db: AppDatabase; store: RepositoryStore; te: TurnEngine; sk: string; convId: string } {
  const db = new AppDatabase(path.join(dir, 'db.sqlite'));
  const store = new RepositoryStore(db);
  const project = store.createProject({ name: 'StreamProj', policy: { permissionMode: 'default', policy: 'always-ask', defaultModel: null, defaultThinking: null, concurrencyLimit: 2, allowBackgroundWork: false } });
  const agent = store.createAgent({ projectId: project.id, name: 'SB', role: 'general', avatarSeed: 's', instructions: '', modelPref: null, thinkingPref: null, modePref: 'default', scope: {} as never, toolSettings: {} as never });
  const conv = store.createConversation({ projectId: project.id, kind: 'direct', title: 'S', agentIds: [agent.id] });
  const sk = 'es-stream-direct';
  store.upsertEngineSession({ id: sk, projectId: project.id, agentId: agent.id, conversationId: conv.id, cwd: dir });
  const te = new TurnEngine(store, path.join(dir, 'appdata'), '/nonexistent-gw', null, {
    isEmergencyStopped: () => false,
    buildGatewayConfig: () => ({ spec: {} as never, enabledToolNames: [], revoke: () => undefined }),
    onTaskSettled: () => undefined,
    onEngineStatusChanged: () => undefined,
    onNotify: () => undefined,
    onAudit: () => undefined,
  });
  if (streamIntervalMs !== undefined) setIntervalMs(te, streamIntervalMs);
  return { db, store, te, sk, convId: conv.id };
}

function emit(te: TurnEngine, sk: string, ev: Record<string, unknown>): void {
  (te as unknown as { handleRuntimeEvent(sk: string, ev: Record<string, unknown>): void }).handleRuntimeEvent(sk, ev);
}

describe('Stream persistence and IPC coalescing (Phase 07)', () => {
  it('coalesces burst text deltas into few DB rows and IPC events without losing any character', async () => {
    const dir = tmp();
    const { db, store, te, sk, convId } = makeDirectEngine(dir, 60);
    try {
      let emittedUpserts = 0;
      te.onStream((ev) => { if (ev.kind === 'message_upsert') emittedUpserts++; });
      const turnId = 'turn-burst';
      const piece = 'x'.repeat(32);
      for (let i = 0; i < 1000; i++) emit(te, sk, { type: 'text_delta', text: piece, messageId: 'm1', turnId, externalTurnId: null });
      emit(te, sk, { type: 'turn_finished', turnId, stopReason: 'end_turn', error: null });

      const stats = db.get("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload_json)),0) AS b FROM events WHERE kind = 'message_upsert' AND conversation_id = ?", convId) as { n: number; b: number };
      expect(Number(stats.n)).toBeLessThanOrEqual(4);
      expect(Number(stats.b)).toBeLessThan(100_000);
      expect(emittedUpserts).toBe(Number(stats.n));

      const rows = store.listMessages(convId, { limit: 50 }).filter((m) => m.turnId === turnId && m.senderType === 'agent');
      expect(rows).toHaveLength(1);
      expect(rows[0].content).toBe(piece.repeat(1000));
      expect((te as unknown as { pendingTurnTexts: Map<string, unknown> }).pendingTurnTexts.size).toBe(0);
    } finally {
      await te.close();
      db.close();
    }
  });

  it('flushes dirty tail on timer while turn is still running and on read-through via flushPendingStreams', async () => {
    const dir = tmp();
    const { store, te, sk, convId } = makeDirectEngine(dir, 40);
    try {
      emit(te, sk, { type: 'text_delta', text: 'first-', messageId: 'm1', turnId: 't-timer', externalTurnId: null });
      emit(te, sk, { type: 'text_delta', text: 'second', messageId: 'm1', turnId: 't-timer', externalTurnId: null });
      // No turn_finished: timer alone must persist tail to SQLite.
      await waitFor(() => store.listMessages(convId, { limit: 50 }).some((m) => m.content === 'first-second'), 2000, 'timer persisted stream tail');

      // Read-through with a long interval: flushPendingStreams forces write immediately.
      setIntervalMs(te, 1000);
      emit(te, sk, { type: 'text_delta', text: '+third', messageId: 'm1', turnId: 't-timer', externalTurnId: null });
      flushNow(te);
      expect(store.listMessages(convId, { limit: 50 }).find((m) => m.turnId === 't-timer')!.content).toBe('first-second+third');
    } finally {
      await te.close();
      store.db.close();
    }
  });

  it('coalesces thought activity persistence and cleans buffers at settlement and flushes on session close', async () => {
    const dir = tmp();
    const { store, te, sk, convId } = makeDirectEngine(dir, 50);
    try {
      const acts = (te as unknown as { pendingThoughts?: Map<string, unknown> }).pendingThoughts;
      for (let i = 0; i < 100; i++) emit(te, sk, { type: 'thought_delta', text: `t${i}|`, messageId: 'th1', turnId: 't-th' });
      emit(te, sk, { type: 'turn_finished', turnId: 't-th', stopReason: 'end_turn', error: null });
      const thRows = store.listActivities(convId, 50).filter((a) => a.kind === 'thought');
      expect(thRows).toHaveLength(1);
      const expectedThought = Array.from({ length: 100 }, (_, i) => `t${i}|`).join('');
      expect(thRows[0].payload.text).toBe(expectedThought);
      expect(acts ? acts.size : 0).toBe(0);
      expect((te as unknown as { thoughtBuffers: Map<string, string> }).thoughtBuffers.size).toBe(0);

      // Text pending at session close is flushed to SQLite instead of dropped.
      emit(te, sk, { type: 'text_delta', text: 'tail-before-close', messageId: 'm2', turnId: 't-close', externalTurnId: null });
      (te as unknown as { handleRuntimeSessionClosed(sk: string): void }).handleRuntimeSessionClosed(sk);
      expect(store.listMessages(convId, { limit: 50 }).find((m) => m.turnId === 't-close')!.content).toBe('tail-before-close');
    } finally {
      await te.close();
      store.db.close();
    }
  });

  it('keeps background stream separate from active turn message and flushes on close', async () => {
    const dir = tmp();
    const { store, te, sk, convId } = makeDirectEngine(dir, 500);
    try {
      emit(te, sk, { type: 'text_delta', text: 'ACTIVE_PART_', messageId: 'ma', turnId: 'turn-active', externalTurnId: null });
      emit(te, sk, { type: 'text_delta', text: 'BG_PART', messageId: 'mb', turnId: 'background', externalTurnId: null, background: true });
      flushNow(te);
      await te.close();
      const msgs = store.listMessages(convId, { limit: 50 });
      expect(msgs.find((m) => m.turnId === 'turn-active')!.content).toBe('ACTIVE_PART_');
      expect(msgs.find((m) => m.turnId === `bg-${sk}`)!.content).toBe('BG_PART');
    } finally {
      store.db.close();
    }
  });

  it('end-to-end ACP burst turn persists exact full text and task summary from flushed tail while emitting far fewer events', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const gatewayScript = await ensureTestGatewayBuilt();
    const orch = new Orchestrator({
      appDataDir: dataDir,
      appVersion: '0.7.0-test',
      gatewayScriptPath: gatewayScript,
      ptyHelperPath: null,
      cuHelperPath: '/nonexistent-cu',
    });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    await orch.engineProbe({ overridePath: fakeCli, force: true });
    try {
      setIntervalMs(orch.turnEngine, 30);
      const p = await orch.projectCreate({ path: ws });
      const a = orch.agentCreate({ projectId: p.id, name: 'BurstBot', role: 'backend', instructions: '' });
      const conv = orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id] });

      const res = await orch.conversationSend({ conversationId: conv.id, text: 'BURST_STREAM', mentions: [], clientRequestId: 'burst-1', attachmentIds: [], asTask: true });
      const taskId = res.taskIds[0];
      await waitFor(() => ['NEEDS_REVIEW', 'COMPLETED', 'FAILED'].includes(orch.store.getTask(taskId)!.status), 15000, 'burst task settled');
      const task = orch.store.getTask(taskId)!;
      expect(task.status).toBe('NEEDS_REVIEW');

      const parts = Array.from({ length: 200 }, (_, i) => ('burst-' + String(i).padStart(4, '0') + '-').padEnd(32, 'x'));
      const expected = parts.join('');
      const agentMsgs = orch.store.listMessages(conv.id, { limit: 100 }).filter((m) => m.senderType === 'agent' && m.turnId && !m.turnId.startsWith('bg-'));
      const turnMsg = agentMsgs[agentMsgs.length - 1]!;
      expect(turnMsg.content).toBe(expected);
      expect(orch.messagesGet({ conversationId: conv.id }).some((m) => m.content === expected)).toBe(true);
      expect(task.resultSummary).toBe(expected);

      const evStats = orch.store.db.get("SELECT COUNT(*) AS n FROM events WHERE kind = 'message_upsert' AND conversation_id = ? AND json_extract(payload_json, '$.turnId') = ?", conv.id, turnMsg.turnId) as { n: number };
      expect(Number(evStats.n)).toBeLessThan(60);
      expect(Number(evStats.n)).toBeGreaterThanOrEqual(1);
    } finally {
      await orch.close();
    }
  }, 45000);
});
