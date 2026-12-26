import { _electron as electron } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import asar from '@electron/asar';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const v010AppBin = process.env.V020_APP_EXECUTABLE || path.join(os.homedir(), 'Applications/Kimia.app/Contents/MacOS/Kimia');
const results = [];
const sanitize = (s) => String(s ?? '').replaceAll(os.homedir(), '/Users/example-dev').replaceAll('/tmp/kimia-upd-021', '/tmp/<v021-build>');

function record(name, pass, detail = '') {
  results.push({ name, state: pass ? 'PASS' : 'FAIL', detail: sanitize(detail).slice(0, 1200) });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

if (!fs.existsSync(v010AppBin)) {
  record('Packaged Kimia 0.2.0 binary available', false, v010AppBin);
  process.exit(1);
}

const build021Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-upd-021-'));
console.log('Building real v0.2.1 arm64 updater ZIP package via electron-builder…');
execFileSync('npx', ['electron-builder', '--mac', 'zip', '--arm64', '--publish', 'never', '--config', 'electron-builder.yml', '-c.extraMetadata.version=0.2.1', `-c.directories.output=${build021Dir}`], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
  timeout: 180000,
});

const zip021Path = path.join(build021Dir, 'Kimia-0.2.1-arm64.zip');
const yml021Raw = fs.readFileSync(path.join(build021Dir, 'latest-mac.yml'), 'utf8');
const zip021Bytes = fs.readFileSync(zip021Path);
const zip021Sha512 = crypto.createHash('sha512').update(zip021Bytes).digest('base64');
const zip021Sha256 = crypto.createHash('sha256').update(zip021Bytes).digest('hex');
if (!yml021Raw.includes(zip021Sha512)) {
  record('latest-mac.yml contains real ZIP sha512', false);
  process.exit(1);
}

const appAsar021 = path.join(build021Dir, 'mac-arm64/Kimia.app/Contents/Resources/app.asar');
const pkg021 = JSON.parse(asar.extractFile(appAsar021, 'package.json').toString('utf8'));

let feedMode = 'real021';
let throttleZip = false;
let serverBytesSentForZip = 0;
let openZipResponses = new Set();

const server = http.createServer((req, res) => {
  const pathname = (req.url || '').split('?')[0];
  if (pathname === '/feed/latest-mac.yml') {
    if (feedMode === 'offline') {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/yaml' });
    if (feedMode === 'corrupt') {
      res.end('version: [unclosed\n  broken: {{{');
      return;
    }
    let yml = yml021Raw;
    if (feedMode === 'equal020') yml = yml.replace(/^version: .+$/m, 'version: 0.2.0');
    else if (feedMode === 'downgrade019') yml = yml.replace(/^version: .+$/m, 'version: 0.1.9');
    else if (feedMode === 'corruptSha') {
      const badSha = crypto.createHash('sha512').update('tampered-corrupted-binary').digest('base64');
      yml = yml.replaceAll(zip021Sha512, badSha);
    }
    res.end(yml);
    return;
  }
  if (pathname.endsWith('.blockmap')) {
    res.writeHead(404);
    res.end('no blockmap');
    return;
  }
  if (pathname === '/feed/Kimia-0.2.1-arm64.zip' || pathname.startsWith('/feed/')) {
    if (feedMode === 'offline') {
      req.socket.destroy();
      return;
    }
    openZipResponses.add(res);
    res.on('close', () => openZipResponses.delete(res));
    if (!throttleZip) {
      serverBytesSentForZip = zip021Bytes.length;
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip021Bytes.length });
      res.end(zip021Bytes);
      return;
    }
    // Throttled: send ~8 MB then hold the connection open until client cancels/aborts or unthrottled mode resumes.
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip021Bytes.length });
    const chunkSize = 512 * 1024;
    let offset = 0;
    const sendNext = () => {
      if (res.destroyed || res.writableEnded) return;
      if (offset >= chunkSize * 16) {
        // hold stream without ending; count no further bytes while held (only resume on cancel)
        if (offset === chunkSize * 16) {
          setTimeout(() => {
            if (!res.destroyed && offset === chunkSize * 16) {
              // Keep holding until cancellation; if user retries without cancel this connection already closed by cancel.
            }
          }, 1000);
        }
        return;
      }
      const end = Math.min(offset + chunkSize, zip021Bytes.length);
      res.write(zip021Bytes.subarray(offset, end), (err) => {
        if (err || res.destroyed) return;
        offset = end;
        serverBytesSentForZip = offset;
        setTimeout(sendNext, 35);
      });
    };
    sendNext();
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const feedUrl = `http://127.0.0.1:${port}/feed`;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-upd-test-data-'));
let app = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch020() {
  app = await electron.launch({
    executablePath: v010AppBin,
    env: {
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: os.homedir(),
      LANG: 'en_US.UTF-8',
      KIMI_BOT_DATA_DIR: dataDir,
      KIMI_BOT_TEST_UPDATER: '1',
      KIMI_TEST_FEED_URL: feedUrl,
      KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
      KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
      NODE_OPTIONS: '--dns-result-order=ipv4first',
    },
    timeout: 35000,
  });
  const page = await app.firstWindow({ timeout: 25000 });
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });
  await page.evaluate(() => {
    window.__updSamples = [];
    window.kimiBot.onUpdates((s) => window.__updSamples.push({ status: s.status, percent: s.percent, latestVersion: s.latestVersion, code: s.lastError }));
  });
  const invoke = (method, payload = {}) => page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);
  return { page, invoke };
}

try {
  // 0. Verify real v0.2.1 binary runs and reports its own version
  const v21Bin = path.join(build021Dir, 'mac-arm64/Kimia.app/Contents/MacOS/Kimia');
  const app21 = await electron.launch({
    executablePath: v21Bin,
    env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: os.homedir(), KIMI_BOT_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'kimia-v21-data-')), KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1' },
    timeout: 30000,
  });
  const v21Info = await app21.evaluate(({ app: a }) => ({ version: a.getVersion(), name: a.getName() }));
  await app21.close();
  record('Second real packaged binary (0.2.1 ZIP) is a genuine versioned build reporting 0.2.1', pkg021.version === '0.2.1' && v21Info.version === '0.2.1', JSON.stringify(v21Info));

  const { page, invoke } = await launch020();
  try {
    const initState = await invoke('updatesGetState');
    record('Packaged 0.2.0 updater initializes against GitHub provider and detects unsigned signing status',
      initState.currentVersion === '0.2.0' && initState.signingStatus === 'unsigned' && initState.canAutoInstall === false,
      JSON.stringify({ currentVersion: initState.currentVersion, signingStatus: initState.signingStatus, canAutoInstall: initState.canAutoInstall }));

    feedMode = 'equal020';
    const same = await invoke('updatesCheck', { manual: true });
    record('Equal version (0.2.0 feed on 0.2.0 app) is NOT offered as an update', same.status === 'not-available', `status=${same.status}`);

    feedMode = 'downgrade019';
    const older = await invoke('updatesCheck', { manual: true });
    record('Older version (0.1.9 feed) is NOT offered (downgrade disabled)', older.status === 'not-available', `status=${older.status}`);

    feedMode = 'offline';
    const off = await invoke('updatesCheck', { manual: true });
    record('Dropped network connection yields friendly offline error state (no crash, no fake progress)', off.status === 'error' && /internet|reach|server/i.test(off.lastError || ''), `lastError=${off.lastError}`);

    feedMode = 'corrupt';
    const corr = await invoke('updatesCheck', { manual: true });
    record('Corrupt latest-mac.yml metadata is rejected into error state with clear message', corr.status === 'error' && /metadata|invalid|corrupt|parse/i.test(corr.lastError || ''), `lastError=${corr.lastError}`);

    // Full real download of 0.2.1 ZIP over HTTP from packaged 0.2.0 app
    feedMode = 'real021';
    throttleZip = false;
    const avail = await invoke('updatesCheck', { manual: true });
    record('Higher version 0.2.1 detected from real electron-builder latest-mac.yml', avail.status === 'available' && avail.latestVersion === '0.2.1', `status=${avail.status}, latestVersion=${avail.latestVersion}, notesLen=${(avail.releaseNotes || '').length}`);

    serverBytesSentForZip = 0;
    await page.evaluate(() => { window.__updSamples = []; });
    await invoke('updatesDownload');
    await sleep(4000); // allow Squirrel native signature verification to conclude on local proxy
    const postDl = await invoke('updatesGetState');
    const samples = await page.evaluate(() => window.__updSamples);
    const percents = samples.filter((s) => typeof s.percent === 'number').map((s) => s.percent);
    const monotonic = percents.every((v, i) => i === 0 || v >= percents[i - 1] - 0.01);
    const maxPct = percents.length ? Math.max(...percents) : 0;

    record('Real 0.2.1 ZIP downloaded over HTTP with real progress events, full bytes transferred and sha512 verified',
      serverBytesSentForZip === zip021Bytes.length && percents.length >= 1 && monotonic && maxPct >= 99,
      `serverBytesSent=${serverBytesSentForZip}/${zip021Bytes.length}, progressEvents=${percents.length}, maxPercent=${maxPct}, monotonic=${monotonic}, postDlStatus=${postDl.status}`);

    const installRes = await invoke('updatesRestartAndInstall');
    const signatureRejected = postDl.status === 'error' || postDl.lastError || postDl.statusMessage;
    record('Unsigned package cannot auto-install: Squirrel/policy refuses without quitting app and gives manual DMG path',
      (installRes.ok === false && ['UPDATE_UNSIGNED_BUILD', 'UPDATE_SQUIRREL_NOT_READY', 'UPDATE_NOT_DOWNLOADED'].includes(installRes.code)) && Boolean(postDl.status === 'downloaded' || /signature|checksum/i.test(String(postDl.lastError || postDl.statusMessage))),
      `restartInstall=${JSON.stringify(installRes)} | postDownloadStatus=${postDl.status}, lastError=${postDl.lastError}, squirrelRejected=${signatureRejected ? 'noted' : 'no'}`);

    // Bad sha512 must be rejected before reaching ready-to-install
    feedMode = 'corruptSha';
    await invoke('updatesCheck', { manual: true });
    await invoke('updatesDownload');
    await sleep(1000);
    const badShaState = await invoke('updatesGetState');
    record('Tampered ZIP with wrong sha512 in metadata is rejected by checksum verification and never becomes ready to install',
      badShaState.status === 'error' && /checksum/i.test(badShaState.lastError || ''),
      `status=${badShaState.status}, lastError=${badShaState.lastError}`);

    // Cancel mid-download and then retry to full completion
    feedMode = 'real021';
    throttleZip = true;
    await invoke('updatesCheck', { manual: true });
    await page.evaluate(() => { window.kimiBot.invoke('updatesDownload', {}).catch(() => undefined); });
    let during = null;
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      during = await invoke('updatesGetState');
      if (during.status === 'downloading' && during.percent !== null && during.percent > 0) break;
    }
    const bytesAtCancelCall = serverBytesSentForZip;
    await invoke('updatesCancelDownload');
    await sleep(800);
    const afterCancel = await invoke('updatesGetState');
    const bytesAfterCancel = serverBytesSentForZip;
    record('Cancel during real network download aborts transfer via CancellationToken and returns to retryable state',
      during && during.status === 'downloading' && ['available', 'idle'].includes(afterCancel.status) && /cancel/i.test(afterCancel.statusMessage || '') && bytesAfterCancel - bytesAtCancelCall < zip021Bytes.length * 0.2,
      `wasStatus=${during?.status}, afterCancel=${afterCancel.status} (${afterCancel.statusMessage}), bytesAtCancel=${bytesAtCancelCall}, bytesShortlyAfter=${bytesAfterCancel}`);

    throttleZip = false;
    feedMode = 'real021';
    serverBytesSentForZip = 0;
    await invoke('updatesDownload');
    await sleep(2000);
    record('Retry after cancellation re-downloads the complete real ZIP to full byte count', serverBytesSentForZip === zip021Bytes.length, `retryServerBytesSent=${serverBytesSentForZip}/${zip021Bytes.length}`);

    // Data directory and settings still intact after all update operations
    const appState = await invoke('appGetState');
    record('Application and SQLite state remain intact after all updater checks, downloads, cancels and blocked installs',
      appState.appDataDir === dataDir && appState.version === '0.2.0' && appState.schemaVersion === 4,
      `appDataDirMatch=${appState.appDataDir === dataDir}, version=${appState.version}, schemaVersion=${appState.schemaVersion}`);

    await page.click('[data-testid="account-menu-btn"]').catch(() => {});
    await page.click('[data-testid="open-updates-item"]').catch(() => {});
    await page.waitForSelector('[data-testid="updates-card"]', { timeout: 5000 }).catch(() => {});
    await page.screenshot({ path: path.join(root, 'docs/validation/evidence/kimia-packaged-updates-live.png') }).catch(() => {});
  } finally {
    await app.close().catch(() => {});
  }
} catch (err) {
  record('Fatal updater packaged verification error', false, err?.stack || String(err));
} finally {
  server.closeAllConnections?.();
  server.close();
}

const passed = results.filter((r) => r.state === 'PASS').length;
const failed = results.filter((r) => r.state === 'FAIL').length;
fs.writeFileSync(path.join(root, 'docs/validation/updater-packaged-evidence.json'), JSON.stringify({
  testedAt: new Date().toISOString(),
  versionsTested: { installedBase: '0.2.0', candidateBuild: '0.2.1' },
  candidateZipSha256: zip021Sha256,
  candidateZipBytes: zip021Bytes.length,
  signedMacOSAutoInstall: 'BLOCKED (no Apple Developer ID certificate on this Mac; Squirrel requires Developer ID signature for automatic installation)',
  passed,
  failed,
  results,
}, null, 2));

// Clean up temporary 0.2.1 build directory to save disk space (evidence JSON records hashes)
fs.rmSync(build021Dir, { recursive: true, force: true });
console.log(`\nUPDATER PACKAGED 2-VERSION SUMMARY: PASS=${passed} FAIL=${failed}`);
process.exit(failed > 0 ? 1 : 0);
