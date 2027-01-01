import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
import { Orchestrator, resolveMcpTransportSecrets, sealMcpTransportForStorage } from '@kimi-bot/core';
import type { SecretCipher } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-mix-mig-'));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const baseCipher: SecretCipher = {
  kind: 'mixed-test-cipher',
  isAvailable: () => true,
  encrypt(plain: string) { return 'MIXC:' + Buffer.from(plain, 'utf8').toString('base64'); },
  decrypt(ct: string) { return Buffer.from(ct.slice(5), 'base64').toString('utf8'); },
};

describe('MCP mixed plaintext + secret-ref migration', () => {
  it('preserves existing refs verbatim without extra blobs or double-encryption, and is atomic/idempotent', async () => {
    const dataDir = tmp();
    const dbPath = path.join(dataDir, 'kimi-bot.sqlite');
    const refA = randomUUID();
    const refB = randomUUID();
    const ctA = baseCipher.encrypt('existing-secret-A-original');
    const ctB = baseCipher.encrypt('existing-secret-B-original');

    const s1 = 'legacy-plain-s1-10101';
    const s2 = 'legacy-plain-header-20202';
    const preDb = new AppDatabase(dbPath);
    const preStore = new RepositoryStore(preDb);
    preStore.putSecretBlob(refA, ctA);
    preStore.putSecretBlob(refB, ctB);

    // Row A: stdio mixed plaintext + existing secret-ref.
    preDb.run(
      'INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'mix-stdio', 'MixStdio', 'global', null,
      JSON.stringify({ type: 'stdio', command: 'node', args: ['m.js'], env: { NEW_API_TOKEN: s1, OLD_SECRET: `secret-ref:${refA}`, NORMAL_FLAG: 'keep-me' } }),
      0, 0, 'never-tested', null, '[]', new Date().toISOString(),
    );
    // Row B: HTTP mixed plaintext + existing secret-ref under sensitive header name.
    preDb.run(
      'INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'mix-http', 'MixHttp', 'global', null,
      JSON.stringify({ type: 'http', url: 'https://mcp.example.test/mcp', headers: { Authorization: s2, 'X-Old-Secret': `secret-ref:${refB}` } }),
      0, 0, 'never-tested', null, '[]', new Date().toISOString(),
    );
    // Row C: pure ref row (should be completely untouched — zero migratedSecrets from it).
    preDb.run(
      'INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'pure-ref', 'PureRef', 'global', null,
      JSON.stringify({ type: 'stdio', command: 'node', args: [], env: { OLD_SECRET: `secret-ref:${refA}` } }),
      0, 0, 'never-tested', null, '[]', new Date().toISOString(),
    );
    preDb.close();

    const gatewayScript = await ensureTestGatewayBuilt();
    const orch = new Orchestrator({
      appDataDir: dataDir, appVersion: 'test', gatewayScriptPath: gatewayScript,
      ptyHelperPath: null, cuHelperPath: '/nonexistent', dbFilePath: dbPath, secretCipher: baseCipher,
    });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const rowA = orch.store.getMcpServer('mix-stdio')!.transport;
      if (rowA.type !== 'stdio') throw new Error('expected stdio transport');
      expect(rowA.env.OLD_SECRET).toBe(`secret-ref:${refA}`); // ref string unchanged
      expect(rowA.env.NEW_API_TOKEN.startsWith('secret-ref:')).toBe(true);
      expect(rowA.env.NORMAL_FLAG).toBe('keep-me');
      expect(rowA.env.NEW_API_TOKEN).not.toBe(`secret-ref:${refA}`);

      const rowB = orch.store.getMcpServer('mix-http')!.transport;
      expect(rowB.type === 'http' && rowB.headers['X-Old-Secret']).toBe(`secret-ref:${refB}`);
      expect(rowB.type === 'http' && rowB.headers.Authorization).not.toBe(`secret-ref:${refB}`);

      // Existing encrypted blobs unchanged; exact blob count = 2 old + 2 new plaintext values = 4 (no extra blobs for refs).
      expect(orch.store.getSecretBlob(refA)).toBe(ctA);
      expect(orch.store.getSecretBlob(refB)).toBe(ctB);
      expect(orch.store.db.all('SELECT ref FROM secret_blobs')).toHaveLength(4);

      // Decryption yields real values, never literal 'secret-ref:...' strings.
      const decA = resolveMcpTransportSecrets(rowA, orch.store, baseCipher) as typeof rowA;
      expect(decA.env.OLD_SECRET).toBe('existing-secret-A-original');
      expect(decA.env.NEW_API_TOKEN).toBe(s1);
      const decB = resolveMcpTransportSecrets(rowB, orch.store, baseCipher);
      expect(decB.type === 'http' && decB.headers['X-Old-Secret']).toBe('existing-secret-B-original');
      expect(decB.type === 'http' && decB.headers.Authorization).toBe(s2);

      // Pure-ref row untouched.
      const pureRaw = String(orch.store.db.get("SELECT transport_json FROM mcp_servers WHERE id = 'pure-ref'")!.transport_json);
      expect(pureRaw).toContain(`secret-ref:${refA}`);

      // Idempotency: second run changes nothing at all (zero counts, identical JSON, identical blob count).
      const after1 = JSON.stringify(orch.store.db.all('SELECT id, transport_json FROM mcp_servers ORDER BY id'));
      const second = orch.migrateLegacyMcpSecrets();
      expect(second).toEqual({ migratedServers: 0, migratedSecrets: 0, deferred: false });
      const after2 = JSON.stringify(orch.store.db.all('SELECT id, transport_json FROM mcp_servers ORDER BY id'));
      expect(after2).toBe(after1);
      expect(orch.store.db.all('SELECT ref FROM secret_blobs')).toHaveLength(4);

      // Binary DB and fresh backup do not contain any plaintext secrets (migrated or pre-existing).
      const bk = await orch.appCreateBackup({});
      for (const f of [dbPath, bk.path]) {
        const buf = fs.readFileSync(f);
        for (const secret of [s1, s2, 'existing-secret-A-original', 'existing-secret-B-original']) {
          expect(buf.includes(Buffer.from(secret, 'utf8'))).toBe(false);
        }
      }
    } finally {
      await orch.close();
    }
  }, 30000);

  it('rolls back a failing mixed row atomically (old refs intact, no partial blobs) while migrating other rows and keeping startup alive', async () => {
    const dataDir = tmp();
    const dbPath = path.join(dataDir, 'kimi-bot.sqlite');
    const refA = randomUUID();
    const ctA = baseCipher.encrypt('existing-keep-intact');

    const preDb = new AppDatabase(dbPath);
    const preStore = new RepositoryStore(preDb);
    preStore.putSecretBlob(refA, ctA);
    preDb.run(
      'INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'bad-row', 'BadMixed', 'global', null,
      JSON.stringify({ type: 'stdio', command: 'node', args: [], env: { FIRST_API_KEY: 'will-rollback-value', EXISTING: `secret-ref:${refA}`, BAD_PASSWORD: 'trigger-encrypt-fail' } }),
      0, 0, 'never-tested', null, '[]', new Date().toISOString(),
    );
    preDb.run(
      'INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'good-row', 'GoodPlain', 'global', null,
      JSON.stringify({ type: 'stdio', command: 'node', args: [], env: { API_KEY: 'healthy-key-value-123' } }),
      0, 0, 'never-tested', null, '[]', new Date().toISOString(),
    );
    const beforeBadJson = String(preDb.get("SELECT transport_json FROM mcp_servers WHERE id = 'bad-row'")!.transport_json);
    preDb.close();

    const failingCipher: SecretCipher = {
      ...baseCipher,
      encrypt(plain: string) {
        if (plain === 'trigger-encrypt-fail') throw new Error('Simulated cipher failure containing secret trigger-encrypt-fail');
        return baseCipher.encrypt(plain);
      },
    };
    const gatewayScript = await ensureTestGatewayBuilt();
    const orch = new Orchestrator({
      appDataDir: dataDir, appVersion: 'test', gatewayScriptPath: gatewayScript,
      ptyHelperPath: null, cuHelperPath: '/nonexistent', dbFilePath: dbPath, secretCipher: failingCipher,
    });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      // Failed mixed row rolled back byte-for-byte (old ref intact, no half-migrated values).
      expect(String(orch.store.db.get("SELECT transport_json FROM mcp_servers WHERE id = 'bad-row'")!.transport_json)).toBe(beforeBadJson);
      expect(orch.store.getSecretBlob(refA)).toBe(ctA);
      // Only the 1 original ref blob + 1 migrated good-row blob exist -> partial blob from FIRST_API_KEY was rolled back (no orphans).
      expect(orch.store.db.all('SELECT ref FROM secret_blobs')).toHaveLength(2);
      // Healthy row migrated fine; failed row still masked in API so its plaintext keys are not leaked.
      const good = orch.store.getMcpServer('good-row')!.transport;
      if (good.type !== 'stdio') throw new Error('expected stdio');
      expect(String(good.env.API_KEY).startsWith('secret-ref:')).toBe(true);
      const badPub = orch.mcpList().find((s) => s.id === 'bad-row')!;
      expect(badPub.transport.type === 'stdio' && badPub.transport.env.FIRST_API_KEY).toBe('__KB_SECRET_SET__');
      expect(badPub.transport.type === 'stdio' && badPub.transport.env.BAD_PASSWORD).toBe('__KB_SECRET_SET__');

      // Audit recorded rollback WITHOUT leaking plaintext secret into metadata.
      const auditJson = JSON.stringify(orch.auditList({ limit: 100 }));
      expect(auditJson).toContain('row_failed_rolled_back');
      expect(auditJson).not.toContain('trigger-encrypt-fail');
      expect(auditJson).not.toContain('will-rollback-value');
    } finally {
      await orch.close();
    }
  }, 30000);

  it('sealEntryMap preserves existing secret-ref strings on direct sealing too', () => {
    const db = new AppDatabase(':memory:');
    const store = new RepositoryStore(db);
    const refX = randomUUID();
    store.putSecretBlob(refX, baseCipher.encrypt('valX'));
    const sealed = sealMcpTransportForStorage({
      transport: { type: 'stdio', command: 'node', args: [], env: { SECRET_X: `secret-ref:${refX}`, API_KEY: 'plain-one' } },
      previous: null, store, cipher: baseCipher,
    });
    expect(sealed.env.SECRET_X).toBe(`secret-ref:${refX}`);
    expect(sealed.env.API_KEY).not.toBe(`secret-ref:${refX}`);
    expect(db.all('SELECT ref FROM secret_blobs')).toHaveLength(2);
    const dec = resolveMcpTransportSecrets(sealed, store, baseCipher);
    if (dec.type !== 'stdio') throw new Error('expected stdio');
    expect(dec.env.SECRET_X).toBe('valX');
    expect(dec.env.API_KEY).toBe('plain-one');
    db.close();
  });
});

describe('Phase 13 — Orchestrator backup picker cancellation and safe restore integration', () => {
  it('returns cancelled outcome on canceled backup without writing a file and keeps live orchestrator usable after failed restore preflight', async () => {
    const dataDir = tmp();
    const dbPath = path.join(dataDir, 'kimi-bot.sqlite');
    const gatewayScript = await ensureTestGatewayBuilt();
    const orch = new Orchestrator({
      appDataDir: dataDir, appVersion: 'test', gatewayScriptPath: gatewayScript,
      ptyHelperPath: null, cuHelperPath: '/nonexistent', dbFilePath: dbPath, secretCipher: baseCipher,
    });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const wsDir = tmp();
      const p = await orch.projectCreate({ name: 'RestoreFixtureProject', path: wsDir });
      expect(orch.projectsList()).toHaveLength(1);

      const backupsBefore = orch.appListBackups().map((b) => b.path);
      const canceled = await orch.appCreateBackup({ canceled: true });
      expect(canceled.canceled).toBe(true);
      expect(canceled.outcome).toBe('cancelled');
      expect(canceled.path).toBe('');
      expect(orch.appListBackups().map((b) => b.path)).toEqual(backupsBefore);

      const defBackup = await orch.appCreateBackup({});
      expect(defBackup.canceled).toBe(false);
      expect(defBackup.outcome).toBe('completed');
      expect(fs.existsSync(defBackup.path)).toBe(true);

      // Invalid backup preflight must reject without closing live DB, maintenance or relaunch flags.
      const badFile = path.join(dataDir, 'corrupt-backup.sqlite');
      fs.writeFileSync(badFile, Buffer.alloc(2048, 0x41));
      await expect(orch.appRestoreBackup({ backupPath: badFile, confirmed: true })).rejects.toThrow();
      expect(orch.isUpdateMaintenanceMode()).toBe(false);
      expect(orch.store.listProjects()).toHaveLength(1);
      expect(orch.db.integrityCheck()).toBe('ok');

      // Live app can still create tasks/projects after failed preflight.
      const agent = orch.agentCreate({ projectId: p.id, name: 'PostFailAgent', role: 'general', instructions: '' });
      const task = await orch.taskCreate({ projectId: p.id, agentId: agent.id, brief: 'works after failed preflight', priority: 10, dependsOnIds: [], useWorktree: false });
      expect(task.id).toBeTruthy();
      orch.taskCancel({ taskId: task.id });

      // Successful restore swaps DB and leaves a verified safety backup containing the post-backup task.
      await expect(orch.appRestoreBackup({ backupPath: defBackup.path, confirmed: true })).resolves.toMatchObject({ restored: true, relaunchRequired: true });
      // Reopen fresh AppDatabase on same path to verify restored content (app process itself will relaunch in production).
      const reopened = new AppDatabase(dbPath);
      expect(new RepositoryStore(reopened).listProjects()).toHaveLength(1);
      reopened.close();
    } finally {
      try { await orch.close(); } catch { /* ignore closed-after-restore */ }
    }
  }, 45000);
});
