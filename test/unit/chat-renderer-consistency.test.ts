import { describe, expect, it } from 'vitest';
import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
import { ProjectPolicySchema } from '@kimi-bot/protocol';
import type { Activity, Message, UiStreamEvent } from '@kimi-bot/protocol';

function loadChatState() {
  return import('../../apps/desktop/src/renderer/chat-state.js').catch(() => null);
}

function mkMsg(id: string, convId: string, content: string, createdAt = '2027-01-01T00:00:00.000Z', kind = 'text'): Message {
  return {
    id, conversationId: convId, senderType: 'agent', senderId: 'a1', agentName: 'Bot',
    content, kind: kind as Message['kind'], threadId: null, turnId: null, createdAt, updatedAt: createdAt,
    externalMessageId: null, metadata: null,
  } as unknown as Message;
}

function mkStreamMsg(seq: number, id: string, convId: string, content: string, kind = 'text'): UiStreamEvent {
  return { seq, kind: 'message_upsert', projectId: 'p1', conversationId: convId, createdAt: '2027-01-01T00:00:01.000Z', data: mkMsg(id, convId, content, '2027-01-01T00:00:01.000Z', kind) };
}

describe('Phase 09 — stable message keyset pagination with timestamp tie-breaker', () => {
  it('pages through 300 messages sharing the exact same timestamp without skipping or duplicating rows', () => {
    const appDb = new AppDatabase(':memory:');
    try {
      const store = new RepositoryStore(appDb);
      const p = store.createProject({ name: 'P', policy: ProjectPolicySchema.parse({}) });
      const a = store.createAgent({
        projectId: p.id, name: 'A', role: 'general', avatarSeed: 'x', instructions: '', modelPref: null, thinkingPref: null, modePref: null,
        scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 2 },
        toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
      });
      const conv = store.createConversation({ projectId: p.id, kind: 'direct', title: 'C', agentIds: [a.id] });
      const fixedTs = '2027-01-01T12:00:00.000Z';
      const insertedIds: string[] = [];
      for (let i = 0; i < 300; i++) {
        const row = store.insertMessage({
          conversationId: conv.id, senderType: i % 2 === 0 ? 'user' : 'agent', senderId: i % 2 === 0 ? 'u1' : a.id,
          agentName: null, content: `m-${i}`, kind: 'text', threadId: null, turnId: null,
          externalMessageId: null, clientRequestId: null, metadata: null,
        });
        appDb.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(fixedTs, row.message.id);
        insertedIds.push(row.message.id);
      }

      const pages: string[][] = [];
      let beforeCreatedAt: string | undefined;
      let beforeId: string | undefined;
      for (let pageNum = 0; pageNum < 10; pageNum++) {
        const page = store.listMessages(conv.id, { limit: 100, beforeCreatedAt, beforeId });
        if (!page.length) break;
        pages.push(page.map((m) => m.id));
        const oldest = page[0]!;
        beforeCreatedAt = oldest.createdAt;
        beforeId = oldest.id;
      }
      expect(pages.length).toBe(3);
      // Each page ASC oldest->newest; reversed pages from newest page to oldest concatenated equals insertion order.
      const reconstructed = [...pages[2]!, ...pages[1]!, ...pages[0]!];
      expect(reconstructed).toEqual(insertedIds);
      expect(new Set(reconstructed).size).toBe(300);
    } finally {
      appDb.close();
    }
  });
});

describe('Phase 09 — chat snapshot generations, stream reconciliation and batch reduction', () => {
  it('rejects stale A snapshot after A -> B -> A reopens of the same conversation ID', async () => {
    const mod = await loadChatState();
    expect(mod, 'chat-state module must exist').toBeTruthy();
    const c = new mod!.ChatStreamCoordinator();
    const a1 = c.beginConversationRequest('convA');
    const b1 = c.beginConversationRequest('convB');
    const a2 = c.beginConversationRequest('convA');
    expect(a2.gen).not.toBe(a1.gen);
    expect(c.isConversationRequestCurrent(a2)).toBe(true);
    expect(c.isConversationRequestCurrent(a1)).toBe(false); // older A reopen must not win
    expect(c.isConversationRequestCurrent(b1)).toBe(false); // switched away to A

    // Project switch tokens also guarded.
    const p1 = c.beginProjectRequest('P1');
    const p2 = c.beginProjectRequest('P2');
    expect(c.isProjectRequestCurrent(p2)).toBe(true);
    expect(c.isProjectRequestCurrent(p1)).toBe(false);
  });

  it('reconciles snapshot response with intervening stream events by seq without cross-conversation leak', async () => {
    const mod = await loadChatState();
    expect(mod).toBeTruthy();
    const c = new mod!.ChatStreamCoordinator();
    c.recordEvents([mkStreamMsg(100, 'm1', 'convA', 'persisted-before-start')]);
    const tok = c.beginConversationRequest('convA');
    expect(tok.startSeq).toBe(100);

    // Events arriving while messagesGet / activitiesGet are in flight:
    c.recordEvents([
      mkStreamMsg(101, 'm1', 'convA', 'stream-newer-content'),
      mkStreamMsg(102, 'm2', 'convA', 'stream-added-message'),
      mkStreamMsg(103, 'm-other', 'convB', 'other-conv-message'), // different conversation -> never leak into A
      { seq: 104, kind: 'activity_upsert', projectId: 'p1', conversationId: 'convA', createdAt: '2027-01-01T00:00:01.000Z',
        data: { id: 'act-1', conversationId: 'convA', kind: 'thought', title: null, status: 'completed', createdAt: '2027-01-01T00:00:01.000Z', updatedAt: '2027-01-01T00:00:01.000Z', payload: { text: 'thought-late' } } as unknown as Activity },
    ]);

    const snapshotM = [mkMsg('m1', 'convA', 'stale-snapshot-text'), mkMsg('m3', 'convA', 'from-snapshot-only')];
    const reconciledM = c.reconcileMessages(tok, snapshotM) as Message[];
    const byId = new Map(reconciledM.map((m) => [m.id, m.content]));
    expect(byId.get('m1')).toBe('stream-newer-content');
    expect(byId.get('m2')).toBe('stream-added-message');
    expect(byId.get('m3')).toBe('from-snapshot-only');
    expect(byId.has('m-other')).toBe(false);

    const reconciledA = c.reconcileActivities(tok, []) as Activity[];
    expect(reconciledA.map((a) => a.id)).toEqual(['act-1']);
  });

  it('reduces 1,000 stream deltas per batch into deduped per-ID upserts, notice-safe previews and coalesced unread set', async () => {
    const mod = await loadChatState();
    expect(mod).toBeTruthy();
    const batch: UiStreamEvent[] = [];
    for (let i = 0; i < 800; i++) batch.push(mkStreamMsg(1000 + i, 'stream-m1', 'activeConv', `delta-${i}`));
    for (let i = 0; i < 100; i++) batch.push(mkStreamMsg(2000 + i, `other-new-${i}`, 'otherConv', `other ${i}`));
    // Notice at end must NOT overwrite text preview of activeConv.
    batch.push(mkStreamMsg(3000, 'notice-1', 'activeConv', 'System notice', 'notice'));

    const reduced = mod!.collectMessageBatch(batch, 'activeConv');
    expect(reduced.msgUpserts.filter((m: Message) => m.conversationId === 'activeConv' && m.kind !== 'notice')).toHaveLength(1);
    const activeM = reduced.msgUpserts.find((m: Message) => m.id === 'stream-m1')!;
    expect(activeM.content).toBe('delta-799');
    expect(reduced.previewUpdates.find((p: { conversationId: string }) => p.conversationId === 'activeConv')?.text).toBe('delta-799');
    expect(reduced.unreadConvIds.has('otherConv')).toBe(true);
    expect(reduced.unreadConvIds.has('activeConv')).toBe(false); // active conversation never marked unread

    // Activity upserts deduped per ID too
    const actBatch: UiStreamEvent[] = [];
    for (let i = 0; i < 200; i++) {
      actBatch.push({ seq: 4000 + i, kind: 'activity_upsert', projectId: 'p1', conversationId: 'activeConv', createdAt: '2027-01-01T00:00:01.000Z',
        data: { id: 'act-x', conversationId: 'activeConv', kind: 'tool', payload: { text: `v${i}` } } as unknown as Activity });
    }
    const r2 = mod!.collectMessageBatch(actBatch, 'activeConv');
    expect(r2.activityUpserts).toHaveLength(1);
    expect(r2.activityUpserts[0].payload.text).toBe('v199');
  });

  it('merges older history pages without duplicates and preserves newer existing versions', async () => {
    const mod = await loadChatState();
    expect(mod).toBeTruthy();
    const prev = [
      mkMsg('m3', 'c', 'newer version of m3', '2027-01-01T00:03:00.000Z'),
      mkMsg('m4', 'c', 'm4', '2027-01-01T00:04:00.000Z'),
    ];
    const olderPage = [
      mkMsg('m1', 'c', 'm1', '2027-01-01T00:01:00.000Z'),
      mkMsg('m2', 'c', 'm2', '2027-01-01T00:02:00.000Z'),
      mkMsg('m3', 'c', 'stale m3', '2027-01-01T00:03:00.000Z'),
    ];
    const res = mod!.mergeOlderMessages(prev, olderPage);
    expect(res.added).toBe(2);
    expect(res.merged.map((m: Message) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(res.merged[2]!.content).toBe('newer version of m3');
  });
});
