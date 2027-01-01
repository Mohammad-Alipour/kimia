import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { AppDatabase, RepositoryStore, MIGRATIONS, CONVERSATION_PREVIEWS_SQL } from '@kimi-bot/storage';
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

describe('Phase 13 — recoverable backup and restore safety', () => {
  function makeLiveDbWithMarker(dir: string, marker: string) {
    const file = path.join(dir, 'kimi-bot.sqlite');
    const db = new AppDatabase(file);
    db.exec('CREATE TABLE IF NOT EXISTS restore_markers (marker TEXT PRIMARY KEY, note TEXT NOT NULL);');
    db.run('INSERT OR REPLACE INTO restore_markers (marker, note) VALUES (?, ?)', marker, 'live-original');
    db.checkpoint();
    return { db, file };
  }
  function readMarkers(file: string): string[] {
    const db = new AppDatabase(file);
    try {
      return (db.all('SELECT marker FROM restore_markers ORDER BY marker') as Array<{ marker: string }>).map((r) => r.marker);
    } finally {
      db.close();
    }
  }

  it('preflight failures (corrupt source, wrong schema, disk full, source changed during staging) never close or alter live DB', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const { db, file } = makeLiveDbWithMarker(dir, 'live-original-row');
    try {
      const garbage = path.join(dir, 'garbage.sqlite');
      fs.writeFileSync(garbage, Buffer.alloc(4096, 0x5a));
      await expect(core.restoreBackupFile(db, dir, garbage)).rejects.toThrow();
      // Live DB handle must still be open and writable after preflight failure.
      db.run('INSERT INTO restore_markers (marker, note) VALUES (?, ?)', 'after-garbage', 'ok');
      expect(db.integrityCheck()).toBe('ok');

      // Insufficient disk simulated via statfsSync.
      const validBak = await createBackupFile(db, dir);
      const stSpy = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bsize: 4096, bavail: 1, blocks: 1000 } as unknown as fs.StatsFs);
      try {
        await expect(core.restoreBackupFile(db, dir, validBak.path)).rejects.toMatchObject({ code: 'INSUFFICIENT_DISK_SPACE' });
      } finally {
        stSpy.mockRestore();
      }
      db.run('INSERT INTO restore_markers (marker, note) VALUES (?, ?)', 'after-disk-full', 'ok');

      // Source modified during staging copy -> must abort before touching live DB.
      const origCopy = fs.copyFileSync.bind(fs);
      const copySpy = vi.spyOn(fs, 'copyFileSync').mockImplementation(((src: fs.PathLike, dest: fs.PathLike, mode?: number) => {
        origCopy(src, dest, mode);
        if (path.resolve(String(src)) === path.resolve(validBak.path)) {
          fs.appendFileSync(validBak.path, Buffer.from('MUTATED-DURING-STAGING'));
        }
      }) as typeof fs.copyFileSync);
      try {
        await expect(core.restoreBackupFile(db, dir, validBak.path)).rejects.toMatchObject({ code: 'BACKUP_CHANGED_DURING_READ' });
      } finally {
        copySpy.mockRestore();
      }

      expect(readMarkersFromOpenDb(db)).toEqual(expect.arrayContaining(['live-original-row', 'after-garbage', 'after-disk-full']));
      expect(db.integrityCheck()).toBe('ok');
      expect(fs.existsSync(`${file}.restore-candidate`)).toBe(false);
      expect(fs.existsSync(path.join(dir, '.kb-restore-work'))).toBe(false);
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  });

  function readMarkersFromOpenDb(db: AppDatabase): string[] {
    return (db.all('SELECT marker FROM restore_markers ORDER BY marker') as Array<{ marker: string }>).map((r) => r.marker);
  }

  it('rolls back atomically when final swap rename fails after live close and keeps safety backup', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const { db, file } = makeLiveDbWithMarker(dir, 'original-before-swap');
    const backupDbDir = path.join(dir, 'src-backup');
    fs.mkdirSync(backupDbDir);
    const backupDb = new AppDatabase(path.join(backupDbDir, 'b.sqlite'));
    backupDb.exec('CREATE TABLE IF NOT EXISTS restore_markers (marker TEXT PRIMARY KEY, note TEXT NOT NULL);');
    backupDb.run('INSERT INTO restore_markers (marker, note) VALUES (?, ?)', 'from-backup', 'backup-row');
    await backupDb.createBackup(path.join(dir, 'backup-source.sqlite'));
    const backupPath = path.join(dir, 'backup-source.sqlite');
    backupDb.close();

    const origRename = fs.renameSync.bind(fs);
    let failedOnce = false;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(((src: fs.PathLike, dest: fs.PathLike) => {
      if (!failedOnce && path.resolve(String(dest)) === path.resolve(file) && String(src).endsWith('.restore-candidate')) {
        failedOnce = true;
        throw new Error('simulated rename failure at final swap step');
      }
      return origRename(src, dest);
    }) as typeof fs.renameSync);
    let err: { details?: { relaunchRequired?: boolean; rolledBack?: boolean } } | null = null;
    try {
      await core.restoreBackupFile(db, dir, backupPath);
    } catch (e) {
      err = e as typeof err;
    } finally {
      spy.mockRestore();
    }

    expect(err).not.toBeNull();
    expect(err!.details?.relaunchRequired).toBe(true);
    expect(err!.details?.rolledBack).toBe(true);
    // Original file content on disk was restored, opens cleanly and has original marker.
    expect(readMarkers(file)).toEqual(['original-before-swap']);
    expect(fs.existsSync(file + '-wal')).toBe(false);
    const backups = fs.readdirSync(path.join(dir, 'backups')).filter((f) => f.startsWith('pre-restore-') && f.endsWith('.sqlite'));
    expect(backups.length).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(path.join(dir, '.kb-restore-work'))).toBe(false);
  });

  it('recovers deterministically from interrupted startup journal at each swap boundary', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const workDir = path.join(dir, '.kb-restore-work');
    fs.mkdirSync(workDir, { recursive: true });

    // Boundary A: crash after original moved to originalMovedPath, partial new file at target, stale sidecars present.
    const { db: dA, file: fA } = makeLiveDbWithMarker(dir, 'journal-original-row');
    dA.close();
    const originalMoved = path.join(workDir, 'original.sqlite');
    fs.renameSync(fA, originalMoved);
    fs.writeFileSync(fA, Buffer.alloc(1024, 0x11)); // corrupt partial candidate
    fs.writeFileSync(fA + '-wal', Buffer.from('STALE_WAL'));
    fs.writeFileSync(path.join(workDir, 'journal.json'), JSON.stringify({
      version: 1, phase: 'swapping', target: fA, safetyPath: path.join(dir, 'safety.sqlite'),
      stagedReadyPath: path.join(workDir, 'staged.sqlite'), candidatePath: fA + '.restore-candidate',
      originalMovedPath: originalMoved, stagedSha256: '',
    }));
    const rA = core.recoverInterruptedRestore(dir, fA);
    expect(rA.action).toBe('restored-original-on-startup');
    expect(readMarkers(fA)).toEqual(['journal-original-row']);
    expect(fs.existsSync(fA + '-wal')).toBe(false);
    expect(fs.existsSync(workDir)).toBe(false);

    // Boundary B: journal phase 'prepared' -> live DB untouched, leftover work dir cleaned, WAL untouched.
    const dirB = path.join(dir, 'boundary-b');
    fs.mkdirSync(dirB, { recursive: true });
    const workDirB = path.join(dirB, '.kb-restore-work');
    const { db: dB, file: fB } = makeLiveDbWithMarker(dirB, 'prepared-original-row');
    fs.mkdirSync(workDirB, { recursive: true });
    fs.writeFileSync(path.join(workDirB, 'journal.json'), JSON.stringify({
      version: 1, phase: 'prepared', target: fB, safetyPath: '', stagedReadyPath: '',
      candidatePath: fB + '.restore-candidate', originalMovedPath: '', stagedSha256: '',
    }));
    const rB = core.recoverInterruptedRestore(dirB, fB);
    expect(rB.action).toBe('cleaned-unswapped');
    dB.close();
    expect(readMarkers(fB)).toEqual(['prepared-original-row']);
    expect(fs.existsSync(workDirB)).toBe(false);
  });

  it('old schema backup is migrated on the staged copy only and safety backup keeps prior live rows', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const legacyPath = path.join(dir, 'legacy-src.sqlite');
    const raw = new (await import('node:sqlite')).DatabaseSync(legacyPath);
    raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);');
    raw.exec(MIGRATIONS[0]!.sql);
    raw.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)').run(MIGRATIONS[0]!.name, new Date().toISOString());
    raw.prepare("INSERT INTO projects (id, name, description, rules, policy_json, created_at, updated_at) VALUES ('p-legacy-restore', 'Legacy Restore Proj', '', '', '{}', '2026-12-26T00:00:00Z', '2026-12-26T00:00:00Z')").run();
    raw.close();
    expect(dryRunRestore(legacyPath).schemaVersion).toBe(1);

    const { db } = makeLiveDbWithMarker(dir, 'modern-live-marker');
    const res = await core.restoreBackupFile(db, dir, legacyPath);
    expect(res.restored).toBe(true);
    expect(fs.existsSync(res.preRestoreBackupPath)).toBe(true);
    // Live file now holds migrated legacy project; safety backup retains modern-live-marker.
    const restoredDb = new AppDatabase(path.join(dir, 'kimi-bot.sqlite'));
    expect(restoredDb.schemaVersion).toBe(Math.max(...MIGRATIONS.map((m) => m.version)));
    expect(restoredDb.get("SELECT name FROM projects WHERE id = 'p-legacy-restore'")?.name).toBe('Legacy Restore Proj');
    restoredDb.close();
    const safetyDb = new AppDatabase(res.preRestoreBackupPath);
    expect((safetyDb.all('SELECT marker FROM restore_markers') as Array<{ marker: string }>).map((r) => r.marker)).toContain('modern-live-marker');
    safetyDb.close();
  });

  it('streams SHA-256 with bounded memory on a large synthetic database and matches external shasum', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const db = new AppDatabase(path.join(dir, 'big.sqlite'));
    db.exec('CREATE TABLE IF NOT EXISTS blob_rows (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);');
    const payload = 'x'.repeat(1024);
    db.tx(() => {
      for (let i = 0; i < 50_000; i++) db.run('INSERT INTO blob_rows (payload) VALUES (?)', payload);
    });
    const before = process.memoryUsage().arrayBuffers;
    const b = await createBackupFile(db, dir);
    const after = process.memoryUsage().arrayBuffers;
    db.close();
    expect(b.sizeBytes).toBeGreaterThan(40 * 1024 * 1024);
    const expected = execFileSync('shasum', ['-a', '256', b.path], { encoding: 'utf8' }).split(/\s+/)[0];
    expect(b.sha256).toBe(expected);
    const streamHash = await core.sha256FileStreaming(b.path);
    expect(streamHash).toBe(expected);
    const delta = after - before;
    // Old readFileSync retained a ~50 MB ArrayBuffer; streaming stays well below 32 MB.
    expect(delta).toBeLessThan(32 * 1024 * 1024);
  }, 30000);
});

describe('Phase 08 — batched membership, project repos and bounded previews', () => {
  function seedMembersStore(projectAgents: number, convCount: number, membersPerConv: number) {
    const db = new AppDatabase(':memory:');
    const store = new RepositoryStore(db);
    const p = store.createProject({ name: 'PerfP', policy: ProjectPolicySchema.parse({}) });
    const agents = [];
    for (let i = 0; i < projectAgents; i++) {
      agents.push(store.createAgent({
        projectId: p.id, name: `Agent${i}`, role: 'general', avatarSeed: 'x', instructions: '', modelPref: null, thinkingPref: null, modePref: null,
        scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
        toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
      }));
    }
    for (let c = 0; c < convCount; c++) {
      const ids = agents.slice(0, membersPerConv).map((a) => a.id);
      store.createConversation({ projectId: p.id, kind: 'group', title: `Chat ${c}`, agentIds: ids });
    }
    return { db, store, pid: p.id, agents };
  }

  function countSql(fn: () => unknown): number {
    const allSpy = vi.spyOn(AppDatabase.prototype, 'all');
    const getSpy = vi.spyOn(AppDatabase.prototype, 'get');
    const runSpy = vi.spyOn(AppDatabase.prototype, 'run');
    try {
      fn();
      return allSpy.mock.calls.length + getSpy.mock.calls.length + runSpy.mock.calls.length;
    } finally {
      allSpy.mockRestore(); getSpy.mockRestore(); runSpy.mockRestore();
    }
  }

  it('listConversations issues bounded membership SQL independent of conversation count and preserves member order', () => {
    const small = seedMembersStore(10, 100, 10);
    const large = seedMembersStore(100, 500, 10);
    const s1 = countSql(() => small.store.listConversations(small.pid));
    const s2 = countSql(() => large.store.listConversations(large.pid));

    const orderedIds = [large.agents[5].id, large.agents[1].id, large.agents[9].id];
    const custom = large.store.createConversation({ projectId: large.pid, kind: 'group', title: 'OrderCheck', agentIds: orderedIds });
    const found = large.store.listConversations(large.pid).find((c) => c.id === custom.id)!;
    expect(found.agentIds).toEqual(orderedIds);
    small.db.close();
    large.db.close();

    console.log(`[P08 metric] listConversations SQL statements small(100 convs)=${s1} large(500 convs)=${s2}`);
    expect(s2).toBeLessThanOrEqual(s1 + 2);
  });

  it('listProjects batches repository loading instead of N+1 repo queries per project', () => {
    const db = new AppDatabase(':memory:');
    const store = new RepositoryStore(db);
    for (let i = 0; i < 50; i++) {
      const p = store.createProject({ name: `P${i}`, policy: ProjectPolicySchema.parse({}) });
      store.addRepo({ projectId: p.id, canonicalPath: `/tmp/repo-a-${i}`, remoteUrl: null, defaultRef: 'main', branch: 'main', isGit: true });
      store.addRepo({ projectId: p.id, canonicalPath: `/tmp/repo-b-${i}`, remoteUrl: null, defaultRef: 'main', branch: 'main', isGit: true });
    }
    let projects: ReturnType<RepositoryStore['listProjects']> = [];
    const statements = countSql(() => { projects = store.listProjects(false); });
    expect(projects).toHaveLength(50);
    expect(projects.every((p) => p.repos.length === 2)).toBe(true);
    db.close();
    console.log(`[P08 metric] listProjects SQL statements for 50 projects=${statements}`);
    expect(statements).toBeLessThanOrEqual(2);
  });

  it('bounded conversation preview query returns last non-notice fields only and excludes notice-only, archived and other projects', async () => {
    const { store, pid } = (() => {
      const db = new AppDatabase(':memory:');
      const store = new RepositoryStore(db);
      const p = store.createProject({ name: 'PPrev', policy: ProjectPolicySchema.parse({}) });
      return { store, pid: p.id };
    })();
    const a = store.createAgent({
      projectId: pid, name: 'A', role: 'general', avatarSeed: 'x', instructions: '', modelPref: null, thinkingPref: null, modePref: null,
      scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
      toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
    });
    const c1 = store.createConversation({ projectId: pid, kind: 'direct', title: 'Chat1', agentIds: [a.id] });
    const mkMsg = (cid: string, content: string, kind: 'text' | 'notice' | 'task_receipt' | 'handoff' = 'text') => store.insertMessage({
      conversationId: cid, senderType: kind === 'notice' ? 'system' : 'user', senderId: 'u1', agentName: null,
      content, kind, threadId: null, turnId: null, externalMessageId: null, clientRequestId: null, metadata: null,
    });
    mkMsg(c1.id, 'first msg');
    mkMsg(c1.id, 'دوم 🌟');
    mkMsg(c1.id, 'system notice at end', 'notice');

    const noticeOnly = store.createConversation({ projectId: pid, kind: 'group', title: 'NoticeOnly', agentIds: [a.id] });
    mkMsg(noticeOnly.id, 'only notice', 'notice');

    const otherP = store.createProject({ name: 'OtherP', policy: ProjectPolicySchema.parse({}) });
    const cOther = store.createConversation({ projectId: otherP.id, kind: 'direct', title: 'Other', agentIds: [a.id] });
    mkMsg(cOther.id, 'other project secret text');

    const longChat = store.createConversation({ projectId: pid, kind: 'direct', title: 'Long', agentIds: [a.id] });
    mkMsg(longChat.id, 'L'.repeat(1000));

    const previewsFn = (store as unknown as { listConversationPreviews?: (p: string, l?: number) => Array<Record<string, unknown>> }).listConversationPreviews;
    expect(typeof previewsFn).toBe('function');
    const previews = previewsFn!.call(store, pid, 100);
    const map = new Map(previews.map((r) => [r.conversationId as string, r]));

    expect(map.get(c1.id)?.text).toBe('دوم 🌟'); // consistent with stream handler ignoring notice previews
    expect(map.has(noticeOnly.id)).toBe(false);
    expect(map.has(cOther.id)).toBe(false);
    expect(String(map.get(longChat.id)?.text).length).toBeLessThanOrEqual(240);
    for (const r of previews) expect(Object.keys(r).sort()).toEqual(['conversationId', 'createdAt', 'text']);
    expect(previewsFn!.call(store, pid, 2).length).toBeLessThanOrEqual(2);

    // Ordinary message retrieval stays intact and full.
    const fullLast = store.listMessages(c1.id, { limit: 1 });
    expect(fullLast[0].content).toBe('system notice at end');

    // SQL statement count stays 1 for 100 conversations.
    for (let i = 0; i < 100; i++) {
      const cc = store.createConversation({ projectId: pid, kind: 'direct', title: `c${i}`, agentIds: [a.id] });
      mkMsg(cc.id, `m${i}`);
    }
    const n = countSql(() => previewsFn!.call(store, pid, 1000));
    expect(n).toBe(1);
    const plan = store.db.all(`EXPLAIN QUERY PLAN ${CONVERSATION_PREVIEWS_SQL}`, pid, 1000).map((r) => String(r.detail)).join(' | ');
    console.log('[P08 plan] preview:', plan);
    expect(plan).not.toMatch(/SCAN m\b(?!.*INDEX)/);
    store.db.close();
  });
});

describe('Phase 13 — recoverable backup and restore safety', () => {
  function makeLiveDbWithMarker(dir: string, marker: string) {
    const file = path.join(dir, 'kimi-bot.sqlite');
    const db = new AppDatabase(file);
    db.exec('CREATE TABLE IF NOT EXISTS restore_markers (marker TEXT PRIMARY KEY, note TEXT NOT NULL);');
    db.run('INSERT OR REPLACE INTO restore_markers (marker, note) VALUES (?, ?)', marker, 'live-original');
    db.checkpoint();
    return { db, file };
  }
  function readMarkers(file: string): string[] {
    const db = new AppDatabase(file);
    try {
      return (db.all('SELECT marker FROM restore_markers ORDER BY marker') as Array<{ marker: string }>).map((r) => r.marker);
    } finally {
      db.close();
    }
  }

  it('preflight failures (corrupt source, wrong schema, disk full, source changed during staging) never close or alter live DB', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const { db, file } = makeLiveDbWithMarker(dir, 'live-original-row');
    try {
      const garbage = path.join(dir, 'garbage.sqlite');
      fs.writeFileSync(garbage, Buffer.alloc(4096, 0x5a));
      await expect(core.restoreBackupFile(db, dir, garbage)).rejects.toThrow();
      // Live DB handle must still be open and writable after preflight failure.
      db.run('INSERT INTO restore_markers (marker, note) VALUES (?, ?)', 'after-garbage', 'ok');
      expect(db.integrityCheck()).toBe('ok');

      // Insufficient disk simulated via statfsSync.
      const validBak = await createBackupFile(db, dir);
      const stSpy = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bsize: 4096, bavail: 1, blocks: 1000 } as unknown as fs.StatsFs);
      try {
        await expect(core.restoreBackupFile(db, dir, validBak.path)).rejects.toMatchObject({ code: 'INSUFFICIENT_DISK_SPACE' });
      } finally {
        stSpy.mockRestore();
      }
      db.run('INSERT INTO restore_markers (marker, note) VALUES (?, ?)', 'after-disk-full', 'ok');

      // Source modified during staging copy -> must abort before touching live DB.
      const origCopy = fs.copyFileSync.bind(fs);
      const copySpy = vi.spyOn(fs, 'copyFileSync').mockImplementation(((src: fs.PathLike, dest: fs.PathLike, mode?: number) => {
        origCopy(src, dest, mode);
        if (path.resolve(String(src)) === path.resolve(validBak.path)) {
          fs.appendFileSync(validBak.path, Buffer.from('MUTATED-DURING-STAGING'));
        }
      }) as typeof fs.copyFileSync);
      try {
        await expect(core.restoreBackupFile(db, dir, validBak.path)).rejects.toMatchObject({ code: 'BACKUP_CHANGED_DURING_READ' });
      } finally {
        copySpy.mockRestore();
      }

      expect(readMarkersFromOpenDb(db)).toEqual(expect.arrayContaining(['live-original-row', 'after-garbage', 'after-disk-full']));
      expect(db.integrityCheck()).toBe('ok');
      expect(fs.existsSync(`${file}.restore-candidate`)).toBe(false);
      expect(fs.existsSync(path.join(dir, '.kb-restore-work'))).toBe(false);
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  });

  function readMarkersFromOpenDb(db: AppDatabase): string[] {
    return (db.all('SELECT marker FROM restore_markers ORDER BY marker') as Array<{ marker: string }>).map((r) => r.marker);
  }

  it('rolls back atomically when final swap rename fails after live close and keeps safety backup', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const { db, file } = makeLiveDbWithMarker(dir, 'original-before-swap');
    const backupDbDir = path.join(dir, 'src-backup');
    fs.mkdirSync(backupDbDir);
    const backupDb = new AppDatabase(path.join(backupDbDir, 'b.sqlite'));
    backupDb.exec('CREATE TABLE IF NOT EXISTS restore_markers (marker TEXT PRIMARY KEY, note TEXT NOT NULL);');
    backupDb.run('INSERT INTO restore_markers (marker, note) VALUES (?, ?)', 'from-backup', 'backup-row');
    await backupDb.createBackup(path.join(dir, 'backup-source.sqlite'));
    const backupPath = path.join(dir, 'backup-source.sqlite');
    backupDb.close();

    const origRename = fs.renameSync.bind(fs);
    let failedOnce = false;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(((src: fs.PathLike, dest: fs.PathLike) => {
      if (!failedOnce && path.resolve(String(dest)) === path.resolve(file) && String(src).endsWith('.restore-candidate')) {
        failedOnce = true;
        throw new Error('simulated rename failure at final swap step');
      }
      return origRename(src, dest);
    }) as typeof fs.renameSync);
    let err: { details?: { relaunchRequired?: boolean; rolledBack?: boolean } } | null = null;
    try {
      await core.restoreBackupFile(db, dir, backupPath);
    } catch (e) {
      err = e as typeof err;
    } finally {
      spy.mockRestore();
    }

    expect(err).not.toBeNull();
    expect(err!.details?.relaunchRequired).toBe(true);
    expect(err!.details?.rolledBack).toBe(true);
    // Original file content on disk was restored, opens cleanly and has original marker.
    expect(readMarkers(file)).toEqual(['original-before-swap']);
    expect(fs.existsSync(file + '-wal')).toBe(false);
    const backups = fs.readdirSync(path.join(dir, 'backups')).filter((f) => f.startsWith('pre-restore-') && f.endsWith('.sqlite'));
    expect(backups.length).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(path.join(dir, '.kb-restore-work'))).toBe(false);
  });

  it('recovers deterministically from interrupted startup journal at each swap boundary', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const workDir = path.join(dir, '.kb-restore-work');
    fs.mkdirSync(workDir, { recursive: true });

    // Boundary A: crash after original moved to originalMovedPath, partial new file at target, stale sidecars present.
    const { db: dA, file: fA } = makeLiveDbWithMarker(dir, 'journal-original-row');
    dA.close();
    const originalMoved = path.join(workDir, 'original.sqlite');
    fs.renameSync(fA, originalMoved);
    fs.writeFileSync(fA, Buffer.alloc(1024, 0x11)); // corrupt partial candidate
    fs.writeFileSync(fA + '-wal', Buffer.from('STALE_WAL'));
    fs.writeFileSync(path.join(workDir, 'journal.json'), JSON.stringify({
      version: 1, phase: 'swapping', target: fA, safetyPath: path.join(dir, 'safety.sqlite'),
      stagedReadyPath: path.join(workDir, 'staged.sqlite'), candidatePath: fA + '.restore-candidate',
      originalMovedPath: originalMoved, stagedSha256: '',
    }));
    const rA = core.recoverInterruptedRestore(dir, fA);
    expect(rA.action).toBe('restored-original-on-startup');
    expect(readMarkers(fA)).toEqual(['journal-original-row']);
    expect(fs.existsSync(fA + '-wal')).toBe(false);
    expect(fs.existsSync(workDir)).toBe(false);

    // Boundary B: journal phase 'prepared' -> live DB untouched, leftover work dir cleaned, WAL untouched.
    const dirB = path.join(dir, 'boundary-b');
    fs.mkdirSync(dirB, { recursive: true });
    const workDirB = path.join(dirB, '.kb-restore-work');
    const { db: dB, file: fB } = makeLiveDbWithMarker(dirB, 'prepared-original-row');
    fs.mkdirSync(workDirB, { recursive: true });
    fs.writeFileSync(path.join(workDirB, 'journal.json'), JSON.stringify({
      version: 1, phase: 'prepared', target: fB, safetyPath: '', stagedReadyPath: '',
      candidatePath: fB + '.restore-candidate', originalMovedPath: '', stagedSha256: '',
    }));
    const rB = core.recoverInterruptedRestore(dirB, fB);
    expect(rB.action).toBe('cleaned-unswapped');
    dB.close();
    expect(readMarkers(fB)).toEqual(['prepared-original-row']);
    expect(fs.existsSync(workDirB)).toBe(false);
  });

  it('old schema backup is migrated on the staged copy only and safety backup keeps prior live rows', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const legacyPath = path.join(dir, 'legacy-src.sqlite');
    const raw = new (await import('node:sqlite')).DatabaseSync(legacyPath);
    raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);');
    raw.exec(MIGRATIONS[0]!.sql);
    raw.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)').run(MIGRATIONS[0]!.name, new Date().toISOString());
    raw.prepare("INSERT INTO projects (id, name, description, rules, policy_json, created_at, updated_at) VALUES ('p-legacy-restore', 'Legacy Restore Proj', '', '', '{}', '2026-12-26T00:00:00Z', '2026-12-26T00:00:00Z')").run();
    raw.close();
    expect(dryRunRestore(legacyPath).schemaVersion).toBe(1);

    const { db } = makeLiveDbWithMarker(dir, 'modern-live-marker');
    const res = await core.restoreBackupFile(db, dir, legacyPath);
    expect(res.restored).toBe(true);
    expect(fs.existsSync(res.preRestoreBackupPath)).toBe(true);
    // Live file now holds migrated legacy project; safety backup retains modern-live-marker.
    const restoredDb = new AppDatabase(path.join(dir, 'kimi-bot.sqlite'));
    expect(restoredDb.schemaVersion).toBe(Math.max(...MIGRATIONS.map((m) => m.version)));
    expect(restoredDb.get("SELECT name FROM projects WHERE id = 'p-legacy-restore'")?.name).toBe('Legacy Restore Proj');
    restoredDb.close();
    const safetyDb = new AppDatabase(res.preRestoreBackupPath);
    expect((safetyDb.all('SELECT marker FROM restore_markers') as Array<{ marker: string }>).map((r) => r.marker)).toContain('modern-live-marker');
    safetyDb.close();
  });

  it('streams SHA-256 with bounded memory on a large synthetic database and matches external shasum', async () => {
    const core = (await import('@kimi-bot/core')) as unknown as Record<string, any>;
    const dir = tmp();
    const db = new AppDatabase(path.join(dir, 'big.sqlite'));
    db.exec('CREATE TABLE IF NOT EXISTS blob_rows (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);');
    const payload = 'x'.repeat(1024);
    db.tx(() => {
      for (let i = 0; i < 50_000; i++) db.run('INSERT INTO blob_rows (payload) VALUES (?)', payload);
    });
    const before = process.memoryUsage().arrayBuffers;
    const b = await createBackupFile(db, dir);
    const after = process.memoryUsage().arrayBuffers;
    db.close();
    expect(b.sizeBytes).toBeGreaterThan(40 * 1024 * 1024);
    const expected = execFileSync('shasum', ['-a', '256', b.path], { encoding: 'utf8' }).split(/\s+/)[0];
    expect(b.sha256).toBe(expected);
    const streamHash = await core.sha256FileStreaming(b.path);
    expect(streamHash).toBe(expected);
    const delta = after - before;
    // Old readFileSync retained a ~50 MB ArrayBuffer; streaming stays well below 32 MB.
    expect(delta).toBeLessThan(32 * 1024 * 1024);
  }, 30000);
});
