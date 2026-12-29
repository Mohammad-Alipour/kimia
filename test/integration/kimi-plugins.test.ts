import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { KimiPluginManager } from '../../apps/desktop/src/main/kimi-plugins.js';

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.reverse()) await fn();
  cleanups = [];
});

function track(fn: () => void | Promise<void>) {
  cleanups.push(fn);
}

function seedFixtureStore(dir: string): { storePath: string; iconDir: string } {
  const iconDir = path.join(dir, 'existing-root');
  fs.mkdirSync(iconDir, { recursive: true });
  fs.writeFileSync(path.join(iconDir, 'icon.png'), PNG_1PX);

  const market = [
    {
      id: 'alpha-connector',
      classification: 'official',
      tier: 'official',
      display_name: 'Alpha Connector',
      short_description: 'Connect Alpha workspaces',
      description: 'Connect and query Alpha workspaces safely.',
      long_description: 'Connect and query Alpha workspaces safely with scoped tools.',
      keywords: ['alpha', 'productivity'],
      version: '2.0.0',
      icon_url: 'https://cdn.kimi.com/fixtures/alpha.png',
      sha256sum: 'a'.repeat(64),
      platforms: ['darwin', 'linux', 'win32'],
      distribution: { category: 'official', weight: 90 },
      billing: 'free',
      details: {
        skills: [{ name: 'alpha-query', display_name: 'Alpha Query', description: 'Query Alpha records' }],
        mcp_servers: [{ name: 'alpha-mcp', display_name: 'Alpha MCP', description: 'Alpha tools', enabled: true, transport: 'stdio', command: 'node', args: ['server.js'], env_keys: ['ALPHA_TOKEN'] }],
      },
    },
    {
      id: 'beta-skills',
      classification: 'third_party',
      tier: 'curated',
      display_name: 'Beta Skills Pack',
      short_description: 'Curated beta workflows',
      description: 'Curated workflows for beta tasks.',
      long_description: 'Curated workflows for beta tasks.',
      keywords: ['beta', 'workflow'],
      version: '1.1.0',
      icon_url: null,
      sha256sum: 'b'.repeat(64),
      distribution: { category: 'third_party', weight: 50 },
      billing: 'free',
      details: { skills: [{ name: 'beta-plan', description: 'Plan beta work' }], mcp_servers: [] },
    },
  ];

  const installed = [
    {
      id: 'existing-plugin',
      display_name: 'Existing Plugin',
      short_description: 'Already installed',
      description: 'Existing plugin description',
      long_description: 'Existing plugin long description',
      version: '1.0.0',
      enabled: true,
      state: 'ok',
      skill_count: 1,
      mcp_server_count: 1,
      enabled_mcp_server_count: 1,
      hook_count: 2,
      command_count: 1,
      has_errors: false,
      source: 'zip-url',
      origin: 'marketplace',
      catalog_id: 'existing-plugin',
      installed_at: new Date().toISOString(),
      original_source: 'https://example.invalid/existing.zip',
      root: iconDir,
      skills: [{ name: 'existing-skill', description: 'Existing skill desc' }],
      mcp_servers: [{ name: 'existing-mcp', enabled: true, transport: 'http', url: 'https://mcp.existing.example/mcp', args: [], env_keys: [] }],
      diagnostics: [],
    },
  ];

  const storePath = path.join(dir, 'store.json');
  fs.writeFileSync(storePath, JSON.stringify({ market, installed }, null, 2));
  return { storePath, iconDir };
}

describe('KimiPluginManager against Kimi-plugin HTTP protocol fixture (CI-safe)', () => {
  it('runs full lifecycle through official HTTP contract, enforces SHA on preview, reads icons safely, and recovers after dispose', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-plug-fix-'));
    const prevStore = process.env.KIMI_BOT_PLUGIN_TEST_STORE;
    const prevKimiCodeHome = process.env.KIMI_CODE_HOME;
    delete process.env.KIMI_CODE_HOME;
    track(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
      if (prevStore === undefined) delete process.env.KIMI_BOT_PLUGIN_TEST_STORE;
      else process.env.KIMI_BOT_PLUGIN_TEST_STORE = prevStore;
      if (prevKimiCodeHome === undefined) delete process.env.KIMI_CODE_HOME;
      else process.env.KIMI_CODE_HOME = prevKimiCodeHome;
    });

    const { storePath } = seedFixtureStore(tmp);
    process.env.KIMI_BOT_PLUGIN_TEST_STORE = storePath;

    const fixtureScript = path.resolve(__dirname, '../helpers/fake-plugin-kimi-server.mjs');
    const baseFetch = fetch;
    const iconFetch: typeof fetch = (input, init) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u.includes('alpha.png')) {
        return Promise.resolve(new Response(new Uint8Array(PNG_1PX), { status: 200, headers: { 'content-type': 'image/png' } }));
      }
      if (u.includes('not-image')) {
        return Promise.resolve(new Response('<html>not an image</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
      }
      return baseFetch(input, init);
    };

    const mgr = new KimiPluginManager({ binaryPath: fixtureScript, idleTimeoutMs: 120_000, fetchImpl: iconFetch });
    track(() => mgr.dispose());

    // Concurrent startup coalesces to one server
    const [mkt, inst] = await Promise.all([mgr.listMarketplace(true), mgr.listInstalled()]);
    expect(mkt.length).toBe(2);
    expect(mkt[0]?.displayName).toBe('Alpha Connector');
    expect(inst.length).toBe(1);
    expect(inst[0]?.skillCount).toBe(1);

    const prev = await mgr.preview('alpha-connector');
    expect(prev.installed).toBe(false);
    expect(prev.hookCount).toBeNull();
    expect(prev.skills[0]?.name).toBe('alpha-query');
    expect(prev.mcpServers[0]?.envKeys).toEqual(['ALPHA_TOKEN']);
    expect(prev.sha256sum).toBe('a'.repeat(64));

    const installed = await mgr.install({ marketplaceId: 'alpha-connector' });
    expect(installed.id).toBe('alpha-connector');
    expect(installed.version).toBe('2.0.0');
    expect(installed.skillCount).toBe(1);

    const mktAfter = await mgr.listMarketplace(true);
    expect(mktAfter.find((m) => m.id === 'alpha-connector')?.installedVersion).toBe('2.0.0');

    const info = await mgr.getInfo('alpha-connector');
    expect(info.installed).toBe(true);
    expect(info.skills.length).toBe(1);
    expect(info.mcpServers[0]?.command).toBe('node');

    await mgr.setEnabled('alpha-connector', false);
    expect((await mgr.listInstalled()).find((p) => p.id === 'alpha-connector')?.enabled).toBe(false);
    await mgr.setEnabled('alpha-connector', true);
    expect((await mgr.listInstalled()).find((p) => p.id === 'alpha-connector')?.enabled).toBe(true);

    const localIcon = await mgr.getIcon({ pluginId: 'existing-plugin' });
    expect(localIcon.dataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    const remoteIcon = await mgr.getIcon({ iconUrl: 'https://cdn.kimi.com/fixtures/alpha.png' });
    expect(remoteIcon.dataUrl?.startsWith('data:image/png;base64,')).toBe(true);
    const badIcon = await mgr.getIcon({ iconUrl: 'https://cdn.kimi.com/not-image' });
    expect(badIcon.dataUrl).toBeNull();

    await expect(mgr.install({ source: '/tmp/fail-install' })).rejects.toThrow(/network unreachable/i);

    // Dispose stops child server; next call must auto-start a fresh child and see persisted state
    mgr.dispose();
    const afterRestart = await mgr.listInstalled();
    expect(afterRestart.some((p) => p.id === 'alpha-connector')).toBe(true);

    await mgr.remove('alpha-connector');
    expect((await mgr.listInstalled()).some((p) => p.id === 'alpha-connector')).toBe(false);
  }, 60_000);
});

const realKimiPath = path.join(os.homedir(), '.kimi-code', 'bin', 'kimi');
const hasRealKimi = fs.existsSync(realKimiPath) && !process.env.KIMI_BOT_FORCE_SKIP_REAL_KIMI;

describe.skipIf(!hasRealKimi)('KimiPluginManager against REAL official kimi web server (isolated KIMI_CODE_HOME)', () => {
  it('installs, enables, disables and removes a real plugin via official Kimi server and never touches user home plugins', async () => {
    const realUserInstalled = path.join(os.homedir(), '.kimi-code', 'plugins', 'installed.json');
    const beforeStat = fs.existsSync(realUserInstalled) ? fs.statSync(realUserInstalled).mtimeMs : null;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-real-kimi-home-'));
    const prevHome = process.env.KIMI_CODE_HOME;
    const prevMkt = process.env.KIMI_CODE_PLUGIN_MARKETPLACE_URL;
    const prevStore = process.env.KIMI_BOT_PLUGIN_TEST_STORE;
    delete process.env.KIMI_BOT_PLUGIN_TEST_STORE;
    process.env.KIMI_CODE_HOME = path.join(tmp, 'home');
    fs.mkdirSync(process.env.KIMI_CODE_HOME, { recursive: true });

    const pluginSrc = path.join(tmp, 'src-plugin');
    fs.mkdirSync(path.join(pluginSrc, 'skills', 'hello'), { recursive: true });
    fs.writeFileSync(path.join(pluginSrc, 'kimi.plugin.json'), JSON.stringify({
      name: 'real-alpha-plugin',
      version: '1.2.0',
      description: 'Real isolated plugin fixture',
      skills: './skills/',
      interface: { displayName: 'Real Alpha Plugin', shortDescription: 'Isolated real alpha' },
    }));
    fs.writeFileSync(path.join(pluginSrc, 'skills', 'hello', 'SKILL.md'), '---\nname: hello\ndescription: Isolated hello skill\n---\nHello world\n');
    const mktPath = path.join(tmp, 'marketplace.json');
    fs.writeFileSync(mktPath, JSON.stringify({
      version: '2',
      plugins: [{ id: 'real-alpha-plugin', displayName: 'Real Alpha Plugin', description: 'Real fixture catalog entry', source: pluginSrc, version: '1.2.0', tier: 'official' }],
    }));
    process.env.KIMI_CODE_PLUGIN_MARKETPLACE_URL = mktPath;

    track(() => {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      if (prevHome === undefined) delete process.env.KIMI_CODE_HOME;
      else process.env.KIMI_CODE_HOME = prevHome;
      if (prevMkt === undefined) delete process.env.KIMI_CODE_PLUGIN_MARKETPLACE_URL;
      else process.env.KIMI_CODE_PLUGIN_MARKETPLACE_URL = prevMkt;
      if (prevStore === undefined) delete process.env.KIMI_BOT_PLUGIN_TEST_STORE;
      else process.env.KIMI_BOT_PLUGIN_TEST_STORE = prevStore;
    });

    const mgr = new KimiPluginManager({ binaryPath: realKimiPath, idleTimeoutMs: 180_000 });
    track(() => mgr.dispose());

    const mkt = await mgr.listMarketplace(true);
    expect(mkt.some((m) => m.id === 'real-alpha-plugin')).toBe(true);

    const installed = await mgr.install({ marketplaceId: 'real-alpha-plugin' });
    expect(installed.id).toBe('real-alpha-plugin');
    expect(installed.enabled).toBe(true);

    const managedDir = path.join(tmp, 'home', 'plugins', 'managed', 'real-alpha-plugin');
    expect(fs.existsSync(path.join(managedDir, 'kimi.plugin.json'))).toBe(true);
    const recordPath = path.join(tmp, 'home', 'plugins', 'installed.json');
    const onDisk = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    expect(onDisk.plugins.some((p: { id: string }) => p.id === 'real-alpha-plugin')).toBe(true);

    const info = await mgr.getInfo('real-alpha-plugin');
    expect(info.skills.some((s) => s.name === 'hello')).toBe(true);
    expect(info.diagnostics.length).toBe(0);

    await mgr.setEnabled('real-alpha-plugin', false);
    const afterDis = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    expect(afterDis.plugins.find((p: { id: string }) => p.id === 'real-alpha-plugin')?.enabled).toBe(false);

    await mgr.setEnabled('real-alpha-plugin', true);
    await mgr.remove('real-alpha-plugin');
    const afterRem = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    expect(afterRem.plugins.some((p: { id: string }) => p.id === 'real-alpha-plugin')).toBe(false);

    mgr.dispose();

    const afterStat = fs.existsSync(realUserInstalled) ? fs.statSync(realUserInstalled).mtimeMs : null;
    expect(afterStat).toBe(beforeStat);
  }, 120_000);
});
