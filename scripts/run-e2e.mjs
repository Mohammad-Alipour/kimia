import { _electron as electron } from 'playwright-core';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const electronBin = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const fakeCli = path.join(root, 'test/helpers/fake-kimi-cli.mjs');
const mcpFixture = path.join(root, 'test/helpers/fixture-mcp-server.mjs');
const evidenceDir = path.join(root, 'docs/validation/evidence');
fs.mkdirSync(evidenceDir, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-data-'));
const fakePluginServer = path.join(root, 'test/helpers/fake-plugin-kimi-server.mjs');
const pluginFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-plg-'));
const pluginIconDir = path.join(pluginFixtureDir, 'existing-root');
fs.mkdirSync(pluginIconDir, { recursive: true });
fs.writeFileSync(path.join(pluginIconDir, 'icon.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const pluginStorePath = path.join(pluginFixtureDir, 'store.json');
fs.writeFileSync(pluginStorePath, JSON.stringify({
  market: [
    { id: 'alpha-connector', classification: 'official', tier: 'official', display_name: 'Alpha Connector', short_description: 'Connect Alpha workspaces', description: 'Connect and query Alpha workspaces safely.', long_description: 'Full Alpha connector description with scoped MCP tools.', keywords: ['alpha', 'workspace'], version: '2.0.0', icon_url: null, sha256sum: 'a'.repeat(64), distribution: { category: 'official' }, billing: 'free', details: { skills: [{ name: 'alpha-query', display_name: 'Alpha Query', description: 'Query Alpha records' }], mcp_servers: [{ name: 'alpha-mcp', display_name: 'Alpha MCP', description: 'Alpha tools', enabled: true, transport: 'stdio', command: 'node', args: ['srv.js'], env_keys: ['ALPHA_TOKEN'] }] } },
    { id: 'beta-workflow', classification: 'third_party', tier: 'curated', display_name: 'Beta Workflow', short_description: 'توضیح فارسی پلاگین برای آزمون راست‌چینی متن', description: 'Curated beta workflow pack', long_description: 'Curated beta workflow pack details.', keywords: ['beta'], version: '1.3.0', icon_url: null, sha256sum: 'b'.repeat(64), distribution: { category: 'third_party' }, billing: 'free', details: { skills: [{ name: 'beta-plan', description: 'Plan beta' }], mcp_servers: [] } },
    { id: 'gamma-cli', classification: 'official', tier: 'official', display_name: 'Gamma CLI', short_description: 'Gamma command tools', description: 'Gamma tools description', long_description: 'Gamma CLI long description', keywords: ['gamma', 'cli'], version: '0.9.0', icon_url: null, sha256sum: 'c'.repeat(64), distribution: { category: 'official' }, billing: 'free', details: { skills: [], mcp_servers: [] } },
  ],
  installed: [
    { id: 'existing-plugin', display_name: 'Existing Plugin', short_description: 'Already installed fixture', description: 'Existing plugin description', long_description: 'Existing plugin full description', version: '1.0.0', enabled: true, state: 'ok', skill_count: 1, mcp_server_count: 1, enabled_mcp_server_count: 1, hook_count: 2, command_count: 0, has_errors: false, source: 'zip-url', origin: 'marketplace', catalog_id: 'existing-plugin', installed_at: new Date().toISOString(), original_source: 'https://example.invalid/existing.zip', root: pluginIconDir, skills: [{ name: 'existing-skill', description: 'Existing skill description' }], mcp_servers: [{ name: 'existing-mcp', enabled: true, transport: 'http', url: 'https://mcp.existing.example/mcp', args: [], env_keys: [] }], diagnostics: [] },
  ],
}, null, 2));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-ws-'));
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
let currentManifestBytes = Buffer.alloc(0);
let currentSig = '';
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
    currentManifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    currentSig = feedScenario === 'unsigned'
      ? 'invalid-signature'
      : crypto.sign(null, currentManifestBytes, e2eUntrustedKeys.privateKey).toString('base64');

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
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });
}

async function invoke(method, payload = {}) {
  return page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);
}

async function closeOverlays() {
  await page.keyboard.press('Escape').catch(() => undefined);
  const closeOverlay = page.locator('[data-testid="close-workspace-overlay-btn"]');
  if (await closeOverlay.count()) await closeOverlay.first().click({ timeout: 2000 }).catch(() => undefined);
  const closeModal = page.locator('.modal-panel .modal-header .icon-btn').first();
  if (await closeModal.count()) await closeModal.click({ timeout: 1500 }).catch(() => undefined);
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
    await closeOverlays();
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

async function ensureExpandedSidebar() {
  const cls = (await page.locator('.kb-app').getAttribute('class').catch(() => '')) || '';
  if (cls.includes('sidebar-collapsed')) {
    await page.click('[data-testid="rail-expand-btn"]').catch(() => undefined);
    await page.waitForTimeout(250);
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
    await page.locator('.modal-panel select.select').nth(0).selectOption('tech-lead');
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

    await page.fill('[data-testid="sidebar-search"]', 'QC Bot');
    assert((await page.locator('[data-testid="roster-entry"]').count()) === 1, 'search filters roster to 1 entry');
    await page.fill('[data-testid="sidebar-search"]', '');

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
    await page.click('[data-testid="resume-stop-btn"]');
    await page.waitForSelector('[data-testid="emergency-banner"]', { state: 'detached', timeout: 8000 });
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
    await page.locator('.git-worktree-panel select').nth(1).selectOption({ label: 'kb/e2e-wt' });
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
    const attachPath = path.join(tmpAttachDir(), 'attachment-notes.txt');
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
      return t.includes('Turn failed: ACP connection closed') || t.includes('process exited') || t.includes('stopReason') || t.includes('interrupted');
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
    assert(lightBg === 'rgb(252, 252, 252)', `light main bg matches Grok #fcfcfc chrome, got ${lightBg}`);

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
    assert(layout.mainBg === 'rgb(18, 18, 18)', `dark main bg matches Grok #121212 chrome, got ${layout.mainBg}`);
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
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${leadId}"]`).first().click();
    await page.waitForTimeout(800);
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
    assert((await page.locator('[data-testid="theme-select"]').inputValue()) === 'dark', 'UI theme starts dark');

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

  await step('30 English-only UI enforced (even when legacy fa requested), sidebar LTR on left in Dark and Light, no language selector', async () => {
    await closeOverlays();
    await openSettingsNav('general');
    await invoke('settingsUpdate', { patch: { language: 'fa', theme: 'dark' } });
    await page.waitForTimeout(450);
    const enState = await page.evaluate(() => ({
      htmlLang: document.documentElement.getAttribute('lang'),
      dir: document.documentElement.getAttribute('dir'),
      theme: document.documentElement.getAttribute('data-theme'),
      langSelectCount: document.querySelectorAll('[data-testid="language-select"]').length,
      langNavCount: document.querySelectorAll('[data-testid="settings-nav-language"]').length,
      settingsNavSections: document.querySelectorAll('[data-testid="settings-sidebar-nav"] .kb-settings-nav-item').length,
    }));
    const persistedSettings = await invoke('settingsGet');
    assert(enState.htmlLang === 'en' && enState.dir === 'ltr' && persistedSettings.language === 'en', `language stays English even after fa request: ${JSON.stringify(enState)}`);
    assert(enState.langSelectCount === 0 && enState.langNavCount === 0 && enState.settingsNavSections === 9, `no Persian UI language option anywhere: ${JSON.stringify(enState)}`);
    const menuLabels = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label));
    assert(menuLabels.includes('View') && !menuLabels.includes('نما'), `native menus stay English: ${JSON.stringify(menuLabels)}`);
    await page.click('[data-testid="settings-nav-appearance"]');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(evidenceDir, 'ui-14-en-ui-settings-dark.png') });

    await invoke('settingsUpdate', { patch: { theme: 'light' } });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 720));
    await page.waitForTimeout(400);
    const layout = await page.evaluate(() => ({ dir: document.documentElement.getAttribute('dir'), lang: document.documentElement.getAttribute('lang'), theme: document.documentElement.getAttribute('data-theme'), scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, side: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().left ?? -1 }));
    assert(layout.lang === 'en' && layout.theme === 'light' && layout.side === 0 && layout.scrollW <= layout.innerW + 2, `English light 1024 layout clean: ${JSON.stringify(layout)}`);
    await page.screenshot({ path: path.join(evidenceDir, 'ui-15-en-ui-settings-light-1024.png') });
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await closeOverlays();
  });

  await step('31 Sidebar collapse shows Grok-style icon/avatar rail (not full hide), rail expand/search/plugins work and persists', async () => {
    await closeOverlays();
    await page.waitForSelector('[data-testid="sidebar-toggle-btn"]');
    if ((await page.locator('.kb-app').getAttribute('class')).includes('sidebar-collapsed')) {
      await page.click('[data-testid="sidebar-toggle-btn"]');
      await page.waitForTimeout(200);
    }
    // Ensure sidebar starts expanded
    if (!(await page.locator('[data-testid="bot-roster"]').count())) {
      await page.click('[data-testid="sidebar-toggle-btn"]');
      await page.waitForTimeout(200);
    }

    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForTimeout(200);
    assert((await page.locator('.kb-app').getAttribute('class')).includes('sidebar-collapsed'), 'app has sidebar-collapsed class after toggle');
    assert(await page.locator('[data-testid="sidebar-rail"]').isVisible(), 'Grok-style rail visible when sidebar collapsed');
    assert((await page.locator('[data-testid="bot-roster"]').count()) === 0, 'full roster hidden in rail mode');
    assert((await page.locator('[data-testid="sidebar-rail-avatar"]').count()) >= 1, 'rail shows agent avatars');
    const railBox = await page.locator('[data-testid="sidebar"]').boundingBox();
    assert(railBox && Math.abs(railBox.width - 88) <= 1.5 && railBox.x === 0, `rail stays 88px wide on left like Grok: ${JSON.stringify(railBox)}`);

    // Rail New Agent + opens real New Agent menu
    await page.click('[data-testid="new-agent-btn"]');
    await page.waitForSelector('[data-testid="create-bot-menu-btn"]');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // Rail expand button via native menu Toggle Sidebar expands full sidebar
    await app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu();
      for (const top of menu.items) {
        if (top.label === 'View' && top.submenu) {
          const item = top.submenu.items.find((i) => i.label === 'Toggle Sidebar');
          if (item) item.click();
        }
      }
    });
    await page.waitForTimeout(300);
    assert(!(await page.locator('.kb-app').getAttribute('class')).includes('sidebar-collapsed') && (await page.locator('[data-testid="bot-roster"]').isVisible()), 'native Toggle Sidebar expands full sidebar from rail');

    // Collapse again and test rail search expands + focuses search input, then persistence of rail across reload
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForTimeout(200);
    await page.click('[data-testid="rail-search-btn"]');
    await page.waitForTimeout(300);
    assert(!(await page.locator('.kb-app').getAttribute('class')).includes('sidebar-collapsed'), 'rail search expands sidebar');
    const searchFocused = await page.evaluate(() => document.activeElement === document.querySelector('[data-testid="sidebar-search"]'));
    assert(searchFocused, 'rail search focuses sidebar search input');

    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.reload();
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.waitForTimeout(700);
    assert((await page.locator('.kb-app').getAttribute('class')).includes('sidebar-collapsed') && (await page.locator('[data-testid="sidebar-rail"]').isVisible()), 'collapsed rail persists across reload');
    await page.click('[data-testid="rail-expand-btn"]');
    await page.waitForTimeout(250);
    assert(!(await page.locator('.kb-app').getAttribute('class')).includes('sidebar-collapsed') && (await page.locator('[data-testid="bot-roster"]').isVisible()), 'rail expand button restores full sidebar');
  });

  await step('32 Persian content stays RTL right-aligned in English UI (chat bubbles, composer input, code LTR non-overlapping, Vazirmatn font)', async () => {
    await closeOverlays();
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
      const searchPh = document.querySelector('[data-testid="sidebar-search"]')?.getAttribute('placeholder');
      const faParagraphs = Array.from(document.querySelectorAll('.md p[dir="auto"]')).filter((el) => /[؀-ۿ]/.test(el.textContent || ''));
      const pStyles = faParagraphs.slice(-2).map((el) => ({ direction: getComputedStyle(el).direction, textAlign: getComputedStyle(el).textAlign }));
      const userBubbles = Array.from(document.querySelectorAll('.kb-bubble.user[dir="auto"]')).filter((el) => /[؀-ۿ]/.test(el.textContent || ''));
      const uStyles = userBubbles.slice(-1).map((el) => ({ direction: getComputedStyle(el).direction, textAlign: getComputedStyle(el).textAlign }));
      const preStyles = Array.from(document.querySelectorAll('.code-wrap pre')).slice(-2).map((el) => ({ direction: getComputedStyle(el).direction, textAlign: getComputedStyle(el).textAlign }));
      return { rootHtml, searchPh, pCount: faParagraphs.length, pStyles, uCount: userBubbles.length, uStyles, preStyles, vazirmatnLoaded: document.fonts.check('13px Vazirmatn'), bodyTextSample: document.querySelector('[data-testid="sidebar"]')?.innerText?.slice(0, 120) };
    });
    assert(faContentCheck.rootHtml.lang === 'en' && faContentCheck.rootHtml.dir === 'ltr' && faContentCheck.searchPh === 'Search', `UI chrome stays English while content RTL: ${JSON.stringify(faContentCheck.rootHtml)}`);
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
      await rmSelect.selectOption('yes');
      await page.waitForTimeout(200);
      assert(await page.evaluate(() => document.documentElement.classList.contains('reduced-motion')), 'reduced-motion class applied on root');
      await rmSelect.selectOption('no');
      await page.waitForTimeout(150);
    }
    await closeOverlays();
  });

  await step('34 Settings live inside the main left sidebar (9 real English sections, search filter, no inner tabs, New Agent design preserved)', async () => {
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
    assert(geo.rosterInSettings === 0 && geo.navCount === 9, `sidebar switches to 9 English settings sections without extra sidebar: ${JSON.stringify(geo)}`);

    for (const sec of ['general', 'appearance', 'providers', 'agents', 'permissions', 'memory', 'plugins', 'updates', 'about']) {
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
    // Quick pin button pins a specific unpinned agent into Pinned section, persists after reload, then unpin restores
    await closeOverlays();
    await ensureExpandedSidebar();
    const targetAgent = (await invoke('agentsList', { projectId })).find((a) => !a.archivedAt && !a.pinned)
      || (await invoke('agentsList', { projectId })).find((a) => !a.archivedAt);
    assert(Boolean(targetAgent), 'found an agent to test quick pin');
    const aid = targetAgent.id;
    const wrapFor = () => page.locator(`.kb-entry-wrap:has(.kb-chat-entry[data-agent-id="${aid}"])`).first();
    if (targetAgent.pinned) {
      await wrapFor().hover();
      await wrapFor().locator('[data-testid="quick-pin-btn"]').click({ force: true });
      await page.waitForTimeout(350);
    }
    await wrapFor().hover();
    await wrapFor().locator('[data-testid="quick-pin-btn"]').click({ force: true });
    await page.waitForFunction((id) => {
      const sec = document.querySelector('[data-testid="pinned-section"]');
      return Boolean(sec && sec.querySelector(`.kb-chat-entry[data-agent-id="${id}"]`));
    }, aid, { timeout: 5000 });
    assert((await invoke('agentsList', { projectId })).find((a) => a.id === aid)?.pinned === true, 'quick pin persisted agent.pinned=true in DB');

    await page.reload();
    await page.waitForSelector('[data-testid="pinned-section"]');
    await page.waitForSelector(`.kb-chat-entry[data-agent-id="${aid}"]`);
    await wrapFor().hover();
    await wrapFor().locator('[data-testid="quick-pin-btn"]').click({ force: true });
    await page.waitForFunction((id) => {
      const sec = document.querySelector('[data-testid="pinned-section"]');
      return !sec || !sec.querySelector(`.kb-chat-entry[data-agent-id="${id}"]`);
    }, aid, { timeout: 5000 });
    assert((await invoke('agentsList', { projectId })).find((a) => a.id === aid)?.pinned === false, 'quick unpin after reload persisted pinned=false in DB');

    await closeOverlays();
  });

  await step('35 Standalone Plugins page: official-server-backed Discover, filters, pinned install, toggle, details, error & remove, Skills/MCP tabs', async () => {
    await openPluginsTab('plugins-tab-discover');
    await page.waitForSelector('[data-testid="plugin-card-alpha-connector"]', { timeout: 20000 });
    assert((await page.locator('[data-testid="plugins-tab-discover"]').getAttribute('aria-selected')) === 'true', 'Discover tab default active');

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

  await step('36 Plugins page stays English UI with Persian plugin descriptions rendered RTL and zero overflow', async () => {
    await ensureExpandedSidebar();
    await page.evaluate(() => { window.scrollTo(0, 0); });
    await page.click('[data-testid="open-plugins-btn"]');
    await page.waitForSelector('[data-testid="plugins-discover-grid"]', { timeout: 15000 });
    await page.waitForTimeout(350);
    const plgState = await page.evaluate(() => {
      const desc = Array.from(document.querySelectorAll('.kb-plugin-desc[dir="auto"]')).find((el) => /[؀-ۿ]/.test(el.textContent || ''));
      const dcs = desc ? getComputedStyle(desc) : null;
      return {
        htmlLang: document.documentElement.getAttribute('lang'),
        dir: document.documentElement.getAttribute('dir'),
        sideLeft: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().left,
        discoverLabel: document.querySelector('[data-testid="plugins-tab-discover"]')?.textContent,
        mcpLabel: document.querySelector('[data-testid="plugins-tab-mcp"]')?.textContent,
        faDescFound: Boolean(desc),
        faDescDir: dcs?.direction,
        faDescAlign: dcs?.textAlign,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
      };
    });
    assert(plgState.htmlLang === 'en' && plgState.dir === 'ltr' && plgState.sideLeft === 0, `Plugins UI English with LTR left sidebar: ${JSON.stringify(plgState)}`);
    assert(plgState.discoverLabel === 'Discover' && plgState.mcpLabel === 'MCP Servers' && !plgState.overflow, `Plugins tabs English and no overflow: ${JSON.stringify(plgState)}`);
    assert(plgState.faDescFound && plgState.faDescDir === 'rtl' && plgState.faDescAlign !== 'left', `Persian plugin description text RTL right-aligned: ${JSON.stringify(plgState)}`);
    await closeOverlays();
  });

  await step('37 Grok 1.16 design tokens/geometry, agent-colored user bubbles & clean sidebar header layout', async () => {
    await closeOverlays();
    await ensureExpandedSidebar();
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await page.waitForTimeout(350);
    await page.locator('[data-testid="roster-entry"][data-entry-kind="bot"]').first().click();
    await page.waitForSelector('.kb-bubble', { timeout: 8000 });

    const darkTokens = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const botBubble = document.querySelector('.kb-bubble:not(.user)');
      const bcs = botBubble ? getComputedStyle(botBubble) : null;
      const comp = getComputedStyle(document.querySelector('.kb-composer'));
      const plus = document.querySelector('.kb-plus-circle')?.getBoundingClientRect();
      return {
        mainBg: getComputedStyle(document.querySelector('.kb-main')).backgroundColor,
        sideBg: getComputedStyle(document.querySelector('[data-testid="sidebar"]')).backgroundColor,
        baseToken: cs.getPropertyValue('--base').trim(),
        accentToken: cs.getPropertyValue('--accent').trim(),
        textColor: getComputedStyle(document.body).color,
        bubbleRadius: bcs?.borderRadius, bubbleFs: bcs?.fontSize,
        compBg: comp.backgroundColor, compRadius: comp.borderRadius, plusW: plus?.width, plusH: plus?.height,
      };
    });
    assert(darkTokens.mainBg === 'rgb(18, 18, 18)' && darkTokens.sideBg === 'rgb(14, 14, 14)', `dark chrome/sidebar match #121212/#0e0e0e: ${JSON.stringify(darkTokens)}`);
    assert(darkTokens.baseToken === '#121212' && darkTokens.accentToken === '#f5f5f5' && darkTokens.textColor === 'rgb(245, 245, 245)', 'sand dark text/accent tokens applied');
    assert(darkTokens.bubbleRadius === '19px' && darkTokens.bubbleFs === '15px', `bubble geometry: ${JSON.stringify(darkTokens)}`);
    assert(darkTokens.compRadius === '24px' && darkTokens.compBg === 'rgb(31, 31, 31)' && darkTokens.plusW === 28 && darkTokens.plusH === 28, `composer surface & 28px plus button: ${JSON.stringify(darkTokens)}`);

    // Sidebar window header geometry: Kimia label left of +, + circle on right side of sidebar clear of traffic lights
    const headGeo = await page.evaluate(() => {
      const head = document.querySelector('.kb-window-head').getBoundingClientRect();
      const sc = document.querySelector('[data-testid="sidebar-search-toggle-btn"]');
      const scR = sc.getBoundingClientRect();
      const plus = document.querySelector('.kb-window-head [data-testid="new-agent-btn"]').getBoundingClientRect();
      return { headW: head.width, searchLeft: scR.left, searchRight: scR.right, searchW: scR.width, searchRadius: getComputedStyle(sc).borderRadius, plusLeft: plus.left, plusRight: plus.right, plusW: plus.width };
    });
    assert(headGeo.searchW === 36 && headGeo.plusW === 36 && headGeo.searchRadius === '9999px' && headGeo.searchRight <= headGeo.plusLeft && headGeo.plusRight <= headGeo.headW - 10 && headGeo.searchLeft > 150, `Grok sidebar header: two 36px circles at right clear of traffic lights: ${JSON.stringify(headGeo)}`);
    // Search circle toggles the search row open/closed and focuses input on open
    await page.click('[data-testid="sidebar-search-toggle-btn"]');
    await page.waitForTimeout(120);
    assert(!(await page.locator('.kb-sidebar-top').isVisible()), 'search circle toggles search box closed');
    await page.click('[data-testid="sidebar-search-toggle-btn"]');
    await page.waitForTimeout(120);
    assert(await page.locator('.kb-sidebar-top').isVisible(), 'search circle re-opens search box');

    // Owner rule: user bubble color equals the selected bot's chosen avatar color (and updates when bot color changes)
    const botId = await page.locator(`[data-testid="roster-entry"][data-entry-kind="bot"][data-agent-id]`).first().getAttribute('data-agent-id');
    const activeBotId = (await page.locator('.kb-chat-entry.active').first().getAttribute('data-agent-id')) || botId;
    const botBefore = (await invoke('agentsList', { projectId })).find((a) => a.id === activeBotId);
    const originalSeed = botBefore?.avatarSeed;
    const toRgb = (hex) => page.evaluate((h) => { const d = document.createElement('div'); d.style.backgroundColor = h; document.body.appendChild(d); const c = getComputedStyle(d).backgroundColor; d.remove(); return c; }, hex);
    for (const testHex of ['#1372da', '#77b9b1']) {
      await invoke('agentUpdate', { agentId: activeBotId, patch: { avatarSeed: `kbav1:lead:${testHex}` } });
      await page.reload();
      await page.waitForSelector(`[data-testid="roster-entry"][data-agent-id="${activeBotId}"]`);
      await page.locator(`[data-testid="roster-entry"][data-agent-id="${activeBotId}"]`).first().click();
      await page.waitForSelector('.kb-bubble.user');
      await page.waitForTimeout(250);
      const ub = await page.evaluate(() => { const b = document.querySelector('.kb-bubble.user'); const cs = b ? getComputedStyle(b) : null; return { bg: cs?.backgroundColor, fg: cs?.color }; });
      const expectedBg = await toRgb(testHex);
      assert(ub.bg === expectedBg, `user bubble matches picked bot color ${testHex}: got ${ub.bg} expected ${expectedBg}`);
      assert(ub.fg === 'rgb(255, 255, 255)' || ub.fg === 'rgb(22, 22, 22)', `user bubble text uses high-contrast fg: ${ub.fg}`);
    }
    if (originalSeed) await invoke('agentUpdate', { agentId: activeBotId, patch: { avatarSeed: originalSeed } });
    await page.reload();
    await page.waitForSelector('[data-testid="roster-entry"]');
    await ensureExpandedSidebar();
    await page.waitForTimeout(300);

    // Rail geometry 88px / 54px tiles
    await page.click('[data-testid="sidebar-toggle-btn"]');
    await page.waitForTimeout(250);
    const railGeo = await page.evaluate(() => {
      const tile = document.querySelector('.kb-rail-avatar-btn')?.getBoundingClientRect();
      return { railW: document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect().width, tileW: tile?.width, tileH: tile?.height };
    });
    assert(Math.abs(railGeo.railW - 88) <= 1.5 && railGeo.tileW === 54 && railGeo.tileH === 54, `rail 88px & 54px avatar tiles: ${JSON.stringify(railGeo)}`);
    await page.click('[data-testid="rail-expand-btn"]');
    await page.waitForTimeout(250);

    await openSettingsNav('general');
    const setGeo = await page.evaluate(() => {
      const card = document.querySelector('.kb-set-card');
      const sw = document.querySelector('input.kb-switch-input');
      const navActive = document.querySelector('.kb-settings-nav-item.active');
      return {
        cardBg: card ? getComputedStyle(card).backgroundColor : null,
        cardRadius: card ? getComputedStyle(card).borderRadius : null,
        swW: sw?.getBoundingClientRect().width, swH: sw?.getBoundingClientRect().height,
        navRadius: navActive ? getComputedStyle(navActive).borderRadius : null,
      };
    });
    assert(setGeo.cardBg === 'rgb(31, 31, 31)' && setGeo.cardRadius === '16px' && setGeo.swW === 40 && setGeo.swH === 24 && setGeo.navRadius === '8px', `settings card, switch & nav geometry: ${JSON.stringify(setGeo)}`);

    await invoke('settingsUpdate', { patch: { theme: 'light' } });
    await page.waitForTimeout(350);
    const lightTokens = await page.evaluate(() => ({
      base: getComputedStyle(document.querySelector('.kb-main')).backgroundColor,
      side: getComputedStyle(document.querySelector('[data-testid="sidebar"]')).backgroundColor,
      text: getComputedStyle(document.body).color,
    }));
    assert(lightTokens.base === 'rgb(252, 252, 252)' && lightTokens.side === 'rgb(245, 245, 245)' && lightTokens.text === 'rgb(28, 28, 28)', `light tokens #fcfcfc/#f5f5f5/#1c1c1c: ${JSON.stringify(lightTokens)}`);
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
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
    assert(idleGeo.radius === '24px' && idleGeo.bg === 'rgb(31, 31, 31)', `Grok capsule radius & surface: ${JSON.stringify(idleGeo)}`);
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

  const fatalPageErrors = pageErrors.filter((e) => !e.includes('ResizeObserver loop'));
  record('Zero renderer page errors / unhandled exceptions across entire redesigned E2E session', fatalPageErrors.length === 0 ? 'PASS' : 'FAIL', fatalPageErrors.slice(0, 5).join(' | '));
} catch (err) {
  record('E2E fatal harness error', 'FAIL', (err && err.stack ? err.stack : String(err)).slice(0, 600));
} finally {
  try { if (app) await app.close(); } catch {}
  try { fs.rmSync(pluginFixtureDir, { recursive: true, force: true }); } catch {}
  server.close();
}

const passed = results.filter((r) => r.state === 'PASS').length;
const failed = results.filter((r) => r.state === 'FAIL').length;
fs.writeFileSync(path.join(root, 'docs/validation/e2e-fixture-results.json'), JSON.stringify({
  mode: 'fixture ACP subprocess (FakeKimiForTests) + real Electron UI + real PTY + real MCP server + real sandboxed browser view',
  passed, failed, results,
}, null, 2));
console.log(`\nE2E SUMMARY: PASS=${passed} FAIL=${failed}`);
process.exit(failed > 0 ? 1 : 0);

function tmpAttachDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-att-'));
  return d;
}
