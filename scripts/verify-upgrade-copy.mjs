#!/usr/bin/env node
// Verifies upgrading a real 0.4.0 database to a packaged Preview app WITHOUT touching source data.
// - Pure file copy of SQLite + WAL/SHM into a temp dir, then SQLite .backup consolidation.
// - Never runs SQL against the source database; never logs row contents, only table row counts.
// - Deletes the temporary personal-data copy on exit.

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const sourceDataDir = path.resolve(arg('--source-data-dir', ''));
const appBundle = path.resolve(arg('--app', '/Users/mohammadalipour/Applications/Kimia-0.5-Preview.app'));
const outJson = path.resolve(arg('--out', 'docs/validation/upgrade-0.4.0-to-0.5.0.json'));
if (!sourceDataDir || !fs.existsSync(path.join(sourceDataDir, 'kimi-bot.sqlite'))) {
  console.error('Missing --source-data-dir containing kimi-bot.sqlite');
  process.exit(2);
}

const exe = path.join(appBundle, 'Contents/MacOS/Kimia');
const appVersion = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(appBundle, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-upgrade-verify-'));
const copiedRawDir = path.join(tmpRoot, 'raw-copy');
const targetDataDir = path.join(tmpRoot, 'target-data');
fs.mkdirSync(copiedRawDir, { recursive: true });
fs.mkdirSync(targetDataDir, { recursive: true });
if (path.resolve(sourceDataDir) === path.resolve(targetDataDir)) {
  throw new Error('Refusing in-place upgrade: target must be an isolated copy');
}

function cleanupSync() {
  try { execFileSync('pkill', ['-9', '-f', tmpRoot], { stdio: 'ignore' }); } catch {}
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
}
process.on('exit', cleanupSync);

const srcStatBefore = fs.statSync(path.join(sourceDataDir, 'kimi-bot.sqlite'));
for (const ext of ['', '-wal', '-shm']) {
  const src = path.join(sourceDataDir, `kimi-bot.sqlite${ext}`);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(copiedRawDir, `kimi-bot.sqlite${ext}`));
}
const rawCopyDb = path.join(copiedRawDir, 'kimi-bot.sqlite');
const cleanDb = path.join(targetDataDir, 'kimi-bot.sqlite');
execFileSync('sqlite3', [rawCopyDb, '.timeout 10000', `.backup '${cleanDb}'`], { stdio: 'inherit' });

function tableCounts(dbPath) {
  const tables = execFileSync('sqlite3', [dbPath, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';"], { encoding: 'utf8' })
    .split('\n').map((s) => s.trim()).filter((n) => n && !n.startsWith('sqlite_'));
  const out = {};
  for (const t of tables) {
    if (!/^[A-Za-z0-9_]+$/.test(t)) continue;
    out[t] = Number(execFileSync('sqlite3', [dbPath, `SELECT COUNT(*) FROM "${t}";`], { encoding: 'utf8' }).trim());
  }
  return out;
}

function hashTableContents(dbPath, tableName) {
  try {
    const exists = execFileSync('sqlite3', [dbPath, `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='${tableName}';`], { encoding: 'utf8' }).trim();
    if (exists !== '1') return null;
    const dump = execFileSync('sqlite3', [dbPath, '-json', `SELECT * FROM "${tableName}" ORDER BY 1;`], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
    return crypto.createHash('sha256').update(dump).digest('hex');
  } catch {
    return null;
  }
}

const CONTENT_TABLES = ['projects', 'agents', 'conversations', 'messages', 'secret_blobs'];
const schemaBefore = Number(execFileSync('sqlite3', [cleanDb, 'SELECT COALESCE(MAX(version), 0) FROM schema_migrations;'], { encoding: 'utf8' }).trim());
const beforeCounts = tableCounts(cleanDb);
const beforeContentHashes = Object.fromEntries(CONTENT_TABLES.map((t) => [t, hashTableContents(cleanDb, t)]));

let app = null;
const summary = {
  appVersion,
  sourceAppVersion: arg('--source-version', '0.4.0'),
  keychainMode: 'Chromium --use-mock-keychain (isolated in-memory test keychain; real macOS Keychain and user login item untouched)',
  note: 'Encrypted secret blobs (ciphertext refs) are preserved byte-for-byte in SQLite; decrypting legacy real-Keychain ciphertexts under mock keychain is intentionally not attempted.',
  schemaBefore,
  schemaAfter: null,
  dataLossTables: [],
  beforeCountsSubset: {},
  afterCountsSubset: {},
  status: 'FAIL',
};

try {
  app = await electron.launch({
    executablePath: exe,
    args: ['--use-mock-keychain', `--kimia-data-dir=${targetDataDir}`],
    env: {
      ...process.env,
      KIMI_BOT_DATA_DIR: targetDataDir,
      KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
    },
    timeout: 45_000,
  });
  const page = await app.firstWindow({ timeout: 45_000 });
  await page.waitForFunction(() => Boolean(window.kimiBot && window.kimiBot.invoke), null, { timeout: 45_000 });

  let settings = null;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      settings = await page.evaluate(() => window.kimiBot.invoke('settingsGet', {}));
      if (settings && typeof settings === 'object') break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!settings) throw new Error('Preview settingsGet did not become available within 60s');

  const conns = await page.evaluate(() => window.kimiBot.invoke('providersListConnections', {}));
  summary.hasBuiltinKimiConnection = Array.isArray(conns) && conns.some((c) => c.isBuiltin);
  summary.settingsThemeAfter = settings.theme;
  summary.settingsLanguageAfter = settings.language;

  // Close app cleanly before inspecting offline SQLite.
  await app.close({ timeout: 20_000 }).catch(() => undefined);
  app = null;
  cleanupProcessesOnly();

  const afterCounts = tableCounts(cleanDb);
  const schemaAfter = Number(execFileSync('sqlite3', [cleanDb, 'SELECT COALESCE(MAX(version), 0) FROM schema_migrations;'], { encoding: 'utf8' }).trim());
  summary.schemaAfter = schemaAfter;

  for (const [t, before] of Object.entries(beforeCounts)) {
    if (['schema_migrations'].includes(t)) continue;
    const after = afterCounts[t] ?? 0;
    if (after < before) summary.dataLossTables.push({ table: t, before, after });
  }
  for (const key of ['projects', 'agents', 'conversations', 'messages', 'memory_entries', 'mcp_servers', 'repositories', 'skills', 'tasks', 'engine_sessions']) {
    if (key in beforeCounts) {
      summary.beforeCountsSubset[key] = beforeCounts[key];
      summary.afterCountsSubset[key] = afterCounts[key] ?? 0;
    }
  }

  const srcStatAfter = fs.statSync(path.join(sourceDataDir, 'kimi-bot.sqlite'));
  const expectedSchemaArg = Number(arg('--expected-schema', String(schemaBefore)));
  const integrity = execFileSync('sqlite3', [cleanDb, 'PRAGMA integrity_check;'], { encoding: 'utf8' }).trim();
  const afterContentHashes = Object.fromEntries(CONTENT_TABLES.map((t) => [t, hashTableContents(cleanDb, t)]));
  const contentMismatches = CONTENT_TABLES.filter((t) => beforeContentHashes[t] !== null && beforeContentHashes[t] !== afterContentHashes[t]);
  summary.integrityCheck = integrity;
  summary.contentHashesMatch = contentMismatches.length === 0;
  summary.contentMismatches = contentMismatches;
  summary.sourceMtimeUnchanged = srcStatBefore.mtimeMs === srcStatAfter.mtimeMs;
  summary.expectedSchema = expectedSchemaArg;
  summary.schemaValid = schemaAfter === expectedSchemaArg && schemaAfter >= schemaBefore;
  if (summary.sourceMtimeUnchanged && summary.schemaValid && integrity === 'ok' && summary.contentHashesMatch && summary.dataLossTables.length === 0 && summary.hasBuiltinKimiConnection) {
    summary.status = 'PASS';
  }
  fs.writeFileSync(outJson, JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({ status: summary.status, appVersion, schemaBefore, schemaAfter, dataLossTables: summary.dataLossTables, before: summary.beforeCountsSubset, after: summary.afterCountsSubset, sourceMtimeUnchanged: summary.sourceMtimeUnchanged }, null, 2));
  if (summary.status !== 'PASS') process.exitCode = 1;
} finally {
  if (app) await app.close({ timeout: 15_000 }).catch(() => undefined);
  cleanupSync();
}

function cleanupProcessesOnly() {
  try { execFileSync('pkill', ['-TERM', '-f', tmpRoot], { stdio: 'ignore' }); } catch {}
}
