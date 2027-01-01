import type { Activity, Message, UiStreamEvent } from '@kimi-bot/protocol';

export const CHAT_MESSAGE_PAGE_SIZE = 250;
export const CHAT_ACTIVITY_LIMIT = 300;
export const STREAM_REPLAY_CAP = 4000;

export interface ConversationLoadToken {
  conversationId: string;
  gen: number;
  startSeq: number;
}

export interface ProjectLoadToken {
  projectId: string;
  gen: number;
}

export interface MessageBatchReduction {
  msgUpserts: Message[];
  activityUpserts: Activity[];
  previewUpdates: Array<{ conversationId: string; text: string; time: string }>;
  convUpdatedAt: Map<string, string>;
  unreadConvIds: Set<string>;
}

/** Merge by unique ID: existing positions kept, last upsert per ID wins, new IDs appended in order; same ref when unchanged. */
export function mergeUpsertsById<T extends { id: string }>(prev: T[], upserts: readonly T[]): T[] {
  if (upserts.length === 0) return prev;
  const incoming = new Map<string, T>();
  for (const u of upserts) incoming.set(u.id, u);
  let changed = false;
  const next: T[] = [];
  for (const item of prev) {
    const u = incoming.get(item.id);
    if (u !== undefined) {
      next.push(u);
      if (!Object.is(u, item)) changed = true;
      incoming.delete(item.id);
    } else {
      next.push(item);
    }
  }
  for (const u of upserts) {
    if (incoming.get(u.id) === u) next.push(u);
  }
  if (!changed && next.length === prev.length) return prev;
  return next;
}

/** Prepend older page rows deduped by ID; existing rows (already in view) win on ID overlap. */
export function mergeOlderMessages(prev: Message[], olderPage: Message[]): { merged: Message[]; added: number } {
  const seen = new Set(prev.map((m) => m.id));
  const olderOnly: Message[] = [];
  for (const m of olderPage) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    olderOnly.push(m);
  }
  if (!olderOnly.length) return { merged: prev, added: 0 };
  return { merged: [...olderOnly, ...prev], added: olderOnly.length };
}

/** Reduce one 35ms batch to per-ID deduped active-conversation upserts and per-conversation preview/unread maps. */
export function collectMessageBatch(batch: readonly UiStreamEvent[], activeConversationId: string | null): MessageBatchReduction {
  const msgMap = new Map<string, Message>();
  const actMap = new Map<string, Activity>();
  const previewMap = new Map<string, { conversationId: string; text: string; time: string }>();
  const convUpdatedAt = new Map<string, string>();
  const unreadConvIds = new Set<string>();

  for (const ev of batch) {
    if (ev.kind === 'message_upsert') {
      const m = ev.data as Message;
      if (m.kind !== 'notice') previewMap.set(m.conversationId, { conversationId: m.conversationId, text: m.content, time: m.createdAt });
      convUpdatedAt.set(m.conversationId, m.createdAt);
      if (m.conversationId !== activeConversationId && m.senderType !== 'system') unreadConvIds.add(m.conversationId);
      if (m.conversationId === activeConversationId) {
        msgMap.delete(m.id);
        msgMap.set(m.id, m);
      }
    } else if (ev.kind === 'activity_upsert') {
      const a = ev.data as Activity;
      if (a.conversationId === activeConversationId) {
        actMap.delete(a.id);
        actMap.set(a.id, a);
      }
    }
  }

  return {
    msgUpserts: [...msgMap.values()],
    activityUpserts: [...actMap.values()],
    previewUpdates: [...previewMap.values()],
    convUpdatedAt,
    unreadConvIds,
  };
}

/**
 * Monotonic server stream seq (SQLite events rowid) + per-conversation/per-project generation tokens.
 * Snapshot rule: apply snapshot rows first, then stream upserts received with seq > startSeq (in seq order)
 * for that conversation by ID so intervening stream events always win over an older in-flight snapshot.
 */
export class ChatStreamCoordinator {
  private readonly convGens = new Map<string, number>();
  private readonly projectGens = new Map<string, number>();
  private msgLog: Array<{ seq: number; m: Message }> = [];
  private actLog: Array<{ seq: number; a: Activity }> = [];
  lastStreamSeq = 0;
  private activeConversationId: string | null = null;
  private activeProjectId: string | null = null;

  recordEvents(events: readonly UiStreamEvent[]): void {
    for (const ev of events) {
      if (typeof ev.seq === 'number' && ev.seq > this.lastStreamSeq) this.lastStreamSeq = ev.seq;
      if (ev.kind === 'message_upsert') {
        this.msgLog.push({ seq: ev.seq, m: ev.data as Message });
      } else if (ev.kind === 'activity_upsert') {
        this.actLog.push({ seq: ev.seq, a: ev.data as Activity });
      }
    }
    if (this.msgLog.length > STREAM_REPLAY_CAP) this.msgLog.splice(0, this.msgLog.length - Math.floor(STREAM_REPLAY_CAP * 0.75));
    if (this.actLog.length > STREAM_REPLAY_CAP) this.actLog.splice(0, this.actLog.length - Math.floor(STREAM_REPLAY_CAP * 0.75));
  }

  beginConversationRequest(conversationId: string): ConversationLoadToken {
    this.activeConversationId = conversationId;
    const gen = (this.convGens.get(conversationId) ?? 0) + 1;
    this.convGens.set(conversationId, gen);
    return { conversationId, gen, startSeq: this.lastStreamSeq };
  }

  getConversationGen(conversationId: string): number {
    return this.convGens.get(conversationId) ?? 0;
  }

  isConversationRequestCurrent(tok: ConversationLoadToken): boolean {
    return this.activeConversationId === tok.conversationId && this.convGens.get(tok.conversationId) === tok.gen;
  }

  setActiveConversation(conversationId: string | null): void {
    this.activeConversationId = conversationId;
  }

  invalidateAllConversations(): void {
    for (const k of this.convGens.keys()) this.convGens.set(k, (this.convGens.get(k) ?? 0) + 1);
  }

  beginProjectRequest(projectId: string): ProjectLoadToken {
    this.activeProjectId = projectId;
    const gen = (this.projectGens.get(projectId) ?? 0) + 1;
    this.projectGens.set(projectId, gen);
    return { projectId, gen };
  }

  isProjectRequestCurrent(tok: ProjectLoadToken): boolean {
    return this.activeProjectId === tok.projectId && this.projectGens.get(tok.projectId) === tok.gen;
  }

  reconcileMessages(tok: ConversationLoadToken, snapshot: Message[]): Message[] {
    const intervening: Array<{ seq: number; m: Message }> = [];
    for (const e of this.msgLog) if (e.seq > tok.startSeq && e.m.conversationId === tok.conversationId) intervening.push(e);
    if (!intervening.length) return snapshot;
    intervening.sort((a, b) => a.seq - b.seq);
    return mergeUpsertsById(snapshot, intervening.map((e) => e.m));
  }

  reconcileActivities(tok: ConversationLoadToken, snapshot: Activity[]): Activity[] {
    const intervening: Array<{ seq: number; a: Activity }> = [];
    for (const e of this.actLog) if (e.seq > tok.startSeq && e.a.conversationId === tok.conversationId) intervening.push(e);
    if (!intervening.length) return snapshot;
    intervening.sort((a, b) => a.seq - b.seq);
    return mergeUpsertsById(snapshot, intervening.map((e) => e.a));
  }
}
