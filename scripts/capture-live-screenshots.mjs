// Captures real screenshots of the installed packaged Kimi Bot.app connected to real Kimi CLI 2.x.
// Uses a disposable workspace with synthetic non-proprietary notes and only two short, low-risk real model turns.
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const appBin = process.env.LIVE_APP_EXECUTABLE || path.join(os.homedir(), 'Applications/Kimia.app/Contents/MacOS/Kimia');
const realKimi = process.env.REAL_KIMI_BIN || path.join(os.homedir(), '.kimi-code/bin/kimi');
const evidenceDir = path.join(root, 'docs/validation/evidence');
fs.mkdirSync(evidenceDir, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-live-cap-data-'));
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-live-cap-ws-'));
execFileSync('git', ['init', '-b', 'main'], { cwd: ws });
execFileSync('git', ['config', 'user.email', 'cap@example.com'], { cwd: ws });
execFileSync('git', ['config', 'user.name', 'Capture'], { cwd: ws });
fs.writeFileSync(path.join(ws, 'release-notes.md'), '# Checkout release candidate\n- Payment retry boundary updated\n- Mobile layout reviewed\n');
execFileSync('git', ['add', '.'], { cwd: ws });
execFileSync('git', ['commit', '-m', 'fixture notes'], { cwd: ws });

const srv = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html><head><title>Release Preview Board</title><style>body{margin:0;padding:28px;font:15px -apple-system,sans-serif;background:#f7f8fa;color:#181818}h2{margin:0 0 14px;font-size:20px}.row{padding:10px 12px;background:#fff;border:1px solid #e4e6ea;border-radius:10px;margin-bottom:8px;display:flex;justify-content:space-between}.ok{color:#1c8b52;font-weight:600}</style></head><body><h2>Checkout release board</h2><div class="row"><span>Backend integration checks</span><span class="ok">Ready</span></div><div class="row"><span>Mobile checkout layout</span><span class="ok">Reviewed</span></div><div class="row"><span>Draft PR (awaiting approval)</span><span>Held</span></div></body></html>`);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const boardUrl = `http://127.0.0.1:${srv.address().port}/`;

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, state: ok ? 'PASS' : 'FAIL', detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`);
};

let app = null;
try {
  app = await electron.launch({
    executablePath: appBin,
    env: {
      HOME: os.homedir(), USER: process.env.USER || 'user', LOGNAME: process.env.LOGNAME || process.env.USER || 'user',
      SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8',
      KIMI_BOT_DATA_DIR: dataDir, KIMI_BOT_KIMI_PATH: realKimi, KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
    },
    timeout: 40000,
  });
  const page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(20000);
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 25000 });
  const invoke = (m, p = {}) => page.evaluate(([mm, pp]) => window.kimiBot.invoke(mm, pp), [m, p]);

  for (let i = 0; i < 40; i++) {
    const s = await invoke('engineGetStatus');
    if (s.authState === 'authenticated' && s.path) break;
    await page.waitForTimeout(500);
  }
  const eng = await invoke('engineGetStatus');
  record('Packaged app discovers real Kimi CLI via Finder-like env', eng.authState === 'authenticated', `${eng.path} ${eng.version}`);

  await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, ws);
  await page.click('[data-testid="onboarding-choose-folder"]');
  await page.waitForSelector('[data-testid="create-first-agent-btn"]', { timeout: 10000 });
  const projectId = (await invoke('projectsList'))[0].id;

  await page.click('[data-testid="new-agent-btn"]');
  await page.click('[data-testid="create-bot-menu-btn"]');
  await page.click('button.tab-btn:has-text("Manual profile")');
  await page.fill('[data-testid="agent-name-input"]', 'Kimi Lead');
  await page.click('[data-testid="agent-role-select"]');
  await page.waitForSelector('[data-testid="agent-role-select-popover"]');
  await page.click('[data-testid="agent-role-select-option-tech-lead"]');
  await page.click('[data-testid="avatar-shape-lead"]');
  await page.click('[aria-label="Color #9572e8"]');
  await page.click('[data-testid="agent-save-btn"]');
  await page.waitForSelector('[data-testid="composer-input"]');

  const botDefs = [
    { name: 'Coding Bot', role: 'backend', seed: 'kbav1:backend:#efa04a', inst: 'Backend implementation and integration checks. Keep work scoped and always ask before git push.' },
    { name: 'UI/UX Bot', role: 'frontend', seed: 'kbav1:design:#a16ee0', inst: 'Accessible desktop and mobile UI. Verify layout and contrast before reporting done.' },
    { name: 'QC Bot', role: 'qa', seed: 'kbav1:qa:#d95762', inst: 'Independent verification with concrete test evidence and edge-case review.' },
  ];
  for (const b of botDefs) {
    await invoke('agentCreate', { projectId, name: b.name, role: b.role, instructions: b.inst, avatarSeed: b.seed });
  }

  await invoke('routineCreate', { projectId, agentId: (await invoke('agentsList', { projectId })).find((a) => a.name === 'Kimi Lead').id, name: 'Morning engineering briefing', prompt: 'Summarize open tasks and overnight changes in three bullets.', cron: '0 9 * * 1-5', timezone: 'Asia/Tehran', missedPolicy: 'skip', cooldownMinutes: 5, maxRunMinutes: 15, enabled: true });
  await page.reload();
  await page.waitForSelector('[data-testid="roster-entry"]');
  await page.waitForTimeout(1200);

  await page.locator('[data-testid="roster-entry"][data-agent-id]').filter({ hasText: 'Kimi Lead' }).first().click();
  await page.waitForTimeout(500);
  await page.fill('[data-testid="composer-input"]', 'Give me a concise 3-bullet release readiness checklist for this checkout candidate. Do not modify any files and do not push anything.');
  await page.click('[data-testid="send-btn"]');
  await page.waitForFunction(() => {
    const msgs = Array.from(document.querySelectorAll('[data-testid="agent-message"]')).map((e) => e.textContent || '');
    return msgs.some((m) => m.length > 200);
  }, null, { timeout: 150000 });
  await page.waitForFunction(async () => (await window.kimiBot.invoke('appGetState')).activeRuns === 0, null, { timeout: 120000 });
  await page.waitForSelector('[data-testid="running-status-note"]', { state: 'detached', timeout: 15000 }).catch(() => undefined);
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(evidenceDir, 'live-real-dark.png') });
  record('Real Kimi streamed markdown reply in new pure-black UI captured (live-real-dark.png)', true);

  // Group via real UI modal
  await page.click('[data-testid="new-agent-btn"]');
  await page.click('[data-testid="create-group-menu-btn"]');
  await page.fill('[data-testid="group-name-input"]', 'Release room');
  await page.click('[data-testid="create-group-submit-btn"]');
  await page.waitForSelector('[data-testid="group-name-input"]', { state: 'detached' });
  await page.waitForTimeout(500);
  await page.click('[data-testid="composer-plus-btn"]');
  await page.locator('.kb-mention-grid button', { hasText: 'Kimi Lead' }).click();
  await page.fill('[data-testid="composer-input"]', (await page.inputValue('[data-testid="composer-input"]')) + ' Reply in one short sentence to the team that you are coordinating release checks.');
  await page.click('[data-testid="send-btn"]');
  await page.waitForFunction(() => {
    const els = Array.from(document.querySelectorAll('[data-testid="agent-message"]'));
    return els.length >= 1 && els.some((e) => (e.textContent || '').length > 30);
  }, null, { timeout: 150000 });
  await page.waitForFunction(async () => (await window.kimiBot.invoke('appGetState')).activeRuns === 0, null, { timeout: 90000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(evidenceDir, 'live-group-dark.png') });
  record('Real Kimi group response captured (live-group-dark.png)', true);

  // Computer panel with real local browser board + routines
  await page.locator('[data-testid="roster-entry"][data-agent-id]').filter({ hasText: 'Kimi Lead' }).first().click();
  await page.waitForTimeout(400);
  await page.click('[data-testid="computer-btn"]');
  await page.click('[data-testid="open-bot-browser-btn"]');
  await page.waitForTimeout(1000);
  const tabs = await invoke('browserTabsList', { projectId });
  await invoke('browserNavigate', { tabId: tabs[0].id, url: boardUrl });
  await page.waitForTimeout(2500);
  await page.click('.kb-screen-mode-bar button:has-text("Snapshot")');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(evidenceDir, 'live-computer-dark.png') });
  record('Computer panel with real browser board snapshot and real routines captured (live-computer-dark.png)', true);

  await page.click('[data-testid="bot-title-btn"]');
  await page.waitForSelector('[data-testid="bot-profile-panel"]');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(evidenceDir, 'live-profile-dark.png') });
  await page.click('[data-testid="profile-tab-routines"]');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(evidenceDir, 'live-profile-routines-dark.png') });

  // Light mode via real account menu theme item
  await page.click('[data-testid="close-detail-panel-btn"]');
  await page.click('[data-testid="account-menu-btn"]');
  await page.click('[data-testid="theme-toggle-menu-item"]');
  await page.waitForTimeout(600);
  const theme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await page.screenshot({ path: path.join(evidenceDir, 'live-light.png') });
  record('Light theme switched via real account menu and captured (live-light.png)', theme === 'light', `theme=${theme}`);

  await page.evaluate(() => { window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' }).catch(() => undefined); return true; }).catch(() => undefined);
  await page.waitForTimeout(1000).catch(() => undefined);
  await app.close().catch(() => undefined);
  app = null;
} catch (err) {
  record('Live screenshot capture fatal', false, (err?.message ?? String(err)).slice(0, 300));
} finally {
  try { if (app) await app.close(); } catch {}
  srv.close();
}

const pass = results.filter((r) => r.state === 'PASS').length;
const fail = results.filter((r) => r.state === 'FAIL').length;
fs.writeFileSync(path.join(root, 'docs/validation/live-screenshots-evidence.json'), JSON.stringify({ passed: pass, failed: fail, results }, null, 2));
console.log(`LIVE SCREENSHOT SUMMARY: PASS=${pass} FAIL=${fail}`);
process.exit(fail > 0 ? 1 : 0);
