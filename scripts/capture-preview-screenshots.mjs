#!/usr/bin/env node
// Captures the 15 required v0.5.0 screenshots from the REAL installed Preview .app bundle
// (default: ~/Applications/Kimia-0.5-Preview.app), never from a dev server or mockup.
// Data hygiene:
// - Runs with a brand-new isolated temp data dir via --kimia-data-dir / KIMI_BOT_DATA_DIR.
// - Uses --use-mock-keychain so macOS Keychain is never prompted or modified.
// - Uses local loopback HTTP fixture servers for the 3 explicitly named test connections.
// - "Detected on your Mac" comes from the real read-only scan of this Mac performed by the installed app.
// - Never launches Antigravity and never sends any paid API request.

import { _electron as electron } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const appBundle = path.resolve(process.argv[2] || '/Users/mohammadalipour/Applications/Kimia-0.5-Preview.app');
const outDir = path.resolve(root, 'docs/validation/v0.5-installed-preview');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-shot-data-'));
const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-shot-ws-'));
fs.writeFileSync(path.join(wsDir, 'README.md'), '# Preview Screenshot Workspace\n');

let app = null;
function cleanup() {
  try { execFileSync('pkill', ['-9', '-f', dataDir], { stdio: 'ignore' }); } catch {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch {}
}
process.on('exit', cleanup);

// Loopback OpenAI-compatible fixture server + loopback Ollama fixture server (both test-only).
const openAiServer = http.createServer((req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  req.on('data', () => undefined);
  req.on('end', () => {
    const auth = req.headers.authorization || '';
    if (u.pathname === '/v1/models') {
      if (auth !== 'Bearer DEMO_PREVIEW_FIXTURE_KEY') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid API key (401 test fixture)' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'alpha-demo-model' }, { id: 'beta-demo-model' }, { id: 'gamma-fast-model' }] }));
      return;
    }
    if (u.pathname === '/v1/chat/completions') {
      if (auth !== 'Bearer DEMO_PREVIEW_FIXTURE_KEY') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid API key (401 test fixture)' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' } }] })}\n\n`);
      res.end(`data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    res.writeHead(404).end();
  });
});

const ollamaServer = http.createServer((req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  if (u.pathname === '/api/version') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: '0.0.0-preview-fixture' }));
    return;
  }
  if (u.pathname === '/api/tags') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ name: 'llama3.2-local-demo' }, { name: 'qwen2.5-coder-local-demo' }] }));
    return;
  }
  if (u.pathname === '/api/chat') {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(JSON.stringify({ message: { role: 'assistant', content: 'Local fixture OK' }, done: true }) + '\n');
    return;
  }
  res.writeHead(404).end();
});

await new Promise((r) => openAiServer.listen(0, '127.0.0.1', r));
await new Promise((r) => ollamaServer.listen(0, '127.0.0.1', r));
const openAiBase = `http://127.0.0.1:${openAiServer.address().port}/v1`;
const ollamaBase = `http://127.0.0.1:${ollamaServer.address().port}`;

const captured = [];
async function invoke(method, payload = {}) {
  return page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);
}

async function cleanShot(name, opts = {}) {
  await page.waitForTimeout(opts.extraWait ?? 900);
  // Wait until any transient toast has dismissed naturally (never mutate DOM).
  const toastDeadline = Date.now() + 5000;
  while (Date.now() < toastDeadline) {
    const hasToast = await page.locator('.toast').first().isVisible().catch(() => false);
    if (!hasToast) break;
    await page.waitForTimeout(300);
  }
  const file = path.join(outDir, name);
  if (opts.locator) await page.locator(opts.locator).first().screenshot({ path: file });
  else await page.screenshot({ path: file });
  captured.push(name);
  console.log(`Captured ${name}`);
}

async function openSettingsProviders() {
  const nav = page.locator('[data-testid="settings-sidebar-nav"]');
  if (!(await nav.isVisible().catch(() => false))) {
    await page.locator('.modal-panel .modal-header .icon-btn').first().click({ timeout: 1500 }).catch(() => undefined);
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.click('[data-testid="account-menu-btn"]');
    await page.click('[data-testid="open-settings-item"]');
    await page.waitForSelector('[data-testid="settings-sidebar-nav"]');
  }
  await page.click('[data-testid="settings-nav-providers"]');
  await page.waitForSelector('[data-testid="section-providers"]');
}

async function closeDialogs() {
  for (let i = 0; i < 4; i++) {
    const m = page.locator('.modal-panel').last();
    if (!(await m.isVisible().catch(() => false))) break;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  }
}

let page;
try {
  app = await electron.launch({
    executablePath: path.join(appBundle, 'Contents/MacOS/Kimia'),
    args: ['--use-mock-keychain', `--kimia-data-dir=${dataDir}`],
    env: {
      ...process.env,
      KIMI_BOT_DATA_DIR: dataDir,
      KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
    },
    timeout: 60_000,
  });
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) { w.setSize(1440, 960); w.center(); }
  });
  page = await app.firstWindow({ timeout: 60_000 });
  await page.waitForFunction(() => Boolean(window.kimiBot && window.kimiBot.invoke), null, { timeout: 60_000 });

  // Verify the executing bundle really is the installed Preview app.
  const bundleInfo = await app.evaluate(({ app }) => ({ version: app.getVersion(), path: app.getPath('appData'), exec: process.execPath }));
  const infoPlist = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(appBundle, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  if (!bundleInfo.exec.includes('Kimia-0.5-Preview.app')) {
    throw new Error(`Refusing: running binary is not installed Preview app: ${bundleInfo.exec}`);
  }
  console.log('Verified Preview binary:', bundleInfo.exec, 'version:', infoPlist);

  await invoke('settingsUpdate', { patch: { theme: 'dark', autoCheckUpdates: false } });
  const project = await invoke('projectCreate', { name: 'Atlas Workspace', path: wsDir });
  const bot1 = await invoke('agentCreate', { projectId: project.id, name: 'Atlas', role: 'tech-lead', instructions: 'Lead engineering reviews and coordinate work.' });
  await invoke('agentCreate', { projectId: project.id, name: 'Nova', role: 'qa', instructions: 'Test changes thoroughly.' });

  // Two test accounts under OpenAI (multi-account) against local HTTP fixture, plus a local Ollama test connection.
  const connA = await invoke('providersCreateConnection', {
    providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: openAiBase, apiKey: 'DEMO_PREVIEW_FIXTURE_KEY',
    accountLabel: 'Work account (test)', defaultModel: 'alpha-demo-model',
  });
  const connB = await invoke('providersCreateConnection', {
    providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: openAiBase, apiKey: 'DEMO_PREVIEW_FIXTURE_KEY',
    accountLabel: 'Personal account (test)', defaultModel: 'beta-demo-model',
  });
  await invoke('providersCreateConnection', {
    providerId: 'ollama', methodOptionId: 'ollama-manual', baseUrl: ollamaBase, accountLabel: 'Local engine (test fixture)',
  });
  if (connA.status !== 'ready' || connB.status !== 'ready') throw new Error(`Test fixture connections not ready: ${connA.status}, ${connB.status}`);

  await page.reload();
  await page.waitForSelector('[data-testid="roster-entry"]', { timeout: 30000 });
  await openSettingsProviders();
  await page.waitForFunction(() => {
    const btn = document.querySelector('[data-testid="providers-scan-again-btn"]');
    const det = document.querySelector('[data-testid="providers-detected-section"]');
    return btn && !btn.hasAttribute('disabled') && det && !det.textContent.includes('Scanning installed apps');
  }, null, { timeout: 45000 });

  // 1. Full Providers page
  await cleanShot('01-providers-page.png', { extraWait: 1200 });
  // 2. Connected section close-up
  await cleanShot('02-connected-providers.png', { locator: '[data-testid="providers-connected-section"]' });
  // 3. Detected on your Mac section close-up
  await cleanShot('03-detected-on-your-mac.png', { locator: '[data-testid="providers-detected-section"]' });
  // 4. Explore providers section close-up
  await cleanShot('04-explore-providers.png', { locator: '[data-testid="providers-explore-section"]' });

  // 5. Account connection window (OpenAI Continue with ChatGPT / OAuth options)
  await page.click('[data-testid="explore-provider-openai"]');
  await page.waitForSelector('[data-testid="provider-connect-dialog"]');
  await cleanShot('05-connect-account-dialog.png');
  // 6. API key connection window
  await page.click('[data-testid="connect-method-openai-api-key"]');
  await cleanShot('06-connect-api-key-dialog.png');
  await closeDialogs();

  // 7. Local provider connection window (Ollama)
  await page.click('[data-testid="explore-provider-ollama"]');
  await page.waitForSelector('[data-testid="provider-connect-dialog"]');
  await cleanShot('07-connect-local-provider-dialog.png');
  await closeDialogs();

  // 8. Manage Provider page/modal
  await page.click(`[data-testid="connected-provider-${connA.id}"]`);
  await page.waitForSelector('[data-testid="manage-provider-modal"]');
  await cleanShot('08-manage-provider.png');
  await closeDialogs();

  // 9. Multiple accounts management: Connected section showing two OpenAI accounts + Kimi + Ollama
  await page.locator('[data-testid="providers-connected-section"] h3').click()
  await cleanShot('09-multiple-accounts.png', { locator: '[data-testid="providers-connected-section"]' });

  // Close settings and open agent profile for Atlas
  await page.locator('[data-testid="close-workspace-overlay-btn"]').click();
  await page.waitForSelector(`[data-testid="roster-entry"][data-agent-id="${bot1.id}"]`, { timeout: 15000 });
  await page.locator(`[data-testid="roster-entry"][data-agent-id="${bot1.id}"]`).first().click();
  await page.waitForSelector('[data-testid="composer-input"]');
  if (!(await page.locator('[data-testid="agent-provider-row"]').count())) {
    await page.locator('[data-testid="bot-title-btn"]').first().click();
  }
  await page.waitForSelector('[data-testid="agent-provider-row"]');

  // Assign bot1 to connA through real UI + confirm context dialog so current selection is connA
  await page.click('[data-testid="agent-provider-row"]');
  await page.waitForSelector('[data-testid="agent-provider-picker"]');
  await page.click(`[data-testid="agent-provider-option-${connA.id}"]`);
  await page.waitForSelector('[data-testid="provider-switch-confirm-modal"]');
  await page.click('[data-testid="confirm-provider-switch-btn"]');
  await page.waitForSelector('[data-testid="provider-switch-confirm-modal"]', { state: 'detached' });

  // 10. Agent Provider selector sheet open
  await page.click('[data-testid="agent-provider-row"]');
  await page.waitForSelector('[data-testid="agent-provider-picker"]');
  await cleanShot('10-agent-provider-selector.png');
  await closeDialogs();

  // 11. Agent Model selector sheet open (real models from connA)
  await page.click('[data-testid="agent-model-row"]');
  await page.waitForSelector('[data-testid="agent-model-picker-modal"]');
  await cleanShot('11-agent-model-selector.png');
  await closeDialogs();

  // 12. Provider switch confirmation dialog (selecting connB -> opens context confirmation)
  await page.click('[data-testid="agent-provider-row"]');
  await page.waitForSelector('[data-testid="agent-provider-picker"]');
  await page.click(`[data-testid="agent-provider-option-${connB.id}"]`);
  await page.waitForSelector('[data-testid="provider-switch-confirm-modal"]');
  await cleanShot('12-provider-switch-confirmation.png');
  await page.locator('[data-testid="provider-switch-confirm-modal"] button:has-text("Cancel")').click();

  // 13. Authentication error state — real failed connection attempt in Connect dialog against fixture 401
  await openSettingsProviders();
  await page.click('[data-testid="explore-provider-openai"]');
  await page.waitForSelector('[data-testid="provider-connect-dialog"]');
  await page.click('[data-testid="connect-method-openai-api-key"]');
  await page.fill('[data-testid="connect-api-key-input"]', 'intentionally-wrong-test-key');
  await page.click('[data-testid="connect-advanced-toggle"]');
  await page.fill('[data-testid="connect-base-url-input"]', openAiBase);
  await page.click('[data-testid="connect-advanced-toggle"]');
  await page.click('[data-testid="provider-connect-submit"]');
  await page.waitForSelector('[data-testid="connect-error-state"]', { timeout: 20000 });
  await page.locator('[data-testid="connect-error-state"]').scrollIntoViewIfNeeded();
  await cleanShot('13-auth-error-state.png');
  // Close dialog and disconnect the intentionally failed test connection so it doesn't appear in Light Mode connected list
  await closeDialogs();
  const failedConns = await invoke('providersListConnections');
  for (const c of failedConns) {
    if (!c.isBuiltin && c.status === 'auth_required' && c.providerId === 'openai') {
      await invoke('providersDeleteConnection', { connectionId: c.id, confirmed: true });
    }
  }
  await page.waitForTimeout(500);

  // 14. Light Mode Providers page
  await invoke('settingsUpdate', { patch: { theme: 'light' } });
  await page.reload();
  await page.waitForSelector('[data-testid="roster-entry"]', { timeout: 30000 });
  await openSettingsProviders();
  await page.waitForFunction(() => {
    const btn = document.querySelector('[data-testid="providers-scan-again-btn"]');
    return btn && !btn.hasAttribute('disabled');
  }, null, { timeout: 45000 });
  await cleanShot('14-light-mode.png', { extraWait: 1200 });

  // 15. Compact Sidebar (88px icon rail) in Dark Mode on main chat view with Bot profile open
  await invoke('settingsUpdate', { patch: { theme: 'dark' } });
  await page.locator('[data-testid="close-workspace-overlay-btn"]').click().catch(() => undefined);
  await page.evaluate(() => localStorage.setItem('kb.sidebarCollapsed.v1', '1'));
  await page.reload();
  await page.waitForTimeout(2000);
  if (!(await page.evaluate(() => document.querySelector('.kb-app')?.classList.contains('sidebar-collapsed')))) {
    await page.locator('[data-testid="sidebar-toggle-btn"]').click();
    await page.waitForSelector('.kb-app.sidebar-collapsed', { timeout: 10000 });
  }
  // Open bot chat via direct IPC/opening roster — in compact rail click agent avatar button
  const railAvatar = page.locator('[data-testid="sidebar-rail-avatar"]').first();
  if (await railAvatar.isVisible().catch(() => false)) await railAvatar.click();
  await page.waitForSelector('[data-testid="composer-input"]', { timeout: 15000 });
  if (!(await page.locator('[data-testid="agent-provider-row"]').count())) {
    await page.locator('[data-testid="bot-title-btn"]').first().click();
  }
  await page.waitForSelector('[data-testid="agent-provider-row"]', { timeout: 10000 });
  const railW = await page.evaluate(() => document.querySelector('[data-testid="sidebar"]').getBoundingClientRect().width);
  console.log('Compact rail width:', railW);
  if (Math.abs(railW - 88) > 1.5) throw new Error(`Compact rail width unexpected: ${railW}`);
  await cleanShot('15-compact-sidebar.png', { extraWait: 1000 });

  const manifest = {
    source: 'Installed Preview bundle on macOS (not dev server, not mockup)',
    bundlePath: appBundle,
    executable: bundleInfo.exec,
    appVersion: infoPlist,
    screenshots: captured.slice(0, 15),
    dataNote: {
      realMacData: 'Detected on your Mac section and Kimi Code built-in row come from real read-only discovery on this Mac.',
      testData: 'Two OpenAI accounts ("Work account (test)", "Personal account (test)"), Ollama connection ("Local engine (test fixture)"), Atlas Workspace and Atlas/Nova bots are isolated test fixtures connected to local loopback HTTP fixture servers in a temporary data directory. They were deleted after capture.',
      keychain: 'Launched with --use-mock-keychain so macOS Keychain was never prompted or modified. No real API keys appear in any screenshot.',
      antigravity: 'Antigravity desktop appears only as a filesystem-detected label in Detected; Antigravity was never launched or executed.',
    },
  };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`ALL 15 SCREENSHOTS CAPTURED (${captured.length})`);
} finally {
  if (app) await app.close({ timeout: 20_000 }).catch(() => undefined);
  cleanup();
  openAiServer.close();
  ollamaServer.close();
}
