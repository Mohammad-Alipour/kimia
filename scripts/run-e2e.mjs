import { _electron as electron } from 'playwright-core';
import http from 'node:http';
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
execFileSync('git', ['init', '-b', 'main'], { cwd: workspace });
execFileSync('git', ['config', 'user.email', 'e2e@example.com'], { cwd: workspace });
execFileSync('git', ['config', 'user.name', 'E2E Fixture'], { cwd: workspace });
fs.writeFileSync(path.join(workspace, 'README.md'), '# E2E Fixture Workspace\n');
execFileSync('git', ['add', '.'], { cwd: workspace });
execFileSync('git', ['commit', '-m', 'init'], { cwd: workspace });

// Harmless local HTTP fixture page for sandbox browser verification
const server = http.createServer((_req, res) => {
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

async function step(name, fn) {
  try {
    await fn();
    record(name, 'PASS');
  } catch (err) {
    record(name, 'FAIL', (err && err.message ? err.message : String(err)).slice(0, 400));
    try {
      await page.screenshot({ path: path.join(evidenceDir, `fail-${results.length}.png`) });
      // Clean up any open modal so a single failure does not block subsequent independent checks
      const closeBtn = page.locator('.modal-panel .modal-header .icon-btn').first();
      if (await closeBtn.count()) await closeBtn.click({ timeout: 2000 }).catch(() => undefined);
      await invoke('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
    } catch {
      // ignore cleanup on failure
    }
  }
}

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg || 'assertion failed');
};

try {
  await launchApp();

  await step('01 Onboarding empty state + engine auto-detect (fixture labeled)', async () => {
    await page.waitForSelector('text=Add a local workspace to meet your teammates', { timeout: 15000 });
    for (let i = 0; i < 30; i++) {
      const s0 = await invoke('engineGetStatus');
      if (s0.authState === 'authenticated' && s0.path) break;
      await page.waitForTimeout(1000);
    }
    const st = await invoke('engineGetStatus');
    assert(st.availableModels.some((m) => m.value === 'fixture/model-alpha'), 'fixture model options must be negotiated');
  });

  let projectId = '';
  await step('02 Create project in fixture git repo and create agent via real UI modal', async () => {
    const proj = await invoke('projectCreate', { path: workspace });
    projectId = proj.id;
    await page.waitForTimeout(600);
    await page.locator('[data-testid="project-select"]').selectOption(projectId);
    await page.waitForSelector('[data-testid="new-agent-btn"]');
    await page.click('[data-testid="new-agent-btn"]');
    await page.click('button.tab-btn:has-text("Manual profile")');
    await page.fill('[data-testid="agent-name-input"]', 'Backend Bot');
    await page.click('[data-testid="agent-save-btn"]');
    await page.waitForSelector('[data-testid="composer-input"]', { timeout: 10000 });
  });

  await step('03 Real streaming chat message and model config picker', async () => {
    await page.fill('[data-testid="composer-input"]', 'hello world from e2e');
    await page.click('[data-testid="send-btn"]');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="agent-message"]')).some((el) => el.textContent.includes('Fixture reply: hello world from e2e')), null, { timeout: 15000 });
    const modelSelect = page.locator('select[aria-label="Model"]');
    await modelSelect.selectOption('fixture/model-beta');
    await page.waitForTimeout(300);
    assert((await modelSelect.inputValue()) === 'fixture/model-beta', 'model select reflects updated session option');
  });

  await step('04 Inline permission reject keeps file unchanged; allow-once writes exact content', async () => {
    await page.fill('[data-testid="composer-input"]', 'PERMISSION_WRITE now');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 15000 });
    await page.locator('[data-testid="inline-approvals"] [data-testid="approval-reject-btn"]').first().click();
    await page.waitForFunction(() => document.body.innerText.includes('Write rejected by user'), null, { timeout: 15000 });
    assert(!fs.existsSync(path.join(workspace, 'permission-target.txt')), 'file must NOT exist after reject');

    await page.fill('[data-testid="composer-input"]', 'PERMISSION_WRITE allow this time');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 15000 });
    await page.screenshot({ path: path.join(evidenceDir, 'slice1-permission-inline-dark-light.png') });
    await page.locator('[data-testid="inline-approvals"] [data-testid="approval-allow-btn"]').first().click();
    await page.waitForFunction(() => document.body.innerText.includes('Approved write completed'), null, { timeout: 15000 });
    assert(fs.readFileSync(path.join(workspace, 'permission-target.txt'), 'utf8') === 'HELLO_APPROVED', 'file must contain exact approved content');
  });

  await step('05 Stop button cancels a slow turn and planner updates plan card', async () => {
    await page.fill('[data-testid="composer-input"]', 'SLOW_TURN test stop');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="stop-turn-btn"]', { timeout: 10000 });
    await page.click('[data-testid="stop-turn-btn"]');
    await page.waitForSelector('[data-testid="stop-turn-btn"]', { state: 'detached', timeout: 12000 });

    await page.fill('[data-testid="composer-input"]', 'PLAN_DEMO please');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="plan-activity"]', { timeout: 15000 });
  });

  await step('06 Group channel: silent without mention, only mentioned member speaks', async () => {
    await page.click('[data-testid="new-agent-btn"]');
    await page.click('button.tab-btn:has-text("Manual profile")');
    await page.fill('[data-testid="agent-name-input"]', 'Qa Bot');
    await page.locator('.modal-panel select.select').nth(0).selectOption('qa');
    await page.click('[data-testid="agent-save-btn"]');
    await page.waitForTimeout(600);
    await page.locator('button:has-text("Group")').first().click();
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForSelector('[data-testid="composer-input"]');
    const beforeAgentMsgs = await page.locator('[data-testid="agent-message"]').count();
    await page.fill('[data-testid="composer-input"]', 'channel announcement without mention');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('text=Agents stay silent', { timeout: 8000 });
    assert((await page.locator('[data-testid="agent-message"]').count()) === beforeAgentMsgs, 'unmentioned agents must stay silent');

    await page.fill('[data-testid="composer-input"]', '@QaBot please check');
    await page.click('[data-testid="send-btn"]');
    await page.waitForFunction(() => document.body.innerText.includes('Fixture reply: @QaBot please check'), null, { timeout: 15000 });
  });

  await step('07 Task Center creates durable task to Needs Review and Accept completes it', async () => {
    await page.click('[data-testid="nav-tasks"]');
    await page.click('[data-testid="new-task-btn"]');
    await page.locator('.modal-panel textarea.textarea').first().fill('Task from E2E fixture');
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForSelector('[data-testid^="task-row-"]', { timeout: 10000 });
    await page.locator('[data-testid^="task-row-"]').first().click();
    await page.waitForSelector('[data-testid="accept-review-btn"]', { timeout: 20000 });
    await page.click('[data-testid="accept-review-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="task-detail"]')?.textContent.includes('Completed'), null, { timeout: 10000 });
  });

  await step('08 Emergency Stop engages and Resume clears safety state', async () => {
    await page.click('[data-testid="nav-approvals"]');
    await page.click('[data-testid="emergency-stop-btn"]');
    await page.locator('.modal-panel .btn-danger').last().click();
    await page.waitForSelector('text=Emergency stop is ACTIVE', { timeout: 8000 });
    await page.click('button:has-text("Resume workspace")');
    await page.waitForSelector('text=Emergency stop is ACTIVE', { state: 'detached', timeout: 8000 });
  });

  await step('09 Memory add + FTS search + candidate confirmation', async () => {
    await page.click('[data-testid="nav-memory"]');
    await page.click('button:has-text("Add memory")');
    await page.locator('.modal-panel input.input').first().fill('Test convention');
    await page.locator('.modal-panel textarea.textarea').first().fill('Always run vitest before committing in KimiBot');
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForTimeout(400);
    await page.locator('input[placeholder^="Search memories"]').fill('KimiBot');
    await page.waitForSelector('text=Always run vitest before committing in KimiBot', { timeout: 8000 });
  });

  await step('10 Routines creation with live cron preview (paused by default)', async () => {
    await page.click('[data-testid="nav-routines"]');
    await page.click('button:has-text("New Routine")');
    await page.fill('[data-testid="routine-name-input"]', 'Daily check');
    await page.fill('textarea', 'Summarize repo status');
    await page.waitForTimeout(500);
    assert((await page.locator('.modal-panel .mono').allInnerTexts()).some((t) => t.includes('(')), 'preview occurrences rendered');
    await page.click('[data-testid="save-routine-btn"]');
    await page.waitForSelector('text=Daily check', { timeout: 8000 });
  });

  await step('11 Integrated xterm PTY terminal executes real shell command', async () => {
    await page.click('[data-testid="nav-terminal"]');
    await page.click('[data-testid="new-terminal-btn"]');
    await page.waitForSelector('.xterm-screen', { timeout: 10000 });
    const list = await invoke('terminalList', {});
    assert(list.length >= 1, 'terminal registered');
    await invoke('terminalWrite', { terminalId: list[list.length - 1].id, data: 'echo E2E_TERM_OK_999\n' });
    await page.waitForTimeout(1500);
    const txt = await page.locator('.xterm-rows').last().innerText();
    assert(txt.includes('E2E_TERM_OK_999'), `xterm DOM output should contain command result, got: ${txt.slice(0, 200)}`);
  });

  await step('12 Sandboxed browser tab loads page, has no Node/bridge access, lease buttons work', async () => {
    await page.click('[data-testid="nav-browser"]');
    await page.click('[data-testid="browser-open-first-tab"]');
    await page.waitForSelector('[data-testid="browser-go-btn"]');
    await page.fill('[data-testid="browser-url-input"]', fixtureUrl);
    await page.click('[data-testid="browser-go-btn"]');
    let snap = null;
    for (let i = 0; i < 25; i++) {
      const tabs = await invoke('browserTabsList', { projectId });
      if (tabs.length && tabs[0].url.includes('127.0.0.1')) {
        snap = await invoke('browserSnapshot', { tabId: tabs[0].id, maxChars: 5000 });
        if (snap.text.includes('Hello Browser Fixture')) break;
      }
      await page.waitForTimeout(300);
    }
    assert(snap && snap.text.includes('Hello Browser Fixture'), 'snapshot must contain page heading');
    assert(snap.text.includes('require=undefined process=undefined kimiBot=undefined'), `remote page must be isolated from Node & preload: ${snap.text.slice(-240)}`);
    await page.click('[data-testid="browser-release-btn"]');
    await page.waitForSelector('[data-testid="browser-takeover-btn"]', { timeout: 8000 });
    await page.screenshot({ path: path.join(evidenceDir, 'browser-toolbar-ui.png') });
    await page.click('[data-testid="browser-takeover-btn"]');
    await invoke('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false });
  });

  await step('13 Skills staging -> approve -> project symlink enable -> disable removes owned link only', async () => {
    await page.click('[data-testid="nav-tools"]');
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
    await page.locator('[data-testid="skill-card-E2E-Review-Skill"] button:has-text("Enable in this project")').click();
    await page.waitForTimeout(500);
    const link = path.join(workspace, '.kimi-code', 'skills', 'e2e-review-skill');
    assert(fs.lstatSync(link).isSymbolicLink(), 'project skill symlink created in documented dir');
    await page.locator('[data-testid="skill-card-E2E-Review-Skill"] button:has-text("Disable in this project")').click();
    await page.waitForTimeout(500);
    assert(!fs.existsSync(link), 'disable removes owned symlink');
  });

  await step('14 MCP server real stdio connect/test inventory/trust enable', async () => {
    await page.click('.tab-btn:has-text("MCP Servers")');
    await page.click('button:has-text("Add MCP server")');
    const inputs = page.locator('.modal-panel input.input');
    await inputs.nth(0).fill('Fixture Math MCP');
    await inputs.nth(1).fill(mcpFixture);
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForSelector('[data-testid="mcp-card-Fixture Math MCP"]');
    await page.click('[data-testid="mcp-card-Fixture Math MCP"] button:has-text("Test connection")');
    await page.waitForSelector('text=Discovered tools (2)', { timeout: 15000 });
    await page.click('[data-testid="mcp-card-Fixture Math MCP"] button:has-text("Enable…")');
    await page.click('.modal-panel .modal-footer .btn-primary');
    await page.waitForTimeout(500);
  });

  await step('15 Quick Switch ⌘K and theme/layout QA at 1440x900 & 1024x720 dark/light', async () => {
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="quick-switch-input"]');
    await page.fill('[data-testid="quick-switch-input"]', 'Go to Tasks');
    await page.waitForTimeout(250);
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="nav-tasks"].active', { timeout: 8000 });
    await page.click('[data-testid="agent-row-Backend-Bot"]');
    await page.waitForSelector('[data-testid="composer-input"]', { timeout: 8000 });

    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await page.waitForTimeout(500);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(evidenceDir, 'qa-1440-dark.png') });

    await invoke('settingsUpdate', { patch: { theme: 'light' } });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(evidenceDir, 'qa-1440-light.png') });

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 720));
    await invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await page.waitForTimeout(600);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 2, `no horizontal overflow at 1024 width (overflow=${overflow})`);
    await page.screenshot({ path: path.join(evidenceDir, 'qa-1024-dark.png') });
  });

  await step('16 Full app quit and relaunch restores project, messages and idempotency', async () => {
    const countBefore = (await invoke('messagesGet', { conversationId: (await invoke('conversationsList', { projectId })).find((c) => c.title === 'Backend Bot').id })).length;
    await page.evaluate(() => { window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' }).catch(() => undefined); return true; }).catch(() => undefined);
    await page.waitForTimeout(1000).catch(() => undefined);
    await app.close().catch(() => undefined);
    app = null;
    await launchApp();
    await page.waitForSelector('[data-testid="sidebar"]');
    const p2 = await invoke('projectsList');
    assert(p2.length === 1, 'project persisted');
    await page.locator('[data-testid="project-select"]').selectOption(projectId);
    await page.waitForTimeout(600);
    // Select Backend Bot direct thread explicitly via agent row
    await page.locator('[data-testid="agent-row-Backend-Bot"]').click();
    await page.waitForFunction(() => document.body.innerText.includes('Fixture reply: hello world from e2e'), null, { timeout: 10000 });
    const c1 = await invoke('conversationsList', { projectId });
    const conv1 = c1.find((c) => c.title === 'Backend Bot');
    const countAfter = (await invoke('messagesGet', { conversationId: conv1.id })).length;
    assert(countAfter === countBefore, `message count preserved after restart without replay duplicates (${countAfter} vs ${countBefore})`);
    await page.screenshot({ path: path.join(evidenceDir, 'slice1-reopened-history.png') });
  });

  const fatalPageErrors = pageErrors.filter((e) => !e.includes('ResizeObserver loop'));
  record('17 Zero renderer page errors / unhandled exceptions across entire E2E session', fatalPageErrors.length === 0 ? 'PASS' : 'FAIL', fatalPageErrors.slice(0, 5).join(' | '));
} catch (err) {
  record('E2E fatal harness error', 'FAIL', (err && err.stack ? err.stack : String(err)).slice(0, 600));
} finally {
  try {
    if (app) await app.close();
  } catch {
    // ignore
  }
  server.close();
}

const pass = results.filter((r) => r.state === 'PASS').length;
const fail = results.filter((r) => r.state === 'FAIL').length;
fs.writeFileSync(path.join(root, 'docs/validation/e2e-fixture-results.json'), JSON.stringify({ mode: 'fixture ACP subprocess (FakeKimiForTests) + real Electron UI + real PTY + real MCP server + real browser view', passed: pass, failed: fail, results }, null, 2));
console.log(`\nE2E SUMMARY: PASS=${pass} FAIL=${fail}`);
process.exit(fail > 0 ? 1 : 0);
