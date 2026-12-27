import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const oldAppPath = process.env.OLD_APP_EXECUTABLE || path.join(os.homedir(), 'Applications/Kimi Bot.app/Contents/MacOS/Kimi Bot');
const newAppPath = process.env.LIVE_APP_EXECUTABLE || path.join(os.homedir(), 'Applications/Kimia.app/Contents/MacOS/Kimia');
const fakeCli = path.join(root, 'test/helpers/fake-kimi-cli.mjs');
const fixtureMcp = path.join(root, 'test/helpers/fixture-mcp-server.mjs');
const evidenceDir = path.join(root, 'docs/validation/evidence');
fs.mkdirSync(evidenceDir, { recursive: true });

const sanitize = (obj) => JSON.parse(JSON.stringify(obj).replaceAll(os.homedir(), '/Users/example-dev'));

const results = [];
function record(name, pass, detail = '') {
  results.push({ name, state: pass ? 'PASS' : 'FAIL', detail: sanitize(String(detail)).slice(0, 900) });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

if (!fs.existsSync(oldAppPath)) {
  record('Old Kimi Bot.app exists for real upgrade baseline', false, oldAppPath);
  process.exit(1);
}
if (!fs.existsSync(newAppPath)) {
  record('New Kimia.app exists (run npm run verify:dist first)', false, newAppPath);
  process.exit(1);
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-upg-data-'));
const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-upg-ws-'));
const expectedFile = path.join(dataDir, 'expected-key.txt');
const SECRET_V1 = 'UPGRADE_SECRET_987654321';
const SECRET_V2 = 'ROTATED_SECRET_555777';
fs.writeFileSync(expectedFile, SECRET_V1, { mode: 0o600 });
fs.chmodSync(dataDir, 0o700);

const mcpCmd = `if [ "$MCP_API_KEY" = "$(cat '${expectedFile}')" ]; then exec "${process.execPath}" '${fixtureMcp}'; else echo MCP_SECRET_DECRYPT_MISMATCH >&2; exit 7; fi`;

async function launchApp(execPath) {
  const app = await electron.launch({
    executablePath: execPath,
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: os.homedir(),
      LANG: 'en_US.UTF-8',
      KIMI_BOT_DATA_DIR: dataDir,
      KIMI_BOT_KIMI_PATH: fakeCli,
      KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
      KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
      NODE_OPTIONS: '--dns-result-order=ipv4first',
    },
    timeout: 35000,
  });
  const page = await app.firstWindow({ timeout: 25000 });
  page.setDefaultTimeout(20000);
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });
  const invoke = (method, payload = {}) => page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);
  return { app, page, invoke };
}

async function quitCleanly(h) {
  try { await h.page.evaluate(() => window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' })); } catch {}
  await h.page.waitForTimeout(1400).catch(() => {});
  await h.app.close().catch(() => {});
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const expectedNewVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  let oldVersion = '';
  // ---- 1. Real baseline app writes data + Keychain-encrypted MCP secret ----
  const oldH = await launchApp(oldAppPath);
  let projectId, conversationId, mcpId, oldMsgCount, draftBeforeQuit;
  try {
    const appInfo = await oldH.app.evaluate(({ app }) => ({ name: app.getName(), version: app.getVersion(), userData: app.getPath('userData') }));
    oldVersion = appInfo.version;
    record(`Baseline packaged app (version ${oldVersion}) starts on isolated data dir`, Boolean(oldVersion) && appInfo.version === oldVersion && appInfo.userData === dataDir, JSON.stringify(appInfo));

    const proj = await oldH.invoke('projectCreate', { path: wsDir, name: 'Upgrade Demo Workspace' });
    projectId = proj.id;
    await oldH.page.click(`[data-testid="workspace-option"]`).catch(() => {});
    const agent = await oldH.invoke('agentCreate', { projectId, name: 'Lead Bot', role: 'tech-lead', instructions: 'Coordinate upgrades and verify data continuity.' });
    const conv = await oldH.invoke('conversationCreate', { projectId, kind: 'direct', agentIds: [agent.id], title: 'Upgrade continuity chat' });
    conversationId = conv.id;
    await oldH.invoke('conversationSend', { conversationId, text: 'Reply with upgrade marker', clientRequestId: 'upg-send-1', mentions: [], attachmentIds: [] });
    let msgs = [];
    for (let i = 0; i < 50; i++) {
      await sleep(300);
      msgs = await oldH.invoke('messagesGet', { conversationId, limit: 100 });
      const st = await oldH.invoke('appGetState');
      if (st.activeRuns === 0 && st.openingJobs === 0 && msgs.some((m) => m.role === 'assistant')) break;
    }
    oldMsgCount = msgs.length;
    oldVersion = appInfo.version;
    record('Baseline app completed a real ACP turn and persisted chat messages', oldMsgCount >= 2, `messageCount=${oldMsgCount}`);

    await oldH.invoke('settingsUpdate', { patch: { theme: 'light' } });

    const mcp = await oldH.invoke('mcpUpsert', {
      name: 'Upgrade Keychain MCP',
      scope: 'global',
      projectId: null,
      transport: { type: 'stdio', command: '/bin/bash', args: ['-c', mcpCmd], env: { MCP_API_KEY: SECRET_V1 } },
    });
    mcpId = mcp.id;
    const testOld = await oldH.invoke('mcpTest', { mcpId });
    const pubList = await oldH.invoke('mcpList', {});
    const maskedVal = pubList.find((s) => s.id === mcpId)?.transport?.env?.MCP_API_KEY;
    record('Legacy MCP secret encrypted in Keychain (masked in API) and mcpTest passes in legacy app', testOld.result?.ok === true && maskedVal === '__KB_SECRET_SET__', `mcpTestOk=${testOld.result?.ok}, masked=${maskedVal}`);

    await oldH.page.click('[data-testid="account-menu-btn"]');
    await oldH.page.click('[data-testid="switch-workspace-menu-item"]');
    await oldH.page.locator(`[data-testid="workspace-option"][data-project-id="${projectId}"]`).click();
    await oldH.page.waitForTimeout(400);
    await oldH.page.locator(`[data-testid="roster-entry"][data-agent-id="${agent.id}"]`).first().click();
    await oldH.page.waitForTimeout(600);
    await oldH.page.fill('[data-testid="composer-input"]', 'Draft kept across upgrade');
    await oldH.page.waitForTimeout(500);
    draftBeforeQuit = await oldH.page.inputValue('[data-testid="composer-input"]');
  } finally {
    await quitCleanly(oldH);
  }

  // ---- 2. Upgrade to Kimia 0.2.0 on the exact same data directory ----
  const newH = await launchApp(newAppPath);
  try {
    const appInfo = await newH.app.evaluate(({ app }) => ({ name: app.getName(), version: app.getVersion(), userData: app.getPath('userData'), bundleType: app.isPackaged }));
    record('New packaged app is branded Kimia at expected new version and uses exact same userData and dataDir (no fresh DB)', appInfo.name === 'Kimia' && appInfo.version === expectedNewVersion && appInfo.userData === dataDir && appInfo.bundleType === true, JSON.stringify(appInfo));

    const projs = await newH.invoke('projectsList', { includeArchived: true });
    const msgs = await newH.invoke('messagesGet', { conversationId, limit: 100 });
    const settings = await newH.invoke('settingsGet');
    const agents = await newH.invoke('agentsList', { projectId, includeArchived: true });
    record('Projects, bots, message history and light UI theme survive version upgrade',
      projs.some((p) => p.id === projectId && p.name === 'Upgrade Demo Workspace') &&
      agents.some((a) => a.name === 'Lead Bot') &&
      msgs.length === oldMsgCount &&
      settings.theme === 'light' &&
      settings.appIcon === 'dark',
      `msgCount=${msgs.length} (was ${oldMsgCount}), theme=${settings.theme}, appIcon=${settings.appIcon}, composerDraftBeforeUpgradeQuit='${draftBeforeQuit}'`);

    // Real secret decryption via running Kimia main process (safeStorage Keychain):
    const testNew = await newH.invoke('mcpTest', { mcpId });
    record('Legacy Keychain-encrypted MCP secret decrypts inside rebranded Kimia.app and mcpTest connects', testNew.result?.ok === true, `mcpTestOk=${testNew.result?.ok}, error=${testNew.result?.error || 'none'}`);

    fs.writeFileSync(expectedFile, SECRET_V2, { mode: 0o600 });
    await newH.invoke('mcpUpsert', {
      id: mcpId,
      name: 'Upgrade Keychain MCP',
      scope: 'global',
      projectId: null,
      transport: { type: 'stdio', command: '/bin/bash', args: ['-c', mcpCmd], env: { MCP_API_KEY: SECRET_V2 } },
    });
    const testRotated = await newH.invoke('mcpTest', { mcpId });
    record('Key rotation inside Kimia.app encrypts new secret and mcpTest decrypts it correctly', testRotated.result?.ok === true, `mcpTestOk=${testRotated.result?.ok}`);

    // Open the preserved conversation in real UI
    await newH.page.click('[data-testid="account-menu-btn"]');
    await newH.page.click('[data-testid="switch-workspace-menu-item"]');
    await newH.page.locator(`[data-testid="workspace-option"][data-project-id="${projectId}"]`).click();
    await newH.page.waitForTimeout(400);
    const rosterCount = await newH.page.locator('[data-testid="roster-entry"]').count();
    if (rosterCount === 0) await newH.page.reload();
    await newH.page.waitForSelector('[data-testid="roster-entry"]', { timeout: 10000 });
    await newH.page.locator('[data-testid="roster-entry"]').first().click();
    await newH.page.waitForTimeout(800);
    await newH.page.screenshot({ path: path.join(evidenceDir, 'kimia-packaged-after-upgrade.png') });

    // ---- 3. Packaged App Icon Dark / Light / System + Dock bitmap hash + restart persistence ----
    const uiThemeBefore = await newH.page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    const darkState = await newH.invoke('appIconSet', { mode: 'dark' });
    const lightState = await newH.invoke('appIconSet', { mode: 'light' });
    const sysLightState = await (async () => {
      await newH.invoke('appIconSet', { mode: 'system' });
      await newH.app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
      await sleep(350);
      return newH.invoke('appIconGetState');
    })();
    const sysDarkState = await (async () => {
      await newH.app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark'; });
      await sleep(350);
      return newH.invoke('appIconGetState');
    })();
    await newH.app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'system'; });

    const uiThemeStillDark = await newH.page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    record('Packaged Dock icon switches Dark ↔ Light via app.dock.setIcon with distinct real 1024px native bitmaps and independent UI theme',
      darkState.effective === 'dark' && lightState.effective === 'light' &&
      darkState.dockBitmapSha256.length === 64 &&
      darkState.dockBitmapSha256 !== lightState.dockBitmapSha256 &&
      sysLightState.effective === 'light' && sysLightState.dockBitmapSha256 === lightState.dockBitmapSha256 &&
      sysDarkState.effective === 'dark' && sysDarkState.dockBitmapSha256 === darkState.dockBitmapSha256 &&
      uiThemeStillDark === uiThemeBefore && lightState.dockImageSize.width === 1024,
      `darkHash=${darkState.dockBitmapSha256.slice(0, 12)} lightHash=${lightState.dockBitmapSha256.slice(0, 12)} sysLightMatch=${sysLightState.dockBitmapSha256 === lightState.dockBitmapSha256} sysDarkMatch=${sysDarkState.dockBitmapSha256 === darkState.dockBitmapSha256} uiTheme=${uiThemeStillDark}`);

    await newH.invoke('settingsUpdate', { patch: { theme: 'dark' } });
    await newH.invoke('appIconSet', { mode: 'light' });
    // Open settings General in packaged app for screenshot
    await newH.page.click('[data-testid="account-menu-btn"]');
    await newH.page.click('[data-testid="open-settings-item"]');
    await newH.page.click('.tab-btn:has-text("General")');
    await newH.page.waitForSelector('[data-testid="app-icon-picker"]');
    await newH.page.screenshot({ path: path.join(evidenceDir, 'kimia-packaged-app-icon-light.png') });

    await newH.page.click('.tab-btn:has-text("About")');
    await newH.page.waitForSelector('[data-testid="updates-card"]');
    await newH.page.screenshot({ path: path.join(evidenceDir, 'kimia-packaged-about-updates.png') });
    await quitCleanly(newH);
    const relaunched = await launchApp(newAppPath);
    try {
      const st = await relaunched.invoke('appIconGetState');
      record('App Icon choice (Light) is restored on full app relaunch before user interaction and reapplied to Dock bitmap',
        st.mode === 'light' && st.effective === 'light' && st.dockBitmapSha256 === lightState.dockBitmapSha256,
        `restoredMode=${st.mode}, hashMatch=${st.dockBitmapSha256 === lightState.dockBitmapSha256}`);

      // Unsigned signing state in packaged updater
      const upd = await relaunched.invoke('updatesGetState');
      record('Packaged Ad-hoc build reports truthful guided-replace install capability and mode',
        upd.installMode === 'guided-replace' && upd.canGuidedInstall === true,
        JSON.stringify({ installMode: upd.installMode, canGuidedInstall: upd.canGuidedInstall }));
    } finally {
      await quitCleanly(relaunched);
    }

    // Bundle default icon verification (Dark .icns in Info.plist + byte-identical to generated Dark ICNS)
    const appBundle = path.resolve(newAppPath, '..', '..', '..');
    const iconFile = execFileSync('defaults', ['read', path.join(appBundle, 'Contents/Info.plist'), 'CFBundleIconFile'], { encoding: 'utf8' }).trim();
    const icnsBundle = path.join(appBundle, 'Contents/Resources', iconFile.endsWith('.icns') ? iconFile : `${iconFile}.icns`);
    const h1 = execFileSync('shasum', ['-a', '256', icnsBundle], { encoding: 'utf8' }).split(' ')[0];
    const h2 = execFileSync('shasum', ['-a', '256', path.join(root, 'resources/icons/icon-dark.icns')], { encoding: 'utf8' }).split(' ')[0];
    record('Bundle default icon in Info.plist/Resources is Dark ICNS (iconutil standard) for Finder and first launch', iconFile === 'icon.icns' && h1 === h2, `CFBundleIconFile=${iconFile}, shaMatch=${h1 === h2}`);

    fs.writeFileSync(path.join(root, 'docs/validation/upgrade-and-icon-packaged-evidence.json'), JSON.stringify({
      testedAt: new Date().toISOString(),
      mode: `Real packaged Kimia upgrade ${oldVersion} -> ${expectedNewVersion} on real macOS Keychain safeStorage and real SQLite`,
      dockPixelScreenCapture: 'BLOCKED (host process has no macOS Screen Recording TCC grant; Dock verified via real app.dock.setIcon NativeImage byte hashes and bundle icon.icns)',
      passed: results.filter((r) => r.state === 'PASS').length,
      failed: results.filter((r) => r.state === 'FAIL').length,
      results,
    }, null, 2));
  } finally {
    await quitCleanly(newH).catch(() => {});
  }
} catch (err) {
  record('Fatal upgrade/icon packaged script error', false, err?.stack || String(err));
}

const failed = results.filter((r) => r.state === 'FAIL').length;
console.log(`\nUPGRADE & ICON PACKAGED SUMMARY: PASS=${results.length - failed} FAIL=${failed}`);
process.exit(failed > 0 ? 1 : 0);
