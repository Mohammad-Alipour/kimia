import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const electronBin = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const fakeCli = path.join(root, 'test/helpers/fake-kimi-cli.mjs');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-restore-data-'));
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-restore-ws-'));
const customOut = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-restore-custom-'));

execFileSync('git', ['init', '-b', 'main'], { cwd: ws });
execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: ws });
execFileSync('git', ['config', 'user.name', 'Restore Fixture'], { cwd: ws });
fs.writeFileSync(path.join(ws, 'README.md'), '# Restore fixture workspace\n');
execFileSync('git', ['add', 'README.md'], { cwd: ws });
execFileSync('git', ['commit', '-m', 'init'], { cwd: ws });

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

let app = null;

async function launchOnDataDir() {
  const launched = await electron.launch({
    executablePath: electronBin,
    args: [root],
    env: {
      ...process.env,
      KIMI_BOT_DATA_DIR: dataDir,
      KIMI_BOT_KIMI_PATH: fakeCli,
      KIMI_BOT_SPEECH_HELPER_PATH: path.join(root, 'test/helpers/fake-speech-helper.mjs'),
      KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
      KIMI_BOT_NO_LIVE_PROVIDER: '1',
      KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
    },
    timeout: 30000,
  });
  const page = await launched.firstWindow({ timeout: 25000 });
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 25000 });
  const invoke = (method, payload = {}) => page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);
  return { launched, page, invoke };
}

async function closeCleanly(launched) {
  if (!launched) return;
  try { await Promise.race([launched.close(), new Promise((r) => setTimeout(r, 8000))]); } catch { /* ignore */ }
  try { launched.process().kill('SIGKILL'); } catch { /* already exited */ }
}

let exitCode = 0;
try {
  // Run 1: real Electron main IPC checks with controlled app.relaunch/app.exit interception.
  const run1 = await launchOnDataDir();
  app = run1.launched;
  const invoke = run1.invoke;

  await app.evaluate(({ app: eApp }) => {
    globalThis.__relaunchCalls = 0;
    globalThis.__exitCalls = [];
    eApp.relaunch = () => { globalThis.__relaunchCalls += 1; };
    eApp.exit = (code) => { globalThis.__exitCalls.push(code); };
  });
  const relaunchInfo = () => app.evaluate(() => ({ relaunchCalls: globalThis.__relaunchCalls, exitCalls: globalThis.__exitCalls }));

  try {
    await invoke('projectCreate', { path: ws, name: 'ProjectBeforeBackup' });
    const backupsBefore = await invoke('appListBackups');
    const countBefore = backupsBefore.length;

    // 1. Cancelled folder picker via real IPC returns cancelled outcome and writes no file.
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [], bookmarks: [] });
    });
    const cancelRes = await invoke('appCreateBackup', {});
    const afterCancelBackups = await invoke('appListBackups');
    assert(cancelRes && cancelRes.outcome === 'cancelled' && cancelRes.canceled === true && cancelRes.path === '', `unexpected cancel result ${JSON.stringify(cancelRes)}`);
    assert(afterCancelBackups.length === countBefore, 'cancelled picker must not write a backup file');
    record('Real IPC cancelled backup folder picker returns cancelled outcome without writing files', true);

    // 2. Explicit default-location action bypasses picker; custom folder picker writes chosen folder.
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => { throw new Error('dialog should not open for default-location action'); };
    });
    const defBk = await invoke('appCreateBackup', { useDefaultLocation: true });
    assert(defBk.outcome === 'completed' && fs.existsSync(defBk.path), 'default-location backup created');
    assert(defBk.sha256.length === 64 && defBk.sizeBytes > 1000, 'streaming sha256 and size returned');
    record('Real IPC useDefaultLocation creates backup in default folder without opening picker', true);

    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder], bookmarks: [] });
    }, customOut);
    const customBk = await invoke('appCreateBackup', {});
    assert(path.dirname(customBk.path) === fs.realpathSync(customOut) && fs.existsSync(customBk.path), 'custom folder picker wrote to selected folder');
    record('Real IPC custom folder picker writes backup to chosen folder', true);

    // 3. Invalid restore preflight rejects, schedules NO relaunch, and leaves running app usable via IPC.
    const badFile = path.join(dataDir, 'invalid-restore-source.sqlite');
    fs.writeFileSync(badFile, Buffer.alloc(8192, 0x37));
    const dryBad = await invoke('appDryRunRestore', { backupPath: badFile });
    assert(dryBad.ok === false, 'dry-run reports ok=false for non-SQLite source');
    const badRestoreMsg = await run1.page.evaluate(async (p) => {
      try { await window.kimiBot.invoke('appRestoreBackup', { backupPath: p, confirmed: true }); return 'NOT_REJECTED'; } catch (e) { return String(e?.message || e); }
    }, badFile);
    assert(badRestoreMsg !== 'NOT_REJECTED', 'corrupt restore source must be rejected');
    await new Promise((r) => setTimeout(r, 1000)); // longer than 800ms relaunch timer
    const riAfterBad = await relaunchInfo();
    assert(riAfterBad.relaunchCalls === 0 && riAfterBad.exitCalls.length === 0, `relaunch must NOT be scheduled on failed preflight: ${JSON.stringify(riAfterBad)}`);
    const projectsAfterBad = await invoke('projectsList');
    assert(projectsAfterBad.some((p) => p.name === 'ProjectBeforeBackup'), 'original project still present after failed restore');
    const ws2 = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-e2e-restore-ws2-'));
    execFileSync('git', ['init', '-b', 'main'], { cwd: ws2 });
    const createdAfterFail = await invoke('projectCreate', { path: ws2, name: 'ProjectCreatedAfterFailedRestore' });
    assert(Boolean(createdAfterFail?.id), 'live app can still create projects after failed preflight');
    record('Failed restore preflight schedules no relaunch and leaves running Electron app fully usable over IPC', true);

    // 4. Successful restore schedules relaunch only after success; real process restart sees restored DB and verified safety backup.
    const resOk = await invoke('appRestoreBackup', { backupPath: defBk.path, confirmed: true });
    assert(resOk.restored === true && resOk.relaunchRequired === true, `restore result: ${JSON.stringify(resOk)}`);
    await new Promise((r) => setTimeout(r, 1100));
    const riAfterOk = await relaunchInfo();
    assert(riAfterOk.relaunchCalls === 1 && riAfterOk.exitCalls.includes(0), `relaunch scheduled once after success: ${JSON.stringify(riAfterOk)}`);
    record('Successful restore IPC schedules app.relaunch and app.exit only after success', true);

    await closeCleanly(app);
    app = null;

    // 5. Real new Electron process on same profile: restored DB, safety backup present, no leftover staging/journal files.
    const run2 = await launchOnDataDir();
    app = run2.launched;
    const invoke2 = run2.invoke;
    const names = (await invoke2('projectsList')).map((p) => p.name).sort();
    assert(names.length === 1 && names[0] === 'ProjectBeforeBackup', `restored DB project list mismatch: ${JSON.stringify(names)}`);
    const backupsAfter = await invoke2('appListBackups');
    const safety = backupsAfter.filter((b) => b.name.startsWith('pre-restore-'));
    assert(safety.length >= 1, 'pre-restore safety backup retained in backups list');
    const safetyReport = await invoke2('appDryRunRestore', { backupPath: safety[0].path });
    assert(safetyReport.ok === true && safetyReport.counts.projects === 2, `safety backup holds exact pre-restore projects (before-backup + created-after-failed-preflight): ${JSON.stringify(safetyReport.counts)}`);
    assert(!fs.existsSync(path.join(dataDir, '.kb-restore-work')), 'restore-work staging directory removed');
    assert(!fs.existsSync(path.join(dataDir, 'kimi-bot.sqlite.restore-candidate')), 'candidate swap file removed');
    record('After real Electron process restart, restored DB is active and pre-restore safety backup verifies cleanly', true);
    await closeCleanly(app);
    app = null;
  } catch (err) {
    record('Isolated Electron restore/relaunch scenario failed', false, String(err?.stack || err).slice(0, 500));
  } finally {
    await closeCleanly(app);
  }
} finally {
  try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* ignore */ }
  try { fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5 }); } catch { /* ignore */ }
  try { fs.rmSync(customOut, { recursive: true, force: true, maxRetries: 5 }); } catch { /* ignore */ }
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\nRESTORE_RELAUNCH_SUMMARY: PASS=${results.filter((r) => r.ok).length} FAIL=${failed}`);
if (failed > 0) exitCode = 1;
process.exit(exitCode);
