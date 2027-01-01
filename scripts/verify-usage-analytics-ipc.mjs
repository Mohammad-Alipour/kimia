import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const scriptRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const targetRoot = path.resolve(process.env.KB_VERIFY_ROOT || scriptRoot);
const expectBounded = process.env.KB_EXPECT_BOUNDED === '1';
const requireFromTarget = createRequire(path.join(targetRoot, 'package.json'));
const esbuild = requireFromTarget('esbuild');
const { _electron: electron } = requireFromTarget('playwright-core');

const electronBin = path.join(targetRoot, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const fakeCli = path.join(targetRoot, 'test/helpers/fake-kimi-cli.mjs');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p10-verify-'));
const targetPkgVersion = JSON.parse(fs.readFileSync(path.join(targetRoot, 'package.json'), 'utf8')).version;
const wrapperDir = path.join(work, 'wrapper-app');
fs.mkdirSync(wrapperDir, { recursive: true });
fs.writeFileSync(path.join(wrapperDir, 'package.json'), JSON.stringify({ name: 'kb-p10-verify', version: targetPkgVersion, private: true, type: 'module', main: 'wrapper.mjs' }), 'utf8');
fs.writeFileSync(path.join(wrapperDir, 'wrapper.mjs'), `import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { ipcMain, dialog } from 'electron';
import { DatabaseSync } from 'node:sqlite';
globalThis.__ipcByMethod = {};
globalThis.__usageSqlCount = 0;
globalThis.__exportDialogResult = null;
const origHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => origHandle(channel, async (event, ...args) => {
  if (channel === 'kb:invoke') {
    const m = typeof args[0] === 'string' ? args[0] : 'unknown';
    globalThis.__ipcByMethod[m] = (globalThis.__ipcByMethod[m] || 0) + 1;
  }
  try { return await listener(event, ...args); } catch (e) { console.error('KB_IPC_ERR_STACK', m, e && e.stack); throw e; }
});
const origShowSave = dialog.showSaveDialog.bind(dialog);
dialog.showSaveDialog = async (win, opts) => {
  if (globalThis.__exportDialogResult) return globalThis.__exportDialogResult;
  return origShowSave(win, opts);
};
const origPrepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql) {
  if (typeof sql === 'string' && /FROM usage_attempts/i.test(sql)) {
    globalThis.__usageSqlCount = (globalThis.__usageSqlCount || 0) + 1;
  }
  return origPrepare.call(this, sql);
};
await import(pathToFileURL(path.resolve(${JSON.stringify(targetRoot)}, 'dist/main/index.mjs')).href);
`, 'utf8');

const seedBundle = path.join(work, 'seed.mjs');
await esbuild.build({
  stdin: {
    resolveDir: targetRoot,
    loader: 'ts',
    contents: `
      import fs from 'node:fs';
      import crypto from 'node:crypto';
      import { AppDatabase } from '@kimi-bot/storage';
      const dataDir = process.argv[2];
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const db = new AppDatabase(dataDir + '/kimi-bot.sqlite');
      const ins = db.db.prepare(\`INSERT INTO usage_attempts (
        id, request_id, attempt_id, provider_id, requested_model, served_model, timestamp,
        status, usage_source, verification_level, input_tokens, output_tokens, total_tokens, created_at, updated_at
      ) VALUES (?, ?, '1', 'openai', 'gpt-test', 'gpt-test', ?, 'completed', 'provider_reported', 'verified', 10, 5, 15, ?, ?)\`);
      const base = Date.now() - 24 * 3600_000;
      db.tx(() => {
        for (let i = 0; i < 2000; i++) {
          const ts = new Date(base + i * 1000).toISOString();
          ins.run('seed-' + crypto.randomUUID(), 'req-' + i, ts, ts, ts);
        }
        db.db.prepare(\`INSERT INTO benchmark_runs (id, name, suite_version, status, config_json, total_cases, environment_note, started_at)
          VALUES ('brun-verify-p10', 'Synthetic Running Fixture', 'kimia-bench-v1.0', 'running', '{}', 4, 'synthetic fixture', ?)\`).run(new Date().toISOString());
      });
      db.close();
      console.log('SEEDED_OK');
    `,
  },
  outfile: seedBundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'silent',
});

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok) });
  console.log(`[${expectBounded ? (ok ? 'PASS' : 'FAIL') : 'INFO'}] ${name} — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  if (expectBounded && !ok) process.exitCode = 1;
};

const dataDir = path.join(work, 'data');
execFileSync(process.execPath, [seedBundle, dataDir], { cwd: targetRoot, encoding: 'utf8' });

const app = await electron.launch({
  executablePath: electronBin,
  args: [wrapperDir],
  env: {
    ...process.env,
    KIMI_BOT_DATA_DIR: dataDir,
    KIMI_BOT_KIMI_PATH: fakeCli,
    KIMI_BOT_SPEECH_HELPER_PATH: path.join(targetRoot, 'test/helpers/fake-speech-helper.mjs'),
    KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
    KIMI_BOT_NO_LIVE_PROVIDER: '1',
    KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
  },
  timeout: 45000,
});
app.process().stderr?.on('data', (d) => { const t = String(d); if (t.includes('KB_IPC_ERR_STACK') || t.includes('TypeError')) process.stderr.write(t); });
app.process().stdout?.on('data', (d) => { const t = String(d); if (t.includes('KB_IPC_ERR_STACK') || t.includes('Error')) process.stderr.write(t); });

try {
  const page = await app.firstWindow({ timeout: 25000 });
  await page.waitForSelector('[data-testid="app-shell"]', { timeout: 25000 });
  await page.waitForTimeout(600);

  const resetCounters = () => app.evaluate(() => {
    globalThis.__ipcByMethod = {};
    globalThis.__usageSqlCount = 0;
  });
  const getCounters = () => app.evaluate(() => ({ ipc: globalThis.__ipcByMethod || {}, usageSql: globalThis.__usageSqlCount || 0 }));

  // Open Settings -> Usage (accounts default tab)
  const settingsVisible = await page.locator('[data-testid="settings-sidebar-nav"]').isVisible().catch(() => false);
  if (!settingsVisible) {
    await page.click('[data-testid="account-menu-btn"]');
    await page.click('[data-testid="open-settings-item"]');
    await page.waitForSelector('[data-testid="settings-sidebar-nav"]');
  }
  await resetCounters();
  await page.click('[data-testid="settings-nav-usage"]');
  await page.waitForSelector('[data-testid="insights-accounts"]');
  await page.waitForTimeout(1200);
  const openUsageIpc = (await getCounters()).ipc;
  record('Open Usage default (accounts) tab analytics/overview calls = 0', !openUsageIpc.insightsUsageAnalytics, { delta: Object.fromEntries(Object.entries(openUsageIpc).filter(([k]) => k.startsWith('insights'))) });

  // Switch to Activity (usage) tab first time
  await resetCounters();
  await page.click('[data-testid="insights-tab-usage"]');
  await page.waitForSelector('[data-testid="insights-usage"]', { timeout: 15000 });
  await page.waitForTimeout(600);
  const firstUsageIpc = (await getCounters()).ipc;
  record('First Activity tab analytics/overview/attempts calls', true, Object.fromEntries(Object.entries(firstUsageIpc).filter(([k]) => k.startsWith('insights'))));

  // Switch away and revisit without filter change -> cached matching summary reused on branch
  await page.click('[data-testid="insights-tab-benchmarks"]');
  await page.waitForSelector('[data-testid="insights-benchmarks"]');
  await page.waitForTimeout(500);
  await resetCounters();
  await page.click('[data-testid="insights-tab-usage"]');
  await page.waitForTimeout(900);
  const revisitIpc = (await getCounters()).ipc;
  record('Revisit unchanged Activity tab insightsUsageAnalytics calls', (revisitIpc.insightsUsageAnalytics || 0) === 0, { insightsUsageAnalytics: revisitIpc.insightsUsageAnalytics || 0 });

  // Benchmark-only polling: flip fixture run to running AFTER startup recovery, then load benchmarks tab.
  const liveDb = new DatabaseSync(path.join(dataDir, 'kimi-bot.sqlite'));
  liveDb.exec('PRAGMA busy_timeout = 5000');
  liveDb.prepare("UPDATE benchmark_runs SET status = 'running', finished_at = NULL WHERE id = 'brun-verify-p10'").run();
  liveDb.close();
  if (process.env.KB_RELOAD_FOR_POLL === '1') {
    await page.reload({ timeout: 25000 });
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 20000 });
    await page.waitForTimeout(1000);
    const navOk = await page.locator('[data-testid="settings-sidebar-nav"]').isVisible().catch(() => false);
    if (!navOk) {
      await page.click('[data-testid="account-menu-btn"]');
      await page.click('[data-testid="open-settings-item"]');
      await page.waitForSelector('[data-testid="settings-sidebar-nav"]');
    }
    await page.click('[data-testid="settings-nav-usage"]');
    await page.waitForSelector('[data-testid="insights-accounts"]');
  }
  await page.click('[data-testid="insights-tab-accounts"]');
  await page.waitForTimeout(400);
  await page.click('[data-testid="insights-tab-benchmarks"]');
  await page.waitForSelector('[data-testid="insights-benchmarks"]');
  await page.waitForTimeout(700);
  await resetCounters();
  await page.waitForTimeout(3500);
  const pollIpc = (await getCounters()).ipc;
  const fullRefreshDuringPoll = (pollIpc.insightsUsageAnalytics || 0) + (pollIpc.insightsOverview || 0) + (pollIpc.insightsAccountsAndLimits || 0);
  record('Benchmark-only polling narrow (runsList>=2, full analytics refreshes=0)', (pollIpc.insightsBenchmarkRunsList || 0) >= 2 && fullRefreshDuringPoll === 0, {
    runsList: pollIpc.insightsBenchmarkRunsList || 0, fullRefreshDuringPoll, usageAnalytics: pollIpc.insightsUsageAnalytics || 0,
  });

  // Cancel save dialog on real CSV export -> zero export SQL queries
  await page.click('[data-testid="insights-tab-usage"]');
  await page.waitForSelector('[data-testid="insights-usage"]');
  await page.waitForTimeout(400);
  await app.evaluate(() => {
    globalThis.__exportDialogResult = { canceled: true };
    globalThis.__usageSqlCount = 0;
    globalThis.__ipcByMethod = {};
  });
  await page.locator('[data-testid="insights-usage"] button', { hasText: 'CSV' }).first().click();
  await page.waitForTimeout(1200);
  const cancelRes = await getCounters();
  record('Cancelled export save dialog executes ZERO usage export queries', cancelRes.usageSql === 0 && (cancelRes.ipc.insightsExportUsage || 0) === 1, {
    exportIpcCalls: cancelRes.ipc.insightsExportUsage || 0, usageSqlStatements: cancelRes.usageSql,
  });

  // Confirm save dialog -> streams file to temp then atomically publishes
  const exportFile = path.join(work, 'confirmed-export.csv');
  await app.evaluate((_electron, p) => {
    globalThis.__exportDialogResult = { canceled: false, filePath: p };
    globalThis.__usageSqlCount = 0;
  }, exportFile);
  await page.locator('[data-testid="insights-usage"] button', { hasText: 'CSV' }).first().click();
  await page.waitForTimeout(2000);
  const toastText = await page.locator('[data-testid="app-toast"]').textContent().catch(() => null);
  console.log('Confirm export toast:', toastText);
  const deadline = Date.now() + 15000;
  let size = 0;
  while (Date.now() < deadline) {
    if (fs.existsSync(exportFile)) {
      size = fs.statSync(exportFile).size;
      if (size > 1000) break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  await page.waitForTimeout(500);
  const lines = size > 0 ? fs.readFileSync(exportFile, 'utf8').trim().split('\n') : [];
  const confirmCounters = await getCounters();
  record('Confirmed export streams complete CSV (header + >=2000 rows, no leftover .partial)', lines.length >= 2001 && !fs.readdirSync(work).some((f) => f.includes('.partial-')), {
    csvLines: lines.length, exportSqlStatementsAfterConfirm: confirmCounters.usageSql, firstLine: (lines[0] || '').slice(0, 60),
  });
} finally {
  await app.close().catch(() => undefined);
  try {
    const verifyDb = new DatabaseSync(path.join(dataDir, 'kimi-bot.sqlite'), { readOnly: true });
    void verifyDb;
    verifyDb.close();
  } catch { /* ignore */ }
  fs.rmSync(work, { recursive: true, force: true });
}
