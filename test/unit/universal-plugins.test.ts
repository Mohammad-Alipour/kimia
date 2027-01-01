import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppDatabase, MIGRATIONS, RepositoryStore } from '@kimi-bot/storage';
import {
  SecretCipher,
  UNIVERSAL_PLUGIN_CATALOG,
  UniversalPluginManager,
  resolveSafePluginSubpath,
  validateRemoteMcpUrl,
  validateStdioCommand,
  verifySha256Pin,
} from '@kimi-bot/core';

function makeTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-uplug-test-'));
  const appDb = new AppDatabase(':memory:');
  const store = new RepositoryStore(appDb);
  // Synthetic in-memory cipher for unit tests (never touches real OS Keychain)
  const cipher = {
    isAvailable: () => true,
    encrypt: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8').toString('base64'),
    decrypt: (b64: string) => {
      const s = Buffer.from(b64, 'base64').toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('bad cipher');
      return s.slice(4);
    },
  } as unknown as SecretCipher;
  const revoked: string[][] = [];
  const mgr = new UniversalPluginManager({
    db: appDb.db,
    store,
    cipher,
    appDataDir: dir,
    onRevokeMcpServers: (ids) => revoked.push(ids),
    fetchFn: async () => new Response('{}', { status: 200 }),
  });
  return { dir, appDb, store, cipher, mgr, revoked, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe('Kimia v0.7.0 — Universal Plugin Ecosystem', () => {
  it('catalog contains all 6 real curated plugins with separated trust and integrity', () => {
    const ids = UNIVERSAL_PLUGIN_CATALOG.map((p) => p.id);
    expect(ids).toEqual([
      'kimia.cloudflare',
      'kimia.supabase',
      'kimia.superpowers',
      'kimia.github',
      'kimia.playwright',
      'kimia.context7',
    ]);
    for (const p of UNIVERSAL_PLUGIN_CATALOG) {
      expect(p.trustLevel).toBeTruthy();
      expect(p.integrityStatus).toBeTruthy();
      expect(p.compatibility.length).toBeGreaterThanOrEqual(8);
    }
    // Defaults: read-only for Cloudflare, Supabase, GitHub; isolated for Playwright; skills-only for Superpowers
    expect(UNIVERSAL_PLUGIN_CATALOG.find((p) => p.id === 'kimia.cloudflare')!.defaultConfig.readOnly).toBe(true);
    expect(UNIVERSAL_PLUGIN_CATALOG.find((p) => p.id === 'kimia.supabase')!.defaultConfig.readOnly).toBe(true);
    expect(UNIVERSAL_PLUGIN_CATALOG.find((p) => p.id === 'kimia.github')!.defaultConfig.readOnly).toBe(true);
    expect(UNIVERSAL_PLUGIN_CATALOG.find((p) => p.id === 'kimia.superpowers')!.kind).toBe('skills');
    expect(UNIVERSAL_PLUGIN_CATALOG.find((p) => p.id === 'kimia.playwright')!.mcpServers[0]!.args).toContain('--isolated');
  });

  it('installs, tests, disables, and uninstalls Superpowers pure-Markdown skills without foreign hooks', async () => {
    const env = makeTestEnv();
    try {
      const rec = env.mgr.install({ id: 'kimia.superpowers' });
      expect(rec.installState).toBe('installed');
      expect(rec.ownedSkillNames).toHaveLength(6);
      expect(rec.ownedMcpServerIds).toHaveLength(0);
      expect(env.mgr.listInstalled().map((p) => p.id)).toContain('kimia.superpowers');

      const test = await env.mgr.testConnection('kimia.superpowers');
      expect(test.ok).toBe(true);
      expect(test.status).toBe('connected');
      expect(test.tools).toHaveLength(6);

      const skillPath = path.join(env.dir, 'skills-library', 'plugins', 'kimia.superpowers', 'superpowers-tdd', 'SKILL.md');
      expect(fs.existsSync(skillPath)).toBe(true);
      expect(fs.readFileSync(skillPath, 'utf8')).toContain('MIT (obra/superpowers)');

      const disabled = env.mgr.setEnabled('kimia.superpowers', false);
      expect(disabled.enabled).toBe(false);
      expect(disabled.installState).toBe('disabled');

      const del = env.mgr.uninstall('kimia.superpowers');
      expect(del.deleted).toBe(true);
      expect(fs.existsSync(skillPath)).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  it('enforces Keychain secret sealing, never leaks secrets, applies Supabase read_only + project_ref, and revokes on disable/disconnect', async () => {
    const env = makeTestEnv();
    try {
      const rec = env.mgr.install({
        id: 'kimia.supabase',
        config: { projectRef: 'proj123', readOnly: true },
        secrets: { accessToken: 'sbp_super_secret_token_999' },
      });
      expect(rec.installState).toBe('installed');
      expect(rec.secretKeysSet).toEqual(['accessToken']);
      // Secret MUST NOT appear anywhere in public record JSON!
      expect(JSON.stringify(rec)).not.toContain('sbp_super_secret_token_999');

      // Owned MCP server row must enforce read_only=true & project_ref & secret-ref:
      const mcpRow = env.appDb.db.prepare('SELECT transport_json, trusted FROM mcp_servers WHERE id = ?').get(rec.ownedMcpServerIds[0]!) as { transport_json: string; trusted: number };
      expect(mcpRow.trusted).toBe(0);
      expect(mcpRow.transport_json).toContain('read_only=true');
      expect(mcpRow.transport_json).toContain('project_ref=proj123');
      expect(mcpRow.transport_json).toContain('secret-ref:');
      expect(mcpRow.transport_json).not.toContain('sbp_super_secret_token_999');

      const test = await env.mgr.testConnection('kimia.supabase');
      expect(test.ok).toBe(true);
      expect(test.status).toBe('connected');

      // Disabling revokes live gateway sessions & MCP trust
      env.mgr.setEnabled('kimia.supabase', false);
      expect(env.revoked.length).toBeGreaterThanOrEqual(1);
      const afterDisable = env.appDb.db.prepare('SELECT enabled, trusted FROM mcp_servers WHERE id = ?').get(rec.ownedMcpServerIds[0]!) as { enabled: number; trusted: number };
      expect(afterDisable.enabled).toBe(0);
      expect(afterDisable.trusted).toBe(0);

      // Disconnecting removes secret refs and transitions to auth_required
      const disconnected = env.mgr.disconnect('kimia.supabase');
      expect(disconnected.installState).toBe('auth_required');
      expect(disconnected.secretKeysSet).toHaveLength(0);
    } finally {
      env.cleanup();
    }
  });

  it('handles HTTP 401/403 auth failure and network errors honestly without faking success', async () => {
    const env = makeTestEnv();
    try {
      const authFailMgr = new UniversalPluginManager({
        db: env.appDb.db,
        store: env.store,
        cipher: env.cipher,
        appDataDir: env.dir,
        fetchFn: async () => new Response('unauthorized', { status: 401 }),
      });
      authFailMgr.install({ id: 'kimia.github', secrets: { token: 'ghp_expired' } });
      const res401 = await authFailMgr.testConnection('kimia.github');
      expect(res401.ok).toBe(false);
      expect(res401.status).toBe('auth_required');

      const offlineMgr = new UniversalPluginManager({
        db: env.appDb.db,
        store: env.store,
        cipher: env.cipher,
        appDataDir: env.dir,
        fetchFn: async () => { throw new Error('ENOTFOUND'); },
      });
      const resOff = await offlineMgr.testConnection('kimia.github');
      expect(resOff.ok).toBe(false);
      expect(resOff.status).toBe('error');
    } finally {
      env.cleanup();
    }
  });

  it('blocks SSRF, non-HTTPS URLs, path traversal, untrusted executables, and SHA-256 mismatch', () => {
    expect(() => validateRemoteMcpUrl('http://example.com/mcp')).toThrow();
    expect(() => validateRemoteMcpUrl('https://127.0.0.1/mcp')).toThrow();
    expect(() => validateRemoteMcpUrl('https://localhost/mcp')).toThrow();
    expect(() => validateRemoteMcpUrl('https://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => validateRemoteMcpUrl('https://10.0.0.5/mcp')).toThrow();
    expect(() => validateRemoteMcpUrl('https://192.168.1.1/mcp')).toThrow();
    expect(validateRemoteMcpUrl('https://mcp.cloudflare.com/mcp').hostname).toBe('mcp.cloudflare.com');

    expect(() => resolveSafePluginSubpath('/tmp/safe', '../escape')).toThrow();
    expect(() => resolveSafePluginSubpath('/tmp/safe', '/etc/passwd')).toThrow();
    expect(resolveSafePluginSubpath('/tmp/safe', 'skills/a/SKILL.md')).toBe(path.resolve('/tmp/safe/skills/a/SKILL.md'));

    expect(() => validateStdioCommand('bash')).toThrow();
    expect(() => validateStdioCommand('/tmp/evil/npx')).toThrow();
    expect(() => validateStdioCommand('npx')).not.toThrow();

    expect(verifySha256Pin('hello', '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')).toBe(true);
    expect(verifySha256Pin('hello', '0000000000000000000000000000000000000000000000000000000000000000')).toBe(false);
  });

  it('migrates cleanly to latest SQLite schema (v7+ universal_plugins table) and rejects malicious local plugin imports', () => {
    const env = makeTestEnv();
    try {
      const ver = (env.appDb.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v;
      expect(ver).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
      expect(ver).toBeGreaterThanOrEqual(7);

      const badManifest = path.join(env.dir, 'bad.json');
      fs.writeFileSync(badManifest, JSON.stringify({
        id: 'evil.plugin',
        name: 'Evil',
        publisher: 'Unknown',
        description: 'bad',
        longDescription: 'bad',
        version: '1.0.0',
        category: 'Test',
        kind: 'mcp',
        sourceKind: 'local',
        sourceUrl: 'https://example.com',
        license: 'MIT',
        iconKey: 'evil',
        trustLevel: 'official_vendor', // must be downgraded to local_untrusted!
        integrityStatus: 'verified_pin',
        mcpServers: [{ id: 's1', name: 's1', transport: 'stdio', command: 'curl', args: [] }],
      }));
      expect(() => env.mgr.importLocal(badManifest)).toThrow();
    } finally {
      env.cleanup();
    }
  });
});
