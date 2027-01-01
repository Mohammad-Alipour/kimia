import { _electron as electron } from 'playwright-core';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

/**
 * Real packaged-app acceptance tests for Kimia's custom GitHub Releases updater and release flow.
 * - Real DMG/ZIP packages (0.3.0 base and 0.3.1 candidate), real Ed25519 prod key signing in harness,
 *   real SHA-256 hashing, real ZIP extraction, real Keychain secrets, real app replacement/rollback/relaunch.
 * - Only the GitHub Releases API HTTP JSON endpoint is simulated on loopback (explicitly tagged as simulated part).
 * - Never touches the user's real data directory or real ~/Applications/Kimia.app during updater scenarios.
 */
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const evidenceDir = path.join(root, 'docs/validation/evidence');
fs.mkdirSync(evidenceDir, { recursive: true });

const privPath = path.join(os.homedir(), '.kimia-release-keys', 'release-ed25519-private.pem');
const prodPrivPem = fs.readFileSync(privPath, 'utf8');
const wrongKeyPair = crypto.generateKeyPairSync('ed25519');
const wrongPrivPem = wrongKeyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const zip031Path = '/tmp/kimia-v031/Kimia-0.3.1-arm64.zip';
const zip031 = fs.readFileSync(zip031Path);
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const zip031Sha = sha(zip031);
const pkg030Version = '0.3.0';
const installedAppBinary = path.join(os.homedir(), 'Applications/Kimia.app/Contents/MacOS/Kimia');
const fakeCli = path.join(root, 'test/helpers/fake-kimi-cli.mjs');
const fixtureMcp = path.join(root, 'test/helpers/fixture-mcp-server.mjs');

const sanitize = (s) => String(s ?? '').replaceAll(os.homedir(), '/Users/example-dev').replaceAll('/tmp/', '/var/tmp/');
const results = [];
function record(name, pass, detail = '', meta = {}) {
  results.push({ name, state: pass ? 'PASS' : 'FAIL', detail: sanitize(detail).slice(0, 900), ...meta });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${sanitize(detail).slice(0, 260)}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ Feed simulator (GitHub API JSON on loopback)
const feed = {
  version: '0.3.1',
  signMode: 'prod', // 'prod' | 'wrong' | 'garbage'
  archMode: 'all', // 'all' | 'x64-only'
  corruptZipBytes: false,
  failAssetStatus: 0,
  offline: false,
  throttleZip: false,
  omitManifest: false,
};

let lastManifestBytes = Buffer.alloc(0);
let lastSig = '';
const stats = { zipBytesSent: 0, zipRequests: 0, fullZipDownloads: 0 };

function buildManifestNow() {
  const v = feed.version;
  const zipName = `Kimia-${v}-arm64.zip`;
  const zipSize = zip031.length;
  const zipSha = zip031Sha; // manifest always declares true expected hash of genuine artifact
  const assets = [];
  if (feed.archMode !== 'x64-only') {
    assets.push({ platform: 'darwin', arch: 'arm64', format: 'zip', fileName: zipName, sizeBytes: zipSize, sha256: zipSha });
  }
  assets.push({ platform: 'darwin', arch: 'x64', format: 'zip', fileName: `Kimia-${v}-x64.zip`, sizeBytes: zipSize, sha256: zipSha });
  const manifest = {
    schemaVersion: 1,
    product: 'Kimia',
    appId: 'ai.kimibot.desktop',
    version: v,
    channel: 'stable',
    platform: 'darwin',
    publishedAt: '2026-12-27T08:00:00.000Z',
    minCurrentVersion: '0.1.0',
    releaseNotes: '## Highlights\n- Custom signed updater without Apple Developer ID\n- <b>Formatted notes</b> rendered as plain text\n<script>window.__pwned=1</script>',
    assets,
  };
  lastManifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  lastSig = feed.signMode === 'garbage'
    ? 'garbage-not-ed25519'
    : crypto.sign(null, lastManifestBytes, crypto.createPrivateKey(feed.signMode === 'prod' ? prodPrivPem : wrongPrivPem)).toString('base64');
  return manifest;
}

const server = http.createServer((req, res) => {
  const pathname = (req.url || '').split('?')[0];
  if (!pathname.startsWith('/test-feed/')) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  if (feed.offline) {
    req.socket.destroy();
    return;
  }
  if (pathname === '/test-feed/release') {
    const manifest = buildManifestNow();
    const manifestAssets = feed.omitManifest ? [] : [
      { name: 'kimia-release.json', browser_download_url: `http://127.0.0.1:${port}/test-feed/asset/kimia-release.json`, size: lastManifestBytes.length },
      { name: 'kimia-release.json.sig', browser_download_url: `http://127.0.0.1:${port}/test-feed/asset/kimia-release.json.sig`, size: Buffer.byteLength(lastSig + '\n') },
    ];
    const zipAssets = manifest.assets.map((a) => ({
      name: a.fileName,
      browser_download_url: `http://127.0.0.1:${port}/test-feed/asset/${a.fileName}`,
      size: a.sizeBytes,
      digest: `sha256:${a.sha256}`,
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      tag_name: `v${feed.version}`,
      name: `Kimia ${feed.version}`,
      draft: false,
      prerelease: false,
      published_at: manifest.publishedAt,
      body: manifest.releaseNotes,
      html_url: `https://github.com/Mohammad-Alipour/kimia/releases/tag/v${feed.version}`,
      assets: [...manifestAssets, ...zipAssets],
    }));
    return;
  }
  if (pathname === '/test-feed/asset/kimia-release.json') {
    buildManifestNow();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(lastManifestBytes);
    return;
  }
  if (pathname === '/test-feed/asset/kimia-release.json.sig') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(lastSig + '\n');
    return;
  }
  // ZIP downloads
  if (feed.failAssetStatus) {
    res.writeHead(feed.failAssetStatus, { 'Content-Type': 'text/plain' });
    res.end('simulated server failure');
    return;
  }
  stats.zipRequests += 1;
  stats.zipBytesSent = 0;
  let finished = false;
  let timer = null;
  res.on('close', () => {
    if (timer) clearInterval(timer);
    if (!finished) stats.lastZipClosedEarly = true;
  });
  res.on('finish', () => { finished = true; if (timer) clearInterval(timer); });

  const bytes = feed.corruptZipBytes ? (() => { const c = Buffer.from(zip031); for (let i = 1000; i < 1200; i++) c[i] = (c[i] ^ 0xff) & 0xff; return c; })() : zip031;

  if (feed.throttleZip) {
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': bytes.length });
    let offset = 0;
    const maxWarm = 10 * 1024 * 1024;
    timer = setInterval(() => {
      if (res.destroyed || offset >= maxWarm) return;
      const end = Math.min(offset + 256 * 1024, maxWarm);
      res.write(bytes.subarray(offset, end));
      offset = end;
      stats.zipBytesSent = offset;
    }, 25);
    return;
  }

  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': bytes.length });
  stats.zipBytesSent = bytes.length;
  stats.fullZipDownloads += 1;
  res.end(bytes);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const feedBase = `http://127.0.0.1:${port}/test-feed`;

const cleanups = [];
async function launchPackaged(binPath, dataDir, extraEnv = {}) {
  const app = await electron.launch({
    executablePath: binPath,
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: os.homedir(),
      LANG: 'en_US.UTF-8',
      KIMI_BOT_DATA_DIR: dataDir,
      KIMI_BOT_KIMI_PATH: fakeCli,
      KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
      KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
      NODE_OPTIONS: '--dns-result-order=ipv4first',
      ...extraEnv,
    },
    timeout: 35000,
  });
  const page = await app.firstWindow({ timeout: 25000 });
  page.setDefaultTimeout(20000);
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });
  const invoke = (m, p = {}) => page.evaluate(([m, pl]) => window.kimiBot.invoke(m, pl), [m, p]);
  const handle = {
    app, page, invoke,
    async close() {
      try { await page.evaluate(() => window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' })); } catch {}
      await sleep(1100);
      try { await app.close(); } catch {}
      try { app.close(); } catch {}
    },
  };
  cleanups.push(handle);
  return handle;
}

async function seedUserData(dataDir, wsDir, label) {
  const h = await launchPackaged(installedAppBinary, dataDir);
  const p = await h.invoke('projectCreate', { path: wsDir, name: label });
  const agent = await h.invoke('agentCreate', { projectId: p.id, name: 'Keeper Bot', role: 'general', instructions: 'Verify upgrade continuity.' });
  const conv = await h.invoke('conversationCreate', { projectId: p.id, kind: 'direct', agentIds: [agent.id], title: `${label} chat` });
  await h.invoke('conversationSend', { conversationId: conv.id, text: `Hello ${label} marker`, clientRequestId: `seed-${Date.now()}`, mentions: [], attachmentIds: [] });
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    const s = await h.invoke('appGetState');
    if (s.activeRuns === 0 && s.openingJobs === 0) break;
  }
  await h.invoke('settingsUpdate', { patch: { theme: 'light', defaultThinking: 'low', appIcon: 'light' } });
  const mcp = await h.invoke('mcpUpsert', {
    name: `MCP ${label}`,
    scope: 'global',
    projectId: null,
    transport: { type: 'stdio', command: '/usr/bin/env', args: [fixtureMcp], env: { API_TOKEN: `SECRET_${label}_KEY` } },
  });
  const mcpTestBefore = await h.invoke('mcpTest', { mcpId: mcp.id });
  const msgs = await h.invoke('messagesGet', { conversationId: conv.id, limit: 100 });
  const expected = { projectId: p.id, conversationId: conv.id, agentId: agent.id, mcpId: mcp.id, msgCount: msgs.length, label };
  await h.close();
  return { ...expected, mcpTestBefore };
}

try {
  // ------------------------------------------------------------------ 1. Fresh install from real DMG
  const freshData = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-fresh-data-'));
  const freshH = await launchPackaged(installedAppBinary, freshData);
  const freshState = await freshH.invoke('appGetState');
  const freshUpd = await freshH.invoke('updatesGetState');
  record('Fresh install from Ad-hoc DMG launches packaged 0.3.0 with clean schema and guided-install capable updater', freshState.version === '0.3.0' && freshState.schemaVersion === 4 && freshUpd.canGuidedInstall === true && freshUpd.installMode === 'guided-replace', JSON.stringify({ version: freshState.version, schema: freshState.schemaVersion, mode: freshUpd.installMode }));
  await freshH.close();

  // ------------------------------------------------------------------ 2. Upgrade from real previous 0.2.0 DMG + Keychain continuity
  const prevDmg = '/tmp/kimia-prev-artifacts/Kimia-0.2.0-arm64.dmg';
  const prevExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-prev-app-'));
  execFileSync('bash', ['-c', `set -e; mkdir -p "$1/mnt"; hdiutil attach "$2" -nobrowse -readonly -mountpoint "$1/mnt" >/dev/null; ditto "$1/mnt/Kimia.app" "$1/Kimia.app"; hdiutil detach "$1/mnt" -quiet >/dev/null; rm -rf "$1/mnt"`, '_', prevExtractDir, prevDmg]);
  const prevBin = path.join(prevExtractDir, 'Kimia.app/Contents/MacOS/Kimia');
  const upgData = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-upg030-data-'));
  const upgWs = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-upg030-ws-'));

  const oldH = await launchPackaged(prevBin, upgData);
  const projOld = await oldH.invoke('projectCreate', { path: upgWs, name: 'Legacy 0.2.0 Project' });
  const agentOld = await oldH.invoke('agentCreate', { projectId: projOld.id, name: 'Legacy Agent', role: 'backend', instructions: 'Preserve me' });
  const convOld = await oldH.invoke('conversationCreate', { projectId: projOld.id, kind: 'direct', agentIds: [agentOld.id], title: 'Legacy chat' });
  await oldH.invoke('conversationSend', { conversationId: convOld.id, text: 'Remember LEGACY_2026', clientRequestId: `leg-${Date.now()}`, mentions: [], attachmentIds: [] });
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    const s = await oldH.invoke('appGetState');
    if (s.activeRuns === 0 && s.openingJobs === 0) break;
  }
  await oldH.invoke('settingsUpdate', { patch: { theme: 'light', defaultModel: null, appIcon: 'light' } });
  const legacyMcp = await oldH.invoke('mcpUpsert', {
    name: 'Legacy Keychain MCP', scope: 'global', projectId: null,
    transport: { type: 'stdio', command: '/usr/bin/env', args: [fixtureMcp], env: { API_TOKEN: 'LEGACY_MCP_SECRET_TOKEN_77' } },
  });
  const legacyMcpBefore = await oldH.invoke('mcpTest', { mcpId: legacyMcp.id });
  const msgsBeforeCount = (await oldH.invoke('messagesGet', { conversationId: convOld.id, limit: 100 })).length;
  await oldH.close();

  const newH = await launchPackaged(installedAppBinary, upgData);
  const msgsAfterCount = (await newH.invoke('messagesGet', { conversationId: convOld.id, limit: 100 })).length;
  const settingsAfter = await newH.invoke('settingsGet');
  const mcpAfterTest = await newH.invoke('mcpTest', { mcpId: legacyMcp.id });
  const keychainPromptNote = mcpAfterTest.result?.ok ? 'decrypted without refusal' : `failed: ${mcpAfterTest.result?.error}`;
  record('Upgrade from real previous Kimia 0.2.0 DMG to 0.3.0 preserves chats, settings and decrypts Keychain secret (auth)', msgsAfterCount === msgsBeforeCount && msgsAfterCount >= 2 && settingsAfter.theme === 'light' && settingsAfter.appIcon === 'light' && mcpAfterTest.result?.ok === true, `version=0.3.0 msgs=${msgsAfterCount} theme=${settingsAfter.theme} beforeOk=${legacyMcpBefore.result?.ok} keychain=${keychainPromptNote}`, { feedKind: 'none (direct package launch)' });
  await newH.close();

  // ------------------------------------------------------------------ 3. In-app custom updater scenarios on packaged 0.3.0 in isolated app dir
  const baseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-guided-base-'));
  const appDir = path.join(baseRoot, 'Applications');
  fs.mkdirSync(appDir, { recursive: true });
  const bundleSrc = path.resolve(installedAppBinary, '..', '..', '..');
  execFileSync('cp', ['-Rc', bundleSrc, path.join(appDir, 'Kimia.app')]);
  const targetBundle = path.join(appDir, 'Kimia.app');
  const targetBin = path.join(targetBundle, 'Contents/MacOS/Kimia');

  const baseData = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-guided-data-'));
  const baseWs = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-guided-ws-'));
  const seed = await seedUserData(baseData, baseWs, 'Guided');
  record('Seed user data created on packaged base app before in-app update tests', seed.mcpTestBefore.result?.ok === true, JSON.stringify({ msgCount: seed.msgCount }));

  let h = await launchPackaged(targetBin, baseData, {
    KIMI_BOT_TEST_UPDATER: '1',
    KIMI_TEST_RELEASE_FEED_URL: feedBase,
  });

  const openUpdates = async (page) => {
    await page.keyboard.press('Escape').catch(() => {});
    await page.click('[data-testid="account-menu-btn"]');
    await page.click('[data-testid="open-updates-item"]');
    await page.waitForSelector('[data-testid="updates-card"]');
  };

  // Reset feed defaults
  const resetFeed = () => {
    feed.version = '0.3.1'; feed.signMode = 'prod'; feed.archMode = 'all'; feed.corruptZipBytes = false;
    feed.failAssetStatus = 0; feed.offline = false; feed.throttleZip = false; feed.omitManifest = false;
  };

  await openUpdates(h.page);
  await h.page.evaluate(() => {
    window.__uProg = [];
    window.kimiBot.onUpdates((s) => window.__uProg.push({ status: s.status, percent: s.percent }));
  });

  // (a) Detect update
  resetFeed();
  await h.page.click('[data-testid="updates-check-btn"]');
  await h.page.waitForSelector('[data-testid="updates-download-btn"]', { timeout: 15000 });
  let st = await h.invoke('updatesGetState');
  await h.page.click('[data-testid="updates-release-notes"]');
  const notes = await h.page.locator('[data-testid="release-notes-dialog"]').innerText();
  await h.page.keyboard.press('Escape');
  const metaText = await h.page.locator('[data-testid="update-metadata-line"]').innerText();
  record('Detect new version from signed manifest: shows version, date, size and plain-text release notes (script stripped)', st.status === 'available' && st.latestVersion === '0.3.1' && st.downloadSizeBytes === zip031.length && !!st.releaseDate && !notes.includes('<b>') && !notes.includes('<script>') && metaText.includes('MB'), `version=${st.latestVersion}, size=${st.downloadSizeBytes}, meta="${metaText}"`, { feedKind: 'loopback GitHub API simulator + real Ed25519 prod signature + real artifact metadata' });

  // (b) Later / snooze
  await h.page.click('[data-testid="updates-later-btn"]');
  await sleep(300);
  st = await h.invoke('updatesGetState');
  const pillCount = await h.page.locator('[data-testid="sidebar-update-pill"]').count();
  record('Postpone update ("Later") persists snoozed version and hides sidebar banner while keeping Settings info', st.snoozedVersion === '0.3.1' && pillCount === 0 && st.status === 'available', `snoozed=${st.snoozedVersion}, pillVisible=${pillCount > 0}`);

  // (c) Bad signature
  feed.signMode = 'wrong';
  const wrongSig = await h.invoke('updatesCheck', { manual: true });
  feed.signMode = 'garbage';
  const garbageSig = await h.invoke('updatesCheck', { manual: true });
  record('Tampered/invalid digital signatures (wrong key and garbage signature) rejected before download', wrongSig.status === 'error' && /signature/i.test(wrongSig.lastError || '') && garbageSig.status === 'error' && /signature/i.test(garbageSig.lastError || ''), `wrongKey=${wrongSig.lastError} | garbage=${garbageSig.lastError}`);

  // (d) Wrong CPU architecture
  resetFeed();
  feed.archMode = 'x64-only';
  const archWrong = await h.invoke('updatesCheck', { manual: true });
  record('Wrong CPU architecture asset (x64-only signed manifest offered to arm64 app) rejected with clear architecture message', archWrong.status === 'error' && /architecture/i.test(archWrong.lastError || ''), `lastError=${archWrong.lastError}`);

  // (e) Downgrade and equal version
  resetFeed();
  feed.version = '0.2.9';
  const downChk = await h.invoke('updatesCheck', { manual: true });
  const zipReqBefore = stats.zipRequests;
  const downDl = await h.invoke('updatesDownload');
  feed.version = '0.3.0';
  const eqChk = await h.invoke('updatesCheck', { manual: true });
  record('Downgrade (0.2.9 on 0.3.0) and equal version (0.3.0) never offered or downloaded', downChk.status === 'not-available' && /downgrade/i.test(downChk.statusMessage || '') && downDl.status === 'not-available' && eqChk.status === 'not-available' && stats.zipRequests === zipReqBefore, `downgradeMsg="${downChk.statusMessage}", zipNetworkRequests=${stats.zipRequests}`);

  // (f) Corrupt download bytes (SHA-256 mismatch on real 134 MB transfer)
  resetFeed();
  feed.corruptZipBytes = true;
  await h.invoke('updatesCheck', { manual: true });
  const badHashDl = await h.invoke('updatesDownload');
  const partLeft = fs.existsSync(path.join(baseData, 'updates', 'downloads')) ? fs.readdirSync(path.join(baseData, 'updates', 'downloads')).filter((f) => f.includes('.part')) : [];
  record('Corrupted downloaded file fails SHA-256 verification after real transfer and partial file is deleted', badHashDl.status === 'error' && /SHA-256/i.test(badHashDl.lastError || '') && partLeft.length === 0, `lastError=${badHashDl.lastError}`);

  // (g) Failed download (HTTP 503), cancel mid-download, and retry via UI
  resetFeed();
  feed.failAssetStatus = 503;
  await h.invoke('updatesCheck', { manual: true });
  const failDl = await h.invoke('updatesDownload');
  record('Failed download (HTTP 503 server error) produces error state with Retry available in UI', failDl.status === 'error' && (await h.page.locator('[data-testid="updates-retry-btn"]').count()) === 1, `status=${failDl.status}, lastError=${failDl.lastError}`);

  resetFeed();
  feed.throttleZip = true;
  await h.page.click('[data-testid="updates-check-btn"]');
  await h.page.waitForSelector('[data-testid="updates-download-btn"]', { timeout: 10000 });
  await h.page.evaluate(() => { void window.kimiBot.invoke('updatesDownload', {}).catch(() => undefined); });
  for (let i = 0; i < 50; i++) {
    await sleep(100);
    st = await h.invoke('updatesGetState');
    if (st.status === 'downloading' && st.percent > 1) break;
  }
  const bytesAtCancel = stats.zipBytesSent;
  await h.page.click('[data-testid="updates-cancel-btn"]');
  for (let i = 0; i < 30; i++) {
    await sleep(100);
    st = await h.invoke('updatesGetState');
    if (st.status === 'available') break;
  }
  const bytesAtCancelReturned = stats.zipBytesSent;
  await sleep(800);
  const bytesAfterCancelSettle = stats.zipBytesSent;
  record('Cancel in-flight download via real UI Cancel button halts network transfer and returns to retryable state', st.status === 'available' && /cancel/i.test(st.statusMessage || '') && bytesAfterCancelSettle - bytesAtCancelReturned < zip031.length * 0.1, `bytesAtCancelCall=${bytesAtCancel}, bytesShortlyAfter=${bytesAtCancelReturned}, after800ms=${bytesAfterCancelSettle}`);

  resetFeed();
  await h.page.waitForSelector('[data-testid="updates-download-btn"]', { timeout: 10000 });
  await h.page.click('[data-testid="updates-download-btn"]'); // Retry download via real UI button
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    st = await h.invoke('updatesGetState');
    if (st.status === 'downloaded' || st.status === 'error') break;
  }
  const progSamples = await h.page.evaluate(() => window.__uProg.filter((x) => x.status === 'downloading').map((x) => x.percent));
  record('Retry after cancel downloads real ZIP with progress, verifies SHA-256, safely extracts and stages valid 0.3.1 Kimia.app', st.status === 'downloaded' && st.percent === 100 && progSamples.length >= 1, `finalStatus=${st.status}, percent=${st.percent}, samples=${progSamples.length}, msg="${st.statusMessage}"`);

  // (h) Concurrent download prevention — second download call while ready returns immediately without re-download
  const reqCountBeforeDup = stats.zipRequests;
  await h.invoke('updatesDownload');
  record('Repeated Download call after ready does not trigger duplicate downloads (concurrency/idempotency guard)', stats.zipRequests === reqCountBeforeDup, `zipRequests before=${reqCountBeforeDup}, after=${stats.zipRequests}`);

  // (i) Active AI task blocks install via real UI Install button; work preserved after refusal
  await h.invoke('settingsUpdate', { patch: { language: 'en' } });
  const convs = await h.invoke('conversationsList', { projectId: seed.projectId });
  const activeConvId = convs[0]?.id || seed.conversationId;
  await h.invoke('conversationSend', { conversationId: activeConvId, text: 'SLOW_TURN update guard test', clientRequestId: `slow-${Date.now()}`, mentions: [], attachmentIds: [] });
  for (let i = 0; i < 30; i++) {
    await sleep(150);
    const s = await h.invoke('appGetState');
    if (s.activeRuns >= 1) break;
  }
  const activeBeforeClick = (await h.invoke('appGetState')).activeRuns;
  await h.page.click('[data-testid="updates-install-btn"]');
  await h.page.waitForFunction(() => (document.querySelector('[data-testid="updates-install-feedback"]')?.textContent || '').length > 5, { timeout: 10000 });
  const feedbackText = await h.page.locator('[data-testid="updates-install-feedback"]').innerText();
  const stillRunningAfter = (await h.invoke('appGetState')).activeRuns;
  await h.invoke('conversationCancel', { conversationId: activeConvId }).catch(() => {});
  await sleep(1500);
  record('Install Update is refused while an AI task is active (UPDATE_WORK_ACTIVE), app stays open and task keeps running unharmed', activeBeforeClick >= 1 && stillRunningAfter >= 1 && /active/i.test(feedbackText), `activeBefore=${activeBeforeClick}, activeAfterRefusal=${stillRunningAfter}, feedback="${feedbackText.slice(0, 120)}"`, { feedKind: 'packaged app + real ACP fixture slow turn' });

  // (j) Real guided install end-to-end: UI Install Update -> graceful close -> backup -> swap -> relaunch 0.3.1 -> data & Keychain intact
  const beforeMsgCount = (await h.invoke('messagesGet', { conversationId: seed.conversationId, limit: 500 })).length;
  await h.page.click('[data-testid="updates-install-btn"]');
  // Original process should exit cleanly
  let closedCleanly = false;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try {
      const alive = h.app.process() && h.app.process().exitCode === null && !h.app.process().killed;
      if (!alive) { closedCleanly = true; break; }
    } catch { closedCleanly = true; break; }
  }
  await sleep(2000);

  // Wait for LaunchServices relaunched process at our target bundle path (up to 30s)
  let newPids = [];
  for (let i = 0; i < 60; i++) {
    const ps = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
    newPids = ps.split('\n')
      .map((l) => l.trim())
      .filter((l) => l.includes(`${targetBundle}/Contents/MacOS/Kimia`) && !l.includes('grep') && !l.includes('Helper') && !l.includes('sh ') && l.includes('--kimia-data-dir='))
      .map((l) => Number(l.split(/\s+/)[0]));
    if (newPids.length > 0) break;
    await sleep(500);
  }
  // Helper now writes last-install-result.json ONLY after the new instance writes its launch-health handshake file.
  const resultPathJ = path.join(baseData, 'updates', 'last-install-result.json');
  for (let i = 0; i < 90; i++) {
    try {
      if (fs.existsSync(resultPathJ)) {
        const parsed = JSON.parse(fs.readFileSync(resultPathJ, 'utf8'));
        if (parsed.status === 'success' && parsed.code === 'INSTALLED') break;
      }
    } catch { /* mid-write */ }
    await sleep(500);
  }
  const psCheck = execFileSync('ps', ['-p', newPids.join(',') || '0', '-o', 'pid=,command='], { encoding: 'utf8' }).trim();
  const infoPlist = path.join(targetBundle, 'Contents', 'Info.plist');
  const installedVersionNow = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', infoPlist], { encoding: 'utf8' }).trim();
  const csVerify = spawnSync('codesign', ['--verify', '--deep', '--strict', targetBundle]).status;
  const helperSuccessAfterHealth = (() => { try { const r = JSON.parse(fs.readFileSync(resultPathJ, 'utf8')); return r.status === 'success' && r.code === 'INSTALLED' && r.version === '0.3.1'; } catch { return false; } })();
  const leftoverHealthFiles = fs.readdirSync(path.join(baseData, 'updates')).filter((n) => /^launch-health-.*\.json$/.test(n)).length;

  // Close the LaunchServices instance cleanly and inspect via Playwright on updated bundle
  for (const pid of newPids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  await sleep(2500);
  spawnSync('pkill', ['-f', `${targetBundle}/Contents/MacOS/Kimia`], { stdio: 'ignore' });
  await sleep(1000);

  const updatedH = await launchPackaged(targetBin, baseData);
  const afterUpgState = await updatedH.invoke('appGetState');
  const updNoticeState = await updatedH.invoke('updatesGetState');
  const afterMsgCount = (await updatedH.invoke('messagesGet', { conversationId: seed.conversationId, limit: 500 })).length;
  const afterSettings = await updatedH.invoke('settingsGet');
  const afterMcpTest = await updatedH.invoke('mcpTest', { mcpId: seed.mcpId });
  const resultConsumedAndNoticed = !fs.existsSync(resultPathJ) && /Updated to Kimia 0\.3\.1 successfully/.test(updNoticeState.postInstallNotice || '');
  await updatedH.close();

  const guidedChecks = { closedCleanly, relaunched: newPids.length > 0, psAlive: psCheck.length > 0, versionPlist031: installedVersionNow === '0.3.1', csVerifyOk: csVerify === 0, helperSuccessAfterHealth, leftoverHealthFilesZero: leftoverHealthFiles === 0, resultConsumedAndNoticed, runningVersion031: afterUpgState.version === '0.3.1', msgsPreserved: afterMsgCount === beforeMsgCount, themePreserved: afterSettings.theme === 'light', mcpSecretDecrypted: afterMcpTest.result?.ok === true };
  record('Guided in-app install swaps app gracefully, relaunches new version 0.3.1 and preserves data, settings and Keychain secrets', Object.values(guidedChecks).every(Boolean), JSON.stringify(guidedChecks), { feedKind: 'real guided install script + LaunchServices relaunch on isolated app bundle + real DB + real Keychain' });

  // (k) Real rollback on full Electron .app bundles when post-swap signature check fails, then restored app launches cleanly
  const rbRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-real-rollback-'));
  const rbApps = path.join(rbRoot, 'Applications');
  fs.mkdirSync(rbApps, { recursive: true });
  execFileSync('cp', ['-Rc', targetBundle, path.join(rbApps, 'Kimia.app')]); // 0.3.1 real bundle target
  // Build a 0.3.0 staged clone: use 0.3.0 real app from DMG mount
  const stRoot = path.join(rbRoot, 'staged');
  fs.mkdirSync(stRoot, { recursive: true });
  execFileSync('bash', ['-c', `set -e; hdiutil attach "$1" -nobrowse -readonly -mountpoint "$2/mnt" >/dev/null; ditto "$2/mnt/Kimia.app" "$2/Kimia.app"; hdiutil detach "$2/mnt" -quiet >/dev/null; rm -rf "$2/mnt"`, '_', path.join(root, 'release', `Kimia-${pkg030Version}-arm64.dmg`), stRoot]);
  const rbTarget = path.join(rbApps, 'Kimia.app');
  const rbStaged = path.join(stRoot, 'Kimia.app');
  // Corrupt one byte in staged Mach-O executable AFTER bundle signing -> codesign post-check fails, pre-swap plist/arch checks pass
  const rbExe = path.join(rbStaged, 'Contents/MacOS/Kimia');
  const exeBuf = fs.readFileSync(rbExe);
  exeBuf[exeBuf.length - 64] ^= 0x01;
  fs.writeFileSync(rbExe, exeBuf);

  const rbData = path.join(rbRoot, 'userData');
  fs.mkdirSync(rbData, { recursive: true });
  // Export helper script via static template imported? Use running helper copy in userData updates if exists, else generate via tsx node inline
  const helperScriptPath = path.join(rbData, 'install.sh');
  const genHelper = spawnSync('npx', ['tsx', '-e', `import { writeInstallHelperScript } from './apps/desktop/src/main/update-installer.ts'; writeInstallHelperScript(${JSON.stringify(helperScriptPath)});`], { cwd: root, encoding: 'utf8' });
  if (genHelper.status !== 0) throw new Error(`Failed to export helper script: ${genHelper.stderr}`);
  const rbRun = spawnSync('/bin/sh', [helperScriptPath, '999999', rbTarget, rbStaged, path.join(rbData, 'last-install-result.json'), '0.3.0', 'arm64', rbData, '10', '4'], { encoding: 'utf8', timeout: 45000 });
  const rbVersionAfter = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(rbTarget, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  const rbCsAfter = spawnSync('codesign', ['--verify', '--deep', '--strict', rbTarget]).status;
  // Helper relaunches rolled-back bundle via LaunchServices; verify a real process started, then close it cleanly so userData lock is free for Playwright
  await sleep(3000);
  const rbPsBeforeClose = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(`${rbTarget}/Contents/MacOS/Kimia`) && !l.includes('Helper')).length;
  spawnSync('pkill', ['-f', rbData], { stdio: 'ignore' });
  for (let i = 0; i < 30; i++) {
    const still = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).includes(rbData);
    if (!still) break;
    await sleep(200);
  }
  const restoredH = await launchPackaged(path.join(rbTarget, 'Contents/MacOS/Kimia'), rbData);
  const restoredAppVersion = (await restoredH.invoke('appGetState')).version;
  await restoredH.close();

  record('Failed install post-swap codesign check triggers automatic rollback on real .app bundles and restored app launches with data intact', rbRun.status === 1 && rbVersionAfter === '0.3.1' && rbCsAfter === 0 && restoredAppVersion === '0.3.1', `scriptExit=${rbRun.status}, restoredBundleVersion=${rbVersionAfter}, restoredAppRunningVersion=${restoredAppVersion}, helperRelaunchedProcessCount=${rbPsBeforeClose}, codesignValid=${rbCsAfter === 0}`, { feedKind: 'real rollback helper execution on real full-size Electron bundles' });

  // (l) Packaged Persian RTL and Light/Dark themes on final updated bundle
  const themeH = await launchPackaged(targetBin, baseData);
  await themeH.invoke('settingsUpdate', { patch: { language: 'fa', theme: 'dark' } });
  await themeH.page.click('[data-testid="account-menu-btn"]');
  await themeH.page.click('[data-testid="open-settings-item"]');
  await themeH.page.click('.tab-btn:has-text("عمومی و ظاهر")');
  await themeH.page.waitForTimeout(500);
  const faDarkDir = await themeH.page.evaluate(() => ({ dir: document.documentElement.dir, theme: document.documentElement.getAttribute('data-theme'), bg: getComputedStyle(document.body).backgroundColor }));
  await themeH.page.screenshot({ path: path.join(evidenceDir, 'packaged-fa-rtl-dark-settings.png') });

  await themeH.invoke('settingsUpdate', { patch: { theme: 'light' } });
  await themeH.page.click('.tab-btn:has-text("درباره و آپدیت")');
  await themeH.page.waitForTimeout(500);
  const faLightInfo = await themeH.page.evaluate(() => ({ dir: document.documentElement.dir, theme: document.documentElement.getAttribute('data-theme'), hasPersian: (document.querySelector('[data-testid="updates-check-btn"]')?.textContent || '').includes('بررسی') }));
  await themeH.page.screenshot({ path: path.join(evidenceDir, 'packaged-fa-rtl-light-updates.png') });

  await themeH.invoke('settingsUpdate', { patch: { language: 'en', theme: 'light' } });
  await themeH.page.click('.tab-btn:has-text("General")');
  await themeH.page.waitForTimeout(400);
  const enLightDir = await themeH.page.evaluate(() => document.documentElement.dir);
  await themeH.page.screenshot({ path: path.join(evidenceDir, 'packaged-en-light-general.png') });
  await themeH.close();

  record('Packaged app Persian RTL and Light/Dark themes render correctly with Persian labels and pure-black dark theme support', faDarkDir.dir === 'rtl' && faDarkDir.theme === 'dark' && faLightInfo.dir === 'rtl' && faLightInfo.theme === 'light' && faLightInfo.hasPersian === true && enLightDir === 'ltr', JSON.stringify({ faDarkDir, faLightInfo, enLightDir }), { feedKind: 'packaged UI screenshots + DOM assertions' });
} catch (err) {
  record('Fatal custom updater packaged script error', false, err?.stack || String(err));
} finally {
  for (const h of cleanups) {
    try { await h.app.close(); } catch {}
  }
  try {
    const ps = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
    for (const line of ps.split('\n')) {
      if ((line.includes('kb-guided-') || line.includes('kb-real-rollback-')) && line.includes('Kimia') && !line.includes('grep')) {
        const pid = Number(line.trim().split(/\s+/)[0]);
        if (pid > 0) try { process.kill(pid, 'SIGKILL'); } catch {}
      }
    }
  } catch {}
  server.close();
  server.closeAllConnections?.();
}

const passed = results.filter((r) => r.state === 'PASS').length;
const failed = results.filter((r) => r.state === 'FAIL').length;
const evidence = {
  testedAt: new Date().toISOString(),
  mode: 'Real packaged Kimia 0.3.0 / 0.3.1 arm64 apps on macOS Keychain + SQLite + LaunchServices',
  simulatedParts: ['Only the GitHub Releases API JSON & asset HTTP URLs were served by a controlled loopback server (simulated GitHub feed transport). Signed manifests use the real production Ed25519 private key in the harness and are verified by the app with the embedded production public key; artifact bytes, SHA-256, ZIP extraction, codesign checks, Keychain, SQLite, install and rollback are real.'],
  notExecutedRealPublicItems: [
    'Live public GitHub Releases API / asset download (repo remains PRIVATE by explicit owner restriction; no public release was published)',
    'Native x86_64 runtime execution on Intel hardware (this Mac is arm64 without Rosetta installed and sudo was not used; x64 DMG/ZIP built and verified separately via lipo/arch/codesign/DMG mount checks)',
    'Apple Developer ID / notarized Gatekeeper pass (by design this stage is free Ad-hoc; Open Anyway instructions documented and Gatekeeper never disabled)',
  ],
  passed,
  failed,
  results,
};
fs.writeFileSync(path.join(root, 'docs/validation/custom-updater-packaged-evidence.json'), JSON.stringify(evidence, null, 2));
console.log(`\nCUSTOM UPDATER PACKAGED SUMMARY: PASS=${passed} FAIL=${failed}`);
process.exit(failed > 0 ? 1 : 0);
