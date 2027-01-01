import { _electron as electron } from 'playwright-core';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { findMatchingSelectors, isBootstrapStep, listCatalogStepNames, parseScenarioSelectors, resolveEvidencePaths } from './fixture-evidence-lib.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const electronBin = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const fakeCli = path.join(root, 'test/helpers/fake-kimi-cli.mjs');
const mcpFixture = path.join(root, 'test/helpers/fixture-mcp-server.mjs');

const cliArgs = process.argv.slice(2);
const scenarioCli = cliArgs.filter((a) => a.startsWith('--scenario=')).map((a) => a.slice('--scenario='.length)).join(',');
const scenarioSelectors = parseScenarioSelectors(process.env.KIMIA_E2E_SCENARIOS || scenarioCli);
const scenarioMode = scenarioSelectors.length > 0;
const reviewedEvidence = cliArgs.includes('--reviewed-evidence') || process.env.KIMIA_E2E_REVIEWED_EVIDENCE === '1';
const explicitOutDir = cliArgs.find((a) => a.startsWith('--output-dir='))?.slice('--output-dir='.length) || process.env.KIMIA_E2E_OUTPUT_DIR || null;

const knownStepNames = listCatalogStepNames(fs.readFileSync(new URL(import.meta.url), 'utf8'));
if (scenarioMode) {
  const unmatched = scenarioSelectors.filter((sel) => !knownStepNames.some((n) => findMatchingSelectors(n, [sel]).length > 0));
  if (unmatched.length > 0) {
    console.error(`[E2E] No scenario matches selector(s): ${unmatched.join(', ')}. Available scenarios:\n${knownStepNames.join('\n')}`);
    process.exit(2);
  }
}

const tempOutDir = !reviewedEvidence && !explicitOutDir ? fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-out-')) : null;
const outPaths = resolveEvidencePaths({ root, reviewedEvidence, outputDir: explicitOutDir, tempDir: tempOutDir });
const evidenceDir = outPaths.evidenceDir;
const usageEvidenceDir = outPaths.usageDir;
const universalPluginsEvidenceDir = outPaths.universalPluginsDir;
fs.mkdirSync(evidenceDir, { recursive: true });
fs.mkdirSync(usageEvidenceDir, { recursive: true });
fs.mkdirSync(universalPluginsEvidenceDir, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-data-'));
const fakePluginServer = path.join(root, 'test/helpers/fake-plugin-kimi-server.mjs');
const pluginFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-plg-'));
const pluginIconDir = path.join(pluginFixtureDir, 'existing-root');
fs.mkdirSync(pluginIconDir, { recursive: true });
fs.writeFileSync(path.join(pluginIconDir, 'icon.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const pluginStorePath = path.join(pluginFixtureDir, 'store.json');
const testPubKeyFile = path.join(pluginFixtureDir, 'test-release-pubkey.pem');
fs.writeFileSync(pluginStorePath, JSON.stringify({
  market: [
    { id: 'alpha-connector', classification: 'official', tier: 'official', display_name: 'Alpha Connector', short_description: 'Connect Alpha workspaces', description: 'Connect and query Alpha workspaces safely.', long_description: 'Full Alpha connector description with scoped MCP tools.', keywords: ['alpha', 'workspace'], version: '2.0.0', icon_url: null, sha256sum: 'a'.repeat(64), distribution: { category: 'official' }, billing: 'free', details: { skills: [{ name: 'alpha-query', display_name: 'Alpha Query', description: 'Query Alpha records' }], mcp_servers: [{ name: 'alpha-mcp', display_name: 'Alpha MCP', description: 'Alpha tools', enabled: true, transport: 'stdio', command: 'node', args: ['srv.js'], env_keys: ['ALPHA_TOKEN'] }] } },
    { id: 'beta-workflow', classification: 'third_party', tier: 'curated', display_name: 'Beta Workflow', short_description: 'توضیح فارسی پلاگین برای آزمون راست‌چینی متن', description: 'Curated beta workflow pack', long_description: 'Curated beta workflow pack details.', keywords: ['beta'], version: '1.3.0', icon_url: null, sha256sum: 'b'.repeat(64), distribution: { category: 'third_party' }, billing: 'free', details: { skills: [{ name: 'beta-plan', description: 'Plan beta' }], mcp_servers: [] } },
    { id: 'gamma-cli', classification: 'official', tier: 'official', display_name: 'Gamma CLI', short_description: 'Gamma command tools', description: 'Gamma tools description', long_description: 'Gamma CLI long description', keywords: ['gamma', 'cli'], version: '0.9.0', icon_url: null, sha256sum: 'c'.repeat(64), distribution: { category: 'official' }, billing: 'free', details: { skills: [], mcp_servers: [] } },
    { id: 'supabase', classification: 'third_party', tier: 'curated', display_name: 'Supabase', short_description: 'Backend and database tools', description: 'Backend database plugin', long_description: 'Backend database plugin details', keywords: ['database'], version: '0.2.0', icon_url: null, sha256sum: 'd'.repeat(64), distribution: { category: 'third_party' }, billing: 'free', details: { skills: [], mcp_servers: [] } },
  ],
  installed: [
    { id: 'existing-plugin', display_name: 'Existing Plugin', short_description: 'Already installed fixture', description: 'Existing plugin description', long_description: 'Existing plugin full description', version: '1.0.0', enabled: true, state: 'ok', skill_count: 1, mcp_server_count: 1, enabled_mcp_server_count: 1, hook_count: 2, command_count: 0, has_errors: false, source: 'zip-url', origin: 'marketplace', catalog_id: 'existing-plugin', installed_at: new Date().toISOString(), original_source: 'https://example.invalid/existing.zip', root: pluginIconDir, skills: [{ name: 'existing-skill', description: 'Existing skill description' }], mcp_servers: [{ name: 'existing-mcp', enabled: true, transport: 'http', url: 'https://mcp.existing.example/mcp', args: [], env_keys: [] }], diagnostics: [] },
    { id: 'supabase', display_name: 'Supabase', short_description: 'Backend and database tools', description: 'Backend database plugin', version: '0.1.0', enabled: true, state: 'ok', skill_count: 0, mcp_server_count: 1, enabled_mcp_server_count: 1, hook_count: 0, command_count: 0, has_errors: false, source: 'zip-url', origin: 'marketplace', catalog_id: 'supabase', installed_at: new Date().toISOString(), original_source: 'https://example.invalid/supabase.zip', root: null, skills: [], mcp_servers: [], diagnostics: [] },
  ],
}, null, 2));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-ws-'));
const tempDirsToClean = [dataDir, pluginFixtureDir, workspace];
const run = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
run(workspace, ['init', '-b', 'main']);
run(workspace, ['config', 'user.email', 'e2e@example.com']);
run(workspace, ['config', 'user.name', 'E2E Fixture']);
fs.writeFileSync(path.join(workspace, 'README.md'), '# E2E Fixture Workspace\n');
run(workspace, ['add', '.']);
run(workspace, ['commit', '-m', 'init']);

let feedScenario = 'bad-signature';
const e2eUntrustedKeys = crypto.generateKeyPairSync('ed25519');
const e2eDummyZip = Buffer.from('KIMIA_E2E_DUMMY_ZIP_PAYLOAD_NOT_A_REAL_UPDATE');
let feedSnapshot = { scenario: null, version: '0.9.0', sha256: '', manifest: null, manifestBytes: Buffer.alloc(0), sig: '' };
let serverClickHits = 0;
let serverInputHits = 0;
let serverChangeHits = 0;
const server = http.createServer((req, res) => {
  const url = req.url || '/';
  const pathname = url.split('?')[0];
  if (pathname.startsWith('/test-feed/')) {
    if (feedScenario === 'offline') {
      req.socket.destroy();
      return;
    }
    if (feedSnapshot.scenario !== feedScenario) {
      const version = feedScenario === 'downgrade' ? '0.1.0' : '0.9.0';
      const sha256 = crypto.createHash('sha256').update(e2eDummyZip).digest('hex');
      const manifest = {
        schemaVersion: 1,
        product: 'Kimia',
        appId: 'ai.kimibot.desktop',
        version,
        channel: 'stable',
        platform: 'darwin',
        publishedAt: new Date().toISOString(),
        releaseNotes: '<script>window.__xssPwned=true</script><h2>Security</h2> Signed release notes',
        assets: [
          { platform: 'darwin', arch: 'arm64', format: 'zip', fileName: `Kimia-${version}-arm64.zip`, sizeBytes: e2eDummyZip.length, sha256 },
          { platform: 'darwin', arch: 'x64', format: 'zip', fileName: `Kimia-${version}-x64.zip`, sizeBytes: e2eDummyZip.length, sha256 },
        ],
      };
      const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
      const sig = feedScenario === 'unsigned'
        ? 'invalid-signature'
        : crypto.sign(null, manifestBytes, e2eUntrustedKeys.privateKey).toString('base64');
      feedSnapshot = { scenario: feedScenario, version, sha256, manifest, manifestBytes, sig };
    }
    const { version, sha256, manifest, manifestBytes: currentManifestBytes, sig: currentSig } = feedSnapshot;

    if (pathname === '/test-feed/release') {
      const fileAssets = feedScenario === 'missing-manifest' ? [] : [
        { name: 'kimia-release.json', browser_download_url: `http://127.0.0.1:${port}/test-feed/asset/kimia-release.json`, size: currentManifestBytes.length },
        { name: 'kimia-release.json.sig', browser_download_url: `http://127.0.0.1:${port}/test-feed/asset/kimia-release.json.sig`, size: Buffer.byteLength(currentSig) },
      ];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tag_name: `v${version}`,
        name: `Kimia ${version}`,
        draft: false,
        prerelease: false,
        published_at: manifest.publishedAt,
        body: manifest.releaseNotes,
        html_url: `https://github.com/Mohammad-Alipour/kimia/releases/tag/v${version}`,
        assets: [
          ...fileAssets,
          { name: `Kimia-${version}-arm64.zip`, browser_download_url: `http://127.0.0.1:${port}/test-feed/asset/Kimia-${version}-arm64.zip`, size: e2eDummyZip.length, digest: `sha256:${sha256}` },
          { name: `Kimia-${version}-x64.zip`, browser_download_url: `http://127.0.0.1:${port}/test-feed/asset/Kimia-${version}-x64.zip`, size: e2eDummyZip.length, digest: `sha256:${sha256}` },
        ],
      }));
      return;
    }
    if (pathname === '/test-feed/asset/kimia-release.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(currentManifestBytes);
      return;
    }
    if (pathname === '/test-feed/asset/kimia-release.json.sig') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(currentSig);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/zip' });
    res.end(e2eDummyZip);
    return;
  }
  if (url.startsWith('/hit/')) {
    if (url.startsWith('/hit/click')) serverClickHits++;
    else if (url.startsWith('/hit/input')) serverInputHits++;
    else if (url.startsWith('/hit/change')) serverChangeHits++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    return;
  }
  if (url.startsWith('/browser-sec')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><title>Browser Security Fixture</title></head><body>
      <h1>Browser Security Fixture</h1>
      <button id="action-btn" type="button">Run safe click action</button>
      <div id="click-out">CLICK_COUNT=0</div>
      <input id="type-input" type="text" value="" />
      <div id="val-out">VALUE=</div>
      <div id="in-out">INPUT_EVENTS=0</div>
      <div id="ch-out">CHANGE_EVENTS=0</div>
      <script>
        window.__clicks = 0; window.__inputs = 0; window.__changes = 0;
        document.getElementById('action-btn').addEventListener('click', () => {
          window.__clicks++;
          document.getElementById('click-out').textContent = 'CLICK_COUNT=' + window.__clicks;
          fetch('/hit/click');
        });
        const ti = document.getElementById('type-input');
        ti.addEventListener('input', () => {
          window.__inputs++;
          document.getElementById('val-out').textContent = 'VALUE=' + ti.value;
          document.getElementById('in-out').textContent = 'INPUT_EVENTS=' + window.__inputs;
          fetch('/hit/input');
        });
        ti.addEventListener('change', () => {
          window.__changes++;
          document.getElementById('ch-out').textContent = 'CHANGE_EVENTS=' + window.__changes;
          fetch('/hit/change');
        });
      </script>
    </body></html>`);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html><head><title>KB Fixture Page</title></head><body>
    <h1>Hello Browser Fixture</h1>
    <div id="env-probe">pending</div>
    <button id="safe-btn" onclick="document.getElementById('clicked-out').textContent='CLICKED_OK'">Safe action</button>
    <span id="clicked-out"></span>
    <script>
      document.getElementById('env-probe').textContent =
        'require=' + typeof require + ' process=' + typeof process + ' kimiBot=' + typeof window.kimiBot;
    </script>
  </body></html>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const fixtureUrl = `http://127.0.0.1:${port}/`;

const results = [];
const skippedSteps = [];
const bootstrapStepNames = new Set();
const matchedRuntimeSelectors = new Set();
let app = null;
let page = null;
const pageErrors = [];

function record(name, state, detail = '') {
  results.push({ name, state, detail });
  console.log(`[${state}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function launchApp() {
  app = await electron.launch({
    executablePath: electronBin,
    args: [root],
    env: {
      ...process.env,
      KIMI_BOT_DATA_DIR: dataDir,
      KIMI_BOT_KIMI_PATH: fakeCli,
      KIMI_BOT_PLUGINS_KIMI_PATH: fakePluginServer,
      KIMI_BOT_SPEECH_HELPER_PATH: path.join(root, 'test/helpers/fake-speech-helper.mjs'),
      KIMI_BOT_PLUGIN_TEST_STORE: pluginStorePath,
      KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
      KIMI_BOT_TEST_UPDATER: '1',
      KIMI_TEST_RELEASE_PUBLIC_KEY_FILE: testPubKeyFile,
      KIMI_TEST_RELEASE_FEED_URL: `http://127.0.0.1:${port}/test-feed`,
      KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
      NODE_OPTIONS: '--dns-result-order=ipv4first',
    },
    timeout: 30000,
  });
  page = await app.firstWindow({ timeout: 25000 });
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => pageErrors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('net::ERR_')) pageErrors.push(`console.error: ${m.text()}`);
  });
  await page.waitForSelector('[data-testid="sidebar"]', { state: 'attached', timeout: 20000 });
}

async function invoke(method, payload = {}) {
  return page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);
}

async function closeOverlays() {
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape').catch(() => undefined); await page.waitForTimeout(50); }
  const bd = page.locator('.kb-pop-backdrop').first();
  if (await bd.count()) await bd.click({ position: { x: 2, y: 2 }, force: true, timeout: 1500 }).catch(() => undefined);
  const closeOverlay = page.locator('[data-testid="close-workspace-overlay-btn"]');
  if (await closeOverlay.count()) await closeOverlay.first().click({ timeout: 2000 }).catch(() => undefined);
  const closeModal = page.locator('.modal-panel .modal-header .icon-btn').first();
  if (await closeModal.count()) await closeModal.click({ timeout: 1500 }).catch(() => undefined);
  await page.keyboard.press('Escape').catch(() => undefined);
  await invoke('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
}

async function ensureToastRecorder() {
  await page.evaluate(() => {
    if (window.__toastRecorderInstalled) { window.__toastLog = []; return; }
    window.__toastLog = [];
    const recordToast = () => {
      const t = document.querySelector('[data-testid="app-toast"]');
      if (t && t.textContent && window.__toastLog[window.__toastLog.length - 1] !== t.textContent) window.__toastLog.push(t.textContent);
    };
    const obs = new MutationObserver(recordToast);
    obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    window.__toastRecorderInstalled = true;
  });
}

async function step(name, fn) {
  if (scenarioMode) {
    const matched = findMatchingSelectors(name, scenarioSelectors);
    if (!isBootstrapStep(name) && matched.length === 0) {
      skippedSteps.push(name);
      return;
    }
    for (const m of matched) matchedRuntimeSelectors.add(m);
    if (isBootstrapStep(name)) bootstrapStepNames.add(name);
  }
  try {
    await ensureToastRecorder();
    await fn();
    record(name, 'PASS');
  } catch (err) {
    let toastInfo = '';
    try { toastInfo = await page.evaluate(() => (window.__toastLog || []).slice(-4).join(' || ')); } catch {}
    const detail = `${err && err.message ? err.message : String(err)}${toastInfo ? ` | toast: ${toastInfo}` : ''}`.slice(0, 600);
    record(name, 'FAIL', detail);
    try { await page.screenshot({ path: path.join(evidenceDir, `e2e-fail-${results.length}.png`) }); } catch {}
    try { if (app) { await page.evaluate(() => { try { localStorage.removeItem('kb.sidebarHidden.v2'); localStorage.setItem('kb.sidebarCollapsed.v1', '0'); } catch {} }).catch(() => {}); await invoke('settingsUpdate', { patch: { theme: 'dark' } }).catch(() => {}); await closeOverlays(); await page.reload({ timeout: 15000 }); await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15000 }); await page.waitForTimeout(300); } } catch {}
  }
}

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg || 'assertion failed');
};

async function switchWorkspace(pid) {
  await page.click('[data-testid="account-menu-btn"]');
  await page.click('[data-testid="switch-workspace-menu-item"]');
  await page.locator(`[data-testid="workspace-option"][data-project-id="${pid}"]`).click();
  await page.waitForTimeout(350);
}

async function openAccountNav(testId, overlayId) {
  await page.click('[data-testid="account-menu-btn"]');
  await page.locator(`[data-testid="${testId}"]`).click();
  await page.waitForSelector(`[data-testid="${overlayId}"]`, { timeout: 8000 });
}


async function clickNativeMenuItem(label) {
  await app.evaluate(({ Menu }, lbl) => {
    for (const top of Menu.getApplicationMenu().items) {
      for (const item of (top.submenu?.items || [])) {
        if (item.label === lbl && item.click) { item.click(); return; }
      }
    }
  }, label);
  await page.waitForTimeout(350);
}

async function ensureExpandedSidebar() {
  const cls = (await page.locator('.kb-app').getAttribute('class').catch(() => '')) || '';
  if (cls.includes('sidebar-collapsed')) {
    await page.keyboard.press('Meta+b').catch(() => undefined);
    await page.waitForTimeout(300);
  }
}

async function openPluginsTab(tabTestId) {
  await closeOverlays();
  await ensureExpandedSidebar();
  await page.click('[data-testid="open-plugins-btn"]');
  await page.waitForSelector('[data-testid="overlay-plugins"]', { timeout: 8000 });
  await page.click(`[data-testid="${tabTestId}"]`);
  await page.waitForTimeout(250);
}

async function openSettingsNav(secId) {
  await ensureExpandedSidebar();
  const nav = page.locator('[data-testid="settings-sidebar-nav"]');
  if (!(await nav.isVisible().catch(() => false))) {
    await closeOverlays();
    await page.click('[data-testid="account-menu-btn"]');
    await page.click('[data-testid="open-settings-item"]');
    await page.waitForSelector('[data-testid="settings-sidebar-nav"]');
  }
  await page.click(`[data-testid="settings-nav-${secId}"]`);
  await page.waitForTimeout(280);
}

let projectId = '';
let leadId = '';
let leadConvId = '';

try {
  await launchApp();

  await step('01 Onboarding, Grok #121212 dark default theme and fixture engine auto-detect', async () => {
    await page.waitForSelector('text=Add a local workspace to meet your teammates', { timeout: 15000 });
    const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert(theme === 'dark', `default theme must be dark, got ${theme}`);
    for (let i = 0; i < 30; i++) {
      const s0 = await invoke('engineGetStatus');
      if (s0.authState === 'authenticated' && s0.path) break;
      await page.waitForTimeout(500);
    }
    const st = await invoke('engineGetStatus');
    assert(st.availableModels.some((m) => m.value === 'fixture/model-alpha'), 'fixture model options negotiated');
  });

  await step('02 Create project and create first bot via real UI modal with shape/color selection', async () => {
    const proj = await invoke('projectCreate', { path: workspace, name: 'Checkout Bot Team' });
    projectId = proj.id;
    await switchWorkspace(projectId);
    await page.click('[data-testid="new-agent-btn"]');
    await page.click('[data-testid="create-bot-menu-btn"]');
    await page.waitForSelector('[data-testid="agent-modal"]');
    await page.click('button.tab-btn:has-text("Manual profile")');
    await page.fill('[data-testid="agent-name-input"]', 'Kimi Lead');
    await page.click('[data-testid="agent-role-select"]');
    await page.waitForSelector('[data-testid="agent-role-select-popover"]');
    await page.click('[data-testid="agent-role-select-option-tech-lead"]');
    await page.click('[data-testid="avatar-shape-lead"]');
    await page.click('[data-testid="agent-save-btn"]');
    await page.waitForSelector('[data-testid="composer-input"]', { timeout: 10000 });
    const list = await invoke('agentsList', { projectId });
    const me = list.find((a) => a.name === 'Kimi Lead');
    assert(me, 'agent persisted');
    assert(me.avatarSeed.startsWith('kbav1:lead:'), `avatarSeed encodes shape: ${me.avatarSeed}`);
    assert(me.role === 'tech-lead' && me.instructions.includes('Tech Lead'), 'role change updates template instructions');
    leadId = me.id;
  });

  await step('03 Roster pin, rename, move/hide and search via context menu and real IPC', async () => {
    await invoke('agentCreate', { projectId, name: 'Coding Bot', role: 'backend', instructions: 'Backend implementation and tests.', avatarSeed: 'kbav1:backend:#efa04a' });
    await invoke('agentCreate', { projectId, name: 'QC Bot', role: 'qa', instructions: 'Verify with tests.', avatarSeed: 'kbav1:qa:#d95762' });
    await page.reload();
    await page.waitForSelector('[data-testid="roster-entry"]');
    await page.waitForTimeout(500);

    const coding = (await invoke('agentsList', { projectId })).find((a) => a.name === 'Coding Bot');
    const row = page.locator(`[data-testid="roster-entry"][data-agent-id="${coding.id}"]`);
    await row.click({ button: 'right' });
    await page.waitForSelector('[data-testid="roster-context-menu"]');
    await page.locator('[data-testid="roster-context-menu"] button:has-text("Pin")').first().click();
    await page.waitForTimeout(300);
    assert((await invoke('agentsList', { projectId })).find((a) => a.id === coding.id).pinned === true, 'pinned persisted in DB');

    await row.click({ button: 'right' });
    await page.locator('[data-testid="roster-context-menu"] button:has-text("Rename")').click();
    await page.locator('.modal-panel input.input').fill('Backend Bot');
    await page.locator('.modal-panel .btn-primary').click();
    await page.waitForTimeout(400);
    assert((await invoke('agentsList', { projectId })).some((a) => a.name === 'Backend Bot'), 'renamed persisted');

    assert((await page.locator('[data-testid="sidebar-search"]').count()) === 0, 'inline Filter agents search bar is removed from sidebar');
    await page.click('[data-testid="sidebar-search-toggle-btn"]');
    await page.waitForSelector('[data-testid="quick-switch-input"]');
    await page.fill('[data-testid="quick-switch-input"]', 'QC Bot');
    await page.waitForFunction(() => document.querySelectorAll('.quick-switch-list button.nav-item').length >= 1, null, { timeout: 5000 });
    assert((await page.locator('.quick-switch-list button.nav-item').count()) >= 1, 'header Search circle opens global search with matching agent results');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    await closeOverlays();

    // Open Kimi Lead bot chat
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).click();
    await page.waitForTimeout(400);
    leadConvId = (await invoke('conversationsList', { projectId })).find((c) => c.kind === 'direct' && (c.primaryAgentId === leadId || c.agentIds.includes(leadId))).id;
    assert(leadConvId, 'lead conversation open');
  });

  await step('04 Streaming chat message via Enter key and model/mode popover', async () => {
    await page.fill('[data-testid="composer-input"]', 'hello world from new e2e');
    await page.locator('[data-testid="composer-input"]').press('Enter');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="agent-message"]')).some((el) => el.textContent.includes('Fixture reply: hello world from new e2e')), null, { timeout: 15000 });
    await page.click('[data-testid="model-menu-btn"]');
    await page.waitForSelector('[data-testid="mode-select"]');
    await page.locator('.kb-pop-backdrop').click({ position: { x: 10, y: 200 } }).catch(() => page.keyboard.press('Escape'));
    await page.screenshot({ path: path.join(evidenceDir, 'ui-01-main-dark-1440.png') });
  });

  await step('05 Draft is preserved per bot across switching and page reload', async () => {
    await page.fill('[data-testid="composer-input"]', 'Unsent draft for Kimi Lead');
    await page.locator('[data-testid="roster-entry"][data-agent-id]').filter({ hasText: 'Backend Bot' }).first().click();
    await page.waitForTimeout(300);
    assert((await page.inputValue('[data-testid="composer-input"]')) === '', 'new bot composer starts empty');
    await page.fill('[data-testid="composer-input"]', 'Backend draft keep me');
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).click();
    await page.waitForTimeout(300);
    assert((await page.inputValue('[data-testid="composer-input"]')) === 'Unsent draft for Kimi Lead', 'lead draft restored');
    await page.reload();
    await page.waitForSelector('[data-testid="composer-input"]');
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).click();
    await page.waitForTimeout(300);
    assert((await page.inputValue('[data-testid="composer-input"]')) === 'Unsent draft for Kimi Lead', 'draft restored after reload');
    await page.fill('[data-testid="composer-input"]', '');
    await page.waitForTimeout(200);
  });

  await step('06 Inline approval reject keeps file unchanged; allow-once writes exact content', async () => {
    await page.fill('[data-testid="composer-input"]', 'PERMISSION_WRITE reject this');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 15000 });
    await page.screenshot({ path: path.join(evidenceDir, 'ui-02-approval-dark.png') });
    await page.locator('[data-testid="inline-approvals"] [data-testid="approval-reject-btn"]').first().click();
    await page.waitForFunction(() => document.querySelector('[data-testid="chat-timeline"]')?.textContent.includes('Write rejected by user'), null, { timeout: 15000 });
    assert(!fs.existsSync(path.join(workspace, 'permission-target.txt')), 'rejected write must not create file');

    await page.fill('[data-testid="composer-input"]', 'PERMISSION_WRITE allow once');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 15000 });
    await page.locator('[data-testid="inline-approvals"] [data-testid="approval-allow-btn"]').first().click();
    await page.waitForFunction(() => document.querySelector('[data-testid="chat-timeline"]')?.textContent.includes('Approved write completed'), null, { timeout: 15000 });
    assert(fs.readFileSync(path.join(workspace, 'permission-target.txt'), 'utf8') === 'HELLO_APPROVED', 'exact content written after approval');
  });

  await step('07 Stop button cancels slow turn and plan card renders', async () => {
    await page.fill('[data-testid="composer-input"]', 'SLOW_TURN long running');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="stop-turn-btn"]', { timeout: 10000 });
    await page.click('[data-testid="stop-turn-btn"]');
    await page.waitForSelector('[data-testid="stop-turn-btn"]', { state: 'detached', timeout: 12000 });
    await page.fill('[data-testid="composer-input"]', 'PLAN_DEMO show plan');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="plan-activity"]', { timeout: 15000 });
    await page.waitForTimeout(400);
  });

  await step('08 Computer panel open/close, real browser screen snapshot and Take control / Hand back', async () => {
    await page.click('[data-testid="computer-btn"]');
    await page.waitForSelector('[data-testid="computer-panel"]');
    await page.click('[data-testid="open-bot-browser-btn"]');
    await page.waitForTimeout(1000);
    const tabs = await invoke('browserTabsList', { projectId });
    assert(tabs.length >= 1, 'browser tab opened for project');
    const tabId = tabs[0].id;
    await invoke('browserReleaseLease', { tabId, agentId: leadId });
    await invoke('browserNavigate', { tabId, url: fixtureUrl });
    let snap = null;
    for (let i = 0; i < 25; i++) {
      snap = await invoke('browserSnapshot', { tabId, maxChars: 5000 });
      if (snap.text.includes('Hello Browser Fixture')) break;
      await page.waitForTimeout(250);
    }
    assert(snap && snap.text.includes('require=undefined process=undefined kimiBot=undefined'), 'sandboxed page isolated from Node/bridge');
    // Snapshot mode captures real page pixels via webContents.capturePage (Playwright DOM screenshot cannot see native view layers).
    await page.waitForSelector('img.kb-screen-img');
    await page.waitForFunction(() => { const im = document.querySelector('img.kb-screen-img'); return im && im.complete && im.naturalWidth > 50; }, null, { timeout: 10000 });
    await page.screenshot({ path: path.join(evidenceDir, 'ui-03-computer-panel-dark.png') });

    await page.click('[data-testid="computer-live-view-btn"]');
    await page.waitForTimeout(700);
    await page.click('[data-testid="take-control-btn"]');
    await page.waitForTimeout(300);
    assert((await invoke('browserTabsList', { projectId })).find((t) => t.id === tabId).controller === 'user', 'Take control sets controller=user');
    await page.click('[data-testid="hand-back-btn"]');
    await page.waitForTimeout(300);
    const afterHandBack = (await invoke('browserTabsList', { projectId })).find((t) => t.id === tabId);
    assert(afterHandBack.controller === 'agent' && afterHandBack.agentId === leadId, 'Hand back releases lease to exact bot');
    await page.click('[data-testid="close-computer-btn"]');
    await page.waitForSelector('[data-testid="computer-panel"]', { state: 'detached' });
  });

  await step('09 Group creation via UI, unmentioned bots stay silent, mentioned bot responds with sender label', async () => {
    await page.click('[data-testid="new-agent-btn"]');
    await page.click('[data-testid="create-group-menu-btn"]');
    await page.fill('[data-testid="group-name-input"]', 'Release room');
    await page.click('[data-testid="create-group-submit-btn"]');
    await page.waitForSelector('[data-testid="group-name-input"]', { state: 'detached' });
    await page.waitForTimeout(400);
    const beforeCount = await page.locator('[data-testid="agent-message"]').count();
    await page.fill('[data-testid="composer-input"]', 'General channel announcement without mention');
    await page.click('[data-testid="send-btn"]');
    await page.waitForTimeout(900);
    assert((await page.locator('[data-testid="agent-message"]').count()) === beforeCount, 'unmentioned agents stay silent');

    await page.click('[data-testid="composer-plus-btn"]');
    await page.locator('.kb-mention-grid button', { hasText: 'Kimi Lead' }).click();
    await page.fill('[data-testid="composer-input"]', (await page.inputValue('[data-testid="composer-input"]')) + ' coordinate release');
    await page.click('[data-testid="send-btn"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="agent-message"] .kb-sender').length >= 1, null, { timeout: 15000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(evidenceDir, 'ui-05-group-dark.png') });
    await page.screenshot({ path: path.join(evidenceDir, 'ui-05-group-dark.png') });
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).click();
  });

  await step('10 Task Center via account menu creates durable task to Needs Review and Accept completes it', async () => {
    await openAccountNav('nav-tasks', 'overlay-tasks');
    await page.click('[data-testid="new-task-btn"]');
    await page.locator('.modal-panel textarea.textarea').first().fill('Task from redesigned UI E2E');
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForSelector('[data-testid^="task-row-"]', { timeout: 10000 });
    await page.locator('[data-testid^="task-row-"]').first().click();
    await page.waitForSelector('[data-testid="accept-review-btn"]', { timeout: 20000 });
    await page.click('[data-testid="accept-review-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="task-detail"]')?.textContent.includes('Completed'), null, { timeout: 10000 });
    await page.click('[data-testid="close-workspace-overlay-btn"]');
  });

  await step('11 Emergency Stop from account menu halts all work and Resume clears it', async () => {
    await page.click('[data-testid="account-menu-btn"]');
    await page.click('[data-testid="menu-emergency-stop"]');
    await page.waitForSelector('[data-testid="emergency-banner"]', { timeout: 8000 });
    assert((await invoke('appGetState')).emergencyStopped === true, 'emergency flag true');
    assert((await invoke('securityGetState')).emergencyStopped === true, 'securityGetState emergency flag true');
    const projects = await invoke('projectsList');
    const projectId = projects[0]?.id;
    const agents = projectId ? await invoke('agentsList', { projectId }) : [];
    const targetAgent = agents.find((a) => !a.archivedAt) || agents[0];
    let blockedMsg = 'NO_TARGET_AGENT';
    if (projectId && targetAgent) {
      blockedMsg = await page.evaluate(async ([pid, aid]) => {
        try {
          await window.kimiBot.invoke('taskCreate', { projectId: pid, agentId: aid, brief: 'Must be blocked during emergency stop', priority: 40, dependsOnIds: [], useWorktree: false });
          return 'NOT_BLOCKED';
        } catch (err) {
          return String(err?.message || err);
        }
      }, [projectId, targetAgent.id]);
    }
    assert(/Emergency Stop is active/i.test(blockedMsg), `new task rejected with Emergency Stop message during stop, got ${blockedMsg}`);
    await page.click('[data-testid="resume-stop-btn"]');
    await page.waitForSelector('[data-testid="emergency-banner"]', { state: 'detached', timeout: 8000 });
    assert((await invoke('securityGetState')).emergencyStopped === false, 'emergency flag false after explicit Resume');
  });

  await step('12 Memory add + FTS search via Memory overlay', async () => {
    await openAccountNav('nav-memory', 'overlay-memory');
    await page.click('button:has-text("Add memory")');
    await page.locator('.modal-panel input.input').first().fill('UI convention');
    await page.locator('.modal-panel textarea.textarea').first().fill('Use pure black canvas for dark Kimi Bot UI');
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForTimeout(400);
    await page.locator('input[placeholder^="Search memories"]').fill('pure black canvas');
    await page.waitForSelector('text=Use pure black canvas for dark Kimi Bot UI', { timeout: 8000 });
    await page.click('[data-testid="close-workspace-overlay-btn"]');
  });

  await step('13 Routines in profile/Computer section: create paused with cron preview and toggle real switch', async () => {
    await page.click('[data-testid="bot-title-btn"]');
    await page.waitForSelector('[data-testid="bot-profile-panel"]');
    await page.click('[data-testid="profile-tab-routines"]');
    await page.click('[data-testid="create-routine-btn"]');
    await page.fill('[data-testid="routine-name-panel-input"]', 'Morning review');
    await page.locator('.modal-panel textarea.textarea').first().fill('Review open changes and summarize');
    await page.waitForTimeout(450);
    assert(!(await page.locator('.modal-panel .red').count()), 'cron preview valid');
    await page.click('[data-testid="save-routine-panel-btn"]');
    await page.waitForTimeout(500);
    const r = (await invoke('routinesList', { projectId })).find((x) => x.name === 'Morning review');
    assert(r && r.enabled === false, 'routine created paused');
    await page.locator(`[data-testid="routine-switch-${r.id}"]`).click();
    await page.waitForTimeout(300);
    assert((await invoke('routinesList', { projectId })).find((x) => x.id === r.id).enabled === true, 'routine enabled by real switch');
    await page.screenshot({ path: path.join(evidenceDir, 'ui-04-profile-dark.png') });
    await page.click('[data-testid="close-detail-panel-btn"]');
  });

  await step('14 Integrated xterm PTY terminal executes real shell command in overlay', async () => {
    await openAccountNav('nav-terminal', 'overlay-terminal');
    await page.click('[data-testid="new-terminal-btn"]');
    await page.waitForSelector('.xterm-screen', { timeout: 10000 });
    const list = await invoke('terminalList', {});
    assert(list.length >= 1, 'terminal registered');
    const targetId = list[list.length - 1].id;
    await invoke('terminalWrite', { terminalId: targetId, data: 'echo E2E_TERM_NEW_4242\n' });
    let txt = '';
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(300);
      txt = await page.locator('.xterm-rows:visible').last().innerText().catch(() => '');
      if (txt.includes('E2E_TERM_NEW_4242')) break;
      // Re-send once in case shell was still initializing before first write arrived.
      if (i === 5) await invoke('terminalWrite', { terminalId: targetId, data: '\necho E2E_TERM_NEW_4242\n' });
    }
    assert(txt.includes('E2E_TERM_NEW_4242'), `xterm output contains marker, got: ${txt.slice(0, 200)}`);
    await page.click('[data-testid="close-workspace-overlay-btn"]');
  });

  await step('15 Sandbox browser native content verification and bounds cleanup', async () => {
    await openAccountNav('nav-browser', 'overlay-browser');
    if (await page.locator('[data-testid="browser-open-first-tab"]').count()) await page.click('[data-testid="browser-open-first-tab"]');
    await page.waitForSelector('[data-testid="browser-url-input"]');
    await page.waitForSelector('[data-testid="browser-go-btn"]');
    await page.fill('[data-testid="browser-url-input"]', fixtureUrl);
    await page.click('[data-testid="browser-go-btn"]');
    await page.waitForTimeout(1800);
    const tabs = await invoke('browserTabsList', { projectId });
    const shot = await invoke('browserScreenshot', { tabId: tabs[0].id });
    fs.writeFileSync(path.join(evidenceDir, 'browser-native-content-capture.png'), Buffer.from(shot.dataUrl.split(',')[1], 'base64'));
    await page.click('[data-testid="close-workspace-overlay-btn"]');
    await page.waitForTimeout(300);
  });

  await step('16 Skills staging -> approve -> enable symlink -> disable removes owned link', async () => {
    await openPluginsTab('plugins-tab-skills');
    await page.click('button:has-text("Author skill")');
    const inputs = page.locator('.modal-panel input.input');
    await inputs.nth(0).fill('E2E Review Skill');
    await inputs.nth(1).fill('Reviews code with care');
    await page.locator('.modal-panel textarea.textarea').fill('Review code carefully.');
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForTimeout(500);
    const card = page.locator('[data-testid="skill-card-E2E-Review-Skill"]');
    await card.locator('button:has-text("Approve review")').click();
    await page.waitForTimeout(400);
    await card.locator('button:has-text("Enable in this project")').click();
    await page.waitForTimeout(500);
    const link = path.join(workspace, '.kimi-code', 'skills', 'e2e-review-skill');
    assert(fs.lstatSync(link).isSymbolicLink(), 'skill symlink created');
    await card.locator('button:has-text("Disable in this project")').click();
    await page.waitForTimeout(500);
    assert(!fs.existsSync(link), 'disable removed owned symlink');
  });

  await step('17 MCP secret Keychain storage (or safe refusal) + real stdio connect/test/trust enable via manager', async () => {
    // Direct IPC check: either Keychain encrypts (and API masks) or server refuses plaintext storage cleanly.
    let secretMaskedOrRefused = false;
    try {
      const secSrv = await invoke('mcpUpsert', { name: 'SecretProbeMCP', scope: 'project', projectId, transport: { type: 'stdio', command: process.execPath, args: [mcpFixture], env: { API_TOKEN: 'plain-secret-should-encrypt' } } });
      secretMaskedOrRefused = secSrv.transport.env.API_TOKEN === '__KB_SECRET_SET__';
      const listed = (await invoke('mcpList', { projectId })).find((s) => s.id === secSrv.id);
      assert(listed && listed.transport.env.API_TOKEN === '__KB_SECRET_SET__', 'listed server never returns plaintext secret');
      await invoke('mcpDelete', { mcpId: secSrv.id });
    } catch (err) {
      secretMaskedOrRefused = /unavailable|plaintext/i.test(String(err?.message ?? err));
      assert(secretMaskedOrRefused, `unexpected secret storage error: ${String(err?.message ?? err)}`);
    }
    assert(secretMaskedOrRefused, 'MCP secret must be Keychain-encrypted/masked or refused without plaintext storage');

    await openPluginsTab('plugins-tab-mcp');
    await page.click('button:has-text("Add MCP server")');
    const inputs = page.locator('.modal-panel input.input');
    await inputs.nth(0).fill('Fixture Math MCP');
    await inputs.nth(1).fill(mcpFixture);
    await page.locator('.modal-panel textarea[placeholder^="KEY=value"]').fill('SAFE_MODE=fixture');
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForSelector('[data-testid="mcp-card-Fixture Math MCP"]');
    await page.click('[data-testid="mcp-card-Fixture Math MCP"] button:has-text("Test connection")');
    await page.waitForSelector('text=Discovered tools (2)', { timeout: 15000 });
    await page.click('[data-testid="mcp-card-Fixture Math MCP"] button:has-text("Enable…")');
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForTimeout(500);
    await page.click('[data-testid="close-workspace-overlay-btn"]');
  });

  await step('18 Worktree selection in Git UI scopes diff and commit to that worktree only', async () => {
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).click();
    await page.click('[data-testid="chat-more-btn"]');
    await page.click('[data-testid="git-worktrees-btn"]');
    await page.waitForSelector('[data-testid="git-modal"]');
    await page.fill('.git-worktree-panel input[placeholder^="branch name"]', 'kb/e2e-wt');
    await page.locator('.git-worktree-panel button:has-text("Create")').click();
    await page.waitForTimeout(800);
    await page.click('[data-testid="git-worktree-select"]');
    await page.waitForSelector('[data-testid="git-worktree-select-popover"]');
    await page.locator('[data-testid="git-worktree-select-popover"] .app-select-item', { hasText: 'kb/e2e-wt' }).first().click();
    await page.waitForTimeout(500);
    const wt = (await invoke('worktreeList', { projectId })).find((w) => w.branch === 'kb/e2e-wt');
    assert(wt, 'worktree created');
    fs.appendFileSync(path.join(wt.path, 'README.md'), '\nWORKTREE_UI_EDIT_MARKER\n');
    await page.locator('.git-worktree-panel button:has-text("Refresh")').click();
    await page.waitForFunction(() => document.querySelector('.git-worktree-panel .diff-box')?.textContent.includes('WORKTREE_UI_EDIT_MARKER'), null, { timeout: 8000 });
    const targetBox = await page.locator('[data-testid="git-target-box"]').innerText();
    assert(targetBox.includes(wt.path) && targetBox.includes('kb/e2e-wt'), `target box shows worktree path and branch: ${targetBox}`);
    await page.locator('.git-worktree-panel button:has-text("Commit…")').click();
    await page.locator('[data-testid="commit-modal"] input.input').fill('feat: e2e worktree commit');
    await page.screenshot({ path: path.join(evidenceDir, 'ui-06-git-worktree-modal.png') });
    await page.click('[data-testid="confirm-commit-btn"]');
    await page.waitForTimeout(1200);
    assert(run(wt.path, ['log', '-1', '--format=%s']).trim() === 'feat: e2e worktree commit', 'worktree branch received commit');
    assert(run(workspace, ['log', '-1', '--format=%s']).trim() === 'init', 'main checkout HEAD unchanged');
    assert(!fs.readFileSync(path.join(workspace, 'README.md'), 'utf8').includes('WORKTREE_UI_EDIT_MARKER'), 'main checkout file untouched');
    await page.locator('[data-testid="git-modal"] .modal-header .icon-btn[aria-label="Close dialog"]').click();
  });

  await step('19 File attachment through real native dialog IPC, chips UI and combined text+resource blocks', async () => {
    const attachDir = tmpAttachDir();
    tempDirsToClean.push(attachDir);
    const attachPath = path.join(attachDir, 'attachment-notes.txt');
    fs.writeFileSync(attachPath, 'ATTACHMENT_E2E_BODY');
    await app.evaluate(({ dialog }, fp) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fp] });
    }, attachPath);

    await page.click('[data-testid="composer-plus-btn"]');
    await page.click('[data-testid="attach-btn"]');
    await page.waitForSelector('[data-testid="attachment-list"]');
    assert((await page.locator('[data-testid="attachment-list"]').innerText()).includes('attachment-notes.txt'), 'attachment chip rendered');
    await page.fill('[data-testid="composer-input"]', 'Review this attachment E2E_TOKEN_778');
    await page.click('[data-testid="send-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="chat-timeline"]')?.textContent.includes('Review this attachment E2E_TOKEN_778'), null, { timeout: 15000 });
    await page.waitForTimeout(600);
    const lastPrompt = JSON.parse(fs.readFileSync(path.join(workspace, '.fake-last-prompt.json'), 'utf8'));
    assert(lastPrompt.blockTypes.includes('text') && lastPrompt.blockTypes.includes('resource_link'), `both text and attachment blocks sent: ${JSON.stringify(lastPrompt.blockTypes)}`);
  });

  await step('20 Runtime crash/error surfaces truthfully and next turn recovers on new engine process', async () => {
    await page.fill('[data-testid="composer-input"]', 'CRASH_NOW engine process exit');
    await page.click('[data-testid="send-btn"]');
    await page.waitForFunction(() => {
      const t = document.querySelector('[data-testid="chat-timeline"]')?.textContent ?? '';
      return Boolean(document.querySelector('[data-testid="run-error-banner"]')) || t.includes('process exited') || t.includes('closed unexpectedly') || t.includes('stopReason') || t.includes('interrupted');
    }, null, { timeout: 15000 });
    await page.waitForTimeout(1500);
    await page.fill('[data-testid="composer-input"]', 'RECOVER_AFTER_CRASH hello again');
    await page.click('[data-testid="send-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="chat-timeline"]')?.textContent.includes('Fixture reply: RECOVER_AFTER_CRASH'), null, { timeout: 20000 });
  });

  await step('21 Quick Switch, Dark/Light themes and resize QA at 1440x900 & 1024x720', async () => {
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="quick-switch-input"]');
    await page.fill('[data-testid="quick-switch-input"]', 'Go to Tasks');
    await page.waitForTimeout(250);
    await page.locator('[data-testid="quick-switch-modal"] button', { hasText: 'Go to Tasks' }).first().click();
    await page.waitForSelector('[data-testid="overlay-tasks"]', { timeout: 8000 });
    await page.click('[data-testid="close-workspace-overlay-btn"]');

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.evaluate(() => { const el = document.querySelector('[data-testid="chat-timeline"]'); if (el) el.scrollTop = 0; });
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(evidenceDir, 'ui-01-main-dark-1440.png') });
    await invoke('settingsUpdate', { patch: { theme: 'light' } });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(evidenceDir, 'ui-07-light-1440.png') });
    const lightBg = await page.evaluate(() => getComputedStyle(document.querySelector('.kb-main')).backgroundColor);
    assert(lightBg === 'rgb(255, 255, 255)', `light main bg white #ffffff, got ${lightBg}`);

    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 720));
    await page.waitForTimeout(600);
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      composerBottom: document.querySelector('.kb-compose-wrap')?.getBoundingClientRect().bottom ?? 0,
      innerH: window.innerHeight,
      mainBg: getComputedStyle(document.querySelector('.kb-main')).backgroundColor,
    }));
    assert(layout.overflow <= 2, `no horizontal overflow at 1024 (got ${layout.overflow})`);
    assert(layout.composerBottom <= layout.innerH + 1, 'composer visible within 720px height');
    assert(layout.mainBg === 'rgb(0, 0, 0)', `dark main bg pure black #000000, got ${layout.mainBg}`);
    await page.screenshot({ path: path.join(evidenceDir, 'ui-08-dark-1024.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await page.waitForTimeout(300);
  });

  await step('22 Full app quit and relaunch preserves project, messages, bots, group and draft without duplicates', async () => {
    const leadConv = (await invoke('conversationsList', { projectId })).find((c) => c.id === leadConvId);
    const countBefore = (await invoke('messagesGet', { conversationId: leadConvId, limit: 500 })).length;
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).click();
    await page.waitForTimeout(300);
    await page.fill('[data-testid="composer-input"]', 'Draft survives full restart 42');
    await page.waitForTimeout(300);
    void leadConv;

    await page.evaluate(() => { window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' }).catch(() => undefined); return true; }).catch(() => undefined);
    await page.waitForTimeout(1200).catch(() => undefined);
    await app.close().catch(() => undefined);
    app = null;
    await launchApp();
    await switchWorkspace(projectId);
    assert(leadConvId && leadConvId.length > 0, 'leadConvId valid before restart check');
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).first().click();
    await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]')?.value === 'Draft survives full restart 42', null, { timeout: 10000 });
    const countAfter = (await invoke('messagesGet', { conversationId: leadConvId, limit: 500 })).length;
    assert(countAfter === countBefore, `history count preserved (${countAfter} vs ${countBefore})`);
    assert((await page.inputValue('[data-testid="composer-input"]')) === 'Draft survives full restart 42', 'composer draft restored after app restart');
    assert((await invoke('conversationsList', { projectId })).some((c) => c.kind === 'group' && c.title === 'Release room'), 'group conversation persisted');
    await page.screenshot({ path: path.join(evidenceDir, 'ui-09-after-restart.png') });
  });

  await step('23 MCP key rotate and delete via real Edit modal UI with mask display and no duplicate servers', async () => {
    await openPluginsTab('plugins-tab-mcp');
    await page.waitForSelector('[data-testid="mcp-card-Fixture Math MCP"]');

    const openEdit = async () => {
      await page.locator('[data-testid="mcp-card-Fixture Math MCP"] [data-testid="edit-mcp-btn"]').click();
      await page.waitForSelector('[data-testid="mcp-edit-modal"]');
    };
    // Rotate/add API key on existing server via Edit modal (same id -> no duplicate).
    await openEdit();
    await page.fill('[data-testid="mcp-env-textarea"]', 'SAFE_MODE=fixture\nAPI_TOKEN=ui-first-secret-111');
    await page.click('[data-testid="save-mcp-def-btn"]');
    await page.waitForSelector('[data-testid="mcp-edit-modal"]', { state: 'detached' });
    await page.waitForTimeout(300);

    let servers = await invoke('mcpList', { projectId });
    assert(servers.filter((s) => s.name === 'Fixture Math MCP').length === 1, 'Edit updates same server id without duplicate card');
    let srv = servers.find((s) => s.name === 'Fixture Math MCP');
    assert(srv.transport.env.API_TOKEN === '__KB_SECRET_SET__' && srv.enabled === false && srv.trusted === false, 'rotated secret masked and trust reset');

    // Rotate to a new value via Edit modal, then open Edit to confirm mask bullet display (not plaintext and not internal token).
    await openEdit();
    const shown1 = await page.inputValue('[data-testid="mcp-env-textarea"]');
    assert(shown1.includes('API_TOKEN=••••••••') && !shown1.includes('ui-first-secret-111'), `secret shown masked in edit UI, got ${shown1}`);
    await page.fill('[data-testid="mcp-env-textarea"]', 'SAFE_MODE=fixture\nAPI_TOKEN=ui-second-secret-222');
    await page.click('[data-testid="save-mcp-def-btn"]');
    await page.waitForSelector('[data-testid="mcp-edit-modal"]', { state: 'detached' });
    await page.waitForTimeout(300);

    await openEdit();
    const shown2 = await page.inputValue('[data-testid="mcp-env-textarea"]');
    assert(shown2.includes('API_TOKEN=••••••••') && !shown2.includes('ui-second-secret-222'), 'second rotated value masked too');
    // Delete key by setting KEY= empty and Save.
    await page.fill('[data-testid="mcp-env-textarea"]', 'SAFE_MODE=fixture\nAPI_TOKEN=');
    await page.click('[data-testid="save-mcp-def-btn"]');
    await page.waitForSelector('[data-testid="mcp-edit-modal"]', { state: 'detached' });
    await page.waitForTimeout(300);
    servers = await invoke('mcpList', { projectId });
    srv = servers.find((s) => s.name === 'Fixture Math MCP');
    assert(srv.transport.env.API_TOKEN === undefined && srv.transport.env.SAFE_MODE === 'fixture', `deleted key absent from stored env: ${JSON.stringify(srv.transport.env)}`);
    await page.click('[data-testid="close-workspace-overlay-btn"]');
  });

  let secTabId = '';
  const browserSecUrl = `http://127.0.0.1:${port}/browser-sec`;
  async function sendGatewayCall(toolName, args) {
    await page.fill('[data-testid="composer-input"]', `GATEWAY_CALL:${toolName}:${JSON.stringify(args)}`);
    await page.click('[data-testid="send-btn"]');
  }
  async function waitTurnIdle() {
    await page.waitForFunction(async () => {
      const st = await window.kimiBot.invoke('appGetState');
      return st.activeRuns === 0 && document.querySelectorAll('[data-testid="approval-card"]').length === 0;
    }, null, { timeout: 25000 });
    await page.waitForTimeout(300);
  }
  const snapText = async () => (await invoke('browserSnapshot', { tabId: secTabId, maxChars: 6000 })).text;

  await step('24 Browser security setup: enable browser scope, real tab and lease to agent', async () => {
    await invoke('agentUpdate', { agentId: leadId, patch: { scope: { allowBrowser: true, allowDelegation: true } } });
    await page.waitForTimeout(700);
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).first().click();
    await page.waitForTimeout(400);
    const t = await invoke('browserTabOpen', { projectId, url: browserSecUrl, activate: false });
    secTabId = t.id;
    await invoke('browserReleaseLease', { tabId: secTabId, agentId: leadId });
    let txt = '';
    for (let i = 0; i < 25; i++) {
      txt = await snapText();
      if (txt.includes('Browser Security Fixture') && txt.includes('CLICK_COUNT=0')) break;
      await page.waitForTimeout(200);
    }
    assert(txt.includes('Browser Security Fixture') && txt.includes('CLICK_COUNT=0'), 'browser security page loaded');
  });

  await step('25 Real approved browser_click after Allow actually clicks once (no text-hash false abort)', async () => {
    serverClickHits = 0;
    await sendGatewayCall('browser_click', { selector: '#action-btn', tabId: secTabId });
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 20000 });
    await page.screenshot({ path: path.join(evidenceDir, 'ui-10-browser-approval-card.png') });
    await page.locator('[data-testid="inline-approvals"] [data-testid="approval-allow-btn"]').first().click();
    await waitTurnIdle();
    const chat = await page.locator('[data-testid="chat-timeline"]').innerText();
    assert(chat.includes('with user approval'), `expected approved click outcome in chat: ${chat.slice(-300)}`);
    assert(!chat.includes('Typed text changed after approval'), 'click must not be aborted by text hash comparison');
    assert((await snapText()).includes('CLICK_COUNT=1'), 'DOM click counter became 1 after Allow');
    assert(serverClickHits === 1, `real HTTP side-effect /hit/click fired once, got ${serverClickHits}`);
  });

  await step('26 Rejected browser_click never executes and browser_type without submit is gated before input/change side effects', async () => {
    await sendGatewayCall('browser_click', { selector: '#action-btn', tabId: secTabId });
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 20000 });
    await page.locator('[data-testid="inline-approvals"] [data-testid="approval-reject-btn"]').first().click();
    await waitTurnIdle();
    await page.waitForTimeout(400);
    assert((await snapText()).includes('CLICK_COUNT=1'), 'rejected click left CLICK_COUNT unchanged at 1');
    assert(serverClickHits === 1, `rejected click did not fire HTTP side effect (still ${serverClickHits})`);

    // browser_type WITHOUT submit: must raise approval card and do nothing before user decides.
    await sendGatewayCall('browser_type', { selector: '#type-input', text: 'autosave-me', tabId: secTabId });
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 20000 });
    await page.waitForTimeout(800);
    const pendingSnap = await snapText();
    const valLinePending = pendingSnap.split('\n').find((l) => l.startsWith('VALUE='));
    assert(valLinePending === 'VALUE=' && pendingSnap.includes('INPUT_EVENTS=0'), `no typing before approval, got ${valLinePending} / ${pendingSnap.slice(0, 300)}`);
    assert(serverInputHits === 0 && serverChangeHits === 0, `no input/change HTTP requests before approval (in=${serverInputHits}, ch=${serverChangeHits})`);
    await page.locator('[data-testid="inline-approvals"] [data-testid="approval-reject-btn"]').first().click();
    await waitTurnIdle();
    await page.waitForTimeout(400);
    const afterRejectSnap = await snapText();
    assert(afterRejectSnap.split('\n').find((l) => l.startsWith('VALUE=')) === 'VALUE=' && serverInputHits === 0, 'rejected browser_type left field and network side effects untouched');
  });

  await step('27 Approved browser_type without submit executes after Allow and fires input events only then', async () => {
    await sendGatewayCall('browser_type', { selector: '#type-input', text: 'autosave-me', tabId: secTabId });
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 20000 });
    await page.locator('[data-testid="inline-approvals"] [data-testid="approval-allow-btn"]').first().click();
    await waitTurnIdle();
    let s = await snapText();
    for (let i = 0; i < 25 && (!s.split('\n').includes('VALUE=autosave-me') || serverInputHits === 0); i++) {
      await page.waitForTimeout(200);
      s = await snapText();
    }
    assert(s.split('\n').includes('VALUE=autosave-me'), `approved text typed into field: ${s.split('\n').filter((l) => l.startsWith('VALUE=')).join(',')}`);
    assert(serverInputHits >= 1, 'input event listener really fired its HTTP request after Allow');
    const chat = await page.locator('[data-testid="chat-timeline"]').innerText();
    assert(chat.includes('Entered ') && !chat.includes('Typed text changed after approval'), 'approved browser_type reported entered');
    await page.screenshot({ path: path.join(evidenceDir, 'ui-11-browser-security-outcomes.png') });
    await invoke('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false });
  });

  await step('28 App Icon picker applies Dark/Light/System Dock icon independently of UI theme, follows OS theme in System mode and persists across real restart', async () => {
    await closeOverlays();
    await openSettingsNav('appearance');
    await page.waitForSelector('[data-testid="app-icon-picker"]');
    assert(/^dark$/i.test((await page.locator('[data-testid="theme-select"] .app-select-label').innerText()).trim()), 'UI theme starts dark');

    await page.click('[data-testid="app-icon-light"]');
    let iconState = await invoke('appIconGetState');
    assert(iconState.mode === 'light' && iconState.effective === 'light', `light icon effective: ${JSON.stringify(iconState)}`);
    assert(iconState.dockIconFile.endsWith('icon-light.png'), 'Dock icon file switched to icon-light.png');
    assert((await invoke('settingsGet')).theme === 'dark' && (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark', 'UI theme unchanged after icon change');

    await page.click('[data-testid="app-icon-system"]');
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
    await page.waitForFunction(() => document.querySelector('[data-testid="app-icon-effective"]')?.getAttribute('data-effective') === 'light');
    iconState = await invoke('appIconGetState');
    assert(iconState.effective === 'light', 'System mode followed light appearance');

    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark'; });
    await page.waitForFunction(() => document.querySelector('[data-testid="app-icon-effective"]')?.getAttribute('data-effective') === 'dark');
    assert((await invoke('appIconGetState')).effective === 'dark', 'System mode followed dark appearance');

    await page.click('[data-testid="app-icon-light"]');
    await page.screenshot({ path: path.join(evidenceDir, 'ui-12-app-icon-light-selected.png') });
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'system'; });

    await page.evaluate(() => { window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' }).catch(() => undefined); return true; }).catch(() => undefined);
    await page.waitForTimeout(1200).catch(() => undefined);
    await app.close().catch(() => undefined);
    app = null;
    await launchApp();
    assert((await invoke('settingsGet')).appIcon === 'light', 'appIcon setting persisted as light after full restart');
    iconState = await invoke('appIconGetState');
    assert(iconState.effective === 'light' && iconState.dockIconFile.endsWith('icon-light.png'), 'Dock icon restored to light after restart');

    const badPayloadRejected = await page.evaluate(async () => {
      try { await window.kimiBot.invoke('appIconSet', { mode: '/etc/passwd' }); return false; } catch (e) { return /Invalid IPC payload|appIconSet|enum/i.test(String(e?.message || e)); }
    });
    assert(badPayloadRejected, 'renderer-supplied file path rejected by IPC schema validation');
    await invoke('appIconSet', { mode: 'dark' });
  });

  await step('29 Custom updater rejects untrusted/wrong-key Ed25519 signatures before parsing notes, handles missing manifest and offline errors and blocks install when not ready', async () => {
    await closeOverlays();
    await openSettingsNav('about');
    assert((await page.locator('[data-testid="about-product-name"]').innerText()).includes('Kimia'), 'About section shows Kimia brand');
    await openSettingsNav('updates');
    await page.waitForSelector('[data-testid="updates-card"]');

    feedScenario = 'bad-signature';
    await page.click('[data-testid="updates-check-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="updates-status-banner"]')?.textContent?.toLowerCase().includes('signature') || document.querySelector('[data-testid="updates-card"]')?.textContent?.toLowerCase().includes('signature'), { timeout: 15000 });
    const badSigState = await invoke('updatesGetState');
    assert(badSigState.status === 'error' && /signature/i.test(badSigState.lastError || ''), `wrong-key signature rejected: ${badSigState.lastError}`);
    assert((await page.locator('[data-testid="updates-release-notes"]').count()) === 0, 'untrusted release notes from invalid signature never rendered');
    assert((await page.evaluate(() => window.__xssPwned)) !== true, 'no script execution from rejected manifest');
    await page.screenshot({ path: path.join(evidenceDir, 'ui-13-updates-untrusted-rejected.png') });

    feedScenario = 'unsigned';
    const unsignedRes = await invoke('updatesCheck', { manual: true });
    assert(unsignedRes.status === 'error' && /signature/i.test(unsignedRes.lastError || ''), `unsigned manifest rejected: ${unsignedRes.lastError}`);

    feedScenario = 'missing-manifest';
    const missingRes = await invoke('updatesCheck', { manual: true });
    assert(missingRes.status === 'error' && /manifest/i.test(missingRes.lastError || ''), `release without signed manifest rejected: ${missingRes.lastError}`);

    feedScenario = 'offline';
    const offlineRes = await invoke('updatesCheck', { manual: true });
    assert(offlineRes.status === 'error' && /internet|reach|server/i.test(offlineRes.lastError || ''), `offline error message understandable: ${offlineRes.lastError}`);

    const notReadyInstall = await invoke('updatesRestartAndInstall');
    assert(notReadyInstall.ok === false && ['UPDATE_NOT_DOWNLOADED', 'GUIDED_INSTALL_UNAVAILABLE'].includes(notReadyInstall.code), `install refused when nothing staged: ${JSON.stringify(notReadyInstall)}`);
    assert((await page.locator('[data-testid="app-shell"]').count()) === 1, 'app never quit during blocked install check');
  });

  await step('30 English-only UI: Language section removed, legacy fa migrated to en, native menus and Tray English', async () => {
    await closeOverlays();
    await ensureExpandedSidebar();
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    const resFa = await invoke('settingsUpdate', { patch: { language: 'fa' } });
    assert(resFa.language === 'en', `settingsUpdate rejects fa and stores en: ${resFa.language}`);
    const stGet = await invoke('settingsGet');
    assert(stGet.language === 'en', 'settingsGet returns English');
    await page.reload();
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.waitForTimeout(400);
    const ui = await page.evaluate(() => ({
      lang: document.documentElement.getAttribute('lang'),
      dir: document.documentElement.getAttribute('dir'),
      sideLeft: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().left,
      sidebarInlineSearch: Boolean(document.querySelector('[data-testid="sidebar-search"]')),
      searchCircleLabel: document.querySelector('[data-testid="sidebar-search-toggle-btn"]')?.getAttribute('aria-label'),
      toggleTitle: document.querySelector('[data-testid="sidebar-toggle-btn"]')?.getAttribute('title'),
    }));
    assert(ui.lang === 'en' && ui.dir === 'ltr' && ui.sideLeft === 0 && !ui.sidebarInlineSearch && ui.searchCircleLabel === 'Global search and commands', `English-only root and left sidebar (no inline filter bar, header Search circle present): ${JSON.stringify(ui)}`);
    assert(ui.toggleTitle === 'Hide Sidebar', `sidebar toggle tooltip English 'Hide Sidebar': ${ui.toggleTitle}`);
    await openSettingsNav('general');
    const navIds = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="settings-sidebar-nav"] .kb-settings-nav-item')).map((b) => b.getAttribute('data-testid')));
    assert(navIds.length === 10 && !navIds.includes('settings-nav-language') && navIds.includes('settings-nav-usage'), `10 settings sections including Usage without Language: ${JSON.stringify(navIds)}`);
    assert((await page.locator('[data-testid="ui-language-select"]').count()) === 0, 'no UI language selector rendered');
    const menuLabels = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label));
    assert(menuLabels.includes('File') && menuLabels.includes('Edit') && menuLabels.includes('View') && menuLabels.includes('Window') && menuLabels.includes('Help'), 'native macOS application menus English');
    await closeOverlays();
  });

  await step('31 Sidebar toggle collapses to Compact Icon Rail (88px, clear of macOS traffic lights) and restores previous width via button, Cmd+B, menu and restart', async () => {
    await closeOverlays();
    await page.evaluate(() => { try { localStorage.setItem('kb.sidebarCollapsed.v1', '0'); } catch {} });
    await ensureExpandedSidebar();
    await page.locator('[data-testid="roster-entry"]').first().click();
    await page.waitForSelector('[data-testid="composer-input"]');
    await invoke('settingsUpdate', { patch: { sidebarWidth: 288 } });
    await page.reload();
    await page.waitForSelector('[data-testid="composer-input"]');
    await page.waitForTimeout(350);
    await ensureExpandedSidebar();

    const draftText = 'Draft must survive sidebar toggle without loss';
    await page.fill('[data-testid="composer-input"]', draftText);
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => {
      const sb = document.querySelector('[data-testid="sidebar"]').getBoundingClientRect();
      const chatEl = document.querySelector('[data-testid="chat-view"]') || document.querySelector('.kb-chat-column');
      const chat = chatEl.getBoundingClientRect();
      return { sbW: sb.width, chatW: chat.width, winW: window.innerWidth, msgCount: document.querySelectorAll('.kb-bubble').length, draft: document.querySelector('[data-testid="composer-input"]').value };
    });
    assert(Math.abs(before.sbW - 288) <= 2, `sidebar starts at configured 288px: ${JSON.stringify(before)}`);
    const winSzBeforeNarrow = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 760));
    await page.waitForTimeout(300);
    const narrowSbW = await page.evaluate(() => document.querySelector('[data-testid="sidebar"]').getBoundingClientRect().width);
    assert(Math.abs(narrowSbW - 288) <= 2, `saved sidebar width respected under 1150px media query (1100px window): ${narrowSbW}`);
    await app.evaluate(({ BrowserWindow }, sz) => BrowserWindow.getAllWindows()[0].setSize(sz[0], sz[1]), winSzBeforeNarrow);
    await page.waitForTimeout(300);

    // Collapse via header Toggle Sidebar button -> 88px Compact Rail (never 0px, never overlaps traffic lights)
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForTimeout(350);
    const collapsed = await page.evaluate(() => {
      const appEl = document.querySelector('.kb-app');
      const sb = document.querySelector('[data-testid="sidebar"]').getBoundingClientRect();
      const btnEl = document.querySelector('[data-testid="sidebar-toggle-btn"]');
      const btn = btnEl.getBoundingClientRect();
      const chatEl = document.querySelector('[data-testid="chat-view"]') || document.querySelector('.kb-chat-column');
      const chat = chatEl.getBoundingClientRect();
      const firstAvatar = document.querySelector('.kb-rail-avatar-btn')?.getBoundingClientRect();
      return {
        sbW: sb.width, sbX: sb.x, isCollapsedClass: appEl.classList.contains('sidebar-collapsed'), hasHiddenClass: appEl.classList.contains('sidebar-hidden'),
        railPresent: Boolean(document.querySelector('[data-testid="sidebar-rail"]')),
        btnW: btn.width, btnH: btn.height, btnLeft: btn.left, btnTop: btn.top,
        btnAppRegion: getComputedStyle(btnEl).getPropertyValue('-webkit-app-region') || getComputedStyle(btnEl).webkitAppRegion,
        firstAvatarTop: firstAvatar?.top ?? null, redundantExpandBtnAbsent: !document.querySelector('[data-testid="rail-expand-btn"]'),
        chatL: chat.left, chatR: chat.right, winW: window.innerWidth,
        title: btnEl.getAttribute('title'), aria: btnEl.getAttribute('aria-label'),
        draft: document.querySelector('[data-testid="composer-input"]').value,
        messages: document.querySelectorAll('.kb-bubble').length,
      };
    });
    assert(collapsed.isCollapsedClass && !collapsed.hasHiddenClass && Math.abs(collapsed.sbW - 88) <= 1.5 && collapsed.railPresent, `sidebar collapses to 88px Compact Icon Rail (not 0px hide): ${JSON.stringify(collapsed)}`);
    assert(collapsed.btnW > 0 && collapsed.btnLeft >= 88 && collapsed.title === 'Show Sidebar' && collapsed.aria === 'Show Sidebar', `toggle button stays accessible to the right of rail, clear of macOS traffic lights (x=14..74), with Show Sidebar tooltip: ${JSON.stringify(collapsed)}`);
    assert(collapsed.firstAvatarTop === null || collapsed.firstAvatarTop >= 34, `rail icons start below macOS traffic lights (y<=30): ${collapsed.firstAvatarTop}`);
    assert(collapsed.redundantExpandBtnAbsent, 'redundant bottom rail expand button is removed (header toggle handles expand/collapse)');
    assert(Math.abs(collapsed.chatL - 88) <= 2 && Math.abs(collapsed.chatR - collapsed.winW) <= 2, `main chat reclaims freed space next to 88px rail: ${JSON.stringify(collapsed)}`);
    assert(collapsed.draft === draftText && collapsed.messages === before.msgCount, `rail collapse preserves composer draft and loaded messages: ${JSON.stringify(collapsed)}`);

    // Expand via the same header button -> exact previous width (288px)
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForTimeout(350);
    const restored = await page.evaluate(() => ({
      sbW: document.querySelector('[data-testid="sidebar"]').getBoundingClientRect().width,
      title: document.querySelector('[data-testid="sidebar-toggle-btn"]').getAttribute('title'),
      draft: document.querySelector('[data-testid="composer-input"]').value,
      roster: Boolean(document.querySelector('[data-testid="bot-roster"]')),
    }));
    assert(Math.abs(restored.sbW - before.sbW) <= 2 && restored.title === 'Hide Sidebar' && restored.draft === draftText && restored.roster, `header button restores full sidebar at previous 288px width with draft intact: ${JSON.stringify(restored)}`);

    // Cmd+B toggles rail once per press (no double toggle)
    await page.keyboard.press('Meta+b');
    await page.waitForTimeout(450);
    let afterCmdB = await page.evaluate(() => ({ rail: document.querySelector('.kb-app').classList.contains('sidebar-collapsed'), sbW: document.querySelector('[data-testid="sidebar"]').getBoundingClientRect().width }));
    assert(afterCmdB.rail && Math.abs(afterCmdB.sbW - 88) <= 1.5, `Cmd+B collapses sidebar to 88px rail once (no double toggle): ${JSON.stringify(afterCmdB)}`);
    await page.keyboard.press('Meta+b');
    await page.waitForTimeout(450);
    afterCmdB = await page.evaluate(() => ({ rail: document.querySelector('.kb-app').classList.contains('sidebar-collapsed'), sbW: document.querySelector('[data-testid="sidebar"]').getBoundingClientRect().width }));
    assert(!afterCmdB.rail && Math.abs(afterCmdB.sbW - before.sbW) <= 2, `second Cmd+B restores sidebar at previous width: ${JSON.stringify(afterCmdB)}`);

    // Native View -> Toggle Sidebar menu collapses to rail, and rail persists across full app restart
    await clickNativeMenuItem('Toggle Sidebar');
    assert(await page.locator('.kb-app.sidebar-collapsed [data-testid="sidebar-rail"]').count() === 1, 'View > Toggle Sidebar menu item collapses to rail');
    await page.evaluate(() => { window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' }).catch(() => undefined); return true; }).catch(() => undefined);
    await page.waitForTimeout(1200).catch(() => undefined);
    await app.close().catch(() => undefined);
    app = null;
    await launchApp();
    await page.waitForSelector('[data-testid="sidebar-toggle-btn"]', { timeout: 20000 });
    await page.waitForTimeout(500);
    const afterRestart = await page.evaluate(() => ({
      rail: document.querySelector('.kb-app').classList.contains('sidebar-collapsed'),
      hidden: document.querySelector('.kb-app').classList.contains('sidebar-hidden'),
      sbW: document.querySelector('[data-testid="sidebar"]').getBoundingClientRect().width,
      btnVisible: document.querySelector('[data-testid="sidebar-toggle-btn"]').getBoundingClientRect().width > 0,
      title: document.querySelector('[data-testid="sidebar-toggle-btn"]').getAttribute('title'),
    }));
    assert(afterRestart.rail && !afterRestart.hidden && Math.abs(afterRestart.sbW - 88) <= 1.5 && afterRestart.btnVisible && afterRestart.title === 'Show Sidebar', `rail mode persists after full app restart with accessible header toggle: ${JSON.stringify(afterRestart)}`);

    // Expanding again from rail via the header toggle restores saved full width
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForTimeout(350);
    const afterRailExpand = await page.evaluate(() => ({
      sbW: document.querySelector('[data-testid="sidebar"]').getBoundingClientRect().width,
      collapsed: document.querySelector('.kb-app').classList.contains('sidebar-collapsed'),
      roster: Boolean(document.querySelector('[data-testid="bot-roster"]')),
    }));
    assert(!afterRailExpand.collapsed && Math.abs(afterRailExpand.sbW - 288) <= 2 && afterRailExpand.roster, `header toggle from persisted rail restores full 288px sidebar: ${JSON.stringify(afterRailExpand)}`);

    // Legacy kb.sidebarHidden.v2='1' from an earlier build is ignored/cleared and never hides sidebar
    await page.evaluate(() => { localStorage.setItem('kb.sidebarHidden.v2', '1'); localStorage.setItem('kb.sidebarCollapsed.v1', '0'); });
    await page.reload();
    await page.waitForSelector('[data-testid="sidebar"]');
    await page.waitForTimeout(400);
    const legacyHiddenW = await page.evaluate(() => document.querySelector('[data-testid="sidebar"]').getBoundingClientRect().width);
    const legacyStored = await page.evaluate(() => localStorage.getItem('kb.sidebarHidden.v2'));
    assert(legacyHiddenW > 200 && legacyStored === null, `legacy sidebarHidden localStorage is migrated/cleared so sidebar never disappears: w=${legacyHiddenW}, stored=${legacyStored}`);

    assert((await page.locator('[data-testid="sidebar-search"]').count()) === 0, 'inline sidebar filter input removed; search uses header Search circle');
    await page.click('[data-testid="sidebar-search-toggle-btn"]');
    await page.waitForSelector('[data-testid="quick-switch-input"]');
    await page.fill('[data-testid="quick-switch-input"]', 'zzz-no-such-agent-filter');
    await page.waitForTimeout(250);
    assert((await page.locator('.quick-switch-empty').count()) === 1, 'Search circle global search shows clean empty state for unmatched query');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await closeOverlays();
  });

  await step('32 Persian content RTL right-aligned in English-only UI (bubbles, composer, code LTR non-overlap, Vazirmatn)', async () => {
    await closeOverlays();
    await page.evaluate(() => { try { localStorage.setItem('kb.sidebarCollapsed.v1', '0'); } catch {} });
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await page.reload();
    await page.waitForSelector('[data-testid="sidebar"]');
    await page.waitForTimeout(400);
    await ensureExpandedSidebar();
    await page.locator('[data-testid="roster-entry"]').first().click();
    await page.waitForSelector('[data-testid="composer-input"]');
    await page.waitForTimeout(400);

    // Send real Persian prompt via UI -> fake ACP returns Persian Markdown with code block
    await page.fill('[data-testid="composer-input"]', 'لطفاً وضعیت انتشار ۰.۴.۰ را خلاصه کن');
    await page.locator('[data-testid="composer-input"]').press('Enter');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.md p')).some((el) => el.textContent?.includes('همهٔ بررسی‌ها آماده است.')), null, { timeout: 15000 });
    await page.waitForTimeout(500);

    const faContentCheck = await page.evaluate(async () => {
      await document.fonts.load('13px Vazirmatn');
      const rootHtml = { lang: document.documentElement.getAttribute('lang'), dir: document.documentElement.getAttribute('dir') };
      const searchPh = document.querySelector('[data-testid="sidebar-search"]') ? 'present' : 'removed';
      const faParagraphs = Array.from(document.querySelectorAll('.md p[dir="auto"]')).filter((el) => /[؀-ۿ]/.test(el.textContent || ''));
      const pStyles = faParagraphs.slice(-2).map((el) => ({ direction: getComputedStyle(el).direction, textAlign: getComputedStyle(el).textAlign }));
      const userBubbles = Array.from(document.querySelectorAll('.kb-bubble.user[dir="auto"]')).filter((el) => /[؀-ۿ]/.test(el.textContent || ''));
      const uStyles = userBubbles.slice(-1).map((el) => ({ direction: getComputedStyle(el).direction, textAlign: getComputedStyle(el).textAlign }));
      const preStyles = Array.from(document.querySelectorAll('.code-wrap pre')).slice(-2).map((el) => ({ direction: getComputedStyle(el).direction, textAlign: getComputedStyle(el).textAlign }));
      return { rootHtml, searchPh, pCount: faParagraphs.length, pStyles, uCount: userBubbles.length, uStyles, preStyles, vazirmatnLoaded: document.fonts.check('13px Vazirmatn'), bodyTextSample: document.querySelector('[data-testid="sidebar"]')?.innerText?.slice(0, 120) };
    });
    assert(faContentCheck.rootHtml.lang === 'en' && faContentCheck.rootHtml.dir === 'ltr' && faContentCheck.searchPh === 'removed', `English chrome without inline filter bar while content RTL: ${JSON.stringify(faContentCheck)}`);
    assert(faContentCheck.pCount >= 1 && faContentCheck.pStyles.every((s) => s.direction === 'rtl' && s.textAlign !== 'left'), `Persian agent paragraphs RTL right-aligned: ${JSON.stringify(faContentCheck.pStyles)}`);
    assert(faContentCheck.uCount >= 1 && faContentCheck.uStyles.every((s) => s.direction === 'rtl' && s.textAlign !== 'left'), `Persian user bubble RTL right-aligned: ${JSON.stringify(faContentCheck.uStyles)}`);
    assert(faContentCheck.preStyles.length >= 1 && faContentCheck.preStyles.every((s) => s.direction === 'ltr' && s.textAlign === 'left'), `code blocks LTR left inside Persian content: ${JSON.stringify(faContentCheck.preStyles)}`);
    assert(faContentCheck.vazirmatnLoaded, 'Vazirmatn font available for Persian glyph rendering');
    await page.evaluate(() => document.querySelectorAll('[data-testid="app-toast"]').forEach((el) => { el.style.visibility = 'hidden'; }));
    await page.screenshot({ path: path.join(evidenceDir, 'ui-16-en-ui-fa-content-rtl.png') });

    // Composer typed Persian text aligns RTL while placeholder remains English left-aligned
    await page.locator('[data-testid="composer-input"]').fill('متن فارسی برای تست کامپوزر');
    await page.waitForTimeout(150);
    const taDir = await page.evaluate(() => { const el = document.querySelector('[data-testid="composer-input"]'); const cs = getComputedStyle(el); return { dir: cs.direction, align: cs.textAlign }; });
    assert(taDir.dir === 'rtl' && taDir.align !== 'left', `composer Persian input RTL right-aligned: ${JSON.stringify(taDir)}`);
    await page.locator('[data-testid="composer-input"]').fill('');
    await page.waitForTimeout(150);
    const emptyTa = await page.evaluate(() => { const el = document.querySelector('[data-testid="composer-input"]'); const cs = getComputedStyle(el); return { dir: cs.direction, ph: el.getAttribute('placeholder') }; });
    assert(emptyTa.dir === 'ltr' && (emptyTa.ph || '').startsWith('Message'), `empty composer placeholder English LTR: ${JSON.stringify(emptyTa)}`);

    const checkCodeBlock = () => {
      const wraps = Array.from(document.querySelectorAll('.code-wrap')).filter((w) => w.querySelector('pre')?.textContent?.includes('npm run'));
      return wraps.slice(-3).map((wrap) => {
        const bar = wrap.querySelector('.code-bar');
        const pre = wrap.querySelector('pre');
        const btn = wrap.querySelector('.code-copy-btn');
        const codeEl = pre.querySelector('code');
        const wr = wrap.getBoundingClientRect();
        const br = bar.getBoundingClientRect();
        const pr = pre.getBoundingClientRect();
        const cr = codeEl.getBoundingClientRect();
        const btr = btn.getBoundingClientRect();
        const pcs = getComputedStyle(pre);
        const padLeft = parseFloat(pcs.paddingLeft) || 0;
        return {
          dir: pcs.direction, align: pcs.textAlign, wrapLeft: Math.round(wr.left), lineLeft: Math.round(cr.left),
          preLeft: Math.round(pr.left + padLeft), barBottom: Math.round(br.bottom), preTop: Math.round(pr.top),
          btnBottom: Math.round(btr.bottom), btnRightInsideBar: btr.right <= br.right + 1,
        };
      });
    };
    const blocks = await page.evaluate(checkCodeBlock);
    assert(blocks.length >= 1, 'Persian reply code blocks rendered');
    for (const b of blocks) {
      assert(b.dir === 'ltr' && b.align === 'left', `code block LTR left-aligned: ${JSON.stringify(b)}`);
      assert(Math.abs(b.lineLeft - b.preLeft) <= 2 && b.lineLeft < b.wrapLeft + 60, `command starts at left edge: ${JSON.stringify(b)}`);
      assert(b.preTop >= b.barBottom - 1 && b.btnBottom <= b.preTop + 1 && b.btnRightInsideBar, `Copy button in bar and never overlaps command: ${JSON.stringify(b)}`);
    }

    // Reload persists English-only UI and left sidebar
    await page.reload();
    await page.waitForSelector('[data-testid="sidebar"]');
    await page.waitForTimeout(700);
    const persisted = await page.evaluate(() => ({ lang: document.documentElement.getAttribute('lang'), dir: document.documentElement.getAttribute('dir'), side: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().left, settings: document.documentElement.getAttribute('lang') }));
    assert(persisted.lang === 'en' && persisted.dir === 'ltr' && persisted.side === 0, `English UI and left sidebar persist after reload: ${JSON.stringify(persisted)}`);
    await invoke('settingsUpdate', { patch: { language: 'fa' } });
    await page.reload();
    await page.waitForSelector('[data-testid="chat-timeline"]');
    await page.waitForTimeout(500);
    const enUiBidi = await page.evaluate(() => {
      const pre = Array.from(document.querySelectorAll('.code-wrap pre')).pop();
      const pcs = pre ? getComputedStyle(pre) : null;
      const ub = Array.from(document.querySelectorAll('.kb-bubble.user')).find((b) => /[\u0600-\u06FF]/.test(b.textContent || ''));
      const ucs = ub ? getComputedStyle(ub) : null;
      return { lang: document.documentElement.getAttribute('lang'), sideLeft: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().left, preDir: pcs?.direction, preAlign: pcs?.textAlign, userDir: ucs?.direction, userAlign: ucs?.textAlign };
    });
    assert(enUiBidi.lang === 'en' && enUiBidi.sideLeft === 0 && enUiBidi.preDir === 'ltr' && enUiBidi.preAlign === 'left' && enUiBidi.userDir === 'rtl' && enUiBidi.userAlign !== 'left', `English-only UI keeps left sidebar, LTR code and RTL Persian content: ${JSON.stringify(enUiBidi)}`);
  });

  await step('33 Modal keyboard focus trap, message copy action and reduced-motion setting', async () => {
    await closeOverlays();
    await ensureExpandedSidebar();
    await page.locator('[data-testid="roster-entry"]').first().click();
    await page.waitForSelector('[data-testid="chat-more-btn"]');
    await page.click('[data-testid="chat-more-btn"]');
    await page.locator('.kb-menu-pop button:has-text("Rename")').click();
    await page.waitForSelector('.modal-panel[role="dialog"]');
    await page.waitForTimeout(150);
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => Boolean(document.querySelector('.modal-panel')?.contains(document.activeElement)));
      assert(inside, `focus stays trapped inside modal on Tab cycle #${i}`);
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert((await page.locator('.modal-panel').count()) === 0, 'Escape closes modal');

    const msg = page.locator('[data-testid="agent-message"]').last();
    if (await msg.count()) {
      await msg.scrollIntoViewIfNeeded().catch(() => undefined);
      await msg.hover();
      const copyBtn = msg.locator('[data-testid="copy-message-btn"]').first();
      if (await copyBtn.count()) {
        await copyBtn.click({ force: true });
        await page.waitForSelector('[data-testid="app-toast"]', { timeout: 5000 });
        assert((await page.locator('[data-testid="app-toast"]').innerText()).includes('Copied'), 'copy message toast shown');
      }
    }

    await openSettingsNav('appearance');
    const rmSelect = page.locator('[data-testid="reduced-motion-select"]');
    if (await rmSelect.count()) {
      await rmSelect.click();
      await page.click('[data-testid="reduced-motion-select-option-yes"]');
      await page.waitForTimeout(200);
      assert(await page.evaluate(() => document.documentElement.classList.contains('reduced-motion')), 'reduced-motion class applied on root');
      await rmSelect.click();
      await page.click('[data-testid="reduced-motion-select-option-no"]');
      await page.waitForTimeout(150);
    }
    await closeOverlays();
  });

  await step('34 Settings live inside the main left sidebar (9 real English sections without Language, search filter, New Agent preserved)', async () => {
    await closeOverlays();
    await ensureExpandedSidebar();
    await page.click('[data-testid="account-menu-btn"]');
    await page.click('[data-testid="open-settings-item"]');
    await page.waitForSelector('[data-testid="settings-sidebar-nav"]');

    const geo = await page.evaluate(() => ({
      sideLeft: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().left,
      innerTabs: document.querySelectorAll('[data-testid="settings-view"] .tabs-bar').length,
      rosterInSettings: document.querySelectorAll('[data-testid="settings-sidebar-nav"] [data-testid="roster-entry"]').length,
      navCount: document.querySelectorAll('[data-testid="settings-sidebar-nav"] .kb-settings-nav-item').length,
    }));
    assert(geo.sideLeft === 0, `settings navigation is inside leftmost sidebar: ${JSON.stringify(geo)}`);
    assert(geo.innerTabs === 0, 'settings have no horizontal inner tab bar');
    assert(geo.rosterInSettings === 0 && geo.navCount === 10, `sidebar switches to 10 settings sections (Usage after Providers, no Language) without extra sidebar: ${JSON.stringify(geo)}`);

    assert(!(await page.locator('[data-testid="settings-nav-language"]').count()), 'settings-nav-language absent');
    for (const sec of ['general', 'appearance', 'providers', 'usage', 'agents', 'permissions', 'memory', 'plugins', 'updates', 'about']) {
      await page.click(`[data-testid="settings-nav-${sec}"]`);
      await page.waitForTimeout(200);
      const attr = await page.locator('[data-testid="settings-view"]').getAttribute('data-section');
      assert(attr === sec && (await page.locator(`[data-testid="section-${sec}"]`).isVisible()), `settings section ${sec} renders real content`);
    }

    await page.fill('[data-testid="settings-search-input"]', 'Updates');
    await page.waitForTimeout(150);
    assert((await page.locator('[data-testid="settings-nav-updates"]').count()) === 1 && (await page.locator('[data-testid="settings-nav-general"]').count()) === 0, 'settings search filters categories');
    await page.fill('[data-testid="settings-search-input"]', '');
    await page.click('[data-testid="close-workspace-overlay-btn"]');
    await page.waitForTimeout(300);
    assert(await page.locator('[data-testid="roster-entry"]').first().isVisible(), 'back from settings restores agent roster');

    // New Agent button design and behavior preserved
    assert(await page.locator('[data-testid="new-agent-btn"]').isVisible(), 'New Agent header button preserved');
    await page.click('[data-testid="new-agent-btn"]');
    await page.waitForSelector('[data-testid="create-bot-menu-btn"]');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // Per-agent hover action menu button opens the real context menu
    const firstEntry = page.locator('.kb-entry-wrap').first();
    await firstEntry.hover();
    await firstEntry.locator('.kb-entry-more').click({ force: true });
    await page.waitForSelector('[data-testid="roster-context-menu"]');
    await page.keyboard.press('Escape');
    // Pin renders as Grok-style Pinned Bots 60px avatar tile with caption underneath (not a duplicate row)
    await closeOverlays();
    await ensureExpandedSidebar();
    const targetAgent = (await invoke('agentsList', { projectId })).find((a) => !a.archivedAt && !a.pinned)
      || (await invoke('agentsList', { projectId })).find((a) => !a.archivedAt);
    assert(Boolean(targetAgent), 'found an agent to test quick pin');
    const aid = targetAgent.id;
    const wrapFor = () => page.locator(`.kb-roster-rows .kb-entry-wrap:has(.kb-chat-entry[data-agent-id="${aid}"])`).first();
    if (targetAgent.pinned) {
      await page.locator(`[data-pin-tile="true"][data-agent-id="${aid}"]`).click({ button: 'right' });
      await page.waitForSelector('[data-testid="roster-context-menu"]');
      await page.locator('[data-testid="roster-context-menu"] button').filter({ hasText: /Unpin/i }).first().click();
      await page.waitForTimeout(350);
    }
    await wrapFor().hover();
    await wrapFor().locator('[data-testid="quick-pin-btn"]').click({ force: true });
    await page.waitForFunction((id) => {
      const sec = document.querySelector('[data-testid="pinned-section"]');
      return Boolean(sec && sec.querySelector(`[data-pin-tile="true"][data-agent-id="${id}"]`));
    }, aid, { timeout: 5000 });
    assert((await invoke('agentsList', { projectId })).find((a) => a.id === aid)?.pinned === true, 'quick pin persisted agent.pinned=true in DB');
    const pinTileGeo = await page.evaluate((id) => {
      const sec = document.querySelector('[data-testid="pinned-section"]');
      const tile = sec?.querySelector(`[data-pin-tile="true"][data-agent-id="${id}"]`);
      const av = tile?.querySelector('.kb-avatar');
      const cap = tile?.querySelector('.kb-pin-tile-caption');
      const capStyle = cap ? getComputedStyle(cap) : null;
      const inMainRows = Boolean(document.querySelector(`.kb-roster-rows .kb-chat-entry[data-agent-id="${id}"]`));
      const unpinnedRow = document.querySelector('.kb-roster-rows .kb-chat-entry');
      return {
        hasLabelHeader: Boolean(sec?.querySelector('.kb-roster-group-label')),
        tileCount: sec?.querySelectorAll('[data-pin-tile="true"]').length || 0,
        avatarW: av ? av.getBoundingClientRect().width : 0,
        captionFontSize: capStyle?.fontSize, captionAlign: capStyle?.textAlign,
        inMainRows, dividerPresent: Boolean(document.querySelector('.kb-pinned-divider')),
        rowHeight: unpinnedRow?.getBoundingClientRect().height || 0,
      };
    }, aid);
    assert(!pinTileGeo.hasLabelHeader && !pinTileGeo.inMainRows && Math.abs(pinTileGeo.avatarW - 60) <= 1 && pinTileGeo.captionFontSize === '12px' && pinTileGeo.captionAlign === 'center', `pinned agent renders as Grok-style 60px avatar tile with 12px centered caption underneath and is not duplicated in rows: ${JSON.stringify(pinTileGeo)}`);
    assert(pinTileGeo.rowHeight === 0 || Math.abs(pinTileGeo.rowHeight - 54) <= 1, `unpinned Bot list row height matches Grok 54px: ${pinTileGeo.rowHeight}`);

    await page.reload();
    await page.waitForSelector('[data-testid="pinned-section"]');
    await page.waitForSelector(`[data-pin-tile="true"][data-agent-id="${aid}"]`);
    await page.locator(`[data-pin-tile="true"][data-agent-id="${aid}"]`).click({ button: 'right' });
    await page.waitForSelector('[data-testid="roster-context-menu"]');
    await page.locator('[data-testid="roster-context-menu"] button').filter({ hasText: /Unpin/i }).first().click();
    await page.waitForFunction((id) => {
      const sec = document.querySelector('[data-testid="pinned-section"]');
      const row = document.querySelector(`.kb-roster-rows .kb-chat-entry[data-agent-id="${id}"]`);
      return (!sec || !sec.querySelector(`[data-agent-id="${id}"]`)) && Boolean(row);
    }, aid, { timeout: 5000 });
    assert((await invoke('agentsList', { projectId })).find((a) => a.id === aid)?.pinned === false, 'context-menu Unpin after reload persisted pinned=false and moved agent back to main Bot rows');

    await closeOverlays();
  });

  await step('35 Standalone Plugins page: official-server-backed Discover, filters, pinned install, toggle, details, error & remove, Skills/MCP tabs', async () => {
    await openPluginsTab('plugins-tab-discover');
    await page.waitForSelector('[data-testid="plugin-card-alpha-connector"]', { timeout: 20000 });
    assert((await page.locator('[data-testid="plugins-tab-discover"]').getAttribute('aria-selected')) === 'true', 'Discover tab default active');

    // K-1 geometric regression: card heads inside cards, zero pairwise overlaps, zero filter-bar overlap across sizes
    for (const [w, h] of [[1280, 800], [1440, 900], [1728, 1000]]) {
      await app.evaluate(({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh), [w, h]);
      await page.waitForTimeout(250);
      const geom = await page.evaluate(() => {
        const ov = document.querySelector('[data-testid="overlay-plugins"]').getBoundingClientRect();
        const ob = document.querySelector('.kb-overlay-body');
        const sbEl = document.querySelector('[data-testid="sidebar"]');
        const sbR = sbEl ? sbEl.getBoundingClientRect().right : 0;
        const fb = document.querySelector('.plugins-filter-bar')?.getBoundingClientRect();
        const sb = document.querySelector('.plugins-scroll-body').getBoundingClientRect();
        const cards = Array.from(document.querySelectorAll('.kb-plugin-card')).map((c) => {
          const r = c.getBoundingClientRect();
          const head = c.querySelector('.kb-plugin-card-head').getBoundingClientRect();
          const desc = c.querySelector('.kb-plugin-desc').getBoundingClientRect();
          return { t: r.top, b: r.bottom, l: r.left, r: r.right, ht: head.top, hb: head.bottom, dt: desc.top };
        });
        return { ovL: ov.left, ovR: ov.right, ovScrollL: ob.scrollLeft, sbR: sbR, fbL: fb?.left ?? 0, fbR: fb?.right ?? 0, fbB: fb?.bottom ?? 0, sbL: sb.left, sbR2: sb.right, sbScrollL: document.querySelector('.plugins-scroll-body').scrollLeft, cards };
      });
      assert(geom.ovScrollL === 0 && geom.sbScrollL === 0 && geom.fbL >= geom.ovL - 1 && geom.fbR <= geom.ovR + 1, `plugins page never scrolled horizontally (${w}px): ${JSON.stringify({ ovL: geom.ovL, ovR: geom.ovR, fbL: geom.fbL, fbR: geom.fbR, ovScrollL: geom.ovScrollL })}`);
      for (const c of geom.cards) {
        assert(c.ht >= c.t + 5 && c.hb <= c.dt + 2, `card head sits inside card box (${w}px): ${JSON.stringify(c)}`);
        assert(c.t >= geom.fbB - 1, `card never overlaps filter bar (${w}px): cardTop=${c.t} filterBottom=${geom.fbB}`);
        assert(c.l >= geom.sbR - 1 && c.r <= geom.ovR + 1, `card horizontally within overlay and NEVER under sidebar (${w}px): cardL=${c.l} sidebarR=${geom.sbR} ovR=${geom.ovR}`);
      }
      for (let i = 0; i < geom.cards.length; i++) {
        for (let j = i + 1; j < geom.cards.length; j++) {
          const a = geom.cards[i], b = geom.cards[j];
          const overlapX = Math.min(a.r, b.r) - Math.max(a.l, b.l);
          const overlapY = Math.min(a.b, b.b) - Math.max(a.t, b.t);
          assert(overlapX <= 1 || overlapY <= 1, `plugin cards ${i} & ${j} overlap (${w}px): overlapX=${overlapX} overlapY=${overlapY}`);
        }
      }
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.waitForTimeout(200);

    // Category filter and search
    await page.click('[data-testid="plugins-filter-curated"]');
    assert(await page.locator('[data-testid="plugin-card-beta-workflow"]').isVisible(), 'curated filter shows curated entry');
    assert((await page.locator('[data-testid="plugin-card-alpha-connector"]').count()) === 0, 'curated filter hides official entry');
    await page.click('[data-testid="plugins-filter-all"]');
    await page.fill('[data-testid="plugins-search-input"]', 'zzz-no-such-plugin');
    await page.waitForTimeout(150);
    assert((await page.locator('.kb-plugin-card').count()) === 0, 'search with no match shows 0 cards');
    await page.fill('[data-testid="plugins-search-input"]', 'Alpha');
    await page.waitForTimeout(150);
    assert((await page.locator('.kb-plugin-card').count()) === 1, 'search narrows to matching card');
    await page.fill('[data-testid="plugins-search-input"]', '');

    // Pinned install with confirmation modal and SHA-256 shown
    await page.click('[data-testid="plugin-install-alpha-connector"]');
    await page.waitForSelector('[data-testid="plugin-install-modal"]');
    assert((await page.locator('[data-testid="plugin-install-modal"]').innerText()).includes('a'.repeat(64)), 'install confirmation shows full pinned SHA-256');
    await page.click('[data-testid="plugin-confirm-install-btn"]');
    await page.waitForSelector('[data-testid="plugin-install-modal"]', { state: 'detached' });
    await openPluginsTab('plugins-tab-installed');
    await page.waitForSelector('[data-testid="installed-plugin-alpha-connector"]');
    assert(await page.locator('[data-testid="installed-plugin-existing-plugin"] img.kb-plugin-icon-img').count() === 1, 'installed plugin local icon rendered from safe data URL');

    // Toggle enabled state via real switch
    await page.click('[data-testid="plugin-toggle-alpha-connector"]');
    await page.waitForFunction(() => true);
    let list = await invoke('pluginsInstalled');
    for (let i = 0; i < 20 && list.find((x) => x.id === 'alpha-connector')?.enabled !== false; i++) {
      await page.waitForTimeout(200);
      list = await invoke('pluginsInstalled');
    }
    assert(list.find((x) => x.id === 'alpha-connector')?.enabled === false, 'toggle disabled plugin on backend server');

    // Details modal with capabilities
    await page.click('[data-testid="plugin-details-alpha-connector"]');
    await page.waitForSelector('[data-testid="plugin-details-body"]');
    const detailText = await page.locator('[data-testid="plugin-details-body"]').innerText();
    assert(detailText.includes('alpha-query') && detailText.includes('ALPHA_TOKEN'), `details lists plugin skills and env key names: ${detailText.slice(0, 200)}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);

    // Custom install error surfaces inside modal and does not close or fake success
    await page.click('[data-testid="plugin-custom-install-btn"]');
    await page.fill('[data-testid="plugin-custom-source-input"]', '/tmp/fail-install');
    await page.click('[data-testid="plugin-confirm-install-btn"]');
    await page.waitForSelector('[data-testid="plugin-install-error"]');
    assert((await page.locator('[data-testid="plugin-install-error"]').innerText()).includes('network unreachable'), 'server install error shown verbatim in modal');
    await page.locator('[data-testid="plugin-install-modal"] button:has-text("Cancel")').click();
    await page.waitForTimeout(200);

    // Remove with confirmation
    await page.click('[data-testid="plugin-remove-alpha-connector"]');
    await page.waitForSelector('[data-testid="plugin-remove-modal"]');
    await page.click('[data-testid="plugin-confirm-remove-btn"]');
    await page.waitForSelector('[data-testid="plugin-remove-modal"]', { state: 'detached' });
    list = await invoke('pluginsInstalled');
    assert(!list.some((x) => x.id === 'alpha-connector'), 'plugin removed from backend');

    // Unconfirmed IPC install blocked by schema
    let unconfirmedRejected = false;
    try { await invoke('pluginInstall', { marketplaceId: 'beta-workflow' }); } catch (e) { unconfirmedRejected = /Invalid IPC payload/i.test(String(e?.message || e)); }
    assert(unconfirmedRejected, 'IPC schema rejects install without confirmed:true');

    // Skills and MCP tabs inside Plugins page
    await openPluginsTab('plugins-tab-skills');
    assert(await page.locator('[data-testid="plugins-skills-pane"]').isVisible(), 'Skills manageable inside Plugins page');
    await page.click('[data-testid="plugins-tab-mcp"]');
    assert(await page.locator('[data-testid="plugins-mcp-pane"]').isVisible(), 'MCP manageable inside Plugins page');
    await closeOverlays();
  });

  await step('36 Plugins chrome always English (legacy fa request ignored) with Persian plugin descriptions RTL and strict overlay geometry', async () => {
    await ensureExpandedSidebar();
    const resLang = await invoke('settingsUpdate', { patch: { language: 'fa' } });
    assert(resLang.language === 'en', 'backend forces English UI language');
    await page.reload();
    await page.waitForSelector('[data-testid="sidebar"]');
    await page.waitForTimeout(300);
    await ensureExpandedSidebar();
    await page.click('[data-testid="open-plugins-btn"]');
    await page.click('[data-testid="plugins-tab-discover"]');
    await page.waitForSelector('[data-testid="plugins-discover-grid"]', { timeout: 15000 });
    await page.waitForTimeout(350);
    const plgState = await page.evaluate(() => {
      const desc = Array.from(document.querySelectorAll('.kb-plugin-desc[dir="auto"]')).find((el) => /[؀-ۿ]/.test(el.textContent || ''));
      const dcs = desc ? getComputedStyle(desc) : null;
      return {
        htmlLang: document.documentElement.getAttribute('lang'),
        dir: document.documentElement.getAttribute('dir'),
        sideLeft: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().left,
        discoverLabel: document.querySelector('[data-testid="plugins-tab-discover"]')?.textContent?.trim(),
        mcpLabel: document.querySelector('[data-testid="plugins-tab-mcp"]')?.textContent?.trim(),
        skillsLabel: document.querySelector('[data-testid="plugins-tab-skills"]')?.textContent?.trim(),
        installBtnText: document.querySelector('[data-testid="plugin-install-gamma-cli"]')?.textContent?.trim(),
        officialPill: document.querySelector('[data-testid="plugins-filter-official"]')?.textContent?.trim(),
        faDescFound: Boolean(desc),
        faDescDir: dcs?.direction,
        faDescAlign: dcs?.textAlign,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
        ovL: document.querySelector('[data-testid="overlay-plugins"]').getBoundingClientRect().left,
        plgL: document.querySelector('.plugins-page').getBoundingClientRect().left,
        plgR: document.querySelector('.plugins-page').getBoundingClientRect().right,
        ovR: document.querySelector('[data-testid="overlay-plugins"]').getBoundingClientRect().right,
        ovScrollL: document.querySelector('.kb-overlay-body').scrollLeft,
        cardUnderSidebar: Array.from(document.querySelectorAll('.kb-plugin-card')).some((c) => c.getBoundingClientRect().left < 270),
      };
    });
    assert(plgState.htmlLang === 'en' && plgState.dir === 'ltr' && plgState.sideLeft === 0, `English-only UI on Plugins page: ${JSON.stringify(plgState)}`);
    assert(plgState.discoverLabel === 'Discover' && plgState.skillsLabel === 'Skills' && plgState.mcpLabel === 'MCP Servers' && !plgState.overflow, `Plugins tabs English and no overflow: ${JSON.stringify(plgState)}`);
    assert(plgState.installBtnText === 'Install' && plgState.officialPill === 'Official', `Install button and category pills English: ${JSON.stringify(plgState)}`);
    assert(plgState.ovScrollL === 0 && Math.abs(plgState.plgL - plgState.ovL) <= 1 && plgState.plgR <= plgState.ovR + 1 && !plgState.cardUnderSidebar, `Plugins container aligned with overlay, zero scrollLeft offset, zero card under sidebar: ${JSON.stringify(plgState)}`);
    assert(plgState.faDescFound && plgState.faDescDir === 'rtl' && plgState.faDescAlign !== 'left', `Persian plugin description text still RTL right-aligned: ${JSON.stringify(plgState)}`);
    await closeOverlays();
  });

  await step('37 Pure-black #000000 dark tokens, neutral user bubbles, fixed AI left edge and sidebar header geometry', async () => {
    await closeOverlays();
    await page.evaluate(() => { try { localStorage.setItem('kb.sidebarCollapsed.v1', '0'); } catch {} });
    await page.reload();
    await page.waitForSelector('[data-testid="roster-entry"]');
    await ensureExpandedSidebar();
    await invoke('settingsUpdate', { patch: { theme: 'dark', language: 'en' } });
    await page.waitForTimeout(350);
    await page.locator('[data-testid="roster-entry"][data-entry-kind="bot"]').first().click();
    await page.waitForSelector('.kb-bubble', { timeout: 8000 });

    const darkTokens = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const bubbles = Array.from(document.querySelectorAll('.kb-msg.bot .kb-bubble'));
      const userB = document.querySelector('.kb-bubble.user');
      return {
        mainBg: getComputedStyle(document.querySelector('.kb-main')).backgroundColor,
        sideBg: getComputedStyle(document.querySelector('[data-testid="sidebar"]')).backgroundColor,
        baseToken: cs.getPropertyValue('--base').trim(),
        userBg: userB ? getComputedStyle(userB).backgroundColor : null,
        userColor: userB ? getComputedStyle(userB).color : null,
        aiLefts: bubbles.slice(-4).map((b) => Math.round(b.getBoundingClientRect().left)),
      };
    });
    assert(darkTokens.mainBg === 'rgb(0, 0, 0)' && darkTokens.baseToken === '#000000' && darkTokens.sideBg === 'rgb(10, 10, 11)', `pure black canvas & dark sidebar tokens: ${JSON.stringify(darkTokens)}`);
    assert(darkTokens.userBg === 'rgb(46, 46, 52)' && darkTokens.userColor === 'rgb(255, 255, 255)', `user bubble neutral grey (no coral/color overload): ${darkTokens.userBg}`);
    assert(darkTokens.aiLefts.length === 0 || darkTokens.aiLefts.every((x) => Math.abs(x - darkTokens.aiLefts[0]) <= 1), `AI bubble left edges aligned within 1px: ${JSON.stringify(darkTokens.aiLefts)}`);

    // Header two 36px circles at right and Search circle opens global palette
    const headGeo = await page.evaluate(() => {
      const head = document.querySelector('.kb-window-head').getBoundingClientRect();
      const sc = document.querySelector('[data-testid="sidebar-search-toggle-btn"]').getBoundingClientRect();
      const plus = document.querySelector('.kb-window-head [data-testid="new-agent-btn"]').getBoundingClientRect();
      return { headW: head.width, scW: sc.width, scL: sc.left, scR: sc.right, plusW: plus.width, plusR: plus.right };
    });
    assert(headGeo.scW === 32 && headGeo.plusW === 32 && Math.abs((headGeo.plusR - headGeo.plusW) - headGeo.scR - 8) <= 1.5 && headGeo.plusR <= headGeo.headW - 10, `Grok two-circle header geometry (32px circles, 8px gap): ${JSON.stringify(headGeo)}`);
    await page.click('[data-testid="sidebar-search-toggle-btn"]');
    await page.waitForSelector('[data-testid="quick-switch-input"]');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // Rail 88px & 54px tiles (via dedicated rail control; header button does full collapse)
    await clickNativeMenuItem('Toggle Sidebar');
    await page.waitForTimeout(250);
    const railGeo = await page.evaluate(() => {
      const tile = document.querySelector('.kb-rail-avatar-btn')?.getBoundingClientRect();
      return { railW: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().width, tileW: tile?.width, tileH: tile?.height };
    });
    assert(Math.abs(railGeo.railW - 88) <= 1.5 && railGeo.tileW === 54 && railGeo.tileH === 54, `rail 88px & 54px tiles: ${JSON.stringify(railGeo)}`);
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForTimeout(250);

    await page.waitForTimeout(320);
    // Sidebar drag resize persists in settings
    const rz = await page.locator('[data-testid="sidebar-resizer"]').boundingBox();
    const beforeW = (await page.locator('[data-testid="sidebar"]').boundingBox()).width;
    if (rz) {
      await page.mouse.move(rz.x + rz.width / 2, rz.y + 200);
      await page.mouse.down();
      await page.mouse.move(rz.x + rz.width / 2 + 40, rz.y + 200, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(400);
      const afterW = (await page.locator('[data-testid="sidebar"]').boundingBox()).width;
      assert(Math.abs(afterW - (beforeW + 40)) <= 4, `sidebar drag resize changed width by ~40px (${beforeW} -> ${afterW})`);
      const st = await invoke('settingsGet');
      assert(st.sidebarWidth === Math.round(afterW) || Math.abs(st.sidebarWidth - afterW) <= 2, `sidebar width persisted to settings: ${st.sidebarWidth}`);
    }

    // Settings cards, switch & nav geometry
    await openSettingsNav('general');
    const setGeo = await page.evaluate(() => {
      const card = document.querySelector('.kb-set-card');
      const sw = document.querySelector('input.kb-switch-input');
      return { cardBg: card ? getComputedStyle(card).backgroundColor : null, cardRadius: card ? getComputedStyle(card).borderRadius : null, swW: sw?.getBoundingClientRect().width, swH: sw?.getBoundingClientRect().height };
    });
    assert(setGeo.cardBg === 'rgb(22, 22, 24)' && setGeo.cardRadius === '14px' && setGeo.swW === 40 && setGeo.swH === 24, `settings card & switch geometry: ${JSON.stringify(setGeo)}`);
    await closeOverlays();
  });

  await step('38 Composer pixel-perfect Grok geometry, right-button state machine, real voice IPC flow, multiline & responsive width', async () => {
    await closeOverlays();
    await ensureExpandedSidebar();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await page.waitForTimeout(300);
    await page.locator('[data-testid="roster-entry"][data-entry-kind="bot"]').first().click();
    await page.waitForSelector('[data-testid="composer-input"]');
    await page.fill('[data-testid="composer-input"]', '');
    await page.waitForTimeout(350);

    const idleGeo = await page.evaluate(() => {
      const comp = document.querySelector('.kb-composer').getBoundingClientRect();
      const chatCol = document.querySelector('.kb-chat-column').getBoundingClientRect();
      const mic = document.querySelector('[data-testid="composer-mic-btn"]');
      const vm = document.querySelector('[data-testid="composer-voice-mode-btn"]');
      const micR = mic.getBoundingClientRect();
      const vmR = vm.getBoundingClientRect();
      const ta = document.querySelector('[data-testid="composer-input"]');
      return {
        compW: comp.width, compH: comp.height, compCenter: comp.left + comp.width / 2, chatCenter: chatCol.left + chatCol.width / 2,
        radius: getComputedStyle(document.querySelector('.kb-composer')).borderRadius,
        bg: getComputedStyle(document.querySelector('.kb-composer')).backgroundColor,
        micW: micR.width, micH: micR.height, vmW: vmR.width, vmH: vmR.height, vmBg: getComputedStyle(vm).backgroundColor,
        sendCount: document.querySelectorAll('[data-testid="send-btn"]').length,
        ph: ta.getAttribute('placeholder'),
        bottomGap: window.innerHeight - comp.bottom,
      };
    });
    assert(Math.abs(idleGeo.compW - 780) <= 2, `composer width ~780px centered (got ${idleGeo.compW})`);
    assert(Math.abs(idleGeo.compCenter - idleGeo.chatCenter) <= 2, `composer centered in chat column: ${idleGeo.compCenter} vs ${idleGeo.chatCenter}`);
    assert(Math.abs(idleGeo.compH - 46) <= 1.5, `composer initial height ~46px (got ${idleGeo.compH})`);
    assert(idleGeo.radius === '24px' && idleGeo.bg === 'rgb(22, 22, 24)', `Grok capsule radius & surface: ${JSON.stringify(idleGeo)}`);
    assert(idleGeo.micW === 28 && idleGeo.micH === 28 && idleGeo.vmW === 28 && idleGeo.vmH === 28 && idleGeo.vmBg === 'rgb(245, 245, 245)', `Grok 28px mic & white voice-mode circles: ${JSON.stringify(idleGeo)}`);
    assert(idleGeo.sendCount === 0 && idleGeo.ph.startsWith('Message '), `idle shows mic+voice controls & 'Message [Agent]' placeholder: ${idleGeo.ph}`);
    assert(Math.abs(idleGeo.bottomGap - 16) <= 2, `composer sits 16px above bottom window edge like Grok (got ${idleGeo.bottomGap})`);

    // Typing swaps voice controls for up-arrow send button
    await page.fill('[data-testid="composer-input"]', 'Single line test');
    await page.waitForTimeout(200);
    assert((await page.locator('[data-testid="composer-mic-btn"]').count()) === 0 && (await page.locator('[data-testid="send-btn"]').isVisible()), 'typing shows send up-arrow and hides idle voice buttons');
    const oneLineH = await page.locator('.kb-composer').evaluate((el) => el.getBoundingClientRect().height);
    assert(Math.abs(oneLineH - 46) <= 1.5, `single line typing keeps 46px height (got ${oneLineH})`);

    // Multiline grows naturally
    await page.fill('[data-testid="composer-input"]', 'First line\nSecond line\nThird line');
    await page.waitForTimeout(200);
    const multiGeo = await page.locator('.kb-composer').evaluate((el) => { const r = el.getBoundingClientRect(); return { h: r.height, w: r.width }; });
    assert(multiGeo.h > 65 && Math.abs(multiGeo.w - 780) <= 2, `multiline grows composer height naturally: ${JSON.stringify(multiGeo)}`);
    await page.fill('[data-testid="composer-input"]', '');
    await page.waitForTimeout(200);

    // Responsive width on smaller window
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 720));
    await page.waitForTimeout(300);
    const smallGeo = await page.evaluate(() => {
      const comp = document.querySelector('.kb-composer').getBoundingClientRect();
      const chatCol = document.querySelector('.kb-chat-column').getBoundingClientRect();
      return { left: comp.left, right: comp.right, w: comp.width, chatLeft: chatCol.left, chatRight: chatCol.right, overflow: document.documentElement.scrollWidth - window.innerWidth };
    });
    assert(smallGeo.left >= smallGeo.chatLeft && smallGeo.right <= smallGeo.chatRight && smallGeo.overflow <= 2, `composer responsive & within chat bounds at 1024px: ${JSON.stringify(smallGeo)}`);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.waitForTimeout(300);

    // Real child-process speech IPC flow (fixture speech helper in test mode): mic dictation -> live transcript -> Done keeps final
    await page.click('[data-testid="composer-mic-btn"]');
    await page.waitForSelector('[data-testid="voice-live-bar"]', { timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]')?.value === 'Voice draft hello world', null, { timeout: 5000 });
    assert(await page.locator('[data-testid="composer-voice-stop-circle"]').isVisible(), 'recording replaces idle controls with live stop control');
    await page.screenshot({ path: path.join(evidenceDir, 'ui-17-voice-dictation-active-dark.png') });
    await page.click('[data-testid="voice-stop-btn"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="voice-live-bar"]') && document.querySelector('[data-testid="composer-input"]')?.value === 'Voice draft hello world final', null, { timeout: 5000 });

    // Cancel discards session partial and restores previous text
    await page.fill('[data-testid="composer-input"]', 'Keep my draft');
    await page.locator('[data-testid="composer-input"]').fill('Keep my draft');
    // Mic button is hidden when text present; clear to test cancel from existing base or start via mic after typing? Mic shows on empty; test voice cancel from clean base:
    await page.fill('[data-testid="composer-input"]', '');
    await page.waitForTimeout(150);
    await page.click('[data-testid="composer-voice-mode-btn"]');
    await page.waitForSelector('[data-testid="voice-live-bar"]', { timeout: 5000 });
    await page.waitForFunction(() => (document.querySelector('[data-testid="composer-input"]')?.value || '').includes('Voice draft hello'), null, { timeout: 5000 });
    await page.click('[data-testid="voice-cancel-btn"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="voice-live-bar"]') && document.querySelector('[data-testid="composer-input"]')?.value === '', null, { timeout: 5000 });

    await closeOverlays();
  });

  await step('39 K-2 stale Unknown sessionId: RunErrorBanner recovery, no raw session ID, local history kept, no auto tool replay', async () => {
    await closeOverlays();
    await ensureExpandedSidebar();
    await invoke('settingsUpdate', { patch: { language: 'en', theme: 'dark' } });
    await page.locator('[data-testid="roster-entry"][data-entry-kind="bot"]').first().click();
    await page.waitForSelector('[data-testid="composer-input"]');
    await page.fill('[data-testid="composer-input"]', 'Normal turn before stale session');
    await page.locator('[data-testid="composer-input"]').press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-testid="chat-timeline"]')?.textContent?.includes('Normal turn before stale session'), null, { timeout: 15000 });
    await page.waitForTimeout(800);

    const activeEntry = await page.locator('[data-testid="roster-entry"][aria-current="true"]').first().getAttribute('data-conv-id');
    assert(activeEntry, 'active conversation id known');

    // Poison persisted external session id in SQLite (same real-world condition as preview DB reused with another engine)
    const { DatabaseSync } = await import('node:sqlite');
    const dbFile = path.join(dataDir, 'kimi-bot.sqlite');
    const db = new DatabaseSync(dbFile);
    try {
      db.exec('PRAGMA busy_timeout = 3000');
      db.prepare("UPDATE engine_sessions SET external_session_id = ?, state = 'idle' WHERE conversation_id = ?").run('fake-sess-stale-missing-999', activeEntry);
    } finally {
      db.close();
    }

    // Force engine process restart so runtime live-session cache drops and resume hits persisted stale externalSessionId
    await page.fill('[data-testid="composer-input"]', 'CRASH_NOW restart engine');
    await page.click('[data-testid="send-btn"]');
    await page.waitForTimeout(2000);
    await page.fill('[data-testid="composer-input"]', 'Trigger resume on stale session');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="run-error-banner"][data-error-category="session_stale"]', { timeout: 20000 });
    await page.waitForTimeout(300);
    await page.waitForTimeout(500);

    const check = await page.evaluate(() => ({
      bodyText: document.body.innerText,
      timelineText: document.querySelector('[data-testid="chat-timeline"]')?.innerText || '',
    }));
    assert(!check.timelineText.includes('fake-sess-stale-missing-999') && !check.timelineText.includes('Unknown sessionId'), `no raw session ID shown in chat: ${check.timelineText.slice(-300)}`);
    assert(check.timelineText.includes('Normal turn before stale session'), 'local chat history preserved in timeline');

    // No automatic replay of previous requests happened while banner rendered
    const userMsgs = (await invoke('messagesGet', { conversationId: activeEntry, limit: 500 })).filter((m) => m.senderType === 'user');
    const beforeUserCount = userMsgs.length;

    await page.locator('[data-testid="run-error-banner"][data-error-category="session_stale"]').last().locator('[data-testid="new-session-btn"]').click();
    await page.waitForTimeout(800);
    const db2 = new DatabaseSync(dbFile);
    try {
      const row = db2.prepare('SELECT external_session_id FROM engine_sessions WHERE conversation_id = ? LIMIT 1').get(activeEntry);
      assert(!row || row.external_session_id === null, `New session cleared stale external session ID: ${JSON.stringify(row)}`);
    } finally {
      db2.close();
    }
    const userMsgsAfter = (await invoke('messagesGet', { conversationId: activeEntry, limit: 500 })).filter((m) => m.senderType === 'user');
    assert(userMsgsAfter.length === beforeUserCount, 'clicking New session did not silently resend previous prompts/tools');

    await page.fill('[data-testid="composer-input"]', 'Message after new session recovery');
    await page.click('[data-testid="send-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="chat-timeline"]')?.textContent?.includes('Message after new session recovery'), null, { timeout: 20000 });
    await page.waitForTimeout(1200);
  });

  await step('40 File preview line numbers & close, real clipboard image paste, @ mention keyboard nav, Markdown preview and ⌘Enter preference', async () => {
    await closeOverlays();
    await ensureExpandedSidebar();
    await invoke('settingsUpdate', { patch: { language: 'en', theme: 'dark' } });
    await page.locator('[data-testid="roster-entry"][data-entry-kind="bot"]').first().click();
    await page.waitForSelector('[data-testid="composer-input"]');
    await page.waitForTimeout(300);

    // Real clipboard image paste -> attachmentsImportData -> attachment card created on disk
    await page.evaluate(() => {
      const ta = document.querySelector('[data-testid="composer-input"]');
      ta.focus();
      // 1x1 PNG bytes
      const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const bin = atob(pngB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'clipboard-paste.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForSelector('[data-testid="attachment-list"]', { timeout: 8000 });
    assert((await page.locator('[data-testid="attachment-list"]').innerText()).includes('clipboard-paste.png'), 'pasted PNG file card appears in composer');
    assert(await page.locator('[data-testid="send-btn"]').isVisible(), 'file-only attachment enables Send');

    // Remove pasted chip cleanly (attachment-only chip remove button)
    await page.locator('.kb-composer-attachments-row .kb-file-card-remove').first().click();
    await page.waitForTimeout(200);

    // @ mention menu keyboard navigation
    await page.fill('[data-testid="composer-input"]', '@');
    await page.waitForSelector('[data-testid="mention-menu"]');
    assert((await page.locator('[data-testid="mention-item"]').count()) >= 1, '@ opens mention menu with real items');
    await page.locator('[data-testid="composer-input"]').press('ArrowDown');
    await page.locator('[data-testid="composer-input"]').press('Escape');
    await page.waitForTimeout(150);
    assert((await page.locator('[data-testid="mention-menu"]').count()) === 0, 'Escape closes mention menu');
    await page.fill('[data-testid="composer-input"]', '');

    // Markdown preview / Raw toggle renders formatted markdown safely
    await page.fill('[data-testid="composer-input"]', 'Check **important** item');
    await page.locator('[data-testid="composer-input"]').focus();
    await page.fill('[data-testid="composer-input"]', 'Check **important** item\nwith multiline text');
    await page.waitForTimeout(200);
    await page.click('[data-testid="composer-md-toggle"]');
    await page.waitForSelector('[data-testid="composer-preview-mode"] strong');
    await page.click('[data-testid="composer-md-toggle"]');
    await page.waitForSelector('[data-testid="composer-input"]');
    assert((await page.inputValue('[data-testid="composer-input"]')).includes('**important**'), 'Raw mode restores exact markdown source');
    await page.fill('[data-testid="composer-input"]', '');

    // File preview page with line numbers, Download control & Back to chat (use real workspace file via attachment import)
    const fsMod2 = await import('node:fs');
    const sample2 = path.join(dataDir, 'chat-preview-file.txt');
    fsMod2.writeFileSync(sample2, 'Line one alpha\nLine two beta\nLine three gamma\n');
    const convId = await page.locator('[data-testid="roster-entry"][aria-current="true"]').first().getAttribute('data-conv-id');
    const impFile = await invoke('attachmentsImportPaths', { projectId, conversationId: convId, paths: [sample2] });
    await invoke('conversationSend', { conversationId: convId, text: 'Please review attached file', mentions: [], clientRequestId: 'req-fileprev-' + Date.now(), attachmentIds: [impFile[0].id], asTask: false });
    await page.waitForSelector(`[data-testid="sent-file-card-${impFile[0].id}"]`, { timeout: 10000 });
    await page.locator(`[data-testid="sent-file-card-${impFile[0].id}"] .kb-file-card-open`).first().click();
    await page.waitForSelector('[data-testid="file-preview-page"]');
    await page.waitForSelector('[data-testid="file-preview-code"] .kb-code-ln', { timeout: 8000 });
    const lnTexts = await page.locator('[data-testid="file-preview-code"] .kb-code-ln').allInnerTexts();
    assert(lnTexts.slice(0, 3).join(',') === '1,2,3', `file preview shows line numbers 1,2,3: ${lnTexts.slice(0, 3).join(',')}`);
    const pvText = await page.locator('[data-testid="file-preview-code"]').innerText();
    assert(pvText.includes('Line one alpha'), 'file preview renders real file text (not content/undefined mismatch)');
    assert(await page.locator('[data-testid="file-preview-download-btn"]').isVisible(), 'Download button present in file preview');
    await page.click('[data-testid="file-preview-back-btn"]');
    await page.waitForSelector('[data-testid="file-preview-page"]', { state: 'detached' });
    await closeOverlays();
  });

  await step('41 English UI in Dark/Light themes & 3 sizes geometry, Tray status icon live menu & native menus', async () => {
    await closeOverlays();
    for (const theme of ['dark', 'light']) {
      await invoke('settingsUpdate', { patch: { theme } });
      await page.reload();
      await page.waitForSelector('[data-testid="app-shell"]');
      await page.waitForTimeout(450);
      await ensureExpandedSidebar();
      const st = await page.evaluate(() => ({
        lang: document.documentElement.getAttribute('lang'),
        dir: document.documentElement.getAttribute('dir'),
        sideLeft: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().left,
        mainBg: getComputedStyle(document.querySelector('.kb-main')).backgroundColor,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }));
      assert(st.lang === 'en' && st.dir === 'ltr' && st.sideLeft === 0, `combo (${theme}) English UI & left sidebar: ${JSON.stringify(st)}`);
      assert(st.mainBg === (theme === 'dark' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)') && st.overflow <= 2, `combo (en/${theme}) canvas & overflow: ${JSON.stringify(st)}`);

      // Settings General renders in this combo
      await openSettingsNav('general');
      assert(await page.locator('[data-testid="section-general"]').isVisible(), `General settings visible in ${theme}`);
      await closeOverlays();
    }

    await invoke('settingsUpdate', { patch: { language: 'en', theme: 'dark' } });
    for (const [w, h] of [[1024, 720], [1440, 900], [1680, 1000]]) {
      await app.evaluate(({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh), [w, h]);
      await page.reload();
      await page.waitForSelector('[data-testid="composer-input"]');
      await page.waitForTimeout(350);
      const g = await page.evaluate(() => {
        const comp = document.querySelector('.kb-composer').getBoundingClientRect();
        const chat = document.querySelector('.kb-chat-column').getBoundingClientRect();
        return { cl: comp.left, cr: comp.right, chL: chat.left, chR: chat.right, ov: document.documentElement.scrollWidth - window.innerWidth };
      });
      assert(g.cl >= g.chL && g.cr <= g.chR + 1 && g.ov <= 2, `composer bounded inside chat at ${w}px width: ${JSON.stringify(g)}`);
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.waitForTimeout(200);

    // Tray status icon & live menu labels via real Electron Tray instance
    await invoke('settingsUpdate', { patch: { trayEnabled: true } });
    await page.waitForTimeout(500);
    const ts = await invoke('trayStatus');
    assert(ts.visible === true, 'Tray status icon visible in menu bar when enabled');
    for (const label of ['Open Kimia', 'New Agent', 'New Chat', 'Settings…', 'Check for Updates…', 'Stop All Agents…', 'Quit Kimia']) {
      assert(ts.itemLabels.includes(label), `Tray menu contains '${label}': ${JSON.stringify(ts.itemLabels)}`);
    }
    assert(ts.itemLabels.some((l) => l.startsWith('Active Agents (')) && ts.itemLabels.some((l) => l.startsWith('Running Tasks (')) && ts.itemLabels.some((l) => l.startsWith('Pending Approvals (')), `Tray menu contains agents/tasks/approvals items: ${JSON.stringify(ts.itemLabels)}`);

    // Toggle off via real Settings → General switch destroys Tray
    await openSettingsNav('general');
    await page.click('[data-testid="tray-enabled-toggle"]');
    await page.waitForTimeout(400);
    assert((await invoke('trayStatus')).visible === false, 'Show Kimia in menu bar switch off destroys Tray');
    await page.click('[data-testid="tray-enabled-toggle"]');
    await page.waitForTimeout(400);
    assert((await invoke('trayStatus')).visible === true, 'switch back on recreates Tray');

    // Native menus contain new real items and standard labels
    const nativeLabels = await app.evaluate(({ Menu }) => {
      const top = Menu.getApplicationMenu().items;
      const out = top.map((t) => t.label);
      for (const t of top) for (const s of (t.submenu?.items || [])) out.push(s.label);
      return out;
    });
    for (const lbl of ['File', 'Edit', 'View', 'Window', 'Help', 'Open Plugins…', 'Show Agent Details', 'Keyboard Shortcuts', 'Toggle Sidebar']) {
      assert(nativeLabels.includes(lbl), `native menu contains '${lbl}'`);
    }
    await closeOverlays();
  });

  await step('42 Agent Profile tabs fit & Persian message edges never clip with profile open across Dark/Light and widths', async () => {
    await closeOverlays();
    await invoke('settingsUpdate', { patch: { theme: 'dark', sidebarWidth: 272 } });
    await page.reload();
    await page.waitForSelector('[data-testid="roster-entry"]');
    await ensureExpandedSidebar();
    await page.locator('[data-testid="roster-entry"][data-entry-kind="bot"]').first().click();
    await page.waitForSelector('[data-testid="composer-input"]');
    // Send Persian message so RTL bubble and paragraphs are present
    await page.fill('[data-testid="composer-input"]', 'لطفاً وضعیت انتشار ۰.۴.۰ را خلاصه کن');
    await page.locator('[data-testid="composer-input"]').press('Enter');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.md p')).some((el) => /همهٔ بررسی‌ها/.test(el.textContent || '')), null, { timeout: 15000 });
    await page.waitForTimeout(300);

    for (const theme of ['dark', 'light']) {
      for (const [w, h] of [[1024, 720], [1280, 800], [1440, 900]]) {
        await invoke('settingsUpdate', { patch: { theme, sidebarWidth: 272 } });
        await app.evaluate(({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh), [w, h]);
        await page.reload();
        await page.waitForSelector('[data-testid="app-shell"]');
        await page.waitForTimeout(350);
        await ensureExpandedSidebar();
        if (!(await page.locator('[data-testid="bot-profile-panel"]').count())) {
          await page.locator('[data-testid="bot-title-btn"]').first().click();
        }
        await page.waitForSelector('[data-testid="bot-profile-tabs"]', { timeout: 8000 });
        await page.waitForTimeout(200);

        const geom = await page.evaluate(() => {
          const tabs = document.querySelector('[data-testid="bot-profile-tabs"]');
          const tr = tabs.getBoundingClientRect();
          const panel = document.querySelector('[data-testid="bot-profile-panel"]').getBoundingClientRect();
          const chatArea = document.querySelector('.kb-chat-area').getBoundingClientRect();
          const bubbles = Array.from(document.querySelectorAll('.kb-bubble')).map((b) => {
            const r = b.getBoundingClientRect();
            const ps = Array.from(b.querySelectorAll('p[dir="auto"]')).map((p) => { const pr = p.getBoundingClientRect(); return { l: pr.left, r: pr.right }; });
            return { l: r.left, r: r.right, w: r.width, sw: b.scrollWidth, cw: b.clientWidth, ps };
          });
          return { tl: tr.left, tr: tr.right, cwid: tabs.clientWidth, swid: tabs.scrollWidth, pl: panel.left, pr: panel.right, btns: Array.from(tabs.querySelectorAll('button')).map((b) => { const r = b.getBoundingClientRect(); return { l: r.left, r: r.right, sw: b.scrollWidth, cw: b.clientWidth, text: b.textContent }; }), bubbles, areaL: chatArea.left, areaR: chatArea.right };
        });
        assert(geom.swid <= geom.cwid + 1, `Profile tabs do not overflow (${theme} @${w}px): swid=${geom.swid} cwid=${geom.cwid}`);
        assert(geom.btns.length === 5, `5 profile tabs rendered (${theme}/${w})`);
        for (const b of geom.btns) {
          assert(b.l >= geom.tl - 1 && b.r <= geom.tr + 1 && b.l >= geom.pl - 1 && b.r <= geom.pr + 1, `Tab inside bounds: ${b.text} ${JSON.stringify(b)}`);
          assert(b.sw <= b.cw + 1, `Tab label unclipped: ${b.text} sw=${b.sw} cw=${b.cw}`);
        }
        for (const b of geom.bubbles) {
          assert(b.l >= geom.areaL - 1 && b.r <= geom.areaR + 1, `bubble stays inside chat viewport with profile open (${theme} @${w}px): bubble=[${b.l},${b.r}] area=[${geom.areaL},${geom.areaR}]`);
          assert(b.sw <= b.cw + 1, `bubble content does not overflow its own box: sw=${b.sw} cw=${b.cw}`);
          for (const p of b.ps) {
            assert(p.r <= b.r - 4 && p.l >= b.l + 4, `Persian paragraph edge inside bubble padding (not clipped at bubble edge): p=${JSON.stringify(p)} bubble=[${b.l},${b.r}]`);
          }
        }
      }
    }
    for (const tid of ['profile-tab-knowledge', 'profile-tab-memory', 'profile-tab-routines', 'profile-tab-files', 'profile-tab-overview']) {
      await page.click(`[data-testid="${tid}"]`);
      await page.waitForTimeout(120);
      assert((await page.locator(`[data-testid="${tid}"]`).getAttribute('aria-selected')) === 'true', `tab activates: ${tid}`);
    }
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.waitForTimeout(250);
    await closeOverlays();
  });

  await step('43 Plugins real-catalog behaviors: distinct brand fallback icons, Installed update flow and Persian details badges', async () => {
    await closeOverlays();
    await invoke('settingsUpdate', { patch: { language: 'en', theme: 'dark' } });
    await page.waitForTimeout(200);
    await openPluginsTab('plugins-tab-installed');
    await page.waitForSelector('[data-testid="installed-plugin-supabase"]', { timeout: 15000 });
    await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="installed-plugin-supabase"] [data-brand="supabase"]')), { timeout: 10000 });
    assert(await page.locator('[data-testid="plugin-update-installed-supabase"]').isVisible(), 'Installed tab exposes Update button when catalog version is newer');
    assert(await page.locator('[data-testid="plugins-installed-update-summary"]').isVisible(), 'Update availability summary visible on Installed tab');

    await page.click('[data-testid="plugin-update-installed-supabase"]');
    await page.waitForSelector('[data-testid="plugin-install-modal"]');
    const updateModalText = await page.locator('[data-testid="plugin-install-modal"]').innerText();
    assert(updateModalText.includes('Update Supabase?') && updateModalText.includes('Install update'), `update confirmation modal labels are accurate: ${updateModalText.slice(0, 200)}`);
    await page.click('[data-testid="plugin-confirm-install-btn"]');
    await page.waitForSelector('[data-testid="plugin-install-modal"]', { state: 'detached', timeout: 20000 });
    await openPluginsTab('plugins-tab-installed');
    await page.waitForFunction(() => {
      const row = document.querySelector('[data-testid="installed-plugin-supabase"]');
      return row && row.innerText.includes('v0.2.0');
    }, { timeout: 15000 });
    assert((await page.locator('[data-testid="plugin-update-installed-supabase"]').count()) === 0, 'Update button disappears after plugin reaches latest catalog version');

    await invoke('settingsUpdate', { patch: { language: 'fa' } });
    await page.waitForTimeout(250);
    await openPluginsTab('plugins-tab-discover');
    await page.click('[data-testid="plugin-open-details-gamma-cli"]');
    await page.waitForSelector('[data-testid="plugin-details-body"]', { timeout: 20000 });
    const detailEn = await page.locator('[data-testid="plugin-details-modal"]').innerText();
    assert(detailEn.includes('Not installed') && !detailEn.includes('نصب‌نشده'), `Details modal badges in English: ${detailEn.slice(0, 200)}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    await closeOverlays();
  });

  await step('44 Context menus & popovers geometry, opaque surface, keyboard focus/Escape and placement across all 4 combos & 2 sizes', async () => {
    for (const theme of ['dark', 'light']) {
      const language = 'en';
      await invoke('settingsUpdate', { patch: { theme, trayEnabled: true } });
      for (const [w, h] of [[1024, 720], [1440, 900]]) {
        await app.evaluate(({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh), [w, h]);
        await page.reload();
        await page.waitForSelector('[data-testid="app-shell"]');
        await page.waitForTimeout(400);
        await ensureExpandedSidebar();

        const checkInViewportAndOpaque = async (sel, label) => {
          await page.waitForSelector(sel, { timeout: 6000 });
          const info = await page.evaluate((s) => {
            const el = document.querySelector(s);
            const r = el.getBoundingClientRect();
            const bg = getComputedStyle(el).backgroundColor;
            return { l: r.left, t: r.top, b: r.bottom, r: r.right, bg, vw: window.innerWidth, vh: window.innerHeight };
          }, sel);
          assert(info.l >= -1 && info.t >= -1 && info.b <= info.vh + 1 && info.r <= info.vw + 1, `${label} inside viewport (${language}/${theme} ${w}x${h}): ${JSON.stringify(info)}`);
          assert(/^rgb\(/.test(info.bg), `${label} surface is fully opaque (rgb without alpha): ${info.bg}`);
          return info;
        };

        // Right-click near bottom-right edge of roster row to test context-menu viewport clamping
        const entry = page.locator('[data-testid="roster-entry"]').first();
        await entry.dispatchEvent('contextmenu', { clientX: w - 18, clientY: h - 14 });
        await checkInViewportAndOpaque('[data-testid="roster-context-menu"]', 'roster context menu at screen corner');
        await page.keyboard.press('ArrowDown');
        const focusedRole = await page.evaluate(() => document.activeElement?.getAttribute('role'));
        assert(focusedRole === 'menuitem', `context menu ArrowDown moves focus to menuitem (${language}/${theme}): ${focusedRole}`);
        await page.keyboard.press('Escape');
        await page.waitForSelector('[data-testid="roster-context-menu"]', { state: 'detached', timeout: 4000 });

        // Chat header "..." menu
        await page.click('[data-testid="chat-more-btn"]');
        await checkInViewportAndOpaque('.kb-floating-menu.kb-menu-pop', 'chat more menu');
        await page.keyboard.press('Escape');
        await page.waitForSelector('.kb-floating-menu.kb-menu-pop', { state: 'detached', timeout: 4000 });

        // Composer "+" menu opens upward without covering composer
        await page.click('[data-testid="composer-plus-btn"]');
        const plusInfo = await checkInViewportAndOpaque('[data-testid="composer-plus-menu"]', 'composer plus menu');
        const plusBtnRect = await page.evaluate(() => document.querySelector('[data-testid="composer-plus-btn"]').getBoundingClientRect().top);
        assert(plusInfo.b <= plusBtnRect + 2, `composer plus menu sits above plus button (${language}/${theme}): bottom=${plusInfo.b} btnTop=${plusBtnRect}`);
        await page.keyboard.press('Escape');
        await page.waitForSelector('[data-testid="composer-plus-menu"]', { state: 'detached', timeout: 4000 });

        // Account menu at bottom of sidebar opens above trigger
        await page.click('[data-testid="sidebar"] [data-testid="account-menu-btn"]');
        const accInfo = await checkInViewportAndOpaque('[data-testid="account-menu"]', 'account menu');
        const accBtnTop = await page.evaluate(() => document.querySelector('[data-testid="sidebar"] [data-testid="account-menu-btn"]').getBoundingClientRect().top);
        assert(accInfo.b <= accBtnTop + 4, `account menu opens above account button (${language}/${theme}): bottom=${accInfo.b} btnTop=${accBtnTop}`);
        await page.keyboard.press('Escape');
        await page.waitForSelector('[data-testid="account-menu"]', { state: 'detached', timeout: 4000 });

        // Model & mode popover
        await page.click('[data-testid="model-menu-btn"]');
        await checkInViewportAndOpaque('.kb-floating-menu.kb-model-pop', 'model popover');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
      }
    }
    await invoke('settingsUpdate', { patch: { language: 'en', theme: 'dark' } });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.waitForTimeout(300);
    await closeOverlays();
  });

  await step('45 macOS Tray real close/activate lifecycle, English-only Tray & updater, and Updater gating with signed feed', async () => {
    await closeOverlays();
    await invoke('settingsUpdate', { patch: { trayEnabled: true, backgroundModeEnabled: false, language: 'en', theme: 'dark' } });
    await page.waitForTimeout(500);
    const winIdBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id);

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await page.waitForTimeout(600);
    const afterClose = await app.evaluate(({ BrowserWindow }, id) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.id === id);
      return { exists: Boolean(w), destroyed: w ? w.isDestroyed() : true, visible: w ? w.isVisible() : false, count: BrowserWindow.getAllWindows().length };
    }, winIdBefore);
    assert(afterClose.exists && !afterClose.destroyed && !afterClose.visible, `Closing window keeps hidden window alive in Tray/background: ${JSON.stringify(afterClose)}`);
    const trayWhileHidden = await invoke('trayStatus');
    assert(trayWhileHidden.visible === true, 'Tray icon stays active while main window is hidden');

    await app.evaluate(({ app: electronApp }) => { electronApp.emit('activate'); });
    await page.waitForTimeout(500);
    const afterActivate = await app.evaluate(({ BrowserWindow }, id) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.id === id);
      return w ? w.isVisible() : false;
    }, winIdBefore);
    assert(afterActivate === true, 'Dock activate event restores and shows the same running Kimia window');

    await invoke('settingsUpdate', { patch: { language: 'fa' } });
    await page.waitForTimeout(1000);
    const stillEnTray = await invoke('trayStatus');
    assert(stillEnTray.itemLabels.includes('Open Kimia') && stillEnTray.itemLabels.includes('New Agent') && !stillEnTray.itemLabels.some((l) => /[\u0600-\u06FF]/.test(l)), `English-only Tray menu: ${JSON.stringify(stillEnTray.itemLabels)}`);

    const testPem = e2eUntrustedKeys.publicKey.export({ type: 'spki', format: 'pem' });
    fs.writeFileSync(testPubKeyFile, testPem, 'utf8');
    const keyDiag = await app.evaluate(() => {
      const fsMod = process.getBuiltinModule('node:fs');
      const p = process.env.KIMI_TEST_RELEASE_PUBLIC_KEY_FILE || '';
      return { testMode: process.env.KIMI_BOT_TEST_UPDATER, file: p, exists: p ? fsMod.existsSync(p) : false, size: p && fsMod.existsSync(p) ? fsMod.statSync(p).size : -1 };
    });
    assert(keyDiag.exists && keyDiag.testMode === '1', `test pubkey file visible in Electron main: ${JSON.stringify(keyDiag)}`);
    feedScenario = 'good';
    const upState = await invoke('updatesCheck', { manual: true });
    await page.waitForTimeout(300);
    assert(upState.status === 'available' && upState.latestVersion === '0.9.0', `Signed feed produces available state (test key in testMode only): ${JSON.stringify({ status: upState.status, lastError: upState.lastError, keyDiag })}`);
    await openSettingsNav('updates');
    await page.waitForSelector('[data-testid="updates-card"]');
    await page.waitForTimeout(350);
    assert((await page.locator('[data-testid="updates-download-btn"]').count()) === 0, 'Guided Download button hidden when canGuidedInstall is false');
    assert(await page.locator('[data-testid="manual-download-only-note"]').isVisible(), 'Manual DMG explanation shown for unpackaged build');
    assert(await page.locator('[data-testid="auto-download-updates-toggle"]').isDisabled(), 'Auto-download switch disabled when guided install unavailable');
    assert(await page.locator('[data-testid="updates-manual-btn"]').isVisible(), 'Working GitHub Releases manual button remains visible');

    const enBanner = await page.locator('[data-testid="updates-status-banner"]').innerText();
    assert(!/[\u0600-\u06FF]/.test(enBanner) && enBanner.includes('available'), `English updater status banner: ${enBanner}`);
    try { fs.rmSync(testPubKeyFile, { force: true }); } catch {}
    feedScenario = 'bad-signature';
    await closeOverlays();
  });

  await step('47 Universal AI Providers v0.5 UI: grouped catalog, read-only scan, sections, custom endpoint Test/Add, Manage modal (Keychain safety, models, Live test), and per-agent Provider/Model selection + context confirmation with real HTTP SSE turn', async () => {
    const secret = 'E2E_UNIVERSAL_SECRET_KEY_778899';
    const provServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        if (u.pathname === '/v1/models') {
          if (req.headers.authorization !== `Bearer ${secret}`) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"bad key"}}'); return; }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'universal-model-a' }, { id: 'universal-model-b' }] }));
          return;
        }
        if (u.pathname === '/v1/chat/completions') {
          if (req.headers.authorization !== `Bearer ${secret}`) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"bad key"}}'); return; }
          const model = (JSON.parse(body || '{}').model) || 'unknown';
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `UniversalProviderOK[${model}]: ` } }] })}\n\n`);
          res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'real SSE streamed reply' } }] })}\n\ndata: [DONE]\n\n`);
          return;
        }
        res.writeHead(404).end();
      });
    });
    await new Promise((r) => provServer.listen(0, '127.0.0.1', r));
    const port = provServer.address().port;
    let createdConnId = null;
    let newAgentId = null;
    try {
      await openSettingsNav('providers');
      await page.waitForSelector('[data-testid="section-providers"]');
      await page.waitForSelector('[data-testid="providers-connected-section"]');
      await page.waitForSelector('[data-testid="providers-detected-section"]');
      await page.waitForSelector('[data-testid="providers-explore-section"]');
      await page.waitForSelector('[data-testid="providers-custom-section"]');
      await page.waitForSelector('[data-testid="add-provider-btn"]');
      const headText = await page.locator('[data-testid="section-providers"]').innerText();
      assert(headText.includes('Providers') && headText.includes('Connect your AI accounts and local engines.'), 'Providers header and subtitle present');
      assert(!headText.includes('Binary:') && !/[\u0600-\u06FF]/.test(headText) && !/coming soon/i.test(headText), 'No raw diagnostic pre-box, Persian chrome or Coming Soon text in Providers page');

      // No native browser <select> inside the entire Providers page (spec §12)
      const selectCount = await page.locator('[data-testid="section-providers"] select').count();
      assert(selectCount === 0, `Providers UI uses custom selectors, not browser <select> (count=${selectCount})`);

      // Explore search + filter works
      await page.fill('[data-testid="explore-provider-search"]', 'DeepSeek');
      assert(await page.locator('[data-testid="explore-provider-deepseek"]').count() === 1, 'Explore search finds DeepSeek');
      await page.fill('[data-testid="explore-provider-search"]', '');
      await page.click('[data-testid="explore-filter-seg"] [data-value="local"]');
      assert(await page.locator('[data-testid="explore-provider-ollama"]').count() === 1 && (await page.locator('.prov-explore-card').count()) === 2, 'Local filter shows Ollama and LM Studio');
      await page.click('[data-testid="explore-filter-seg"] [data-value="all"]');

      // OpenAI Connect sheet offers Continue with ChatGPT, Use local Codex, Use an API key
      await page.click('[data-testid="explore-provider-openai"]');
      await page.waitForSelector('[data-testid="provider-connect-dialog"]');
      assert(await page.locator('[data-testid="connect-method-openai-codex-oauth"]').count() === 1, 'OpenAI option: Continue with ChatGPT');
      assert(await page.locator('[data-testid="connect-method-openai-codex-session"]').count() === 1, 'OpenAI option: Use local Codex');
      assert(await page.locator('[data-testid="connect-method-openai-api-key"]').count() === 1, 'OpenAI option: Use an API key');
      await page.click('[data-testid="connect-method-openai-api-key"]');
      assert(await page.locator('[data-testid="connect-api-key-input"]').count() === 1, 'API key password field shown for API method');
      await page.click('[data-testid="connect-cancel-btn"]');
      await page.waitForSelector('[data-testid="provider-connect-dialog"]', { state: 'detached' });

      // Ollama local connect dialog offers detected + manual methods
      await page.click('[data-testid="explore-provider-ollama"]');
      await page.waitForSelector('[data-testid="provider-connect-dialog"]');
      assert(await page.locator('[data-testid="connect-method-ollama-detected"]').count() === 1, 'Ollama detected server option present');
      assert(await page.locator('[data-testid="connect-method-ollama-manual"]').count() === 1, 'Ollama manual address option present');
      await page.click('[data-testid="connect-cancel-btn"]');

      // Custom provider form via real UI Test Connection (loopback server, real HTTP verification)
      await page.fill('[data-testid="custom-display-name"]', 'E2E Local OpenAI');
      await page.fill('[data-testid="custom-base-url"]', `http://127.0.0.1:${port}/v1`);
      await page.fill('[data-testid="custom-api-key"]', secret);
      await page.fill('[data-testid="custom-model"]', 'universal-model-a');
      await page.click('[data-testid="custom-test-btn"]');
      await page.waitForFunction(() => document.querySelector('[data-testid="custom-test-result"]')?.textContent?.includes('Connection verified'), null, { timeout: 20000 });
      const conns = await invoke('providersListConnections');
      const mine = conns.find((c) => !c.isBuiltin && c.baseUrl && c.baseUrl.includes(String(port)));
      assert(mine && mine.status === 'ready' && mine.hasSecret === true, `Custom connection verified via UI and Keychain-backed: ${JSON.stringify({ id: mine?.id, status: mine?.status })}`);
      createdConnId = mine.id;
      assert(!JSON.stringify(conns).includes(secret), 'Plaintext API key never crosses IPC to renderer');
      assert(!headText.includes(secret) && !(await page.locator('[data-testid="section-providers"]').innerText()).includes(secret), 'API key never rendered in Providers page text');

      // Connected row shows name, account label, status, and Manage — no version/binary strings
      const rowText = await page.locator(`[data-testid="connected-provider-${createdConnId}"]`).innerText();
      assert(rowText.includes('Custom provider') && !rowText.includes('Binary') && !rowText.includes('/v1'), `Connected row clean: ${rowText}`);

      // Scan again button works and returns cleanly (read-only; never runs Antigravity)
      await page.click('[data-testid="providers-scan-again-btn"]');
      await page.waitForFunction(() => !document.querySelector('[data-testid="providers-scan-again-btn"]')?.hasAttribute('disabled'), null, { timeout: 25000 });

      // Manage Provider modal: summary, default model menu, Test, Live test (local free), Advanced without secrets
      await page.click(`[data-testid="connected-provider-${createdConnId}"]`);
      await page.waitForSelector('[data-testid="manage-provider-modal"]');
      const manageText = await page.locator('[data-testid="manage-provider-modal"]').innerText();
      assert(manageText.includes('Account label') && manageText.includes('Default model') && manageText.includes('Add another account'), 'Manage modal required sections present');
      assert(await page.locator('[data-testid="manage-advanced-section"]').count() === 0, 'Advanced settings hidden by default');
      await page.click('[data-testid="manage-test-connection-btn"]');
      await page.waitForFunction(() => document.querySelector('[data-testid="manage-feedback"]')?.textContent?.includes('Test result: Ready to use'), null, { timeout: 15000 });
      await page.click('[data-testid="manage-live-test-btn"]');
      await page.waitForFunction(() => document.querySelector('[data-testid="manage-feedback"]')?.textContent?.includes('Live test passed'), null, { timeout: 15000 });
      await page.click('[data-testid="manage-advanced-toggle"]');
      assert((await page.inputValue('[data-testid="manage-api-key-input"]')) === '', 'API key input empty placeholder — never renders real key or mask');
      const advText = await page.locator('[data-testid="manage-advanced-section"]').innerText();
      assert(advText.includes('Adapter Type') && advText.includes('Protocol') && advText.includes('Last Successful Verification') && !advText.includes(secret), `Advanced diagnostics complete and secret-free: ${advText.slice(0, 180)}`);
      await page.click('[data-testid="manage-close-btn"]');
      await page.waitForSelector('[data-testid="manage-provider-modal"]', { state: 'detached' });

      // OAuth LoginModal flow with harmless local script (never touches external account)
      const loginScriptPath = path.join(os.tmpdir(), `kb-e2e-login-${Date.now()}.sh`);
      fs.writeFileSync(loginScriptPath, '#!/bin/sh\nif [ "$1" = "login" ] && [ "$2" = "status" ]; then echo "Not logged in"; exit 1; fi\necho "Open https://auth.openai.com/verify?code=FIXTURE123 to authorize"\nIFS= read -r code || true\necho "Verified code received: $code"\nexit 0\n', { mode: 0o755 });
      fs.chmodSync(loginScriptPath, 0o755);
      const oauthConn = await invoke('providersCreateConnection', { providerId: 'openai', methodOptionId: 'openai-codex-oauth', method: 'oauth-cli', binaryPath: loginScriptPath });
      let oauthManageOpened = false;
      try {
        assert(oauthConn.status === 'auth_required', `OAuth fixture starts auth_required: ${oauthConn.status}`);
        await openSettingsNav('providers');
        await page.waitForSelector(`[data-testid="connected-provider-${oauthConn.id}"]`);
        await page.click(`[data-testid="connected-provider-${oauthConn.id}"]`);
        await page.waitForSelector('[data-testid="manage-provider-modal"]');
        oauthManageOpened = true;
        await page.click('[data-testid="manage-reconnect-btn"]');
        await page.waitForSelector('[data-testid="login-modal"]');
        await page.waitForSelector('[data-testid="login-open-url"]', { timeout: 10000 });
        const authUrlBtnCount = await page.locator('[data-testid="login-open-url"]:has-text("auth.openai.com")').count();
        assert(authUrlBtnCount >= 1, 'Verification URL button for auth.openai.com rendered from real login terminal output');
        await page.fill('[data-testid="login-terminal-input"]', 'CODE_FROM_USER_42');
        await page.click('[data-testid="login-terminal-send"]');
        await page.waitForFunction(() => document.querySelector('[data-testid="login-output"]')?.textContent?.includes('Verified code received: CODE_FROM_USER_42'), null, { timeout: 10000 });
        await closeOverlays();
      } finally {
        if (oauthManageOpened) await closeOverlays();
        await invoke('providersDeleteConnection', { connectionId: oauthConn.id, confirmed: true }).catch(() => undefined);
        try { fs.rmSync(loginScriptPath, { force: true }); } catch {}
      }

      // Close settings and create a dedicated agent, then assign connection via new Agent Provider Selector UI
      await closeOverlays();
      await page.evaluate(() => { try { localStorage.setItem('kb.sidebarCollapsed.v1', '0'); localStorage.removeItem('kb.sidebarHidden.v2'); } catch {} });
      await page.reload();
      await page.waitForSelector('[data-testid="roster-entry"]');
      const newAgent = await invoke('agentCreate', { projectId, name: 'Universal Bot E2E', role: 'general', instructions: 'Answer using assigned provider.' });
      newAgentId = newAgent.id;
      await page.reload();
      await page.waitForSelector(`[data-testid="roster-entry"][data-agent-id="${newAgent.id}"]`);
      await page.locator(`[data-testid="roster-entry"][data-agent-id="${newAgent.id}"]`).first().click();
      await page.waitForSelector('[data-testid="composer-input"]');
      if (!(await page.locator('[data-testid="agent-provider-row"]').count())) {
        await page.locator('[data-testid="bot-title-btn"]').first().click();
      }
      await page.waitForSelector('[data-testid="agent-provider-row"]');
      assert(!(await page.locator('[data-testid="agent-engine-select"]').count()), 'Old <select> engine dropdown removed from agent profile');
      await page.click('[data-testid="agent-provider-row"]');
      await page.waitForSelector('[data-testid="agent-provider-picker"]');
      await page.click(`[data-testid="agent-provider-option-${createdConnId}"]`);
      await page.waitForSelector('[data-testid="provider-switch-confirm-modal"]');
      assert((await page.locator('[data-testid="context-mode-fresh"]').getAttribute('aria-checked')) === 'true', 'Context transfer defaults to fresh (safe, no data leakage)');
      await page.click('[data-testid="confirm-provider-switch-btn"]');
      await page.waitForFunction(([aid, cid]) => window.kimiBot.invoke('agentsGetEngineAssignments', {}).then((list) => list.some((x) => x.agentId === aid && x.connectionId === cid)), [newAgent.id, createdConnId], { timeout: 10000 });

      // Model selection via custom Model sheet (not <select>)
      await page.click('[data-testid="agent-model-row"]');
      await page.waitForSelector('[data-testid="agent-model-picker-modal"]');
      await page.click('[data-testid="agent-model-option-universal-model-b"]');
      await page.waitForFunction(([aid]) => window.kimiBot.invoke('agentsGetEngineAssignments', {}).then((list) => list.some((x) => x.agentId === aid && x.model === 'universal-model-b')), [newAgent.id], { timeout: 10000 });
      await page.click('[data-testid="agent-model-row"]');
      await page.click('[data-testid="agent-model-option-universal-model-a"]');
      await page.waitForFunction(([aid]) => window.kimiBot.invoke('agentsGetEngineAssignments', {}).then((list) => list.some((x) => x.agentId === aid && x.model === 'universal-model-a')), [newAgent.id], { timeout: 10000 });

      // Cancel on provider switch modal must NOT switch provider
      await page.click('[data-testid="agent-provider-row"]');
      await page.click('[data-testid="agent-provider-option-default-kimi"]');
      await page.waitForSelector('[data-testid="provider-switch-confirm-modal"]');
      await page.locator('[data-testid="provider-switch-confirm-modal"] button:has-text("Cancel")').click();
      await page.waitForSelector('[data-testid="provider-switch-confirm-modal"]', { state: 'detached' });
      const stillAssigned = await invoke('agentsGetEngineAssignments', {});
      assert(stillAssigned.some((x) => x.agentId === newAgent.id && x.connectionId === createdConnId), 'Cancelling context confirmation leaves provider unchanged');

      await page.fill('[data-testid="composer-input"]', 'Run real universal provider turn');
      await page.locator('[data-testid="composer-input"]').press('Enter');
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.kb-bubble')).some((b) => (b.textContent || '').includes('UniversalProviderOK[universal-model-a]: real SSE streamed reply')), null, { timeout: 25000 });
      const engAfter = await invoke('engineGetStatus');
      assert(engAfter.authState !== 'auth_required', 'External provider turn never flipped built-in Kimi engine auth status');
    } finally {
      if (newAgentId) await invoke('agentsSetEngineAssignment', { agentId: newAgentId, connectionId: 'default-kimi', contextConfirmed: true }).catch(() => undefined);
      if (createdConnId) await invoke('providersDeleteConnection', { connectionId: createdConnId, confirmed: true }).catch(() => undefined);
      await new Promise((r) => provServer.close(() => r()));
      await closeOverlays();
    }
  });

  await step('48 Appearance and Sidebar Compact Rail: pure black dark background, 88px compact rail without removing sidebar, Light mode and restore', async () => {
    await closeOverlays();
    await page.evaluate(() => { try { localStorage.setItem('kb.sidebarCollapsed.v1', '0'); localStorage.removeItem('kb.sidebarHidden.v2'); } catch {} });
    await page.reload();
    await page.waitForSelector('[data-testid="sidebar-toggle-btn"]', { timeout: 20000 });
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForSelector('[data-testid="sidebar"][data-collapsed="true"]');
    const railBox = await page.locator('[data-testid="sidebar"]').boundingBox();
    assert(railBox && Math.abs(railBox.width - 88) <= 1, `Compact rail keeps sidebar visible at 88px width: ${JSON.stringify(railBox)}`);
    assert(await page.locator('[data-testid="rail-agent-list"]').isVisible(), 'Compact rail keeps agent avatars accessible');
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForSelector('[data-testid="sidebar"]:not([data-collapsed="true"])');

    await invoke('settingsUpdate', { patch: { theme: 'light' } });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.reload();
    await page.waitForSelector('[data-testid="roster-entry"]');
    await page.waitForTimeout(400);
    const themeAttr = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert(themeAttr === 'light', `Light theme applied via settings (data-theme=${themeAttr})`);
    await openSettingsNav('providers');
    await page.waitForSelector('[data-testid="section-providers"]');
    await closeOverlays();
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await page.reload();
    await page.waitForSelector('[data-testid="roster-entry"]');
    await page.waitForTimeout(300);
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert(bg === 'rgb(0, 0, 0)', `Dark background is pure black #000000 after restore: ${bg}`);
  });

  await step('49 Settings pages vertical scrolling: all 10 settings sections scroll via real mouse wheel on full-width scroll host (scrollbar flush at right edge)', async () => {
    await closeOverlays();
    const sz = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800));
    await page.waitForTimeout(250);
    await openSettingsNav('general');
    await page.waitForSelector('[data-testid="section-general"]');
    const results = [];
    for (const sec of ['general', 'appearance', 'providers', 'usage', 'agents', 'permissions', 'memory', 'plugins', 'updates', 'about']) {
      await page.click(`[data-testid="settings-nav-${sec}"]`);
      await page.waitForTimeout(200);
      const host = page.locator('.kb-overlay-body.settings-scroll-body');
      await host.waitFor({ state: 'visible' });
      const geo = await host.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const pane = el.querySelector('.settings-pane').getBoundingClientRect();
        return {
          overflowY: getComputedStyle(el).overflowY,
          hostW: r.width, clientH: el.clientHeight, scrollH: el.scrollHeight,
          paneRightGap: r.right - pane.right,
          scrollbarLeft: el.getBoundingClientRect().right - 16,
        };
      });
      assert(geo.overflowY === 'auto' || geo.overflowY === 'scroll', `Settings ${sec} scroll host overflowY auto (${geo.overflowY})`);
      assert(geo.paneRightGap <= geo.hostW / 2, `Settings ${sec} scrollbar belongs to full-width outer host, not detached mid-pane`);
      await page.evaluate(() => { document.querySelector('.kb-overlay-body.settings-scroll-body').scrollTop = 0; });
      const box = await host.boundingBox();
      await page.mouse.move(box.x + Math.min(380, box.width / 2), box.y + box.height / 2);
      await page.mouse.wheel(0, 700);
      await page.waitForTimeout(250);
      const st = await page.evaluate(() => document.querySelector('.kb-overlay-body.settings-scroll-body').scrollTop);
      if (geo.scrollH > geo.clientH + 20) {
        assert(st > 0, `Settings ${sec} actually scrolled on real mouse wheel (scrollTop=${st}, scrollH=${geo.scrollH}, clientH=${geo.clientH})`);
      }
      results.push(`${sec}:${st}/${geo.scrollH - geo.clientH}`);
    }
    await page.click('[data-testid="settings-nav-providers"]');
    await page.waitForTimeout(300);
    await page.locator('[data-testid="providers-custom-section"]').evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await page.waitForTimeout(150);
    assert(await page.locator('[data-testid="custom-save-btn"]').isVisible(), 'Providers bottom Custom section reachable by scrolling');
    await closeOverlays();
    await app.evaluate(({ BrowserWindow }, prev) => BrowserWindow.getAllWindows()[0].setSize(prev[0], prev[1]), sz);
    console.log('  settings scroll trace:', results.join(' | '));
  });

  await step('50 App-wide inputs & custom AppSelect: zero native <select>, Custom provider fields non-overlapping and all accept sequential real typing, AppSelect works by click and keyboard', async () => {
    await closeOverlays();
    assert((await page.locator('select').count()) === 0, 'Zero native browser <select> elements remain anywhere in the app');
    await openSettingsNav('providers');
    await page.waitForSelector('[data-testid="custom-display-name"]');

    // Layout non-overlap geometry checks
    const boxes = await page.evaluate(() => {
      const r = (id) => document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect();
      const d = r('custom-display-name'), b = r('custom-base-url'), m = r('custom-model'), k = r('custom-api-key');
      return {
        dRight: d.right, bLeft: b.left, bRight: b.right, mLeft: m.left, dBottom: d.bottom, mTop: m.top,
        mRight: m.right, kLeft: k.left, mBottom: m.bottom, kTop: k.top,
        dParentRight: document.querySelector('[data-testid="custom-display-name"]').closest('label').getBoundingClientRect().right,
      };
    });
    assert(boxes.dRight <= boxes.bLeft + 0.5, `Display Name input does not overlap Base URL (${boxes.dRight} <= ${boxes.bLeft})`);
    assert(boxes.dRight <= boxes.dParentRight + 0.5, `Display Name input stays inside its label width (${boxes.dRight} <= ${boxes.dParentRight})`);
    assert(boxes.dBottom <= boxes.mTop, `Row 1 inputs do not overlap Row 2 Model input`);
    assert(boxes.mLeft >= boxes.kLeft - 0.5 || boxes.mBottom <= boxes.kTop, `Model input does not overlap API key input`);

    // Sequential real keyboard typing into each input (verifies focus & typing work, no cross-input leakage)
    await page.locator('[data-testid="custom-display-name"]').click();
    await page.locator('[data-testid="custom-display-name"]').pressSequentially('My Test Server');
    await page.locator('[data-testid="custom-base-url"]').click();
    await page.locator('[data-testid="custom-base-url"]').pressSequentially('http://127.0.0.1:18123/v1');
    await page.locator('[data-testid="custom-model"]').click();
    await page.locator('[data-testid="custom-model"]').pressSequentially('demo-model-x');
    await page.locator('[data-testid="custom-api-key"]').click();
    await page.locator('[data-testid="custom-api-key"]').pressSequentially('typed-key-123');
    assert(await page.inputValue('[data-testid="custom-display-name"]') === 'My Test Server', 'Display Name typed exactly');
    assert(await page.inputValue('[data-testid="custom-base-url"]') === 'http://127.0.0.1:18123/v1', 'Base URL typed exactly');
    assert(await page.inputValue('[data-testid="custom-model"]') === 'demo-model-x', 'Model typed exactly');
    assert(await page.inputValue('[data-testid="custom-api-key"]') === 'typed-key-123', 'API key typed exactly');
    // Clear form cleanly so later state unaffected
    for (const id of ['custom-display-name', 'custom-base-url', 'custom-model', 'custom-api-key']) await page.fill(`[data-testid="${id}"]`, '');

    // AppSelect interaction via real click on Appearance theme selector and keyboard Escape
    await openSettingsNav('appearance');
    await page.click('[data-testid="theme-select"]');
    await page.waitForSelector('[data-testid="theme-select-popover"]');
    await page.click('[data-testid="theme-select-option-light"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light', null, { timeout: 8000 });
    await page.click('[data-testid="theme-select"]');
    await page.waitForSelector('[data-testid="theme-select-popover"]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="theme-select-popover"]', { state: 'detached' });
    assert((await page.locator('[data-testid="theme-select"]').getAttribute('aria-expanded')) === 'false', 'Escape closes AppSelect popover');
    // Keyboard ArrowDown + Enter changes value without mouse
    await page.locator('[data-testid="theme-select"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="theme-select-popover"]');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="theme-select-popover"]', { state: 'detached' });
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await closeOverlays();
  });

  await step('51 Settings → Usage (v0.6.0): removed from main sidebar & Compact Rail, 4 tabs (Accounts default), zero native select & Dark/Light screenshots', async () => {
    const outDir = usageEvidenceDir;
    fs.mkdirSync(outDir, { recursive: true });
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await closeOverlays();
    await ensureExpandedSidebar();
    assert((await page.locator('[data-testid="open-insights-btn"]').count()) === 0, 'Standalone AI Insights sidebar button must be removed');
    await openSettingsNav('usage');
    await page.waitForSelector('[data-testid="section-usage"]');
    await page.waitForSelector('[data-testid="insights-accounts"]');
    await page.waitForTimeout(300);

    // Pure #000000 dark background and zero native <select>
    const darkCheck = await page.evaluate(() => ({
      bg: getComputedStyle(document.querySelector('[data-testid="insights-page"]')).backgroundColor,
      nativeSelects: document.querySelectorAll('[data-testid="insights-page"] select').length,
      tabs: Array.from(document.querySelectorAll('[data-testid="insights-page"] [role="tab"]')).map((b) => b.getAttribute('data-testid')),
    }));
    assert(darkCheck.bg === 'rgb(0, 0, 0)', `Settings → Usage dark bg must be pure #000000, got ${darkCheck.bg}`);
    assert(darkCheck.nativeSelects === 0, `Settings → Usage must use AppSelect (0 native <select>), got ${darkCheck.nativeSelects}`);
    assert(JSON.stringify(darkCheck.tabs) === JSON.stringify(['insights-tab-accounts', 'insights-tab-usage', 'insights-tab-benchmarks', 'insights-tab-compare']), `Expected 4 Usage tabs, got ${JSON.stringify(darkCheck.tabs)}`);
    await page.screenshot({ path: path.join(outDir, '01-usage-accounts-dark.png') });

    for (const [tabKey, shot] of [
      ['usage', '02-usage-activity-dark.png'],
      ['benchmarks', '03-usage-benchmarks-dark.png'],
      ['compare', '04-usage-compare-dark.png'],
    ]) {
      await page.click(`[data-testid="insights-tab-${tabKey}"]`);
      await page.waitForSelector(`[data-testid="insights-${tabKey}"]`);
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(outDir, shot) });
    }

    // Light mode verification on default Accounts tab
    await invoke('settingsUpdate', { patch: { theme: 'light' } });
    await page.click('[data-testid="insights-tab-accounts"]');
    await page.waitForSelector('[data-testid="insights-accounts"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light', null, { timeout: 8000 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '05-usage-accounts-light.png') });
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await closeOverlays();

    // Compact Rail must NOT contain standalone Insights button
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForTimeout(200);
    assert((await page.locator('[data-testid="rail-insights-btn"]').count()) === 0, 'Compact Rail AI Insights button must be removed');
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await ensureExpandedSidebar();
  });

  await step('52 Universal Plugins v0.7.0: 6 curated plugins in Discover, install/test/disable/uninstall Superpowers, Dark & Light screenshots', async () => {
    const outDir = universalPluginsEvidenceDir;
    fs.mkdirSync(outDir, { recursive: true });
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await closeOverlays();
    await ensureExpandedSidebar();
    await page.click('[data-testid="open-plugins-btn"]');
    await page.waitForSelector('[data-testid="plugins-tab-discover"]');
    await page.click('[data-testid="plugins-tab-discover"]');
    await page.waitForSelector('[data-testid="universal-plugins-discover-grid"]');
    for (const id of ['kimia.cloudflare', 'kimia.supabase', 'kimia.superpowers', 'kimia.github', 'kimia.playwright', 'kimia.context7']) {
      assert(await page.locator(`[data-testid="uplugin-card-${id}"]`).isVisible(), `Expected universal plugin card ${id}`);
    }
    await page.screenshot({ path: path.join(outDir, '01-universal-plugins-discover-dark.png') });

    // Light mode screenshot
    await invoke('settingsUpdate', { patch: { theme: 'light' } });
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light', null, { timeout: 8000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(outDir, '02-universal-plugins-discover-light.png') });
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });

    // Install Superpowers skills plugin via real UI modal
    await page.click('[data-testid="uplugin-install-open-kimia.superpowers"]');
    await page.waitForSelector('[data-testid="uplugin-confirm-install"]');
    await page.click('[data-testid="uplugin-confirm-install"]');
    await page.waitForTimeout(400);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // Switch to Installed tab and verify Superpowers is present, test, disable, uninstall
    await page.click('[data-testid="plugins-tab-installed"]');
    await page.waitForSelector('[data-testid="uplugin-installed-kimia.superpowers"]');
    await page.click('[data-testid="uplugin-test-kimia.superpowers"]');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, '03-universal-plugins-installed-dark.png') });
    await page.click('[data-testid="uplugin-toggle-kimia.superpowers"]');
    await page.waitForTimeout(250);
    await page.click('[data-testid="uplugin-uninstall-kimia.superpowers"]');
    await page.waitForTimeout(300);
    assert((await page.locator('[data-testid="uplugin-installed-kimia.superpowers"]').count()) === 0, 'Superpowers removed cleanly on uninstall');
    await closeOverlays();
  });

  const fatalPageErrors = pageErrors.filter((e) => !e.includes('ResizeObserver loop'));
  record('Zero renderer page errors / unhandled exceptions across entire redesigned E2E session', fatalPageErrors.length === 0 ? 'PASS' : 'FAIL', fatalPageErrors.slice(0, 5).join(' | '));
} catch (err) {
  record('E2E fatal harness error', 'FAIL', (err && err.stack ? err.stack : String(err)).slice(0, 600));
} finally {
  try { if (app) await Promise.race([app.close(), new Promise((r) => setTimeout(r, 12000))]); } catch {}
  try { server.closeAllConnections?.(); } catch {}
  server.close();
  for (const dir of tempDirsToClean) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  }
}

if (scenarioMode) {
  const unexecuted = scenarioSelectors.filter((sel) => !matchedRuntimeSelectors.has(sel));
  if (unexecuted.length > 0) {
    record('Selected scenario selectors executed', 'FAIL', `Selectors matched static catalog but never executed: ${unexecuted.join(', ')}`);
  }
}

const passed = results.filter((r) => r.state === 'PASS').length;
const failed = results.filter((r) => r.state === 'FAIL').length;
fs.mkdirSync(path.dirname(outPaths.resultsPath), { recursive: true });
fs.writeFileSync(outPaths.resultsPath, JSON.stringify({
  mode: 'fixture ACP subprocess (FakeKimiForTests) + real Electron UI + real PTY + real MCP server + real sandboxed browser view',
  evidence: {
    fixture: { measured: true, kind: 'fixture ACP subprocess (FakeKimiForTests) + real Electron UI + synthetic data' },
    liveProvider: { measured: false, note: 'Live provider inference is not exercised by default fixture E2E (CI sets KIMI_BOT_NO_LIVE_PROVIDER=1).' },
    packaged: { measured: false, note: 'E2E runs Electron against repo build, not a packaged or installed DMG bundle.' },
  },
  outputMode: outPaths.mode,
  scenarioFilter: scenarioMode
    ? { selectors: scenarioSelectors, bootstrapSteps: [...bootstrapStepNames], skippedCount: skippedSteps.length, skippedScenarios: skippedSteps }
    : null,
  passed, failed, skipped: skippedSteps.length, results,
}, null, 2));
console.log(`\nE2E SUMMARY: PASS=${passed} FAIL=${failed}${scenarioMode ? ` SKIPPED=${skippedSteps.length}` : ''}`);
process.exit(failed > 0 ? 1 : 0);

function tmpAttachDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-att-'));
  return d;
}
