import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Captures clean documentation screenshots of the real packaged Kimia.app UI.
 * Demo environment only: isolated /tmp data dir, neutral project path and a demo-only
 * ACP responder (patched copy of test fixture with sample plan text). Never uses real Kimi quota.
 */
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const appBin = process.env.LIVE_APP_EXECUTABLE || path.join(os.homedir(), 'Applications/Kimia.app/Contents/MacOS/Kimia');
const outDir = path.join(root, 'docs/media');
fs.mkdirSync(outDir, { recursive: true });

const demoDir = '/tmp/kimia-doc-demo';
fs.rmSync(demoDir, { recursive: true, force: true });
fs.mkdirSync(demoDir, { recursive: true });
const dataDir = path.join(demoDir, 'data');
const wsDir = path.join(demoDir, 'workspace');
fs.mkdirSync(wsDir, { recursive: true });
fs.writeFileSync(path.join(wsDir, 'README.md'), '# Demo workspace for screenshots\n');

// Create demo-only ACP responder by replacing sample reply text in test-only fake CLI
const fakeSrc = fs.readFileSync(path.join(root, 'test/helpers/fake-kimi-cli.mjs'), 'utf8');
const demoReply = `Here is a practical 3-step release plan for Kimia v0.3.0:\n\n- **Verify quality gates:** confirm lint, unit/integration tests and Electron E2E are green on the release branch.\n- **Review changes safely:** inspect diffs and keep Always Ask approvals on file writes and commands.\n- **Publish after sign-off:** review the Draft Release, verify the Ed25519-signed manifest and SHA-256 checksums, then publish for arm64 and Intel.\n\nNo files were modified in this planning reply.`;
const demoCli = path.join(demoDir, 'demo-kimi-cli.mjs');
const patched = fakeSrc
  .replace("const reply = `Fixture reply: ${userText.slice(0, 140)}`;", `const reply = ${JSON.stringify(demoReply)};`)
  .replace("name: 'FakeKimiForTests', title: 'Fake Kimi Test Fixture'", "name: 'KimiDemoResponder', title: 'Kimi Code Demo Responder'");
if (patched === fakeSrc) throw new Error('Failed to patch demo CLI sample reply');
fs.writeFileSync(demoCli, patched, { mode: 0o755 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await electron.launch({
  executablePath: appBin,
  env: {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: os.homedir(),
    LANG: 'en_US.UTF-8',
    KIMI_BOT_DATA_DIR: dataDir,
    KIMI_BOT_KIMI_PATH: demoCli,
    KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
    KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
    NODE_OPTIONS: '--dns-result-order=ipv4first',
  },
  timeout: 35000,
});

try {
  const page = await app.firstWindow({ timeout: 25000 });
  page.setDefaultTimeout(20000);
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setSize(1440, 900);
    w.center();
  });
  const invoke = (m, p = {}) => page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [m, p]);

  const proj = await invoke('projectCreate', { path: wsDir, name: 'Demo Workspace' });
  const atlas = await invoke('agentCreate', { projectId: proj.id, name: 'Atlas', role: 'tech-lead', instructions: 'Technical lead focused on safe releases.', avatarSeed: 'atlas-demo-1' });
  const nova = await invoke('agentCreate', { projectId: proj.id, name: 'Nova', role: 'frontend', instructions: 'Frontend and design systems specialist.', avatarSeed: 'nova-demo-2' });
  const orion = await invoke('agentCreate', { projectId: proj.id, name: 'Orion', role: 'qa', instructions: 'Quality and regression specialist.', avatarSeed: 'orion-demo-3' });

  const group = await invoke('conversationCreate', { projectId: proj.id, kind: 'group', agentIds: [atlas.id, nova.id, orion.id], title: 'Release planning' });
  await invoke('conversationCreate', { projectId: proj.id, kind: 'direct', agentIds: [atlas.id] });
  await invoke('conversationCreate', { projectId: proj.id, kind: 'direct', agentIds: [nova.id] });

  await invoke('settingsUpdate', { patch: { theme: 'dark', appIcon: 'dark' } });
  // Reload so renderer store picks up new project/bots/conversations from IPC
  await page.reload();
  await page.waitForSelector('[data-testid="sidebar"]');
  await sleep(800);

  await page.click('[data-testid="account-menu-btn"]');
  await page.click('[data-testid="switch-workspace-menu-item"]');
  await page.locator(`[data-testid="workspace-option"][data-project-id="${proj.id}"]`).click();
  await sleep(400);

  await invoke('conversationSend', { conversationId: group.id, text: '@Atlas Please outline a concise release plan for Kimia v0.3.0 in three clear steps. Do not modify files.', mentions: [atlas.id], clientRequestId: crypto.randomUUID(), attachmentIds: [] });
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    const st = await invoke('appGetState');
    if (st.activeRuns === 0 && st.openingJobs === 0 && st.queuedJobs === 0) break;
  }
  await sleep(500);
  // Select the group conversation via sidebar item containing Release planning
  await page.locator('[data-testid="roster-entry"]').filter({ hasText: 'Release planning' }).first().click();
  await sleep(700);
  await page.screenshot({ path: path.join(outDir, 'demo-chat-dark.png') });
  console.log('Saved demo-chat-dark.png');

  // Light UI screenshot on direct chat with Atlas with a real exchange
  const directAtlas = (await invoke('conversationsList', { projectId: proj.id })).find((c) => c.kind === 'direct' && c.title !== 'Release planning');
  await invoke('settingsUpdate', { patch: { theme: 'light' } });
  await page.locator('[data-testid="roster-entry"]').filter({ hasText: 'Atlas' }).first().click();
  await sleep(400);
  if (directAtlas) {
    await invoke('conversationSend', { conversationId: directAtlas.id, text: 'What should we double-check before tagging v0.3.0?', clientRequestId: crypto.randomUUID(), mentions: [], attachmentIds: [] });
    for (let i = 0; i < 60; i++) {
      await sleep(250);
      const st = await invoke('appGetState');
      if (st.activeRuns === 0 && st.openingJobs === 0 && st.queuedJobs === 0) break;
    }
    await page.locator('[data-testid="roster-entry"]').filter({ hasText: 'Atlas' }).first().click();
  }
  await sleep(600);
  await page.screenshot({ path: path.join(outDir, 'demo-chat-light.png') });
  console.log('Saved demo-chat-light.png');

  // Settings Appearance → App Icon (Dark UI, App Icon Light to show independence)
  await invoke('settingsUpdate', { patch: { theme: 'dark' } });
  await page.click('[data-testid="account-menu-btn"]');
  await page.click('[data-testid="open-settings-item"]');
  await page.waitForSelector('[data-testid="overlay-settings"]');
  await page.click('.tab-btn:has-text("General")');
  await page.waitForSelector('[data-testid="app-icon-picker"]');
  await page.click('[data-testid="app-icon-light"]');
  await sleep(300);
  await page.screenshot({ path: path.join(outDir, 'demo-app-icon-settings.png') });
  console.log('Saved demo-app-icon-settings.png');

  await page.click('.tab-btn:has-text("About")');
  await page.waitForSelector('[data-testid="updates-card"]');
  await sleep(300);
  await page.screenshot({ path: path.join(outDir, 'demo-updates-settings.png') });
  console.log('Saved demo-updates-settings.png');

  await page.click('.tab-btn:has-text("Security")');
  await sleep(500);
  await page.screenshot({ path: path.join(outDir, 'docs-security-settings-tmp.png') });
  fs.renameSync(path.join(outDir, 'docs-security-settings-tmp.png'), path.join(outDir, 'demo-security-settings.png'));
  console.log('Saved demo-security-settings.png');

  const files = ['demo-chat-dark.png', 'demo-chat-light.png', 'demo-app-icon-settings.png', 'demo-updates-settings.png', 'demo-security-settings.png'];
  for (const f of files) {
    const st = fs.statSync(path.join(outDir, f));
    if (st.size < 10000) throw new Error(`Screenshot too small or blank: ${f}`);
  }
} finally {
  try { await app.close(); } catch {}
  fs.rmSync(demoDir, { recursive: true, force: true });
}
