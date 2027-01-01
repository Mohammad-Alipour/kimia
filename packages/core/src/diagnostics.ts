import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '@kimi-bot/protocol';
import { AppDatabase, MIGRATIONS, RepositoryStore } from '@kimi-bot/storage';
import { minimalChildEnv } from '@kimi-bot/kimi-adapter';

export interface RestoreDryRunReport {
  ok: boolean;
  backupPath: string;
  sizeBytes: number;
  schemaVersion: number;
  supportedSchemaVersion: number;
  integrity: string;
  counts: Record<string, number>;
  notes: string[];
}

interface RestoreJournal {
  version: 1;
  phase: 'preflight' | 'prepared' | 'swapping' | 'installed-pending-verify';
  target: string;
  safetyPath: string;
  stagedReadyPath: string;
  candidatePath: string;
  originalMovedPath: string;
  stagedSha256: string;
  safetySha256?: string;
}

const COUNT_TABLES = ['projects', 'agents', 'conversations', 'messages', 'tasks', 'memory_entries', 'routines'] as const;

export function maxSupportedSchemaVersion(): number {
  return Math.max(...MIGRATIONS.map((m) => m.version));
}

export async function sha256FileStreaming(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    stream.on('data', (chunk: string | Buffer) => { hash.update(chunk); });
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export const BACKUP_COVERAGE_NOTE = 'Backup covers SQLite database tables and encrypted secret references only; macOS Keychain items themselves, workspace files and external provider sessions are not included.';

export async function createBackupFile(db: AppDatabase, appDataDir: string, customPath?: string): Promise<{ path: string; sha256: string; sizeBytes: number }> {
  const dir = path.join(appDataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = customPath ?? path.join(dir, `kimi-bot-backup-${stamp}.sqlite`);
  if (!dest.endsWith('.sqlite') && !dest.endsWith('.db')) throw new AppError('INVALID_BACKUP_NAME', 'Backup filename must end with .sqlite or .db');
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  await db.createBackup(dest);
  const sha256 = await sha256FileStreaming(dest);
  const sizeBytes = fs.statSync(dest).size;
  return { path: dest, sha256, sizeBytes };
}

function inspectSqliteFile(filePath: string): { integrity: string; schemaVersion: number; counts: Record<string, number> } {
  const rdb = new DatabaseSync(filePath);
  try {
    const integrity = String((rdb.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check);
    let schemaVersion = 0;
    try {
      schemaVersion = Number((rdb.prepare('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations').get() as { v: number }).v);
    } catch {
      schemaVersion = 0;
    }
    const counts: Record<string, number> = {};
    for (const table of COUNT_TABLES) {
      try {
        counts[table] = Number((rdb.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
      } catch {
        counts[table] = 0;
      }
    }
    return { integrity, schemaVersion, counts };
  } finally {
    rdb.close();
  }
}

export function dryRunRestore(backupPath: string): RestoreDryRunReport {
  if (!fs.existsSync(backupPath)) throw new AppError('BACKUP_NOT_FOUND', `Backup file does not exist: ${backupPath}`);
  const st = fs.statSync(backupPath);
  if (!st.isFile() || st.size === 0) throw new AppError('INVALID_BACKUP', 'Backup path is not a non-empty file');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-dryrun-'));
  const tempCopy = path.join(tempDir, 'check.sqlite');
  try {
    fs.copyFileSync(backupPath, tempCopy);
    fs.chmodSync(tempCopy, 0o600);
    const maxSupported = maxSupportedSchemaVersion();
    try {
      const info = inspectSqliteFile(tempCopy);
      const notes: string[] = [];
      if (info.integrity !== 'ok') notes.push(`SQLite integrity_check returned: ${info.integrity}`);
      if (info.schemaVersion > maxSupported) notes.push(`Backup schema version ${info.schemaVersion} is newer than supported ${maxSupported}; restore refused`);
      if (info.schemaVersion < maxSupported) notes.push(`Backup will be migrated from schema v${info.schemaVersion} to v${maxSupported} during restore`);
      notes.push(BACKUP_COVERAGE_NOTE);
      return {
        ok: info.integrity === 'ok' && info.schemaVersion >= 1 && info.schemaVersion <= maxSupported,
        backupPath,
        sizeBytes: st.size,
        schemaVersion: info.schemaVersion,
        supportedSchemaVersion: maxSupported,
        integrity: info.integrity,
        counts: info.counts,
        notes,
      };
    } catch (err) {
      return {
        ok: false,
        backupPath,
        sizeBytes: st.size,
        schemaVersion: 0,
        supportedSchemaVersion: maxSupported,
        integrity: String((err as Error)?.message || 'unreadable SQLite database'),
        counts: {},
        notes: ['Backup file is not a readable SQLite database'],
      };
    }
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function removeSidecars(filePath: string): void {
  for (const suffix of ['-wal', '-shm']) {
    try { fs.rmSync(filePath + suffix, { force: true }); } catch { /* ignore */ }
  }
}

function writeRestoreJournal(workDir: string, journal: RestoreJournal): void {
  fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(workDir, 0o700);
  const finalPath = path.join(workDir, 'journal.json');
  const tmpPath = `${finalPath}.tmp-${process.pid}`;
  const fd = fs.openSync(tmpPath, 'w', 0o600);
  try {
    fs.writeSync(fd, JSON.stringify(journal, null, 2), 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, finalPath);
}

export interface RestoreRecoveryResult {
  recovered: boolean;
  action: 'none' | 'cleaned-orphan-work' | 'cleaned-preflight' | 'cleaned-unswapped' | 'restored-original-on-startup' | 'restored-safety-backup-on-startup';
  detail: string;
}

/**
 * Deterministic startup recovery for an interrupted restore. Never touches live DB/WAL for pre-swap phases.
 * For post-swap phases restores the untouched original snapshot (or confirmed safety backup fallback).
 */
export function recoverInterruptedRestore(_appDataDir: string, targetDbPath: string): RestoreRecoveryResult {
  if (!targetDbPath || targetDbPath === ':memory:') return { recovered: false, action: 'none', detail: 'in-memory or empty target' };
  const target = path.resolve(targetDbPath);
  const workDir = path.join(path.dirname(target), '.kb-restore-work');
  const journalPath = path.join(workDir, 'journal.json');
  const candidatePath = `${target}.restore-candidate`;

  if (!fs.existsSync(journalPath)) {
    const candidateExisted = fs.existsSync(candidatePath);
    const workExisted = fs.existsSync(workDir);
    if (candidateExisted) { try { fs.rmSync(candidatePath, { force: true }); } catch { /* ignore */ } }
    if (workExisted) { try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    return { recovered: candidateExisted || workExisted, action: candidateExisted || workExisted ? 'cleaned-orphan-work' : 'none', detail: 'removed staging leftovers without touching live database' };
  }

  let journal: Partial<RestoreJournal> = {};
  try {
    journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as Partial<RestoreJournal>;
  } catch {
    journal = {};
  }
  const jWorkDir = path.dirname(journalPath);
  const jCandidate = typeof journal.candidatePath === 'string' && journal.candidatePath ? journal.candidatePath : candidatePath;
  const jOriginalMoved = path.join(jWorkDir, 'original.sqlite');
  const jSafety = typeof journal.safetyPath === 'string' && journal.safetyPath ? journal.safetyPath : '';
  const phase = journal.phase;
  const cleanupWorkAndCandidate = () => {
    try { if (fs.existsSync(jCandidate)) fs.rmSync(jCandidate, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(jWorkDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };

  if (phase === 'preflight') {
    cleanupWorkAndCandidate();
    return { recovered: true, action: 'cleaned-preflight', detail: 'interrupted before staging finished; live database was never closed or modified' };
  }
  if (phase === 'prepared') {
    cleanupWorkAndCandidate();
    return { recovered: true, action: 'cleaned-unswapped', detail: 'interrupted before swap; live database was never closed or modified' };
  }

  // Past quiesce/close boundary: sidecars must never be mixed with swapped files.
  removeSidecars(target);
  if (fs.existsSync(jOriginalMoved)) {
    if (fs.existsSync(target)) {
      try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
    }
    fs.renameSync(jOriginalMoved, target);
    fs.chmodSync(target, 0o600);
    cleanupWorkAndCandidate();
    return { recovered: true, action: 'restored-original-on-startup', detail: 'restored untouched original database after interrupted swap' };
  }

  if (!fs.existsSync(target) && jSafety && fs.existsSync(jSafety)) {
    removeSidecars(jSafety);
    fs.copyFileSync(jSafety, target);
    fs.chmodSync(target, 0o600);
    cleanupWorkAndCandidate();
    return { recovered: true, action: 'restored-safety-backup-on-startup', detail: 'target missing after interrupted swap; restored from confirmed pre-restore backup' };
  }

  cleanupWorkAndCandidate();
  return { recovered: true, action: 'cleaned-unswapped', detail: 'original live database was never moved from target; cleaned leftover staging artifacts' };
}

/**
 * Recoverable restore:
 * 1. Stage source once in a private directory on the target DB volume and validate + migrate THAT copy.
 * 2. Create and verify an online pre-restore safety backup while live DB is still open.
 * 3. Quiesce via opts.prepareQuiesce, close live DB, perform atomic rename swap with fsync journal phases, and verify open.
 * 4. Roll back synchronously to the original DB on any post-close failure; startup recovery handles power loss boundaries.
 */
export async function restoreBackupFile(
  currentDb: AppDatabase,
  appDataDir: string,
  backupPath: string,
  opts?: { prepareQuiesce?: () => Promise<void> },
): Promise<{ restored: true; preRestoreBackupPath: string; sha256: string; sizeBytes: number }> {
  const target = path.resolve(currentDb.filePath);
  if (!target || target === ':memory:') throw new AppError('INVALID_RESTORE_TARGET', 'Cannot restore a file backup onto an in-memory database', { relaunchRequired: false });
  if (!fs.existsSync(backupPath)) throw new AppError('BACKUP_NOT_FOUND', `Backup file does not exist: ${backupPath}`, { relaunchRequired: false });
  const srcStatBefore = fs.statSync(backupPath);
  if (!srcStatBefore.isFile() || srcStatBefore.size === 0) throw new AppError('INVALID_BACKUP', 'Backup path is not a non-empty file', { relaunchRequired: false });

  const workDir = path.join(path.dirname(target), '.kb-restore-work');
  const candidatePath = `${target}.restore-candidate`;
  if (fs.existsSync(path.join(workDir, 'journal.json')) || fs.existsSync(candidatePath) || fs.existsSync(workDir)) {
    recoverInterruptedRestore(appDataDir, target);
  }
  fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(workDir, 0o700);

  const stagedRawPath = path.join(workDir, 'staged-raw.sqlite');
  const stagedReadyPath = path.join(workDir, 'staged.sqlite');
  const originalMovedPath = path.join(workDir, 'original.sqlite');
  const safetyPath = path.join(appDataDir, 'backups', `pre-restore-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.sqlite`);
  const maxSupported = maxSupportedSchemaVersion();
  let liveClosed = false;
  let stagedSha256 = '';

  const journal: RestoreJournal = {
    version: 1,
    phase: 'preflight',
    target,
    safetyPath,
    stagedReadyPath,
    candidatePath,
    originalMovedPath,
    stagedSha256: '',
    safetySha256: '',
  };
  writeRestoreJournal(workDir, journal);

  try {
    // Free-space budget on target volume (staging copy + migration backup + safety backup + margin).
    const stFs = fs.statfsSync(path.dirname(target));
    const freeBytes = Number(stFs.bavail) * Number(stFs.bsize);
    const requiredBytes = srcStatBefore.size * 3 + 64 * 1024 * 1024;
    if (!Number.isFinite(freeBytes) || freeBytes < requiredBytes) {
      throw new AppError('INSUFFICIENT_DISK_SPACE', `Insufficient free disk space to stage and restore backup safely (${freeBytes} free, need at least ${requiredBytes})`, { relaunchRequired: false });
    }

    // Copy source once to private staged file; verify source did not change during copy using streaming SHA-256.
    fs.copyFileSync(backupPath, stagedRawPath);
    fs.chmodSync(stagedRawPath, 0o600);
    const srcStatAfter = fs.statSync(backupPath);
    const [srcHash, stagedRawHash] = await Promise.all([sha256FileStreaming(backupPath), sha256FileStreaming(stagedRawPath)]);
    if (srcStatAfter.size !== srcStatBefore.size || srcHash !== stagedRawHash) {
      throw new AppError('BACKUP_CHANGED_DURING_READ', 'Backup source file changed while being staged; restore aborted without touching live database', { relaunchRequired: false });
    }

    // Validate the staged copy itself (never trust source after staging).
    const dry = dryRunRestore(stagedRawPath);
    if (!dry.ok) {
      throw new AppError('BACKUP_INVALID', `Backup failed staged validation: ${dry.notes.join('; ') || dry.integrity}`, { relaunchRequired: false });
    }

    // Migrate staged copy to latest schema while live DB is untouched.
    const stagedDb = new AppDatabase(stagedRawPath);
    let stagedIntegrity = 'unknown';
    try {
      stagedIntegrity = stagedDb.integrityCheck();
      if (stagedDb.schemaVersion !== maxSupported) {
        throw new Error(`Staged migration produced schema ${stagedDb.schemaVersion}, expected ${maxSupported}`);
      }
    } finally {
      stagedDb.close();
    }
    if (stagedIntegrity !== 'ok') throw new AppError('BACKUP_INVALID', `Migrated staged backup failed integrity_check: ${stagedIntegrity}`, { relaunchRequired: false });
    removeSidecars(stagedRawPath);
    fs.renameSync(stagedRawPath, stagedReadyPath);
    stagedSha256 = await sha256FileStreaming(stagedReadyPath);
    journal.stagedSha256 = stagedSha256;

    // Create confirmed safety backup of current live DB online while it is still open.
    fs.mkdirSync(path.dirname(safetyPath), { recursive: true, mode: 0o700 });
    await currentDb.createBackup(safetyPath);
    const safetyInfo = inspectSqliteFile(safetyPath);
    if (safetyInfo.integrity !== 'ok') throw new AppError('RESTORE_BACKUP_UNVERIFIED', 'Pre-restore safety backup failed integrity verification; restore cancelled', { relaunchRequired: false });
    journal.safetySha256 = await sha256FileStreaming(safetyPath);
    journal.phase = 'prepared';
    writeRestoreJournal(workDir, journal);

    // Exclusive quiesce (maintenance mode + routines stopped + running turns/engine closed) while live DB handle is still valid.
    if (opts?.prepareQuiesce) await opts.prepareQuiesce();
  } catch (err) {
    if (!liveClosed) {
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
      try { if (fs.existsSync(candidatePath)) fs.rmSync(candidatePath, { force: true }); } catch { /* ignore */ }
      if (err instanceof AppError) {
        throw new AppError(err.code, err.message, { ...(err.details || {}), relaunchRequired: false, rolledBack: false });
      }
      throw new AppError('RESTORE_FAILED', `Restore preflight failed before any change to live data: ${String((err as Error)?.message || err)}`, { relaunchRequired: false, rolledBack: false });
    }
    throw err;
  }

  // Close live DB synchronously and perform the swap + verification with NO awaits in between (exclusive JS execution section).
  currentDb.close();
  liveClosed = true;

  try {
    removeSidecars(target);
    journal.phase = 'swapping';
    writeRestoreJournal(workDir, journal);

    fs.renameSync(stagedReadyPath, candidatePath);
    if (fs.existsSync(target)) fs.renameSync(target, originalMovedPath);
    fs.renameSync(candidatePath, target);
    fs.chmodSync(target, 0o600);

    journal.phase = 'installed-pending-verify';
    writeRestoreJournal(workDir, journal);

    const verifyDb = new AppDatabase(target);
    let okIntegrity = false;
    let okSchema = false;
    try {
      okIntegrity = verifyDb.integrityCheck() === 'ok';
      okSchema = verifyDb.schemaVersion === maxSupported;
    } finally {
      verifyDb.close();
    }
    removeSidecars(target);
    if (!okIntegrity || !okSchema) throw new Error(`post-swap verification failed (integrity=${okIntegrity}, schemaOk=${okSchema})`);

    // Staged copy opened cleanly: safe to drop temporary moved original (confirmed safety backup in backups/ is kept).
    fs.rmSync(workDir, { recursive: true, force: true });
    return { restored: true, preRestoreBackupPath: safetyPath, sha256: stagedSha256, sizeBytes: fs.statSync(target).size };
  } catch (swapErr) {
    let rolledBackOk = false;
    try {
      removeSidecars(target);
      if (fs.existsSync(originalMovedPath)) {
        if (fs.existsSync(target)) fs.rmSync(target, { force: true });
        fs.renameSync(originalMovedPath, target);
        fs.chmodSync(target, 0o600);
      } else if (!fs.existsSync(target) && fs.existsSync(safetyPath)) {
        fs.copyFileSync(safetyPath, target);
        fs.chmodSync(target, 0o600);
      }
      if (fs.existsSync(candidatePath)) fs.rmSync(candidatePath, { force: true });
      const check = inspectSqliteFile(target);
      rolledBackOk = check.integrity === 'ok';
    } catch {
      rolledBackOk = false;
    }
    if (rolledBackOk) {
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* keep workDir for startup check if removal fails */ }
      throw new AppError('RESTORE_SWAP_ROLLED_BACK', `Restore swap failed and the original database was restored on disk. Kimia will relaunch to reopen it cleanly. (${String((swapErr as Error)?.message || swapErr).slice(0, 160)})`, { relaunchRequired: true, rolledBack: true });
    }
    // Leave workDir + journal intact so startup recovery retries deterministic rollback from original/safety backup.
    throw new AppError('RESTORE_SWAP_NEEDS_RECOVERY', `Restore swap failed; recovery data preserved in restore-work and safety backup for startup recovery. (${String((swapErr as Error)?.message || swapErr).slice(0, 160)})`, { relaunchRequired: true, rolledBack: false });
  }
}

export function listBackupFiles(appDataDir: string): Array<{ path: string; name: string; sizeBytes: number; createdAt: string }> {
  const dir = path.join(appDataDir, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sqlite') || f.endsWith('.db'))
    .map((name) => {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      return { path: p, name, sizeBytes: st.size, createdAt: st.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 50);
}

export function exportSanitizedDiagnostics(store: RepositoryStore, destTarGz: string, opts: { includeConversationTitles?: boolean; appVersion: string; engineInfo?: unknown }): { path: string; files: string[] } {
  const tmpDir = fs.mkdtempSync(path.join(require_os_tmpdir(), 'kb-diag-'));
  try {
    const meta = {
      generatedAt: new Date().toISOString(),
      appVersion: opts.appVersion,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      engine: opts.engineInfo ?? null,
      schemaVersion: store.db.schemaVersion,
      integrity: store.db.integrityCheck(),
      counts: {
        projects: store.listProjects(true).length,
        agents: store.listAgents(undefined, true).length,
        tasks: store.listTasks({ limit: 1000 }).length,
        pendingApprovals: store.listApprovals({ status: 'pending' }).length,
      },
    };
    fs.writeFileSync(path.join(tmpDir, 'summary.json'), JSON.stringify(meta, null, 2));
    if (opts.includeConversationTitles) {
      const titles = store.db.all('SELECT id, project_id, kind, title, created_at FROM conversations ORDER BY created_at DESC LIMIT 200');
      fs.writeFileSync(path.join(tmpDir, 'conversation-titles.json'), JSON.stringify(titles, null, 2));
    }
    const audit = store.listAudit({ limit: 200 }).map((a) => ({ actionClass: a.actionClass, outcome: a.outcome, createdAt: a.createdAt }));
    fs.writeFileSync(path.join(tmpDir, 'audit-summary.json'), JSON.stringify(audit, null, 2));

    execFileSync('/usr/bin/tar', ['-czf', destTarGz, '-C', tmpDir, '.'], { env: minimalChildEnv(), timeout: 15000 });
    fs.chmodSync(destTarGz, 0o600);
    return { path: destTarGz, files: fs.readdirSync(tmpDir) };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function require_os_tmpdir(): string {
  return process.env.TMPDIR || '/tmp';
}
