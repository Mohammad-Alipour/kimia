import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RELEASE_MANIFEST_FILE_NAME,
  RELEASE_SIGNATURE_FILE_NAME,
  TRUSTED_RELEASE_PUBLIC_KEY_PEM,
  evaluateDiskSpace,
  evaluateInstallGuard,
  friendlyUpdateError,
  isAllowedLoopbackFeedUrl,
  isHomebrewCaskroomPath,
  isHomebrewManagedBundlePath,
  isTrustedAssetDownloadUrl,
  isTrustedRedirectTarget,
  isTrustedReleasePageUrl,
  type ReleaseManifest,
} from '@kimi-bot/protocol';
import { buildSignedReleaseManifestFiles, signReleaseManifestBytes, verifyAndParseReleaseManifest, verifyReleaseManifestSignature } from '@kimi-bot/core';

const extractControl = { delayMs: 0 };
vi.mock('../../apps/desktop/src/main/update-zip.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/desktop/src/main/update-zip.js')>();
  return {
    ...actual,
    extractZipSafely: async (zipPath: string, destDir: string) => {
      const ms = extractControl.delayMs;
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      return actual.extractZipSafely(zipPath, destDir);
    },
  };
});
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getAppPath: () => '/tmp/kb-fake-electron-bundle/Kimia.app/Contents/MacOS/Kimia',
  },
}));
import { AppUpdateManager } from '../../apps/desktop/src/main/updater.js';

function sampleManifest(overrides: Partial<ReleaseManifest> = {}): ReleaseManifest {
  return {
    schemaVersion: 1,
    product: 'Kimia',
    appId: 'ai.kimibot.desktop',
    version: '0.3.0',
    channel: 'stable',
    platform: 'darwin',
    publishedAt: '2026-12-27T00:00:00.000Z',
    releaseNotes: 'Custom signed updates and Homebrew support.',
    assets: [
      { platform: 'darwin', arch: 'arm64', format: 'zip', fileName: 'Kimia-0.3.0-arm64.zip', sizeBytes: 135_000_000, sha256: 'a'.repeat(64) },
      { platform: 'darwin', arch: 'arm64', format: 'dmg', fileName: 'Kimia-0.3.0-arm64.dmg', sizeBytes: 140_000_000, sha256: 'b'.repeat(64) },
      { platform: 'darwin', arch: 'x64', format: 'zip', fileName: 'Kimia-0.3.0-x64.zip', sizeBytes: 136_000_000, sha256: 'c'.repeat(64) },
      { platform: 'darwin', arch: 'x64', format: 'dmg', fileName: 'Kimia-0.3.0-x64.dmg', sizeBytes: 141_000_000, sha256: 'd'.repeat(64) },
    ],
    ...overrides,
  };
}

describe('Custom updater release trust and pure policy', () => {
  it('embeds a valid Ed25519 public key and uses canonical file names for manifest and signature', () => {
    const pub = crypto.createPublicKey(TRUSTED_RELEASE_PUBLIC_KEY_PEM);
    expect(pub.asymmetricKeyType).toBe('ed25519');
    expect(fs.readFileSync('resources/keys/release-ed25519-public.pem', 'utf8').trim()).toBe(TRUSTED_RELEASE_PUBLIC_KEY_PEM.trim());
    expect(RELEASE_MANIFEST_FILE_NAME).toBe('kimia-release.json');
    expect(RELEASE_SIGNATURE_FILE_NAME).toBe('kimia-release.json.sig');
  });

  it('signs and verifies Ed25519 over raw manifest bytes and rejects any tampering or wrong key', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const { jsonBytes, signatureBase64 } = buildSignedReleaseManifestFiles(sampleManifest(), privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    const parsed = verifyAndParseReleaseManifest(jsonBytes, signatureBase64, pubPem);
    expect(parsed.version).toBe('0.3.0');

    const tampered = Buffer.from(jsonBytes.toString('utf8').replace('0.3.0', '0.3.1'));
    expect(verifyReleaseManifestSignature(tampered, signatureBase64, pubPem)).toBe(false);
    expect(() => verifyAndParseReleaseManifest(tampered, signatureBase64, pubPem)).toThrow(/signature verification failed/i);

    const wrongKeys = crypto.generateKeyPairSync('ed25519');
    const wrongSig = signReleaseManifestBytes(jsonBytes, wrongKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    expect(() => verifyAndParseReleaseManifest(jsonBytes, wrongSig, pubPem)).toThrow();
    expect(() => verifyAndParseReleaseManifest(jsonBytes, 'not-valid-base64!!!', pubPem)).toThrow();
  });

  it('rejects duplicate asset entries and path-like fileName values in schema', () => {
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const dup = sampleManifest({ assets: [
      { platform: 'darwin', arch: 'arm64', format: 'zip', fileName: 'Kimia-0.3.0-arm64.zip', sizeBytes: 100, sha256: 'a'.repeat(64) },
      { platform: 'darwin', arch: 'arm64', format: 'zip', fileName: 'Kimia-0.3.0-other.zip', sizeBytes: 100, sha256: 'b'.repeat(64) },
    ] });
    const bytes = Buffer.from(JSON.stringify(dup));
    expect(() => verifyAndParseReleaseManifest(bytes, signReleaseManifestBytes(bytes, privPem), pubPem)).toThrow(/Duplicate asset/);

    const badName = sampleManifest({ assets: [{ platform: 'darwin', arch: 'arm64', format: 'zip', fileName: '../evil.zip', sizeBytes: 100, sha256: 'a'.repeat(64) }] });
    const b2 = Buffer.from(JSON.stringify(badName));
    expect(() => verifyAndParseReleaseManifest(b2, signReleaseManifestBytes(b2, privPem), pubPem)).toThrow();
  });

  it('enforces strict HTTPS GitHub release URLs in production and loopback-only URLs in test mode', () => {
    expect(isTrustedAssetDownloadUrl('https://github.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/Kimia-0.3.0-arm64.zip', false)).toBe(true);
    for (const bad of [
      'http://github.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/x.zip',
      'https://evil.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/x.zip',
      'https://user:pass@github.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/x.zip',
      'https://github.com:444/Mohammad-Alipour/kimia/releases/download/v0.3.0/x.zip',
      'https://github.com/other/kimia/releases/download/v0.3.0/x.zip',
      'https://github.com/Mohammad-Alipour/kimia/releases/download/v0.3.0/../../evil',
      'http://127.0.0.1:8080/Kimia.zip',
    ]) {
      expect(isTrustedAssetDownloadUrl(bad, false)).toBe(false);
    }
    expect(isTrustedAssetDownloadUrl('http://127.0.0.1:5555/Kimia-0.3.0-arm64.zip', true)).toBe(true);
    expect(isTrustedAssetDownloadUrl('http://127.0.0.1@evil.com/a.zip', true)).toBe(false);
    expect(isAllowedLoopbackFeedUrl('http://localhost:9999/feed')).toBe(true);

    expect(isTrustedRedirectTarget('https://release-assets.githubusercontent.com/abc/file', false)).toBe(true);
    expect(isTrustedRedirectTarget('https://objects.githubusercontent.com/abc', false)).toBe(true);
    expect(isTrustedRedirectTarget('https://evil.example.com/file', false)).toBe(false);
    expect(isTrustedRedirectTarget('http://release-assets.githubusercontent.com/x', false)).toBe(false);

    expect(isTrustedReleasePageUrl('https://github.com/Mohammad-Alipour/kimia/releases/tag/v0.3.0')).toBe(true);
    expect(isTrustedReleasePageUrl('https://github.com/Mohammad-Alipour/kimi-bot/releases')).toBe(false);
  });

  it('checks disk space requirement and blocks downgrade and concurrent/work-active installs', () => {
    const size = 100 * 1024 * 1024;
    const req = evaluateDiskSpace(1, size).requiredBytes;
    expect(evaluateDiskSpace(req - 1, size).ok).toBe(false);
    expect(evaluateDiskSpace(req, size).ok).toBe(true);

    const base = { status: 'downloaded', guidedInstallAllowed: true, activeRuns: 0, queuedJobs: 0, openingJobs: 0, pendingApprovals: 0, cuLeaseActive: false };
    expect(evaluateInstallGuard(base).ok).toBe(true);
    expect(evaluateInstallGuard({ ...base, activeRuns: 1 }).code).toBe('UPDATE_WORK_ACTIVE');
    expect(evaluateInstallGuard({ ...base, pendingApprovals: 1 }).code).toBe('UPDATE_WORK_ACTIVE');
    expect(evaluateInstallGuard({ ...base, cuLeaseActive: true }).code).toBe('UPDATE_WORK_ACTIVE');
    expect(evaluateInstallGuard({ ...base, status: 'downloading' }).code).toBe('UPDATE_NOT_DOWNLOADED');
    expect(evaluateInstallGuard({ ...base, guidedInstallAllowed: false }).code).toBe('GUIDED_INSTALL_UNAVAILABLE');
  });

  it('detects Homebrew Caskroom installs by path and maps error codes to friendly messages without leaking URLs', () => {
    expect(isHomebrewCaskroomPath('/opt/homebrew/Caskroom/kimia/0.3.0/Kimia.app')).toBe(true);
    expect(isHomebrewCaskroomPath('/Users/example/Applications/Kimia.app')).toBe(false);
    expect(isHomebrewManagedBundlePath('/opt/homebrew/Caskroom/kimia/0.3.0/Kimia.app', [])).toBe(true);
    expect(isHomebrewManagedBundlePath('/custom/apps/Kimia.app', [
      { linkPath: '/opt/homebrew/Caskroom/kimia/0.3.0/Kimia.app', resolvedTarget: '/custom/apps/Kimia.app' },
    ])).toBe(true);
    expect(isHomebrewManagedBundlePath('/Users/example/Applications/Kimia.app', [
      { linkPath: '/opt/homebrew/Caskroom/other/1.0/Other.app', resolvedTarget: '/opt/homebrew/Caskroom/other/1.0/Other.app' },
    ])).toBe(false);
    expect(isHomebrewManagedBundlePath('/Users/example/Applications/Kimia.app', [])).toBe(false);
    expect(friendlyUpdateError(new Error('CHECKSUM_MISMATCH: sha mismatch'))).toContain('SHA-256');
    expect(friendlyUpdateError(new Error('INSUFFICIENT_DISK_SPACE'))).toContain('disk space');
    expect(friendlyUpdateError(new Error('ARCH_MISMATCH: wrong arch'))).toContain('architecture');
    expect(friendlyUpdateError(new Error('ZIP_PATH_TRAVERSAL'))).toContain('unsafe');
  });
});

function makeUpdaterZip(dir: string, version: string): { zipBytes: Buffer; sha256: string; fileName: string } {
  const appDir = path.join(dir, `bundle-${version}`, 'Kimia.app');
  fs.mkdirSync(path.join(appDir, 'Contents', 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(appDir, 'Contents', 'Resources', 'native'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>CFBundleIdentifier</key><string>ai.kimibot.desktop</string>\n<key>CFBundleName</key><string>Kimia</string>\n<key>CFBundleShortVersionString</key><string>${version}</string>\n<key>CFBundleExecutable</key><string>Kimia</string>\n</dict></plist>\n`);
  const lipoArch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  execFileSync('lipo', ['-thin', lipoArch, 'resources/native/kb-pty', '-output', path.join(appDir, 'Contents', 'MacOS', 'Kimia')]);
  execFileSync('lipo', ['-thin', lipoArch, 'resources/native/kb-pty', '-output', path.join(appDir, 'Contents', 'Resources', 'native', 'kb-pty')]);
  fs.chmodSync(path.join(appDir, 'Contents', 'MacOS', 'Kimia'), 0o755);
  fs.chmodSync(path.join(appDir, 'Contents', 'Resources', 'native', 'kb-pty'), 0o755);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--identifier', 'ai.kimibot.desktop', appDir]);
  execFileSync('codesign', ['--verify', '--deep', '--strict', appDir]);
  const zipPath = path.join(dir, `Kimia-${version}-${process.arch}.zip`);
  execFileSync('ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noqtn', '--keepParent', appDir, zipPath]);
  const zipBytes = fs.readFileSync(zipPath);
  return { zipBytes, sha256: crypto.createHash('sha256').update(zipBytes).digest('hex'), fileName: path.basename(zipPath) };
}

describe('Phase 15 — update channel and operation generation consistency', () => {
  const keys = crypto.generateKeyPairSync('ed25519');
  const wrongKeys = crypto.generateKeyPairSync('ed25519');
  const privPem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  let server: http.Server;
  let origin = '';
  let tmpRoot = '';
  let releases: Record<string, { version: string; channel: 'stable' | 'beta'; zip: Buffer; sha256: string; fileName: string; manifestBytes: Buffer; sig: string; tamperZip?: Buffer; manifestOverride?: Record<string, unknown> }> = {};
  const ctrl = {
    holdStableFeed: false,
    stableFeedResumes: [] as Array<() => void>,
    stableAssetHits: 0,
    holdStableAsset: false,
    stableAssetResumes: [] as Array<() => void>,
    tamperStableZip: false,
  };

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-upd-chan-'));
    extractControl.delayMs = 0;
    const stableZip = makeUpdaterZip(tmpRoot, '0.8.0');
    const betaZip = makeUpdaterZip(tmpRoot, '0.9.0-beta.1');
    const mkManifest = (version: string, channel: 'stable' | 'beta', z: { fileName: string; sizeBytes: number; sha256: string }) => {
      const m: ReleaseManifest = {
        schemaVersion: 1, product: 'Kimia', appId: 'ai.kimibot.desktop', version, channel, platform: 'darwin',
        publishedAt: '2027-01-01T00:00:00.000Z', releaseNotes: `Release ${version}`,
        assets: [{ platform: 'darwin', arch: process.arch as 'arm64' | 'x64', format: 'zip', fileName: z.fileName, sizeBytes: z.sizeBytes, sha256: z.sha256 }],
      };
      const { jsonBytes, signatureBase64 } = buildSignedReleaseManifestFiles(m, privPem);
      return { manifestBytes: jsonBytes, sig: signatureBase64 };
    };
    releases = {
      stable: {
        version: '0.8.0', channel: 'stable', zip: stableZip.zipBytes, sha256: stableZip.sha256, fileName: stableZip.fileName,
        ...mkManifest('0.8.0', 'stable', { fileName: stableZip.fileName, sizeBytes: stableZip.zipBytes.length, sha256: stableZip.sha256 }),
      },
      beta: {
        version: '0.9.0-beta.1', channel: 'beta', zip: betaZip.zipBytes, sha256: betaZip.sha256, fileName: betaZip.fileName,
        ...mkManifest('0.9.0-beta.1', 'beta', { fileName: betaZip.fileName, sizeBytes: betaZip.zipBytes.length, sha256: betaZip.sha256 }),
      },
    };
    ctrl.holdStableFeed = false;
    ctrl.stableFeedResumes = [];
    ctrl.stableAssetHits = 0;
    ctrl.holdStableAsset = false;
    ctrl.stableAssetResumes = [];
    ctrl.tamperStableZip = false;

    server = http.createServer(async (req, res) => {
      const u = new URL(req.url || '/', origin || 'http://127.0.0.1');
      const ch = u.searchParams.get('channel');
      const sendJson = (obj: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

      if (u.pathname === '/feed/release') {
        const r = releases[ch === 'beta' ? 'beta' : 'stable'];
        if (ch === 'stable' && ctrl.holdStableFeed) {
          await new Promise<void>((resume) => { ctrl.stableFeedResumes.push(resume); });
        }
        return sendJson({
          tag_name: `v${r.version}`,
          prerelease: r.channel === 'beta',
          draft: false,
          published_at: '2027-01-01T00:00:00.000Z',
          html_url: `https://github.com/Mohammad-Alipour/kimia/releases/tag/v${r.version}`,
          assets: [
            { name: RELEASE_MANIFEST_FILE_NAME, browser_download_url: `${origin}/${r.channel}/kimia-release.json`, size: r.manifestBytes.length },
            { name: RELEASE_SIGNATURE_FILE_NAME, browser_download_url: `${origin}/${r.channel}/kimia-release.json.sig`, size: Buffer.byteLength(r.sig) },
            { name: r.fileName, browser_download_url: `${origin}/${r.channel}/${r.fileName}`, size: r.zip.length },
          ],
        });
      }
      const mStable = u.pathname === '/stable/kimia-release.json';
      const mBeta = u.pathname === '/beta/kimia-release.json';
      if (mStable || mBeta) {
        const r = releases[mStable ? 'stable' : 'beta'];
        if (mStable && ctrl.holdStableFeed) await new Promise<void>((resume) => { ctrl.stableFeedResumes.push(resume); });
        res.writeHead(200); res.end(r.manifestBytes); return;
      }
      if (u.pathname === '/stable/kimia-release.json.sig' || u.pathname === '/beta/kimia-release.json.sig') {
        const r = releases[u.pathname.startsWith('/beta') ? 'beta' : 'stable'];
        res.writeHead(200); res.end(r.sig); return;
      }
      if (u.pathname === `/stable/${releases.stable.fileName}`) {
        ctrl.stableAssetHits++;
        let alreadySent = 0;
        if (ctrl.holdStableAsset) {
          const prefixLen = Math.min(16384, releases.stable.zip.length);
          res.writeHead(200, { 'content-length': releases.stable.zip.length });
          res.write(releases.stable.zip.subarray(0, prefixLen));
          alreadySent = prefixLen;
          await new Promise<void>((resume) => { ctrl.stableAssetResumes.push(resume); });
        }
        const bytes = ctrl.tamperStableZip ? Buffer.from(releases.stable.zip.map((b, i) => (i === 0 ? b ^ 0xff : b))) : releases.stable.zip;
        if (!res.headersSent) res.writeHead(200, { 'content-length': bytes.length });
        res.end(bytes.subarray(alreadySent)); return;
      }
      if (u.pathname === `/beta/${releases.beta.fileName}`) {
        res.writeHead(200, { 'content-length': releases.beta.zip.length }); res.end(releases.beta.zip); return;
      }
      res.writeHead(404); res.end('not found');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    process.env.KIMI_BOT_TEST_UPDATER = '1';
    process.env.KIMI_TEST_RELEASE_FEED_URL = `${origin}/feed`;
    fs.writeFileSync(path.join(tmpRoot, 'test-pub.pem'), pubPem, 'utf8');
    process.env.KIMI_TEST_RELEASE_PUBLIC_KEY_FILE = path.join(tmpRoot, 'test-pub.pem');
  });

  afterEach(async () => {
    for (const r of ctrl.stableFeedResumes.splice(0)) r();
    for (const r of ctrl.stableAssetResumes.splice(0)) r();
    extractControl.delayMs = 0;
    try { server.closeAllConnections?.(); } catch { /* ignore */ }
    await new Promise<void>((r) => server.close(() => r()));
    delete process.env.KIMI_BOT_TEST_UPDATER;
    delete process.env.KIMI_TEST_RELEASE_FEED_URL;
    delete process.env.KIMI_TEST_RELEASE_PUBLIC_KEY_FILE;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function makeMgr(opts?: { currentVersion?: string; onBackup?: () => Promise<void> }) {
    const dir = path.join(tmpRoot, `data-${crypto.randomBytes(3).toString('hex')}`);
    fs.mkdirSync(dir, { recursive: true });
    const emitted: Array<{ status: string; channel: string; latestVersion: string | null; percent: number | null }> = [];
    let maintenance = false;
    const flags = { activeRuns: 0, quitCalled: 0 };
    const orch = {
      appDataDir: dir,
      settingsGet: () => ({ autoCheckUpdates: false, autoDownloadUpdates: false, betaUpdates: false }),
      store: { getKv: (_k: string, d: unknown) => d, setKv: () => undefined, addAudit: () => undefined },
      appGetState: () => ({ activeRuns: flags.activeRuns, queuedJobs: 0, openingJobs: 0, pendingApprovals: 0, schemaVersion: 7 }),
      cu: { getLease: () => null },
      setUpdateMaintenanceMode: (v: boolean) => { maintenance = v; },
      isUpdateMaintenanceMode: () => maintenance,
      appCreateBackup: async () => {
        if (opts?.onBackup) await opts.onBackup();
        return { path: path.join(dir, 'backup.sqlite') };
      },
    } as unknown as ConstructorParameters<typeof AppUpdateManager>[0]['orch'];
    const mgr = new AppUpdateManager({
      orch,
      currentVersion: opts?.currentVersion ?? '0.7.0',
      emit: (st) => { emitted.push({ status: st.status, channel: st.channel, latestVersion: st.latestVersion, percent: st.percent }); },
      prepareQuitForInstall: async () => { flags.quitCalled++; },
    });
    return { mgr, emitted, flags, dir };
  }

  async function waitFor(cond: () => boolean, ms = 5000, label = 'cond'): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (cond()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  it('channel switch during an active download aborts/invalidate obsolete work and never publishes its staging', async () => {
    const { mgr, emitted } = makeMgr();
    try {
      const chk = await mgr.check(true);
      expect(chk.status).toBe('available');
      expect(chk.latestVersion).toBe('0.8.0');

      ctrl.holdStableAsset = true;
      const dl = mgr.download();
      await waitFor(() => ctrl.stableAssetHits === 1 && emitted.some((e) => e.status === 'downloading' && (e.percent ?? 0) > 0), 5000, 'partial download progress');
      await new Promise((r) => setTimeout(r, 40));
      const beforeSwitchIdx = emitted.length;

      mgr.applySettings({ autoCheckUpdates: false, autoDownloadUpdates: false, betaUpdates: true });
      const afterSwitch = mgr.getState();
      expect(afterSwitch.channel).toBe('beta');
      expect(afterSwitch.status).toBe('idle');
      expect(afterSwitch.latestVersion).toBeNull();

      for (const r of ctrl.stableAssetResumes.splice(0)) r();
      const dlRes = await dl;
      expect(dlRes.status).not.toBe('downloaded');
      await new Promise((r) => setTimeout(r, 60));

      const postSwitch = emitted.slice(beforeSwitchIdx);
      expect(postSwitch.filter((e) => ['downloading', 'preparing', 'downloaded'].includes(e.status))).toEqual([]);
      expect(mgr.getState().status).toBe('idle');
      expect(mgr.getState().latestVersion).toBeNull();

      const betaChk = await mgr.check(true);
      expect(betaChk.status).toBe('available');
      expect(betaChk.latestVersion).toBe('0.9.0-beta.1');
      expect(mgr.getState().channel).toBe('beta');
    } finally {
      mgr.dispose();
    }
  }, 30000);

  it('delayed feed from old channel cannot overwrite newer check after channel switch and old checkPromise is not reused', async () => {
    const { mgr } = makeMgr();
    try {
      ctrl.holdStableFeed = true;
      const oldCheck = mgr.check(true);
      await new Promise((r) => setTimeout(r, 60));
      expect(mgr.getState().status).toBe('checking');

      mgr.applySettings({ autoCheckUpdates: false, autoDownloadUpdates: false, betaUpdates: true });
      const betaCheckP = mgr.check(true);
      ctrl.holdStableFeed = false;
      for (const r of ctrl.stableFeedResumes.splice(0)) r();

      const [oldRes, betaRes] = await Promise.all([oldCheck, betaCheckP]);
      expect(betaRes.status).toBe('available');
      expect(betaRes.latestVersion).toBe('0.9.0-beta.1');
      await new Promise((r) => setTimeout(r, 80));
      expect(oldRes.channel).toBe('beta');
      expect(mgr.getState().channel).toBe('beta');
      expect(mgr.getState().latestVersion).toBe('0.9.0-beta.1');
      expect(mgr.getState().status).toBe('available');
    } finally {
      mgr.dispose();
    }
  }, 30000);

  it('a second check during an active download does not overwrite download status or verified snapshot', async () => {
    const { mgr } = makeMgr();
    try {
      await mgr.check(true);
      ctrl.holdStableAsset = true;
      const dl = mgr.download();
      await waitFor(() => ctrl.stableAssetHits === 1, 5000, 'download started');
      await new Promise((r) => setTimeout(r, 30));
      expect(mgr.getState().status).toBe('downloading');

      const mid = await mgr.check(true);
      expect(mid.status).toBe('downloading');
      expect(mgr.getState().status).toBe('downloading');
      expect(ctrl.stableAssetHits).toBe(1);

      for (const r of ctrl.stableAssetResumes.splice(0)) r();
      const done = await dl;
      expect(done.status).toBe('downloaded');
      expect(done.latestVersion).toBe('0.8.0');
    } finally {
      mgr.dispose();
    }
  }, 30000);

  it('cancel during delayed extraction never publishes downloaded and later fresh download still works', async () => {
    const { mgr } = makeMgr();
    try {
      await mgr.check(true);
      extractControl.delayMs = 250;
      const dl = mgr.download();
      await waitFor(() => mgr.getState().status === 'preparing', 8000, 'preparing status');
      mgr.cancelDownload();
      expect(mgr.getState().status).toBe('available');
      await dl;
      await new Promise((r) => setTimeout(r, 120));
      expect(mgr.getState().status).toBe('available');
      expect(mgr.getState().statusMessage).toContain('Download cancelled');
      expect(mgr.getState().statusMessage).not.toMatch(/verified/);
      const notReady = await mgr.restartAndInstall();
      expect(notReady.ok).toBe(false);
      expect(['UPDATE_NOT_DOWNLOADED', 'GUIDED_INSTALL_UNAVAILABLE']).toContain(notReady.code);
      expect(fs.readdirSync(path.join((mgr as unknown as { userDataDir: string }).userDataDir, 'updates', 'staging'))).toHaveLength(0);

      extractControl.delayMs = 0;
      const again = await mgr.download();
      expect(again.status).toBe('downloaded');
      expect(again.latestVersion).toBe('0.8.0');
    } finally {
      mgr.dispose();
    }
  }, 30000);

  it('rejects bad signature, tampered zip and wrong architecture without making anything installable', async () => {
    const { mgr } = makeMgr();
    try {
      // Bad signature via wrong key signer on stable manifest asset endpoint: intercept by replacing key file with wrong key pub
      fs.writeFileSync(path.join(tmpRoot, 'wrong-pub.pem'), wrongKeys.publicKey.export({ type: 'spki', format: 'pem' }));
      // Wrong key file as trusted test pubkey -> server-signed manifest fails verification.
      process.env.KIMI_TEST_RELEASE_PUBLIC_KEY_FILE = path.join(tmpRoot, 'wrong-pub.pem');
      const badSig = await mgr.check(true);
      expect(badSig.status).toBe('error');
      expect(badSig.lastError).toMatch(/signature/i);
      expect(ctrl.stableAssetHits).toBe(0);
      expect((await mgr.download()).status).toBe('error');

      // Restore correct key, tamper ZIP bytes -> SHA-256 mismatch -> never downloaded/staged.
      process.env.KIMI_TEST_RELEASE_PUBLIC_KEY_FILE = path.join(tmpRoot, 'test-pub.pem');
      ctrl.tamperStableZip = true;
      await mgr.check(true);
      const tampered = await mgr.download();
      expect(tampered.status).toBe('error');
      expect(tampered.lastError).toMatch(/checksum/i);

      // Wrong architecture manifest: only x64 zip listed while running on arm64 (or vice versa) -> ARCH_MISMATCH error.
      const otherArch = process.arch === 'arm64' ? 'x64' : 'arm64';
      const badArchManifest: ReleaseManifest = {
        schemaVersion: 1, product: 'Kimia', appId: 'ai.kimibot.desktop', version: '0.8.0', channel: 'stable', platform: 'darwin',
        publishedAt: '2027-01-01T00:00:00.000Z', releaseNotes: 'wrong arch',
        assets: [{ platform: 'darwin', arch: otherArch, format: 'zip', fileName: `Kimia-0.8.0-${otherArch}.zip`, sizeBytes: 100, sha256: 'd'.repeat(64) }],
      };
      const { jsonBytes, signatureBase64 } = buildSignedReleaseManifestFiles(badArchManifest, privPem);
      releases.wrongArch = { version: '0.8.0', channel: 'stable', zip: Buffer.alloc(0), sha256: '', fileName: '', manifestBytes: jsonBytes, sig: signatureBase64 };
      // Temporarily swap stable manifest/signature/filename with signed wrong-arch asset metadata.
      // Simpler: temporarily patch server request handling through a dedicated route already supported — add via http request listener is fixed, so use releases.stable manifest swap:
      const savedManifest = releases.stable.manifestBytes;
      const savedSig = releases.stable.sig;
      const savedZipFile = releases.stable.fileName;
      releases.stable.manifestBytes = jsonBytes;
      releases.stable.sig = signatureBase64;
      releases.stable.fileName = `Kimia-0.8.0-${otherArch}.zip`;
      const archRes = await mgr.check(true);
      releases.stable.manifestBytes = savedManifest;
      releases.stable.sig = savedSig;
      releases.stable.fileName = savedZipFile;
      expect(archRes.status).toBe('error');
      expect(archRes.lastError).toMatch(/architecture/i);
    } finally {
      mgr.dispose();
    }
  }, 30000);

  it('active-work guard blocks install and channel switch during pre-update backup prevents handoff', async () => {
    let releaseBackup!: () => void;
    const backupGate = new Promise<void>((r) => { releaseBackup = r; });
    let backupEntered = false;
    const { mgr, flags } = makeMgr({
      onBackup: async () => { backupEntered = true; await backupGate; },
    });
    try {
      await mgr.check(true);
      await mgr.download();
      expect(mgr.getState().status).toBe('downloaded');

      flags.activeRuns = 1;
      const blocked = await mgr.restartAndInstall();
      expect(blocked.ok).toBe(false);
      expect(blocked.code).toBe('UPDATE_WORK_ACTIVE');
      expect(mgr.isMaintenanceModeActive()).toBe(false);
      expect(flags.quitCalled).toBe(0);
      flags.activeRuns = 0;

      const installP = mgr.restartAndInstall();
      await waitFor(() => backupEntered, 5000, 'backup started');
      mgr.applySettings({ autoCheckUpdates: false, autoDownloadUpdates: false, betaUpdates: true });
      releaseBackup();
      const instRes = await installP;
      expect(instRes.ok).toBe(false);
      expect(mgr.isMaintenanceModeActive()).toBe(false);
      expect(flags.quitCalled).toBe(0);
    } finally {
      mgr.dispose();
    }
  }, 30000);
});

describe('Phase 15 — Homebrew-managed behavior preserved', () => {
  it('never starts guided download on a Homebrew-managed install and directs to brew upgrade', async () => {
    const mgr = makeMgrHomebrew();
    const dir = (mgr as unknown as { userDataDir: string }).userDataDir;
    expect(mgr.getState().installMode).toBe('homebrew-managed');
    expect(mgr.getState().canGuidedInstall).toBe(false);
    const res = await mgr.download();
    expect(res.statusMessage).toContain('brew upgrade');
    expect(res.status).not.toBe('downloaded');
    mgr.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

function makeMgrHomebrew() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-upd-hb-'));
  const orch = {
    appDataDir: dir,
    settingsGet: () => ({ autoCheckUpdates: false, autoDownloadUpdates: false, betaUpdates: false }),
    store: { getKv: (_k: string, d: unknown) => d, setKv: () => undefined, addAudit: () => undefined },
    appGetState: () => ({ activeRuns: 0, queuedJobs: 0, openingJobs: 0, pendingApprovals: 0, schemaVersion: 7 }),
    cu: { getLease: () => null },
    setUpdateMaintenanceMode: () => undefined,
    isUpdateMaintenanceMode: () => false,
  } as unknown as ConstructorParameters<typeof AppUpdateManager>[0]['orch'];
  const mgr = new AppUpdateManager({
    orch, currentVersion: '0.7.0', emit: () => undefined, prepareQuitForInstall: async () => undefined,
  });
  (mgr as unknown as { isHomebrew: boolean }).isHomebrew = true;
  const internal = mgr as unknown as { state: { installMode: string; isHomebrewInstall: boolean } };
  internal.state.installMode = 'homebrew-managed';
  internal.state.isHomebrewInstall = true;
  return mgr;
}
