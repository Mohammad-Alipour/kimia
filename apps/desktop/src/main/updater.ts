import { app } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { spawn } from 'node:child_process';
import semver from 'semver';
import {
  AppError,
  KIMIA_GITHUB_RELEASES_API,
  KIMIA_GITHUB_RELEASES_LIST_API,
  KIMIA_RELEASES_URL,
  RELEASE_MANIFEST_FILE_NAME,
  RELEASE_SIGNATURE_FILE_NAME,
  evaluateDiskSpace,
  evaluateInstallGuard,
  friendlyUpdateError,
  isAllowedLoopbackFeedUrl,
  isHomebrewManagedBundlePath,
  isTrustedAssetDownloadUrl,
  isTrustedRedirectTarget,
  isTrustedReleasePageUrl,
  sanitizeReleaseNotes,
  type CpuArch,
  type ReleaseAsset,
  type ReleaseChannel,
  type ReleaseManifest,
  type UpdateState,
} from '@kimi-bot/protocol';
import { sha256HexOfFile, verifyAndParseReleaseManifest, type Orchestrator } from '@kimi-bot/core';
import { extractZipSafely, validateMacAppBundle } from './update-zip.js';
import { finalizeHealthyInstallIfPending, readAndConsumeInstallResult, writeInstallHelperScript } from './update-installer.js';

export interface InstallResponse {
  ok: boolean;
  code: string;
  message: string;
  reasons: string[];
}

function collectCaskroomAppLinks(): Array<{ linkPath: string; resolvedTarget: string }> {
  const roots = ['/opt/homebrew/Caskroom/kimia', '/usr/local/Caskroom/kimia'];
  const links: Array<{ linkPath: string; resolvedTarget: string }> = [];
  for (const root of roots) {
    let versions: string[] = [];
    try { versions = fs.readdirSync(root); } catch { continue; }
    for (const version of versions) {
      const linkPath = path.join(root, version, 'Kimia.app');
      try { links.push({ linkPath, resolvedTarget: fs.realpathSync(linkPath) }); } catch { /* stale symlink */ }
    }
  }
  return links;
}

export interface AppUpdateManagerDeps {
  orch: Orchestrator;
  currentVersion: string;
  emit: (state: UpdateState) => void;
  prepareQuitForInstall: () => Promise<void>;
}

interface VerifiedReleaseInfo {
  version: string;
  publishedAt: string | null;
  releasePageUrl: string;
  manifest: ReleaseManifest | null;
  asset: ReleaseAsset | null;
  downloadUrl: string;
}

interface VerifiedReleaseSnapshot {
  readonly channel: ReleaseChannel;
  readonly version: string;
  readonly publishedAt: string | null;
  readonly releaseNotes: string;
  readonly releasePageUrl: string;
  readonly assetFileName: string;
  readonly downloadUrl: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly manifest: ReleaseManifest;
}

interface StagedUpdateAsset {
  readonly generation: number;
  readonly channel: ReleaseChannel;
  readonly version: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly assetFileName: string;
  readonly stagedDir: string;
  readonly stagedAppPath: string;
}

const MAX_META_BYTES = 8 * 1024 * 1024;
const MAX_SIG_BYTES = 64 * 1024;



function httpsOrHttpMod(u: URL, allowLoopbackTest: boolean) {
  if (u.protocol === 'https:') return https;
  if (allowLoopbackTest && u.protocol === 'http:') return http;
  throw new AppError('BLOCKED_SCHEME', 'Only HTTPS downloads are allowed');
}

function validateRequestUrl(rawUrl: string, opts: { allowLoopbackTest: boolean; kind: 'github-api' | 'asset'; isRedirect?: boolean }): URL {
  const u = new URL(rawUrl);
  if (opts.allowLoopbackTest) {
    if (!isAllowedLoopbackFeedUrl(rawUrl)) throw new AppError('BLOCKED_FEED_URL', 'Test update feed must be loopback HTTP only');
    return u;
  }
  if (u.protocol !== 'https:' || u.username || u.password) {
    throw new AppError('BLOCKED_URL', 'Update URLs must use trusted HTTPS without credentials');
  }
  if (opts.kind === 'github-api') {
    if (u.hostname !== 'api.github.com' || !u.pathname.startsWith('/repos/Mohammad-Alipour/kimia/releases')) {
      throw new AppError('BLOCKED_URL', 'Unexpected GitHub API endpoint');
    }
  } else if (opts.isRedirect) {
    if (!isTrustedRedirectTarget(rawUrl, false)) throw new AppError('BLOCKED_REDIRECT', 'Redirect target is not a trusted GitHub release host');
  } else {
    if (!isTrustedAssetDownloadUrl(rawUrl, false)) throw new AppError('BLOCKED_URL', 'Asset download URL is outside official Kimia GitHub Releases');
  }
  return u;
}

/** Buffered small-body GET with size cap, timeout and validated redirects. Used only for API JSON, manifest and signature. */
async function httpGetBuffer(
  initialUrl: string,
  opts: { allowLoopbackTest: boolean; kind: 'github-api' | 'asset'; maxBytes: number; timeoutMs: number; signal?: AbortSignal },
): Promise<{ body: Buffer; finalUrl: string }> {
  let current = initialUrl;
  for (let hop = 0; hop <= 5; hop++) {
    const u = validateRequestUrl(current, { allowLoopbackTest: opts.allowLoopbackTest, kind: opts.kind, isRedirect: hop > 0 });
    const body = await new Promise<Buffer>((resolve, reject) => {
      const req = httpsOrHttpMod(u, opts.allowLoopbackTest).get(u, {
        headers: {
          'User-Agent': 'Kimia-Updater/1.0',
          Accept: opts.kind === 'github-api' ? 'application/vnd.github+json' : 'application/octet-stream',
        },
      }, (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          const loc = res.headers.location;
          res.resume();
          if (!loc) { reject(new AppError('HTTP_REDIRECT', 'Redirect missing Location header')); return; }
          try {
            const next = new URL(loc, current).toString();
            // Validate redirect now so loop exits to next hop after inner promise resolves via special signal
            resolve(Buffer.concat([Buffer.from('__REDIRECT__' + next)]));
          } catch { reject(new AppError('BLOCKED_REDIRECT', 'Invalid redirect URL')); }
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new AppError(`HTTP_${status}`, `Release server returned HTTP ${status}`));
          return;
        }
        const cl = Number(res.headers['content-length'] ?? 0);
        if (cl > opts.maxBytes) { res.destroy(); reject(new AppError('DOWNLOAD_TOO_LARGE', 'Metadata response exceeds size limit')); return; }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c: Buffer) => {
          total += c.length;
          if (total > opts.maxBytes) res.destroy(new AppError('DOWNLOAD_TOO_LARGE', 'Response exceeded maximum allowed size'));
          else chunks.push(c);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      });
      req.setTimeout(opts.timeoutMs, () => req.destroy(new AppError('ETIMEDOUT', 'Update metadata request timed out')));
      if (opts.signal) {
        if (opts.signal.aborted) req.destroy(new AppError('CANCELLED', 'Cancelled'));
        opts.signal.addEventListener('abort', () => req.destroy(new AppError('CANCELLED', 'Cancelled')), { once: true });
      }
      req.on('error', reject);
    });
    if (body.length >= 14 && body.subarray(0, 12).toString('utf8') === '__REDIRECT__') {
      current = body.toString('utf8').slice(12);
      continue;
    }
    return { body, finalUrl: current };
  }
  throw new AppError('TOO_MANY_REDIRECTS', 'Too many redirects fetching release metadata');
}

/** Streams a large asset directly to .part on disk with inline SHA-256 and real byte progress. */
async function streamDownloadToFile(
  initialUrl: string,
  partPath: string,
  expectedSizeBytes: number,
  expectedSha256: string,
  opts: { allowLoopbackTest: boolean; signal: AbortSignal; onProgress: (received: number, total: number, bps: number) => void },
): Promise<{ sha256: string; bytes: number }> {
  let current = initialUrl;
  for (let hop = 0; hop <= 5; hop++) {
    const u = validateRequestUrl(current, { allowLoopbackTest: opts.allowLoopbackTest, kind: 'asset', isRedirect: hop > 0 });
    const result = await new Promise<{ done: boolean; redirectTo?: string; sha256?: string; bytes?: number }>((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      let received = 0;
      const startedAt = Date.now();
      let settled = false;
      let out: fs.WriteStream | null = null;
      const cleanupOut = () => {
        if (settled) return;
        settled = true;
        out?.destroy();
      };
      const req = httpsOrHttpMod(u, opts.allowLoopbackTest).get(u, {
        headers: { 'User-Agent': 'Kimia-Updater/1.0', Accept: 'application/octet-stream' },
      }, (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          const loc = res.headers.location;
          res.resume();
          if (!loc) { cleanupOut(); reject(new AppError('HTTP_REDIRECT', 'Missing redirect target')); return; }
          try { resolve({ done: false, redirectTo: new URL(loc, current).toString() }); } catch { reject(new AppError('BLOCKED_REDIRECT', 'Invalid redirect')); }
          return;
        }
        if (status !== 200) {
          res.resume();
          cleanupOut();
          reject(new AppError(`HTTP_${status}`, `Asset download failed with HTTP ${status}`));
          return;
        }
        const writeStream = fs.createWriteStream(partPath, { flags: 'w', mode: 0o600 });
        out = writeStream;
        res.on('data', (c: Buffer) => {
          received += c.length;
          hash.update(c);
          const elapsed = Math.max(0.05, (Date.now() - startedAt) / 1000);
          opts.onProgress(received, expectedSizeBytes, received / elapsed);
          if (expectedSizeBytes > 0 && received > expectedSizeBytes + 1024 * 1024) {
            res.destroy(new AppError('DOWNLOAD_SIZE_MISMATCH', 'Downloaded more bytes than manifest declares'));
          }
        });
        res.on('error', (err) => { cleanupOut(); reject(err); });
        writeStream.on('error', (err) => { res.destroy(); reject(err); });
        writeStream.on('finish', () => {
          writeStream.close(() => {
            if (settled) return;
            settled = true;
            resolve({ done: true, sha256: hash.digest('hex'), bytes: received });
          });
        });
        res.pipe(out);
      });
      req.setTimeout(30_000, () => req.destroy(new AppError('ETIMEDOUT', 'Asset download stalled for 30 seconds')));
      if (opts.signal.aborted) req.destroy(new AppError('CANCELLED', 'Download cancelled'));
      opts.signal.addEventListener('abort', () => req.destroy(new AppError('CANCELLED', 'Download cancelled')), { once: true });
      req.on('error', (err) => { cleanupOut(); reject(err); });
    });
    if (!result.done && result.redirectTo) {
      current = result.redirectTo;
      continue;
    }
    const sha256 = String(result.sha256 ?? '').toLowerCase();
    const bytes = Number(result.bytes ?? 0);
    if (expectedSizeBytes > 0 && bytes !== expectedSizeBytes) {
      throw new AppError('DOWNLOAD_SIZE_MISMATCH', `Expected ${expectedSizeBytes} bytes but received ${bytes}`);
    }
    if (sha256 !== expectedSha256.toLowerCase()) {
      throw new AppError('CHECKSUM_MISMATCH', `SHA-256 mismatch: expected manifest digest, got ${sha256.slice(0, 12)}…`);
    }
    return { sha256, bytes };
  }
  throw new AppError('TOO_MANY_REDIRECTS', 'Too many redirects downloading update asset');
}

export class AppUpdateManager {
  private state: UpdateState;
  private userDataDir: string;
  private bundlePath: string | null;
  private isHomebrew: boolean;
  private testMode: boolean;
  private testFeedBase: string | null = null;

  private verifiedRelease: VerifiedReleaseSnapshot | null = null;
  private stagedAsset: StagedUpdateAsset | null = null;

  private operationGen = 0;
  private checkSeq = 0;

  private downloadPromise: Promise<UpdateState> | null = null;
  private downloadAbort: AbortController | null = null;
  private checkPromise: Promise<UpdateState> | null = null;
  private checkPromiseGen = -1;
  private checkPromiseChannel: ReleaseChannel | null = null;
  private installPromise: Promise<InstallResponse> | null = null;
  private initialTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private lastProgressEmit = 0;
  private disposed = false;

  constructor(private readonly deps: AppUpdateManagerDeps) {
    this.userDataDir = deps.orch.appDataDir;
    this.bundlePath = app.isPackaged ? path.resolve(app.getAppPath(), '..', '..', '..') : null;
    let isHomebrew = false;
    if (this.bundlePath && process.platform === 'darwin') {
      try {
        const realBundle = fs.realpathSync(this.bundlePath);
        this.bundlePath = realBundle;
        isHomebrew = isHomebrewManagedBundlePath(realBundle, collectCaskroomAppLinks());
      } catch { /* bundle path fallback */ }
    }
    this.isHomebrew = isHomebrew;

    this.testMode = process.env.KIMI_BOT_TEST_UPDATER === '1';
    if (this.testMode && process.env.KIMI_TEST_RELEASE_FEED_URL) {
      const feed = process.env.KIMI_TEST_RELEASE_FEED_URL;
      if (!isAllowedLoopbackFeedUrl(feed)) throw new Error('KIMI_TEST_RELEASE_FEED_URL must be loopback HTTP');
      this.testFeedBase = feed.replace(/\/+$/, '');
    }

    const settings = this.deps.orch.settingsGet();
    const snoozed = this.deps.orch.store.getKv<string | null>('updates.snoozedVersion', null);

    this.state = {
      status: 'idle',
      currentVersion: this.deps.currentVersion,
      latestVersion: null,
      releaseDate: null,
      releaseNotes: '',
      releasePageUrl: KIMIA_RELEASES_URL,
      assetFileName: null,
      downloadSizeBytes: null,
      percent: null,
      bytesPerSecond: null,
      transferredBytes: null,
      totalBytes: null,
      retryAttempt: 0,
      lastCheckedAt: null,
      lastError: null,
      statusMessage: 'Automatic updates check official GitHub Releases for signed releases.',
      autoCheck: settings.autoCheckUpdates,
      autoDownload: settings.autoDownloadUpdates,
      channel: settings.betaUpdates ? 'beta' : 'stable',
      platform: process.platform,
      arch: process.arch,
      installMode: isHomebrew ? 'homebrew-managed' : (process.platform === 'darwin' && app.isPackaged ? 'guided-replace' : 'manual-download'),
      canGuidedInstall: !isHomebrew && process.platform === 'darwin' && app.isPackaged,
      isHomebrewInstall: isHomebrew,
      snoozedVersion: typeof snoozed === 'string' ? snoozed : null,
      postInstallNotice: null,
    };

    if (isHomebrew) {
      this.state.statusMessage = 'Installed via Homebrew. Update with: brew upgrade --cask mohammad-alipour/tap/kimia';
    } else if (!this.state.canGuidedInstall) {
      this.state.statusMessage = 'Check releases here; install updates manually from GitHub Releases (DMG).';
    }

    // Surface one-time result from guided helper after restart/rollback.
    try {
      const prev = readAndConsumeInstallResult(this.userDataDir);
      if (prev) {
        this.state.postInstallNotice = prev.status === 'success'
          ? `Updated to Kimia ${prev.version} successfully.`
          : prev.status === 'gatekeeper_pending'
            ? `Waiting for macOS Gatekeeper approval (Open Anyway) to launch Kimia ${prev.version}. Previous version backup is kept until launch is verified.`
            : prev.status === 'rolled_back'
              ? `Update did not complete; previous version was restored after data compatibility check (${prev.code}).`
              : prev.status === 'rollback_blocked'
                ? `Automatic rollback was held for data safety (${prev.code}); previous version backup remains available on disk.`
                : `Update did not complete; current installation was left unchanged (${prev.code}).`;
        this.state.statusMessage = this.state.postInstallNotice;
        this.deps.orch.store.addAudit({ actionClass: 'update_install_result', target: 'app-update', outcome: prev.status, metadata: { code: prev.code, version: prev.version } });
      }
      this.cleanupStaleBackups(prev?.code === 'INSTALLED' ? prev.version : null);
    } catch { /* never block startup on result cleanup */ }
  }

  private cleanupStaleBackups(installedVersion: string | null): void {
    if (!this.bundlePath || !installedVersion || this.deps.currentVersion !== installedVersion) return;
    const parent = path.dirname(this.bundlePath);
    try {
      for (const name of fs.readdirSync(parent)) {
        if (name.startsWith('.Kimia-backup-') && name.endsWith('.app')) {
          fs.rmSync(path.join(parent, name), { recursive: true, force: true });
        }
      }
    } catch { /* best effort */ }
  }

  getState(): UpdateState {
    this.state.canGuidedInstall = !this.state.isHomebrewInstall && process.platform === 'darwin' && app.isPackaged;
    return { ...this.state };
  }


  private push(): void {
    if (!this.disposed) this.deps.emit(this.getState());
  }

  private invalidateInFlightOperations(): void {
    this.operationGen += 1;
    this.checkSeq += 1;
    if (this.downloadAbort) {
      try { this.downloadAbort.abort(); } catch { /* ignore */ }
    }
  }

  private clearStagedDirSafely(dir: string | null): void {
    if (!dir) return;
    const stagingRoot = path.resolve(this.userDataDir, 'updates', 'staging');
    const resolved = path.resolve(dir);
    if (!resolved.startsWith(`${stagingRoot}${path.sep}`)) return;
    try { fs.rmSync(resolved, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  applySettings(settings: { autoCheckUpdates: boolean; autoDownloadUpdates: boolean; betaUpdates: boolean }): void {
    const nextChannel: ReleaseChannel = settings.betaUpdates ? 'beta' : 'stable';
    const channelChanged = this.state.channel !== nextChannel;
    this.state.autoCheck = settings.autoCheckUpdates;
    this.state.autoDownload = settings.autoDownloadUpdates;
    this.state.channel = nextChannel;
    if (channelChanged) {
      this.invalidateInFlightOperations();
      if (!this.installPromise && this.state.status !== 'installing') {
        const previousStagedDir = this.stagedAsset?.stagedDir ?? null;
        this.stagedAsset = null;
        this.verifiedRelease = null;
        this.clearStagedDirSafely(previousStagedDir);
        this.state.status = 'idle';
        this.state.latestVersion = null;
        this.state.assetFileName = null;
        this.state.downloadSizeBytes = null;
        this.state.releaseNotes = '';
        this.state.releaseDate = null;
        this.state.statusMessage = 'Update channel changed. Click Check for Updates to load verified releases for this channel.';
        this.state.percent = null;
        this.state.bytesPerSecond = null;
        this.state.transferredBytes = null;
        this.state.totalBytes = null;
        this.state.lastError = null;
      }
    }
    this.restartTimers();
    this.push();
  }

  start(): void {
    this.restartTimers();
  }

  private restartTimers(): void {
    if (this.initialTimer) { clearTimeout(this.initialTimer); this.initialTimer = null; }
    if (this.intervalTimer) { clearInterval(this.intervalTimer); this.intervalTimer = null; }
    if (!this.state.autoCheck || process.env.KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER === '1' || this.disposed) return;
    this.initialTimer = setTimeout(() => {
      if (!this.disposed && this.state.autoCheck) void this.check(false).catch(() => undefined);
    }, 12_000);
    this.initialTimer.unref?.();
    this.intervalTimer = setInterval(() => {
      if (!this.disposed && this.state.autoCheck) void this.check(false).catch(() => undefined);
    }, 4 * 60 * 60 * 1000);
    this.intervalTimer.unref?.();
  }

  private fetchApiRelease(channel: ReleaseChannel): Promise<Record<string, unknown>> {
    if (this.testFeedBase) {
      return httpGetBuffer(`${this.testFeedBase}/release?channel=${encodeURIComponent(channel)}`, {
        allowLoopbackTest: true, kind: 'github-api', maxBytes: MAX_META_BYTES, timeoutMs: 20_000,
      }).then(({ body }) => JSON.parse(body.toString('utf8')) as Record<string, unknown>);
    }
    const url = channel === 'beta' ? KIMIA_GITHUB_RELEASES_LIST_API : KIMIA_GITHUB_RELEASES_API;
    return httpGetBuffer(url, {
      allowLoopbackTest: false, kind: 'github-api', maxBytes: MAX_META_BYTES, timeoutMs: 20_000,
    }).then(({ body }) => {
      const parsed = JSON.parse(body.toString('utf8')) as unknown;
      if (Array.isArray(parsed)) {
        const candidates = parsed.filter((r) => r && typeof r === 'object' && !(r as Record<string, unknown>).draft
          && (channel === 'beta' || !(r as Record<string, unknown>).prerelease)) as Array<Record<string, unknown>>;
        candidates.sort((a, b) => semver.rcompare(String(a.tag_name ?? '0.0.0').replace(/^v/, ''), String(b.tag_name ?? '0.0.0').replace(/^v/, '')));
        if (!candidates.length) throw new AppError('NO_RELEASES', 'No published releases found on the selected channel');
        return candidates[0]!;
      }
      return parsed as Record<string, unknown>;
    });
  }

  private async resolveReleaseInfo(channel: ReleaseChannel): Promise<VerifiedReleaseInfo> {
    const r = await this.fetchApiRelease(channel);
    if (r.draft) throw new AppError('RELEASE_DRAFT', 'Draft releases are not offered as stable updates');
    const tagName = String(r.tag_name ?? '');
    const version = tagName.replace(/^v/, '');
    if (!semver.valid(version)) throw new AppError('RELEASE_MANIFEST_INVALID', `Release tag is not valid SemVer: ${tagName.slice(0, 40)}`);
    if (channel === 'stable' && r.prerelease === true) {
      return { version, publishedAt: null, releasePageUrl: KIMIA_RELEASES_URL, manifest: null, asset: null, downloadUrl: '' };
    }

    const assets = Array.isArray(r.assets) ? r.assets as Array<Record<string, unknown>> : [];
    const findApiAsset = (name: string) => assets.find((a) => a && a.name === name) as Record<string, unknown> | undefined;
    const manifestApi = findApiAsset(RELEASE_MANIFEST_FILE_NAME);
    const sigApi = findApiAsset(RELEASE_SIGNATURE_FILE_NAME);
    if (!manifestApi || !sigApi) {
      throw new AppError('RELEASE_MANIFEST_MISSING', 'Release is missing the signed release manifest assets');
    }
    const manifestUrl = String(manifestApi.browser_download_url ?? '');
    const sigUrl = String(sigApi.browser_download_url ?? '');
    if (!isTrustedAssetDownloadUrl(manifestUrl, this.testMode) || !isTrustedAssetDownloadUrl(sigUrl, this.testMode)) {
      throw new AppError('BLOCKED_URL', 'Release manifest URL is not on a trusted GitHub releases host');
    }

    const [mRes, sRes] = await Promise.all([
      httpGetBuffer(manifestUrl, { allowLoopbackTest: this.testMode, kind: 'asset', maxBytes: MAX_META_BYTES, timeoutMs: 20_000 }),
      httpGetBuffer(sigUrl, { allowLoopbackTest: this.testMode, kind: 'asset', maxBytes: MAX_SIG_BYTES, timeoutMs: 20_000 }),
    ]);
    let testKeyPem: string | undefined;
    if (this.testMode && process.env.KIMI_TEST_RELEASE_PUBLIC_KEY_FILE) {
      try {
        const f = process.env.KIMI_TEST_RELEASE_PUBLIC_KEY_FILE;
        if (fs.existsSync(f) && fs.statSync(f).size < 8192) testKeyPem = fs.readFileSync(f, 'utf8');
      } catch { testKeyPem = undefined; }
    }
    const manifest = verifyAndParseReleaseManifest(mRes.body, sRes.body.toString('utf8'), testKeyPem);
    if (manifest.version !== version) {
      throw new AppError('RELEASE_MANIFEST_INVALID', `Manifest version ${manifest.version} does not match release tag ${version}`);
    }
    if (manifest.platform !== process.platform) {
      throw new AppError('ARCH_MISMATCH', `Manifest platform ${manifest.platform} does not match ${process.platform}`);
    }
    if (manifest.channel !== channel) {
      throw new AppError('RELEASE_MANIFEST_INVALID', `Manifest channel ${manifest.channel} does not match selected ${channel}`);
    }
    if (manifest.minCurrentVersion && semver.valid(manifest.minCurrentVersion) && semver.lt(this.state.currentVersion, manifest.minCurrentVersion)) {
      throw new AppError('UPGRADE_PATH_TOO_OLD', `Direct update from ${this.state.currentVersion} is not supported; minimum version is ${manifest.minCurrentVersion}`);
    }

    const arch = process.arch as CpuArch;
    const asset = manifest.assets.find((a) => a.platform === 'darwin' && a.arch === arch && a.format === 'zip');
    if (!asset || !asset.fileName.endsWith(`-${arch}.zip`)) {
      throw new AppError('ARCH_MISMATCH', `No signed ZIP asset for CPU architecture ${arch} in release manifest`);
    }
    const apiAsset = findApiAsset(asset.fileName);
    if (!apiAsset) throw new AppError('RELEASE_MANIFEST_INVALID', `Manifest asset ${asset.fileName} is not attached to the GitHub release`);
    if (typeof apiAsset.size === 'number' && apiAsset.size > 0 && apiAsset.size !== asset.sizeBytes) {
      throw new AppError('RELEASE_MANIFEST_INVALID', `Manifest size for ${asset.fileName} disagrees with GitHub asset size`);
    }
    if (typeof apiAsset.digest === 'string' && apiAsset.digest.startsWith('sha256:') && apiAsset.digest.length === 71) {
      if (apiAsset.digest.slice(7).toLowerCase() !== asset.sha256.toLowerCase()) {
        throw new AppError('RELEASE_MANIFEST_INVALID', `Manifest SHA-256 disagrees with GitHub asset digest for ${asset.fileName}`);
      }
    }
    const downloadUrl = String(apiAsset.browser_download_url ?? '');
    if (!isTrustedAssetDownloadUrl(downloadUrl, this.testMode)) {
      throw new AppError('BLOCKED_URL', 'Download URL failed trusted host validation');
    }

    const publishedAt = typeof r.published_at === 'string' && !Number.isNaN(Date.parse(r.published_at)) ? r.published_at : (manifest.publishedAt || null);
    const htmlUrl = typeof r.html_url === 'string' && isTrustedReleasePageUrl(r.html_url) ? r.html_url : KIMIA_RELEASES_URL;
    return { version, publishedAt, releasePageUrl: htmlUrl, manifest, asset, downloadUrl };
  }

  check(_manual = true): Promise<UpdateState> {
    if (this.state.status === 'installing' || this.installPromise) return Promise.resolve(this.getState());
    if (this.downloadPromise || this.state.status === 'downloading' || this.state.status === 'preparing') {
      // A download or preparation is in progress: do not mutate its status or overwrite its verified snapshot.
      return Promise.resolve(this.getState());
    }
    if (this.checkPromise && this.checkPromiseGen === this.operationGen && this.checkPromiseChannel === this.state.channel) {
      return this.checkPromise;
    }
    const channel = this.state.channel;
    const gen = this.operationGen;
    const seq = ++this.checkSeq;
    const isCurrent = () => !this.disposed && gen === this.operationGen && seq === this.checkSeq && channel === this.state.channel;

    const run = (async (): Promise<UpdateState> => {
      this.state.status = 'checking';
      this.state.lastError = null;
      this.state.retryAttempt = 0;
      this.state.statusMessage = 'Checking GitHub Releases for the latest release…';
      this.push();
      try {
        const info = await this.resolveReleaseInfo(channel);
        if (!isCurrent()) return this.getState();
        const { manifest, asset } = info;
        if (!manifest || !asset) {
          this.state.status = 'not-available';
          this.state.statusMessage = 'Only a pre-release is published; stable channel will not offer it.';
          this.state.lastCheckedAt = new Date().toISOString();
          this.push();
          return this.getState();
        }

        const snapshot: VerifiedReleaseSnapshot = Object.freeze({
          channel,
          version: info.version,
          publishedAt: info.publishedAt,
          releaseNotes: sanitizeReleaseNotes(manifest.releaseNotes || ''),
          releasePageUrl: info.releasePageUrl,
          assetFileName: asset.fileName,
          downloadUrl: info.downloadUrl,
          sha256: asset.sha256,
          sizeBytes: asset.sizeBytes,
          manifest,
        });
        this.verifiedRelease = snapshot;

        this.state.latestVersion = info.version;
        this.state.releaseDate = info.publishedAt;
        this.state.releaseNotes = snapshot.releaseNotes;
        this.state.releasePageUrl = info.releasePageUrl;
        this.state.downloadSizeBytes = asset.sizeBytes;
        this.state.assetFileName = asset.fileName;
        this.state.lastCheckedAt = new Date().toISOString();
        this.state.lastError = null;
        this.state.percent = null;
        this.state.bytesPerSecond = null;
        this.state.transferredBytes = null;
        this.state.totalBytes = null;

        if (this.stagedAsset && this.stagedAsset.version !== info.version) {
          const oldDir = this.stagedAsset.stagedDir;
          this.stagedAsset = null;
          this.clearStagedDirSafely(oldDir);
        }

        const cmp = semver.compare(info.version, this.state.currentVersion);
        if (cmp > 0) {
          this.state.status = 'available';
          const mb = (asset.sizeBytes / (1024 * 1024)).toFixed(1);
          this.state.statusMessage = `Kimia ${info.version} is available (download size ~${mb} MB).`;
          this.push();
          if (this.state.autoDownload && !this.isHomebrew && this.getState().canGuidedInstall) void this.download().catch(() => undefined);
        } else if (cmp === 0) {
          this.state.status = 'not-available';
          this.state.statusMessage = `Kimia is up to date (${this.state.currentVersion}).`;
          this.push();
        } else {
          this.state.status = 'not-available';
          this.state.statusMessage = `You are running Kimia ${this.state.currentVersion}, which is newer than the latest published release v${info.version}. No update needed.`;
          this.push();
        }
        return this.getState();
      } catch (err) {
        if (!isCurrent()) return this.getState();
        this.applyError(err);
        return this.getState();
      }
    })();

    const tracked = run.finally(() => {
      if (this.checkPromise === tracked) this.checkPromise = null;
    });
    this.checkPromise = tracked;
    this.checkPromiseGen = gen;
    this.checkPromiseChannel = channel;
    return tracked;
  }

  private applyError(err: unknown): void {
    try { console.error('[kimia-updater:error]', err instanceof Error ? (err.stack || err.message) : String(err)); } catch { /* ignore */ }
    const e = err as { code?: string; message?: string };
    let msg: string;
    if (e?.code === 'UPGRADE_PATH_TOO_OLD' || e?.code === 'RELEASE_MANIFEST_MISSING') {
      msg = String(e.message || friendlyUpdateError(err)).slice(0, 260);
    } else {
      msg = friendlyUpdateError(err);
    }
    this.state.lastError = msg;
    this.state.statusMessage = msg;
    this.state.lastCheckedAt = new Date().toISOString();
    if (/cancel/i.test(msg) && this.state.latestVersion) {
      this.state.status = 'available';
      this.state.lastError = null;
    } else {
      this.state.status = 'error';
      this.state.percent = null;
    }
    this.push();
  }

  download(): Promise<UpdateState> {
    if (this.downloadPromise) return this.downloadPromise;
    if (this.state.status === 'installing' || this.installPromise) return Promise.resolve(this.getState());
    const gen = ++this.operationGen;
    this.checkSeq += 1;
    const run = this.performDownload(gen).finally(() => {
      if (this.downloadPromise === run) {
        this.downloadPromise = null;
        this.downloadAbort = null;
      }
    });
    this.downloadPromise = run;
    return run;
  }

  private async performDownload(gen: number): Promise<UpdateState> {
    if (this.state.status === 'installing' || this.installPromise) {
      this.state.statusMessage = 'Update installation is already in progress.';
      this.push();
      return this.getState();
    }
    if (this.isHomebrew) {
      this.state.statusMessage = 'This copy is managed by Homebrew. Run brew upgrade --cask mohammad-alipour/tap/kimia instead.';
      this.state.postInstallNotice = null;
      this.push();
      return this.getState();
    }
    if (this.state.status !== 'available') {
      await this.check(false);
      if (this.disposed || gen !== this.operationGen || String(this.state.status) !== 'available') return this.getState();
    }
    const snapshot = this.verifiedRelease;
    if (!snapshot || snapshot.channel !== this.state.channel || !snapshot.version || snapshot.version !== this.state.latestVersion
      || !semver.gt(snapshot.version, this.state.currentVersion) || snapshot.sizeBytes <= 0 || !snapshot.sha256 || !snapshot.downloadUrl) {
      if (gen === this.operationGen) {
        this.state.status = 'not-available';
        this.state.statusMessage = 'No newer verified version available to download (downgrade is not permitted).';
        this.push();
      }
      return this.getState();
    }

    const version = snapshot.version;
    const sha256 = snapshot.sha256;
    const sizeBytes = snapshot.sizeBytes;
    const downloadUrl = snapshot.downloadUrl;

    const downloadsDir = path.join(this.userDataDir, 'updates', 'downloads');
    fs.mkdirSync(downloadsDir, { recursive: true, mode: 0o700 });
    const cachedZip = path.join(downloadsDir, path.basename(snapshot.assetFileName || `Kimia-${version}-update.zip`));
    const partZip = `${cachedZip}.part-${process.pid}-${gen}`;
    let ownedStagedDir: string | null = null;

    try {
      const st = fs.statfsSync(downloadsDir);
      const freeBytes = Number(st.bavail) * Number(st.bsize);
      const disk = evaluateDiskSpace(freeBytes, sizeBytes);
      if (!disk.ok) {
        throw new AppError('INSUFFICIENT_DISK_SPACE', `Free disk space (${freeBytes}) below required (${disk.requiredBytes})`);
      }

      let useCached = false;
      if (fs.existsSync(cachedZip)) {
        try {
          if (fs.statSync(cachedZip).size === sizeBytes && sha256HexOfFile(cachedZip).toLowerCase() === sha256.toLowerCase()) useCached = true;
          else fs.rmSync(cachedZip, { force: true });
        } catch { useCached = false; }
      }

      const abort = new AbortController();
      this.downloadAbort = abort;
      if (this.disposed || gen !== this.operationGen) return this.getState();

      const previousStagedDir = this.stagedAsset?.stagedDir ?? null;
      this.stagedAsset = null;

      if (!useCached) {
        this.state.status = 'downloading';
        this.state.percent = 0;
        this.state.transferredBytes = 0;
        this.state.totalBytes = sizeBytes;
        this.state.lastError = null;
        this.state.retryAttempt = 0;
        this.state.statusMessage = 'Downloading update package… 0%';
        this.push();
        try {
          const maxAttempts = 3;
          let attempt = 0;
          for (;;) {
            try {
              await streamDownloadToFile(downloadUrl, partZip, sizeBytes, sha256, {
                allowLoopbackTest: this.testMode,
                signal: abort.signal,
                onProgress: (received, total, bps) => {
                  if (this.disposed || abort.signal.aborted || gen !== this.operationGen) return;
                  const now = Date.now();
                  this.state.percent = total > 0 ? Math.round(Math.min(100, (received / total) * 100) * 10) / 10 : null;
                  this.state.transferredBytes = received;
                  this.state.totalBytes = total;
                  this.state.bytesPerSecond = Math.round(bps);
                  this.state.statusMessage = `Downloading update package… ${this.state.percent ?? 0}%`;
                  if (now - this.lastProgressEmit >= 120 || (this.state.percent !== null && this.state.percent >= 100)) {
                    this.lastProgressEmit = now;
                    this.push();
                  }
                },
              });
              break;
            } catch (dlErr) {
              const msg = String((dlErr as Error)?.message ?? dlErr);
              const transient = !abort.signal.aborted && gen === this.operationGen && (dlErr as { code?: string })?.code !== 'CHECKSUM_MISMATCH' && /ETIMEDOUT|ECONNRESET|EPIPE|socket hang up|ECONNREFUSED/i.test(msg);
              if (!transient || attempt >= maxAttempts - 1) throw dlErr;
              attempt += 1;
              if (this.disposed || gen !== this.operationGen) throw new AppError('CANCELLED', 'Cancelled');
              this.state.retryAttempt = attempt;
              this.state.statusMessage = `Connection interrupted — retrying download (${attempt}/${maxAttempts - 1})…`;
              this.push();
              await new Promise((r) => setTimeout(r, attempt === 1 ? 2000 : 5000));
              if (abort.signal.aborted || gen !== this.operationGen || this.disposed) throw new AppError('CANCELLED', 'Cancelled');
            }
          }
          if (abort.signal.aborted || gen !== this.operationGen || this.disposed) throw new AppError('CANCELLED', 'Cancelled');
          fs.renameSync(partZip, cachedZip);
        } catch (err) {
          try { fs.rmSync(partZip, { force: true }); } catch { /* ignore */ }
          if (this.disposed || gen !== this.operationGen || snapshot.channel !== this.state.channel) {
            return this.getState();
          }
          if (abort.signal.aborted || (err as AppError)?.code === 'CANCELLED') {
            this.state.status = 'available';
            this.state.percent = null;
            this.state.bytesPerSecond = null;
            this.state.lastError = null;
            this.state.statusMessage = 'Download cancelled. You can download again whenever ready.';
            this.push();
            return this.getState();
          }
          throw err;
        }
      }

      if (this.disposed || gen !== this.operationGen || snapshot.channel !== this.state.channel) {
        this.clearStagedDirSafely(previousStagedDir);
        return this.getState();
      }
      this.clearStagedDirSafely(previousStagedDir);

      this.state.status = 'preparing';
      this.state.percent = 100;
      this.state.statusMessage = 'Verifying archive and staging Kimia.app…';
      this.push();

      const stagingRoot = path.join(this.userDataDir, 'updates', 'staging');
      fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
      const stagedDir = path.join(stagingRoot, `v${version}-${snapshot.channel}-${gen}-${crypto.randomBytes(4).toString('hex')}`);
      ownedStagedDir = stagedDir;
      await extractZipSafely(cachedZip, stagedDir);
      if (this.disposed || gen !== this.operationGen || abort.signal.aborted || snapshot.channel !== this.state.channel) {
        this.clearStagedDirSafely(stagedDir);
        return this.getState();
      }
      const stagedApp = path.join(stagedDir, 'Kimia.app');
      validateMacAppBundle(stagedApp, process.arch as CpuArch, version);
      if (this.disposed || gen !== this.operationGen || snapshot.channel !== this.state.channel) {
        this.clearStagedDirSafely(stagedDir);
        return this.getState();
      }

      this.stagedAsset = Object.freeze({
        generation: gen,
        channel: snapshot.channel,
        version,
        sha256,
        sizeBytes,
        assetFileName: snapshot.assetFileName,
        stagedDir,
        stagedAppPath: stagedApp,
      });
      ownedStagedDir = null; // published; owned by this.stagedAsset now

      this.state.status = 'downloaded';
      this.state.percent = 100;
      this.state.lastError = null;
      this.state.statusMessage = `Update ${version} verified (SHA-256 + Ed25519 signature) and ready.`;
      this.push();
      return this.getState();
    } catch (err) {
      try { fs.rmSync(partZip, { force: true }); } catch { /* ignore */ }
      if (ownedStagedDir) this.clearStagedDirSafely(ownedStagedDir);
      if (this.disposed || gen !== this.operationGen || snapshot.channel !== this.state.channel) {
        return this.getState();
      }
      this.applyError(err);
      return this.getState();
    }
  }

  cancelDownload(): UpdateState {
    if (this.state.status === 'installing' || this.installPromise) return this.getState();
    const active = Boolean(this.downloadPromise) || this.state.status === 'downloading' || this.state.status === 'preparing';
    if (!active) return this.getState();
    this.invalidateInFlightOperations();
    this.state.status = this.verifiedRelease ? 'available' : 'idle';
    this.state.percent = null;
    this.state.bytesPerSecond = null;
    this.state.lastError = null;
    this.state.statusMessage = this.verifiedRelease ? 'Download cancelled. You can download again whenever ready.' : 'Download cancelled.';
    this.push();
    return this.getState();
  }

  snoozeCurrentVersion(): UpdateState {
    if (this.state.latestVersion) {
      this.state.snoozedVersion = this.state.latestVersion;
      this.deps.orch.store.setKv('updates.snoozedVersion', this.state.latestVersion);
      this.push();
    }
    return this.getState();
  }

  clearPostInstallNotice(): UpdateState {
    this.state.postInstallNotice = null;
    this.push();
    return this.getState();
  }

  /** Called after main window load: clears retained backup only if this running app is the pending updated target. */
  finalizePendingHealthyInstall(): boolean {
    if (!this.bundlePath) return false;
    const res = finalizeHealthyInstallIfPending({
      dataDir: this.userDataDir,
      bundlePath: this.bundlePath,
      currentVersion: this.deps.currentVersion,
    });
    if (!res.completed) return false;
    const msg = `Updated to Kimia ${this.deps.currentVersion} successfully.`;
    this.state.postInstallNotice = msg;
    this.state.statusMessage = msg;
    try {
      this.deps.orch.store.addAudit({ actionClass: 'update_install_result', target: 'app-update', outcome: 'success', metadata: { code: 'INSTALLED_HEALTH_VERIFIED', version: this.deps.currentVersion } });
    } catch { /* ignore audit failure */ }
    this.push();
    return true;
  }

  private activeBlockersSnapshot(statusOverride?: string) {
    const s = this.deps.orch.appGetState();
    return evaluateInstallGuard({
      status: statusOverride ?? this.state.status,
      guidedInstallAllowed: this.getState().canGuidedInstall && Boolean(this.stagedAsset && fs.existsSync(this.stagedAsset.stagedAppPath)),
      activeRuns: Number(s.activeRuns ?? 0),
      queuedJobs: Number(s.queuedJobs ?? 0),
      openingJobs: Number(s.openingJobs ?? 0),
      pendingApprovals: Number(s.pendingApprovals ?? 0),
      cuLeaseActive: this.deps.orch.cu.getLease() !== null,
    });
  }

  private logInstallBlocked(code: string, reasonsCount: number): void {
    try {
      this.deps.orch.store.addAudit({ actionClass: 'update_install_blocked', target: 'app-update', outcome: code, metadata: { code, reasonCount: reasonsCount } });
    } catch { /* ignore */ }
  }

  restartAndInstall(): Promise<InstallResponse> {
    if (this.installPromise) return this.installPromise;
    this.installPromise = this.performInstall().finally(() => {
      if (this.state.status !== 'installing') this.installPromise = null;
    });
    return this.installPromise;
  }

  private async performInstall(): Promise<InstallResponse> {
    if (process.platform !== 'darwin') {
      return { ok: false, code: 'UNSUPPORTED_PLATFORM', message: 'In-app guided install is only supported on macOS.', reasons: [] };
    }
    const staged = this.stagedAsset;
    if (!staged) {
      const g = this.activeBlockersSnapshot('not-downloaded');
      this.logInstallBlocked(g.code, g.reasons.length);
      return { ok: false, code: g.code, message: g.reasons.join('; '), reasons: g.reasons };
    }
    if (staged.generation !== this.operationGen || staged.channel !== this.state.channel) {
      return { ok: false, code: 'UPDATE_STAGED_SUPERSEDED', message: 'Staged update no longer matches the active channel or verified release; run Check for Updates and download again.', reasons: [] };
    }
    const installGen = this.operationGen;
    // Scope invariant: staged bundle must live inside our own updates/staging directory.
    const stagingRoot = path.resolve(this.userDataDir, 'updates', 'staging');
    if (!path.resolve(staged.stagedAppPath).startsWith(`${stagingRoot}${path.sep}`)) {
      return { ok: false, code: 'STAGED_SCOPE_VIOLATION', message: 'Staged update path is outside managed staging directory.', reasons: [] };
    }

    // 1. Lock new task admission FIRST, then inspect active work.
    this.deps.orch.setUpdateMaintenanceMode(true);
    try {
      const guard1 = this.activeBlockersSnapshot();
      if (!guard1.ok) {
        this.logInstallBlocked(guard1.code, guard1.reasons.length);
        this.deps.orch.setUpdateMaintenanceMode(false);
        return { ok: false, code: guard1.code, message: guard1.reasons.join('; '), reasons: guard1.reasons };
      }

      // 2. Pre-update SQLite safety backup (async — races with running turns).
      let backupPath: string | null = null;
      try {
        const bk = await this.deps.orch.appCreateBackup({});
        backupPath = String(bk?.path ?? '') || null;
      } catch (err) {
        this.deps.orch.setUpdateMaintenanceMode(false);
        const msg = `Pre-update backup failed; install cancelled for safety: ${String((err as Error).message).slice(0, 160)}`;
        return { ok: false, code: 'UPDATE_BACKUP_FAILED', message: msg, reasons: [msg] };
      }

      // 3. Re-validate exact staged snapshot AND re-check generation/channel/active work AFTER async backup (race closure).
      const version = staged.version;
      if (this.disposed || installGen !== this.operationGen || this.stagedAsset !== staged || staged.channel !== this.state.channel) {
        this.deps.orch.setUpdateMaintenanceMode(false);
        return { ok: false, code: 'UPDATE_STAGED_SUPERSEDED', message: 'Update channel or staged release changed during preparation; install cancelled before touching the application.', reasons: [] };
      }
      if (!fs.existsSync(staged.stagedAppPath)) {
        this.deps.orch.setUpdateMaintenanceMode(false);
        return { ok: false, code: 'UPDATE_STAGED_MISSING', message: 'Staged update bundle disappeared before install; nothing was changed.', reasons: [] };
      }
      try {
        validateMacAppBundle(staged.stagedAppPath, process.arch as CpuArch, version);
      } catch (err) {
        this.deps.orch.setUpdateMaintenanceMode(false);
        const msg = `Staged bundle failed re-validation before install; nothing was changed: ${String((err as Error).message).slice(0, 160)}`;
        return { ok: false, code: 'STAGED_REVALIDATION_FAILED', message: msg, reasons: [msg] };
      }
      const guard2 = this.activeBlockersSnapshot();
      if (!guard2.ok) {
        this.logInstallBlocked(guard2.code, guard2.reasons.length);
        this.deps.orch.setUpdateMaintenanceMode(false);
        return { ok: false, code: guard2.code, message: guard2.reasons.join('; '), reasons: guard2.reasons };
      }

      // 4. Hand off to static helper script; helper waits for this PID to exit gracefully before touching app.
      const updatesDir = path.join(this.userDataDir, 'updates');
      fs.mkdirSync(updatesDir, { recursive: true, mode: 0o700 });
      const helperPath = path.join(updatesDir, `install-helper-${process.pid}.sh`);
      writeInstallHelperScript(helperPath);
      const resultPath = path.join(updatesDir, 'last-install-result.json');
      if (!this.bundlePath || !this.bundlePath.endsWith('.app')) {
        this.deps.orch.setUpdateMaintenanceMode(false);
        return { ok: false, code: 'BUNDLE_PATH_UNKNOWN', message: 'Could not determine installed Kimia.app path.', reasons: [] };
      }

      const args = [
        helperPath,
        String(process.pid),
        this.bundlePath,
        staged.stagedAppPath,
        resultPath,
        version,
        process.arch,
        this.userDataDir,
        '30',
        String(this.deps.orch.appGetState().schemaVersion),
      ];
      const helperEnv: Record<string, string> = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
      if (this.testMode && process.env.KIMI_TEST_OPEN_BIN) helperEnv.KIMIA_TEST_OPEN_BIN = process.env.KIMI_TEST_OPEN_BIN;
      const child = spawn('/bin/sh', args, { detached: true, stdio: 'ignore', cwd: updatesDir, env: helperEnv });
      if (!child.pid) {
        this.deps.orch.setUpdateMaintenanceMode(false);
        return { ok: false, code: 'HELPER_SPAWN_FAILED', message: 'Could not start the local update helper script.', reasons: [] };
      }
      child.on('error', () => {
        // If spawn failed after pid allocation, release maintenance gate if app is still running.
        if (this.state.status !== 'installing') this.deps.orch.setUpdateMaintenanceMode(false);
      });
      child.unref();

      this.state.status = 'installing';
      this.state.percent = 100;
      this.state.statusMessage = 'Closing Kimia gracefully to install the update and restart…';
      this.deps.orch.store.addAudit({ actionClass: 'update_install_start', target: 'app-update', outcome: 'handoff', metadata: { version, hasBackup: Boolean(backupPath) } });
      this.push();

      // Return IPC response to renderer BEFORE quitting; graceful close runs right after.
      const quit = this.deps.prepareQuitForInstall;
      setTimeout(() => {
        void quit().catch(() => {
          // Fallback: never leave app stuck in maintenance mode if graceful quit failed.
          this.state.status = 'error';
          this.state.lastError = 'Graceful restart failed; update helper will abort when current process keeps running. You can cancel maintenance and retry.';
          this.deps.orch.setUpdateMaintenanceMode(false);
          this.installPromise = null;
          this.push();
        });
      }, 350);
      return { ok: true, code: 'INSTALLING', message: 'Closing Kimia to install the update and restart…', reasons: [] };
    } catch (err) {
      this.deps.orch.setUpdateMaintenanceMode(false);
      this.installPromise = null;
      return { ok: false, code: 'INSTALL_PREPARATION_ERROR', message: String((err as Error).message).slice(0, 240), reasons: [] };
    }
  }

  /** Used by tests to verify new-task blocking state. */
  isMaintenanceModeActive(): boolean {
    return this.deps.orch.isUpdateMaintenanceMode();
  }

  dispose(): void {
    this.disposed = true;
    this.operationGen += 1;
    this.checkSeq += 1;
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    if (this.downloadAbort) {
      try { this.downloadAbort.abort(); } catch { /* ignore */ }
    }
  }
}
