import fs from 'node:fs';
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

export async function createBackupFile(db: AppDatabase, appDataDir: string, customPath?: string): Promise<{ path: string; sha256: string; sizeBytes: number }> {
  const dir = path.join(appDataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = customPath ?? path.join(dir, `kimi-bot-backup-${stamp}.sqlite`);
  if (!dest.endsWith('.sqlite') && !dest.endsWith('.db')) throw new AppError('INVALID_BACKUP_NAME', 'Backup filename must end with .sqlite or .db');
  await db.createBackup(dest);
  const buf = fs.readFileSync(dest);
  return { path: dest, sha256: crypto.createHash('sha256').update(buf).digest('hex'), sizeBytes: buf.byteLength };
}

export function dryRunRestore(backupPath: string): RestoreDryRunReport {
  if (!fs.existsSync(backupPath)) throw new AppError('BACKUP_NOT_FOUND', `Backup file does not exist: ${backupPath}`);
  const st = fs.statSync(backupPath);
  if (!st.isFile() || st.size === 0) throw new AppError('INVALID_BACKUP', 'Backup path is not a non-empty file');

  const tempCopy = path.join(fs.mkdtempSync(path.join(path.dirname(backupPath), '.kb-dryrun-')), 'check.sqlite');
  try {
    // Copy into isolated temp dir so WAL sidecars of target cannot mix; open read-only check DB.
    fs.copyFileSync(backupPath, tempCopy);
    fs.chmodSync(tempCopy, 0o600);
    const rdb = new DatabaseSync(tempCopy, { readOnly: true });
    let schemaVersion = 0;
    let integrity = 'unknown';
    const counts: Record<string, number> = {};
    try {
      integrity = String((rdb.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check);
      try {
        schemaVersion = Number((rdb.prepare('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations').get() as { v: number }).v);
      } catch {
        schemaVersion = 0;
      }
      for (const table of ['projects', 'agents', 'conversations', 'messages', 'tasks', 'memory_entries', 'routines']) {
        try {
          counts[table] = Number((rdb.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
        } catch {
          counts[table] = 0;
        }
      }
    } finally {
      rdb.close();
    }
    const maxSupported = Math.max(...MIGRATIONS.map((m) => m.version));
    const notes: string[] = [];
    if (integrity !== 'ok') notes.push(`SQLite integrity_check returned: ${integrity}`);
    if (schemaVersion > maxSupported) notes.push(`Backup schema version ${schemaVersion} is newer than supported ${maxSupported}; restore refused`);
    if (schemaVersion < maxSupported) notes.push(`Backup will be migrated from schema v${schemaVersion} to v${maxSupported} during restore`);
    return {
      ok: integrity === 'ok' && schemaVersion >= 1 && schemaVersion <= maxSupported,
      backupPath,
      sizeBytes: st.size,
      schemaVersion,
      supportedSchemaVersion: maxSupported,
      integrity,
      counts,
      notes,
    };
  } finally {
    try {
      fs.rmSync(path.dirname(tempCopy), { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

export async function restoreBackupFile(currentDb: AppDatabase, appDataDir: string, backupPath: string): Promise<{ restored: boolean; preRestoreBackupPath: string }> {
  const report = dryRunRestore(backupPath);
  if (!report.ok) throw new AppError('BACKUP_INVALID', `Backup failed dry-run validation: ${report.notes.join('; ')}`);
  // Safety net backup of current database before replacing
  const safetyPath = path.join(appDataDir, 'backups', `pre-restore-${Date.now()}.sqlite`);
  fs.mkdirSync(path.dirname(safetyPath), { recursive: true, mode: 0o700 });
  await currentDb.createBackup(safetyPath);
  currentDb.close();
  const target = currentDb.filePath;
  for (const suffix of ['-wal', '-shm']) {
    try {
      if (fs.existsSync(target + suffix)) fs.rmSync(target + suffix);
    } catch {
      // ignore
    }
  }
  fs.copyFileSync(backupPath, target);
  fs.chmodSync(target, 0o600);
  // Reopen and run migrations to latest; reopen returned via new AppDatabase at caller
  const fresh = new AppDatabase(target);
  fresh.close();
  return { restored: true, preRestoreBackupPath: safetyPath };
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
    // Sanitized audit metadata only (targets are paths/tool names, no prompt bodies)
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
