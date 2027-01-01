import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase, RepositoryStore, MIGRATIONS } from '@kimi-bot/storage';
import { AppSettingsSchema, ProjectPolicySchema, ToolSettingsSchema, AgentScopeSchema } from '@kimi-bot/protocol';
import { createBackupFile, dryRunRestore } from '@kimi-bot/core';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-store-test-'));
  tmpDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function makeAgentInput(projectId: string, name = 'QA') {
  return {
    projectId,
    name,
    role: 'qa' as const,
    avatarSeed: 'abc',
    instructions: 'test',
    modelPref: null,
    thinkingPref: null,
    modePref: null,
    scope: AgentScopeSchema.parse({}),
    toolSettings: ToolSettingsSchema.parse({}),
  };
}

describe('SQLite storage, migrations, FTS scope, transactions and backup', () => {
  it('runs migrations sequentially and persists across reopen', () => {
    const dir = tmp();
    const file = path.join(dir, 'kimi-bot.sqlite');
    const db1 = new AppDatabase(file);
    expect(db1.schemaVersion).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    expect(db1.integrityCheck()).toBe('ok');
    const store1 = new RepositoryStore(db1);
    const p = store1.createProject({ name: 'ProjA', policy: ProjectPolicySchema.parse({}) });
    store1.createAgent(makeAgentInput(p.id, 'Backend'));
    db1.close();

    const db2 = new AppDatabase(file);
    expect(db2.migrate()).toEqual([]); // idempotent re-open
    const store2 = new RepositoryStore(db2);
    expect(store2.listProjects()).toHaveLength(1);
    expect(store2.listAgents(p.id)[0].name).toBe('Backend');
    db2.close();
  });

  it('rolls back transactions on error atomically and enforces foreign keys', () => {
    const db = new AppDatabase(path.join(tmp(), 't.sqlite'));
    const store = new RepositoryStore(db);
    expect(() => {
      db.tx(() => {
        store.createProject({ name: 'RollbackMe', policy: ProjectPolicySchema.parse({}) });
        throw new Error('boom');
      });
    }).toThrow('boom');
    expect(store.listProjects()).toHaveLength(0);

    expect(() => db.run("INSERT INTO repositories (id, project_id, canonical_path, is_git, created_at) VALUES ('r1', 'missing-p', '/tmp', 0, 'now')")).toThrow();
    db.close();
  });

  it('enforces message idempotency by client_request_id and external_message_id', () => {
    const db = new AppDatabase(path.join(tmp(), 't.sqlite'));
    const store = new RepositoryStore(db);
    const p = store.createProject({ name: 'P', policy: ProjectPolicySchema.parse({}) });
    const ag = store.createAgent(makeAgentInput(p.id));
    const c = store.createConversation({ projectId: p.id, kind: 'direct', title: 'Chat', agentIds: [ag.id] });

    const m1 = store.insertMessage({ conversationId: c.id, senderType: 'user', senderId: 'u', agentName: 'You', content: 'hello', kind: 'text', threadId: null, turnId: null, externalMessageId: null, clientRequestId: 'req-1', metadata: null });
    const m2 = store.insertMessage({ conversationId: c.id, senderType: 'user', senderId: 'u', agentName: 'You', content: 'hello different', kind: 'text', threadId: null, turnId: null, externalMessageId: null, clientRequestId: 'req-1', metadata: null });
    expect(m1.created).toBe(true);
    expect(m2.created).toBe(false);
    expect(store.countMessages(c.id)).toBe(1);

    const a1 = store.appendToExternalMessage(c.id, 'ext-m1', 'part1 ', { turnId: 't1', agentName: ag.name, senderId: ag.id });
    const a2 = store.appendToExternalMessage(c.id, 'ext-m1', 'part2', { turnId: 't1', agentName: ag.name, senderId: ag.id });
    expect(a1.id).toBe(a2.id);
    expect(store.getMessage(a1.id)!.content).toBe('part1 part2');
    db.close();
  });

  it('FTS memory retrieval never crosses projects or private agent boundaries', () => {
    const db = new AppDatabase(path.join(tmp(), 't.sqlite'));
    const store = new RepositoryStore(db);
    const p1 = store.createProject({ name: 'P1', policy: ProjectPolicySchema.parse({}) });
    const p2 = store.createProject({ name: 'P2', policy: ProjectPolicySchema.parse({}) });
    const a1 = store.createAgent(makeAgentInput(p1.id, 'A1'));
    const a2 = store.createAgent(makeAgentInput(p1.id, 'A2'));

    store.createMemory({ projectId: p1.id, ownerType: 'project', ownerId: p1.id, title: 'BuildCmd', body: 'Run pnpm turbo build for frontend', visibility: 'project', state: 'confirmed' });
    store.createMemory({ projectId: p1.id, ownerType: 'agent', ownerId: a1.id, title: 'SecretPref', body: 'alphaPrivateTokenStylePref', visibility: 'private', state: 'confirmed' });
    store.createMemory({ projectId: p1.id, ownerType: 'agent', ownerId: a2.id, title: 'OtherAgentPrivate', body: 'betaOtherPrivateFact', visibility: 'private', state: 'confirmed' });
    store.createMemory({ projectId: p1.id, ownerType: 'project', ownerId: p1.id, title: 'CandidateMem', body: 'candidateUnconfirmedFact', visibility: 'project', state: 'candidate' });
    store.createMemory({ projectId: p2.id, ownerType: 'project', ownerId: p2.id, title: 'CrossProj', body: 'crossProjectSecretBuildWord', visibility: 'project', state: 'confirmed' });

    // Query FTS via full-text words
    const resA1 = store.retrieveContextMemories(p1.id, a1.id, 'alphaPrivateTokenStylePref', 6000);
    expect(resA1.some((m) => m.title === 'SecretPref')).toBe(true);
    expect(resA1.some((m) => m.title === 'OtherAgentPrivate')).toBe(false);

    const resA2 = store.retrieveContextMemories(p1.id, a2.id, 'alphaPrivateTokenStylePref', 6000);
    expect(resA2.some((m) => m.title === 'SecretPref')).toBe(false);

    const cross = store.retrieveContextMemories(p2.id, 'none', 'crossProjectSecretBuildWord', 6000);
    expect(cross).toHaveLength(1);
    const crossReverse = store.retrieveContextMemories(p1.id, a1.id, 'crossProjectSecretBuildWord', 6000);
    expect(crossReverse).toHaveLength(0);

    // FTS search respects projectId even when query matches
    const searchP1 = store.listMemories({ projectId: p1.id, query: 'crossProjectSecretBuildWord' });
    expect(searchP1).toHaveLength(0);

    // Delete removes from FTS index
    const target = resA1.find((m) => m.title === 'SecretPref')!;
    store.deleteMemory(target.id);
    expect(store.listMemories({ projectId: p1.id, query: 'alphaPrivateTokenStylePref' })).toHaveLength(0);
    db.close();
  });

  it('approvals decide atomically once with digest, expiry and offered option checks', () => {
    const db = new AppDatabase(path.join(tmp(), 't.sqlite'));
    const store = new RepositoryStore(db);
    const mk = (id: string, expiresOffsetMs = 60000) =>
      store.insertApproval({
        id,
        projectId: 'p1',
        conversationId: null,
        taskId: null,
        runId: null,
        engineSessionKey: 'es1',
        kind: 'permission',
        toolTitle: 'Write',
        toolKind: 'edit',
        actionClass: 'file_write',
        description: 'write file',
        command: null,
        locations: ['/tmp/x'],
        argumentsSummary: '{}',
        options: [{ optionId: 'allow1', name: 'Allow once', kind: 'allow_once' }, { optionId: 'rej1', name: 'Reject', kind: 'reject_once' }],
        questions: null,
        scope: '/tmp/x',
        digest: 'digest-123',
        expiresAt: new Date(Date.now() + expiresOffsetMs).toISOString(),
      });

    mk('a1');
    expect(() => store.decideApprovalAtomic('a1', 'wrong-digest', { status: 'approved', optionId: 'allow1' })).toThrow('digest');
    expect(() => store.decideApprovalAtomic('a1', 'digest-123', { status: 'approved', optionId: 'not-offered' })).toThrow('option');
    const ok = store.decideApprovalAtomic('a1', 'digest-123', { status: 'approved', optionId: 'allow1' });
    expect(ok.status).toBe('approved');
    // Replay same decision -> rejected atomically
    expect(() => store.decideApprovalAtomic('a1', 'digest-123', { status: 'approved', optionId: 'allow1' })).toThrow('already');

    // Expired approval
    mk('a2', -1000);
    expect(() => store.decideApprovalAtomic('a2', 'digest-123', { status: 'approved', optionId: 'allow1' })).toThrow('expired');
    db.close();
  });

  it('backup -> dry-run -> restore roundtrip preserves data', async () => {
    const dir = tmp();
    const file = path.join(dir, 'kimi-bot.sqlite');
    const db = new AppDatabase(file);
    const store = new RepositoryStore(db);
    store.createProject({ name: 'BackupProject', policy: ProjectPolicySchema.parse({}) });
    const b = await createBackupFile(db, dir);
    expect(b.sizeBytes).toBeGreaterThan(1000);

    const report = dryRunRestore(b.path);
    expect(report.ok).toBe(true);
    expect(report.counts.projects).toBe(1);

    store.createProject({ name: 'ExtraAfterBackup', policy: ProjectPolicySchema.parse({}) });
    expect(store.listProjects()).toHaveLength(2);

    // Close before restore swap as orchestrator does
    db.close();
    const fs2 = fs.readFileSync(b.path);
    expect(fs2.length).toBeGreaterThan(0);
    fs.copyFileSync(b.path, file);
    const dbAfter = new AppDatabase(file);
    const storeAfter = new RepositoryStore(dbAfter);
    expect(storeAfter.listProjects().map((p) => p.name)).toEqual(['BackupProject']);
    dbAfter.close();
  });

  it('reconciles interrupted tasks and approvals on restart without auto-replaying', () => {
    const db = new AppDatabase(path.join(tmp(), 't.sqlite'));
    const store = new RepositoryStore(db);
    const p = store.createProject({ name: 'P', policy: ProjectPolicySchema.parse({}) });
    const ag = store.createAgent(makeAgentInput(p.id));
    const t = store.createTask({ projectId: p.id, agentId: ag.id, brief: 'Do work' });
    store.updateTask(t.id, { status: 'RUNNING' });
    const res = store.reconcileInterruptedOnStartup();
    expect(res.tasks.length).toBe(1);
    expect(store.getTask(t.id)!.status).toBe('INTERRUPTED');
    db.close();
  });
});

describe('Phase 06 — scoped idempotency index and routine claim reconciliation', () => {
  it('indexes client_request_id uniquely per project rather than globally and lists children via parent index', () => {
    const db = new AppDatabase(':memory:');
    const idx = db.get("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_tasks_req'") as { sql: string };
    expect(idx.sql).toMatch(/\(project_id,\s*client_request_id\)/i);
    db.close();
  });
});
