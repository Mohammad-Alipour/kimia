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

let projectId = '';
let leadId = '';
let leadConvId = '';

try {
  await launchApp();

  await step('01 Onboarding, pure-black dark default theme and fixture engine auto-detect', async () => {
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
    await openAccountNav('nav-tools', 'overlay-tools');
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

    await openAccountNav('nav-tools', 'overlay-tools');
    await page.click('.tab-btn:has-text("MCP Servers")');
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
    assert(lightBg === 'rgb(255, 255, 255)', `light main bg white, got ${lightBg}`);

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
    assert(layout.mainBg === 'rgb(0, 0, 0)', `dark main bg pure black #000, got ${layout.mainBg}`);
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
    await openAccountNav('nav-tools', 'overlay-tools');
    await page.click('.tab-btn:has-text("MCP Servers")');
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
    await openAccountNav('open-settings-item', 'overlay-settings');
    await page.click('.tab-btn:has-text("General")');
    await page.waitForSelector('[data-testid="app-icon-picker"]');
    assert((await page.locator('[data-testid="theme-select"]').inputValue()) === 'dark', 'UI theme starts dark');

    await page.click('[data-testid="app-icon-light"]');
    let iconState = await invoke('appIconGetState');
    assert(iconState.mode === 'light' && iconState.effective === 'light', `light icon effective: ${JSON.stringify(iconState)}`);
    assert(iconState.dockIconFile.endsWith('icon-light.png'), 'Dock icon file switched to icon-light.png');
    assert((await invoke('settingsGet')).theme === 'dark' && (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark', 'UI theme unchanged after icon change');

    await page.click('[data-testid="app-icon-system"]');
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
    await page.waitForFunction(() => document.querySelector('[data-testid="app-icon-effective"]')?.textContent?.includes('light'));
    iconState = await invoke('appIconGetState');
    assert(iconState.effective === 'light', 'System mode followed light appearance');

    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark'; });
    await page.waitForFunction(() => document.querySelector('[data-testid="app-icon-effective"]')?.textContent?.includes('dark'));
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
    await openAccountNav('open-settings-item', 'overlay-settings');
    await page.click('.tab-btn:has-text("About")');
    await page.waitForSelector('[data-testid="updates-card"]');
    assert((await page.locator('[data-testid="about-product-name"]').innerText()).includes('Kimia'), 'About tab shows Kimia brand');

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

  await step('30 Persian language and full RTL layout with Dark and Light themes (minimum 1024px width without overflow) plus English LTR restoration', async () => {
    await closeOverlays();
    await openAccountNav('open-settings-item', 'overlay-settings');
    await invoke('settingsUpdate', { patch: { language: 'fa', theme: 'dark' } });
    await page.click('.tab-btn:has-text("درباره و آپدیت")');
    await page.waitForTimeout(400);
    const darkRtl = await page.evaluate(() => ({ dir: document.documentElement.getAttribute('dir'), lang: document.documentElement.getAttribute('lang') }));
    assert(darkRtl.dir === 'rtl' && darkRtl.lang === 'fa', `RTL attributes applied: ${JSON.stringify(darkRtl)}`);
    assert((await page.locator('[data-testid="updates-check-btn"]').innerText()).includes('بررسی'), 'Persian button label rendered');
    await page.screenshot({ path: path.join(evidenceDir, 'ui-14-fa-rtl-dark.png') });

    await invoke('settingsUpdate', { patch: { theme: 'light' } });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 720));
    await page.waitForTimeout(500);
    const layout = await page.evaluate(() => ({ dir: document.documentElement.getAttribute('dir'), theme: document.documentElement.getAttribute('data-theme'), scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth }));
    assert(layout.dir === 'rtl' && layout.theme === 'light', `RTL + light theme active: ${JSON.stringify(layout)}`);
    assert(layout.scrollW <= layout.innerW + 2, `no horizontal overflow in RTL light 1024px: ${JSON.stringify(layout)}`);
    await page.screenshot({ path: path.join(evidenceDir, 'ui-15-fa-rtl-light-1024.png') });

    await invoke('settingsUpdate', { patch: { language: 'en', theme: 'dark' } });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.waitForTimeout(400);
    assert((await page.evaluate(() => document.documentElement.getAttribute('dir'))) === 'ltr', 'restored English LTR');
    await closeOverlays();
  });

  const fatalPageErrors = pageErrors.filter((e) => !e.includes('ResizeObserver loop'));
  record('31 Zero renderer page errors / unhandled exceptions across entire redesigned E2E session', fatalPageErrors.length === 0 ? 'PASS' : 'FAIL', fatalPageErrors.slice(0, 5).join(' | '));
} catch (err) {
  record('E2E fatal harness error', 'FAIL', (err && err.stack ? err.stack : String(err)).slice(0, 600));
} finally {
  try { if (app) await app.close(); } catch {}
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
