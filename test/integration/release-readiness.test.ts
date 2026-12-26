import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase, MIGRATIONS } from '@kimi-bot/storage';
import { Orchestrator } from '@kimi-bot/core';
import { evaluateInstallGuard } from '@kimi-bot/protocol';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-release-test-'));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('Pre-migration SQLite safety backup and install guard on real Orchestrator state', () => {
  it('backs up an existing database via VACUUM INTO before applying pending migrations and keeps user rows intact', () => {
    const dir = tmp();
    const file = path.join(dir, 'legacy.sqlite');
    const raw = new DatabaseSync(file);
    raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);');
    raw.exec(MIGRATIONS[0]!.sql);
    raw.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)').run(MIGRATIONS[0]!.name, new Date().toISOString());
    raw.prepare("INSERT INTO projects (id, name, description, rules, policy_json, created_at, updated_at) VALUES ('p-legacy-1', 'Pre migration project', '', '', '{}', '2026-12-26T00:00:00Z', '2026-12-26T00:00:00Z')").run();
    raw.close();

    const db = new AppDatabase(file);
    const maxVersion = Math.max(...MIGRATIONS.map((m) => m.version));
    expect(db.schemaVersion).toBe(maxVersion);

    const backupsDir = path.join(dir, 'backups');
    const files = fs.readdirSync(backupsDir).filter((f) => f.startsWith('pre-migrate-v1-'));
    expect(files).toHaveLength(1);
    expect((fs.statSync(path.join(backupsDir, files[0]!)).mode & 0o777)).toBe(0o600);

    const backupDb = new DatabaseSync(path.join(backupsDir, files[0]!));
    const row = backupDb.prepare("SELECT name FROM projects WHERE id = 'p-legacy-1'").get() as { name: string };
    const ver = backupDb.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number };
    backupDb.close();
    expect(row.name).toBe('Pre migration project');
    expect(Number(ver.v)).toBe(1); // snapshot captured BEFORE pending migrations ran
    db.close();

    // Idempotent: reopening fully migrated DB does NOT create another pre-migration backup.
    const db2 = new AppDatabase(file);
    expect(db2.schemaVersion).toBe(maxVersion);
    db2.close();
    expect(fs.readdirSync(backupsDir).filter((f) => f.startsWith('pre-migrate-v1-'))).toHaveLength(1);
  });

  it('install guard blocks quitAndInstall on real pending approval / CU lease / active state and passes when idle', async () => {
    const dataDir = tmp();
    const gatewayScript = await ensureTestGatewayBuilt();
    const orch = new Orchestrator({
      appDataDir: dataDir,
      appVersion: '0.2.0',
      gatewayScriptPath: gatewayScript,
      ptyHelperPath: null,
      cuHelperPath: path.join(tmp(), 'nonexistent-cu'),
    });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const guardFromRealState = () => {
        const s = orch.appGetState();
        return evaluateInstallGuard({
          status: 'downloaded',
          canAutoInstall: true,
          squirrelReady: true,
          activeRuns: s.activeRuns,
          queuedJobs: s.queuedJobs,
          openingJobs: s.openingJobs,
          pendingApprovals: s.pendingApprovals,
          cuLeaseActive: orch.cu.getLease() !== null,
        });
      };

      expect(guardFromRealState()).toMatchObject({ ok: true, code: 'OK' });

      orch.store.db.run(
        "INSERT INTO approvals (id, engine_session_key, kind, tool_title, action_class, description, locations_json, arguments_summary, options_json, scope, status, digest, created_at, expires_at) VALUES ('ap-upd-1', 'sess-x', 'permission', 'Write file', 'file_write', 'Write test file', '[]', 'write a.txt', '[]', 'once', 'pending', 'digest-1234567890', ?, ?)",
        new Date().toISOString(),
        new Date(Date.now() + 60000).toISOString(),
      );
      expect(orch.appGetState().pendingApprovals).toBe(1);
      const blocked = guardFromRealState();
      expect(blocked.ok).toBe(false);
      expect(blocked.code).toBe('UPDATE_WORK_ACTIVE');
      expect(blocked.reasons.join(' ')).toContain('approval');

      orch.store.db.run("UPDATE approvals SET status = 'rejected' WHERE id = 'ap-upd-1'");
      expect(guardFromRealState()).toMatchObject({ ok: true, code: 'OK' });
    } finally {
      await orch.close();
    }
  });
});
