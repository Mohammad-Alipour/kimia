import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { renderCask } from './update-homebrew-cask.mjs';
import { sha256FileHex } from './release-signing.mjs';

/**
 * Real Homebrew install & upgrade test using a temporary local tap and local DMGs (file:// URLs).
 * - Uses isolated --appdir outside /Applications and removes test cask + untaps afterwards.
 * - NEVER passes --no-quarantine, never runs xattr strip or Gatekeeper bypass, sets HOMEBREW_NO_AUTOREMOVE=1
 *   so unrelated user formulae are never auto-removed and leaves Homebrew API defaults on (no homebrew-core clone).
 * - Separately launches the same real packaged bundle placed in a Caskroom/<ver>/ directory layout (without
 *   Homebrew-added quarantine so macOS does not block exec before main runs) to verify internal updater non-conflict.
 * - Does NOT claim the remote command `brew install --cask mohammad-alipour/tap/kimia` works before public tap exists.
 */
process.on('unhandledRejection', (err) => {
  console.log(`[non-fatal unhandled rejection captured by test harness] ${String(err?.message || err).slice(0, 200)}`);
});

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const results = [];
const sanitize = (s) => String(s ?? '').replaceAll(os.homedir(), '/Users/example-dev');
function record(name, pass, detail = '', meta = {}) {
  results.push({ name, state: pass ? 'PASS' : 'FAIL', detail: sanitize(detail).slice(0, 1000), ...meta });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${sanitize(detail).slice(0, 260)}` : ''}`);
}

const run = (cmd, args, opts = {}) => {
  const env = {
    ...process.env,
    HOMEBREW_NO_AUTO_UPDATE: '1',
    HOMEBREW_NO_AUTOREMOVE: '1',
    HOMEBREW_NO_ANALYTICS: '1',
    ...opts.env,
  };
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: opts.timeoutMs || 180_000, cwd: opts.cwd, ...opts.spawnOpts, env });
  return { status: r.status, out: `${r.stdout || ''}\n${r.stderr || ''}` };
};

const beforeTaps = run('brew', ['tap']).out.trim().split('\n').filter(Boolean).sort();
const tapName = 'mohammad-alipour/tap';
const localTapSrc = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-brew-tap-src-'));
const appdir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-brew-appdir-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-brew-data-'));
const caskroomLayoutRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-caskroom-layout-'));
const fakeCli = path.join(root, 'test/helpers/fake-kimi-cli.mjs');

const gitCommit = (msg) => {
  run('git', ['add', '.'], { cwd: localTapSrc });
  run('git', ['-c', 'user.email=brew-test@example.com', '-c', 'user.name=Local Tap Test', 'commit', '-q', '-m', msg], { cwd: localTapSrc });
};

const writeLocalCask = (version, dmgPath) => {
  const ruby = renderCask({ version, arm64Sha: sha256FileHex(dmgPath), x64Sha: sha256FileHex(dmgPath), urlTemplate: `file://${dmgPath}` });
  fs.mkdirSync(path.join(localTapSrc, 'Casks'), { recursive: true });
  fs.writeFileSync(path.join(localTapSrc, 'Casks', 'kimia.rb'), ruby);
};

writeLocalCask('0.3.0', path.join(root, 'release', 'Kimia-0.3.0-arm64.dmg'));
fs.writeFileSync(path.join(localTapSrc, 'README.md'), 'Local test tap for Kimia cask verification\n');
run('git', ['init', '-q', '-b', 'main'], { cwd: localTapSrc });
gitCommit('Add kimia 0.3.0 local test cask');

let cleanupApp = null;
try {
  const tapRes = run('brew', ['tap', tapName, localTapSrc]);
  record('Local Homebrew tap registered with brew tap', tapRes.status === 0, tapRes.out.slice(-300));
  if (tapRes.status !== 0) throw new Error(`brew tap failed: ${tapRes.out.slice(-500)}`);

  const installRes = run('brew', ['install', '--cask', `${tapName}/kimia`, '--appdir', appdir]);
  const installedLink = path.join(appdir, 'Kimia.app');
  const brewPrefix = run('brew', ['--prefix']).out.trim();
  const caskroomLink = path.join(brewPrefix, 'Caskroom', 'kimia', '0.3.0', 'Kimia.app');
  const installedReal = fs.existsSync(installedLink) ? fs.realpathSync(installedLink) : '';
  const caskroomPointsToApp = fs.existsSync(caskroomLink) && fs.realpathSync(caskroomLink) === installedReal;
  record('Real brew install --cask from local tap installs Kimia.app into isolated appdir tracked by Caskroom', installRes.status === 0 && fs.existsSync(installedLink) && caskroomPointsToApp, `exit=${installRes.status}, caskroomSymlinkMatches=${caskroomPointsToApp}`, { detailTail: installRes.out.slice(-300) });
  if (installRes.status !== 0 || !caskroomPointsToApp) throw new Error(`brew install failed: ${installRes.out.slice(-600)}`);

  const xattrOut = run('xattr', [installedReal]).out;
  const spctl = run('spctl', ['--assess', '--type', 'execute', '-vv', installedReal]);
  const verBefore = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(installedReal, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  const sigVerify = run('codesign', ['--verify', '--deep', '--strict', installedReal]);
  record('Homebrew cask keeps macOS quarantine attribute and Gatekeeper policy is NOT bypassed (Ad-hoc rejected by spctl, codesign seal valid)', xattrOut.includes('com.apple.quarantine') && spctl.status !== 0 && spctl.out.includes('rejected') && sigVerify.status === 0 && verBefore === '0.3.0', `quarantinePresent=${xattrOut.includes('com.apple.quarantine')}, spctlExit=${spctl.status}, codesignExit=${sigVerify.status}, version=${verBefore}`);

  // Real packaged app in a Caskroom directory layout (without Homebrew-added quarantine; local build only, no xattr strip)
  const layoutApp = path.join(caskroomLayoutRoot, 'Caskroom', 'kimia', '0.3.0', 'Kimia.app');
  fs.mkdirSync(path.dirname(layoutApp), { recursive: true });
  const ditto = run('/usr/bin/ditto', [path.join(root, 'release', 'mac-arm64', 'Kimia.app'), layoutApp]);
  if (ditto.status !== 0) throw new Error('Failed to copy real built app into Caskroom layout');
  const exeInLayout = path.join(layoutApp, 'Contents/MacOS/Kimia');
  const shaBefore = sha256FileHex(exeInLayout);

  const app = await electron.launch({
    executablePath: exeInLayout,
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: os.homedir(), LANG: 'en_US.UTF-8',
      KIMI_BOT_DATA_DIR: dataDir, KIMI_BOT_KIMI_PATH: fakeCli, KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1', KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
      NODE_OPTIONS: '--dns-result-order=ipv4first',
    },
    timeout: 35000,
  });
  cleanupApp = app;
  const page = await app.firstWindow({ timeout: 25000 });
  await page.waitForSelector('[data-testid="sidebar"]');
  const invoke = (m, p = {}) => page.evaluate(([m, pl]) => window.kimiBot.invoke(m, pl), [m, p]);
  const uState = await invoke('updatesGetState');
  const installRefusal = await invoke('updatesRestartAndInstall');
  const dlRefusal = await invoke('updatesDownload');

  await page.click('[data-testid="account-menu-btn"]');
  await page.click('[data-testid="open-updates-item"]');
  await page.waitForSelector('[data-testid="homebrew-update-panel"]');
  await page.click('[data-testid="updates-copy-brew-btn"]');
  await page.waitForTimeout(300);
  const clipText = await app.evaluate(({ clipboard }) => clipboard.readText());
  await page.screenshot({ path: path.join(root, 'docs/validation/evidence/homebrew-updates-panel.png') });

  const shaAfter = sha256FileHex(exeInLayout);
  await app.close();
  cleanupApp = null;

  record('Packaged app in Caskroom layout enters Homebrew-managed mode and internal updater never replaces or modifies app files (no conflict)', uState.isHomebrewInstall === true && uState.installMode === 'homebrew-managed' && uState.canGuidedInstall === false && installRefusal.ok === false && installRefusal.code === 'GUIDED_INSTALL_UNAVAILABLE' && dlRefusal.status !== 'downloaded' && shaAfter === shaBefore, JSON.stringify({ mode: uState.installMode, canGuided: uState.canGuidedInstall, refusalCode: installRefusal.code, binaryShaUnchanged: shaAfter === shaBefore }));
  record('Homebrew Copy brew upgrade command button writes exact command to system clipboard and renders real UI panel', clipText === 'brew upgrade --cask mohammad-alipour/tap/kimia', `clipboard="${clipText}"`);

  // Real brew upgrade via local tap from 0.3.0 to 0.3.1
  writeLocalCask('0.3.1', '/tmp/kimia-v031/Kimia-0.3.1-arm64.dmg');
  gitCommit('Bump kimia local test cask to 0.3.1');
  const tapInfo = run('brew', ['--repository', tapName]).out.trim();
  run('git', ['fetch', 'origin'], { cwd: tapInfo });
  run('git', ['reset', '--hard', 'origin/main'], { cwd: tapInfo });

  const upgradeRes = run('brew', ['upgrade', '--cask', `${tapName}/kimia`, '--appdir', appdir]);
  const resolvedAfterUpgrade = fs.existsSync(installedLink) ? fs.realpathSync(installedLink) : '';
  const verAfterUpgrade = resolvedAfterUpgrade ? execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(resolvedAfterUpgrade, 'Contents/Info.plist')], { encoding: 'utf8' }).trim() : '';
  const caskroom031 = path.join(brewPrefix, 'Caskroom', 'kimia', '0.3.1', 'Kimia.app');
  const caskroom030Gone = !fs.existsSync(path.join(brewPrefix, 'Caskroom', 'kimia', '0.3.0'));
  const caskroom031Matches = fs.existsSync(caskroom031) && fs.realpathSync(caskroom031) === resolvedAfterUpgrade;
  record('Real brew upgrade --cask upgrades Kimia installation from 0.3.0 to 0.3.1 and updates Caskroom links cleanly', upgradeRes.status === 0 && verAfterUpgrade === '0.3.1' && verBefore === '0.3.0' && caskroom030Gone && caskroom031Matches, `exit=${upgradeRes.status}, before=${verBefore}, after=${verAfterUpgrade}, oldCaskroomRemoved=${caskroom030Gone}, newCaskroomSymlinkMatches=${caskroom031Matches}`, { detailTail: upgradeRes.out.slice(-300) });
} catch (err) {
  record('Homebrew local test harness fatal error', false, err?.stack || String(err));
} finally {
  try { if (cleanupApp) await cleanupApp.close(); } catch {}
  const uninstall = run('brew', ['uninstall', '--cask', 'kimia', '--force'], { timeoutMs: 90000 });
  const brewPrefix = run('brew', ['--prefix']).out.trim();
  const caskroomDirGone = !fs.existsSync(path.join(brewPrefix, 'Caskroom', 'kimia')) && !fs.existsSync(path.join(appdir, 'Kimia.app'));
  run('brew', ['untap', tapName, '--force'], { timeoutMs: 60000 });
  const afterTaps = run('brew', ['tap']).out.trim().split('\n').filter(Boolean).sort();
  const tapListRestored = JSON.stringify(beforeTaps) === JSON.stringify(afterTaps);
  record('Cleanup restores Homebrew state (test cask uninstalled, Caskroom removed, test tap untapped, tap list identical to before)', (uninstall.status === 0 || caskroomDirGone) && caskroomDirGone && tapListRestored, `uninstallExit=${uninstall.status}, caskroomAndAppRemoved=${caskroomDirGone}, tapListRestored=${tapListRestored}`);

  try { fs.rmSync(localTapSrc, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(appdir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(caskroomLayoutRoot, { recursive: true, force: true }); } catch {}

  const passed = results.filter((r) => r.state === 'PASS').length;
  const failed = results.filter((r) => r.state === 'FAIL').length;
  fs.writeFileSync(path.join(root, 'docs/validation/homebrew-local-evidence.json'), JSON.stringify({
    testedAt: new Date().toISOString(),
    scope: 'Real brew install --cask and brew upgrade --cask from temporary local tap using local file:// DMGs, isolated --appdir, real Caskroom symlinks, Gatekeeper quarantine preserved (spctl rejects Ad-hoc without user Open Anyway, never bypassed), non-conflict updater behavior verified on identical local build in Caskroom layout. Remote public tap brew install --cask mohammad-alipour/tap/kimia NOT claimed operational until public homebrew-tap repo and public release exist.',
    passed, failed, results,
  }, null, 2));
  console.log(`\nHOMEBREW LOCAL SUMMARY: PASS=${passed} FAIL=${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}
