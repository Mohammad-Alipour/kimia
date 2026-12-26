import { app, autoUpdater as nativeAutoUpdater } from 'electron';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import electronUpdater from 'electron-updater';
import type { AppUpdater, CancellationToken, UpdateInfo, ProgressInfo } from 'electron-updater';
import {
  KIMIA_RELEASES_URL,
  evaluateInstallGuard,
  friendlyUpdateError,
  isAllowedLoopbackFeedUrl,
  isTrustedReleasePageUrl,
  sanitizeReleaseNotes,
  type AppSettings,
  type UpdateState,
} from '@kimi-bot/protocol';
import type { Orchestrator } from '@kimi-bot/core';

const mod = ((electronUpdater as unknown as { default?: typeof electronUpdater }).default ?? electronUpdater) as typeof electronUpdater;
const { autoUpdater } = mod;
const CancellationTokenCtor = (electronUpdater as unknown as { CancellationToken: new () => CancellationToken }).CancellationToken
  ?? (mod as unknown as { CancellationToken: new () => CancellationToken }).CancellationToken;

export interface InstallResponse {
  ok: boolean;
  code: string;
  message: string;
  reasons: string[];
}

export interface AppUpdateManagerDeps {
  orch: Orchestrator;
  currentVersion: string;
  emit: (state: UpdateState) => void;
  prepareQuitForInstall: () => void;
}

export class AppUpdateManager {
  private readonly updater: AppUpdater = autoUpdater;
  private state: UpdateState;
  private cancelToken: CancellationToken | null = null;
  private downloadPromise: Promise<void> | null = null;
  private checkPromise: Promise<UpdateState> | null = null;
  private initialTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private lastProgressEmit = 0;
  private squirrelReady = false;
  private canAutoInstallCache: boolean | null = null;
  private signingStatusCache: UpdateState['signingStatus'] = 'unknown';
  private loopbackTestFeed: string | null = null;
  private disposed = false;

  constructor(private readonly deps: AppUpdateManagerDeps) {
    const settings = this.deps.orch.settingsGet();
    this.state = {
      status: 'idle',
      currentVersion: this.deps.currentVersion,
      latestVersion: null,
      releaseNotes: '',
      releaseDate: null,
      releasePageUrl: KIMIA_RELEASES_URL,
      percent: null,
      bytesPerSecond: null,
      transferredBytes: null,
      totalBytes: null,
      lastCheckedAt: null,
      lastError: null,
      statusMessage: 'Updates check GitHub Releases for a newer signed Kimia build.',
      autoCheck: settings.autoCheckUpdates,
      autoDownload: settings.autoDownloadUpdates,
      betaChannel: settings.betaUpdates,
      signingStatus: 'unknown',
      canAutoInstall: false,
      dismissedAvailableVersion: null,
    };

    this.refreshSigningStatus();
    if (process.env.KIMI_BOT_TEST_UPDATER === '1' && process.env.KIMI_TEST_FEED_URL) {
      const url = process.env.KIMI_TEST_FEED_URL;
      if (!isAllowedLoopbackFeedUrl(url)) {
        throw new Error('Refusing non-loopback test updater feed URL');
      }
      this.loopbackTestFeed = url;
      this.updater.forceDevUpdateConfig = true;
      this.updater.setFeedURL({ provider: 'generic', url });
    }

    // Always manual download control via our own token; install never runs silently on app quit.
    this.updater.autoDownload = false;
    this.updater.autoInstallOnAppQuit = false;
    this.updater.allowPrerelease = settings.betaUpdates;
    this.updater.channel = settings.betaUpdates ? 'beta' : 'latest';
    this.updater.allowDowngrade = false;
    this.updater.logger = {
      info: () => undefined,
      debug: () => undefined,
      warn: (m: unknown) => console.warn('[updater]', String(m).slice(0, 200)),
      error: (m: unknown) => console.warn('[updater:error]', String(m).slice(0, 200)),
    };

    this.bindEvents();
    this.applySettings(settings);
  }

  private refreshSigningStatus(): void {
    if (this.canAutoInstallCache !== null) return;
    if (!app.isPackaged || process.platform !== 'darwin') {
      this.signingStatusCache = 'unknown';
      this.canAutoInstallCache = false;
      return;
    }
    const bundlePath = path.resolve(process.execPath, '..', '..', '..');
    const r = spawnSync('codesign', ['-dv', bundlePath], { encoding: 'utf8' });
    const combined = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    if (/Authority=Developer ID Application/.test(combined) && !/Signature=adhoc/.test(combined) && !/TeamIdentifier=not set/.test(combined)) {
      this.signingStatusCache = 'developer-id';
      this.canAutoInstallCache = true;
    } else {
      this.signingStatusCache = 'unsigned';
      this.canAutoInstallCache = false;
    }
  }

  private bindEvents(): void {
    this.updater.on('checking-for-update', () => {
      this.state.status = 'checking';
      this.state.lastError = null;
      this.state.statusMessage = 'Checking GitHub Releases for updates…';
      this.push();
    });

    this.updater.on('update-available', (info: UpdateInfo) => {
      this.state.status = 'available';
      this.state.latestVersion = info.version;
      this.state.releaseNotes = sanitizeReleaseNotes(info.releaseNotes);
      this.state.releaseDate = typeof info.releaseDate === 'string' ? info.releaseDate : null;
      this.state.releasePageUrl = isTrustedReleasePageUrl((info as unknown as { releaseUrl?: string }).releaseUrl)
        ? String((info as unknown as { releaseUrl?: string }).releaseUrl)
        : KIMIA_RELEASES_URL;
      this.state.percent = null;
      this.state.lastError = null;
      this.state.lastCheckedAt = new Date().toISOString();
      this.state.statusMessage = `Kimia ${info.version} is available.`;
      this.push();
      if (this.state.autoDownload) void this.download().catch(() => undefined);
    });

    this.updater.on('update-not-available', (info: UpdateInfo) => {
      this.state.status = 'not-available';
      this.state.latestVersion = info?.version ?? this.state.currentVersion;
      this.state.releaseNotes = '';
      this.state.percent = null;
      this.state.lastError = null;
      this.state.lastCheckedAt = new Date().toISOString();
      this.state.statusMessage = 'Kimia is up to date.';
      this.push();
    });

    this.updater.on('download-progress', (p: ProgressInfo) => {
      this.state.status = 'downloading';
      this.state.percent = Number.isFinite(p.percent) ? Math.round(Math.max(0, Math.min(100, p.percent)) * 10) / 10 : this.state.percent;
      this.state.bytesPerSecond = Number.isFinite(p.bytesPerSecond) ? p.bytesPerSecond : null;
      this.state.transferredBytes = Number.isFinite(p.transferred) ? p.transferred : null;
      this.state.totalBytes = Number.isFinite(p.total) ? p.total : null;
      this.state.statusMessage = `Downloading update… ${this.state.percent ?? 0}%`;
      const now = Date.now();
      if (now - this.lastProgressEmit >= 120 || (this.state.percent !== null && this.state.percent >= 100)) {
        this.lastProgressEmit = now;
        this.push();
      }
    });

    this.updater.on('update-cancelled', () => {
      this.state.status = this.state.latestVersion ? 'available' : 'idle';
      this.state.percent = null;
      this.state.statusMessage = 'Download cancelled. You can retry whenever you are ready.';
      this.state.lastError = null;
      this.push();
    });

    this.updater.on('update-downloaded', (event: UpdateInfo) => {
      this.state.status = 'downloaded';
      this.state.percent = 100;
      this.state.latestVersion = event.version || this.state.latestVersion;
      this.state.lastError = null;
      this.state.statusMessage = this.canAutoInstallCache
        ? 'Update downloaded and ready. Restart & Install when you are ready (active work blocks restart).'
        : 'Update package downloaded and checksum verified. This build is unsigned, so macOS Squirrel cannot install it automatically; use the manual DMG download.';
      this.push();
    });

    this.updater.on('error', (err: Error) => {
      this.applyError(err);
    });

    if (process.platform === 'darwin') {
      nativeAutoUpdater.on('update-downloaded', () => {
        this.squirrelReady = true;
        if (this.state.status === 'downloaded' && this.canAutoInstallCache) {
          this.state.statusMessage = 'Verified by macOS and ready to install. Click Restart & Install.';
          this.push();
        }
      });
    }
  }

  private applyError(err: Error): void {
    const msg = friendlyUpdateError(err);
    this.state.lastError = msg;
    this.state.lastCheckedAt = new Date().toISOString();
    if (/cancel/i.test(msg)) {
      this.state.status = this.state.latestVersion ? 'available' : 'idle';
    } else {
      this.state.status = 'error';
    }
    this.state.percent = null;
    this.state.statusMessage = msg;
    this.push();
  }

  applySettings(settings: AppSettings): void {
    this.state.autoCheck = settings.autoCheckUpdates;
    this.state.autoDownload = settings.autoDownloadUpdates;
    this.state.betaChannel = settings.betaUpdates;
    this.updater.allowPrerelease = settings.betaUpdates;
    this.updater.channel = settings.betaUpdates ? 'beta' : 'latest';
    this.updater.allowDowngrade = false;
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
    }, 20_000);
    this.initialTimer.unref?.();
    this.intervalTimer = setInterval(() => {
      if (!this.disposed && this.state.autoCheck) void this.check(false).catch(() => undefined);
    }, 4 * 60 * 60 * 1000);
    this.intervalTimer.unref?.();
  }

  getState(): UpdateState {
    return {
      ...this.state,
      signingStatus: this.signingStatusCache,
      canAutoInstall: Boolean(this.canAutoInstallCache),
    };
  }

  private push(): void {
    if (!this.disposed) this.deps.emit(this.getState());
  }

  check(_manual = true): Promise<UpdateState> {
    if (this.checkPromise) return this.checkPromise;
    this.checkPromise = (async () => {
      try {
        await this.updater.checkForUpdates();
        return this.getState();
      } catch (err) {
        this.applyError(err as Error);
        return this.getState();
      } finally {
        this.checkPromise = null;
      }
    })();
    return this.checkPromise;
  }

  download(): Promise<void> {
    if (this.downloadPromise) return this.downloadPromise;
    this.downloadPromise = (async () => {
      try {
        if (this.state.status === 'downloaded') return;
        if (this.getState().status !== 'available') {
          await this.check(false);
          const afterCheck: UpdateState['status'] = this.getState().status;
          if (afterCheck !== 'available') return;
        }
        this.state.status = 'downloading';
        this.state.percent = 0;
        this.state.lastError = null;
        this.state.statusMessage = 'Starting update download…';
        this.push();
        this.cancelToken = new CancellationTokenCtor();
        await this.updater.downloadUpdate(this.cancelToken);
      } catch (err) {
        this.applyError(err as Error);
      } finally {
        this.cancelToken = null;
      }
    })().finally(() => {
      this.downloadPromise = null;
    });
    return this.downloadPromise;
  }

  cancelDownload(): UpdateState {
    if (this.cancelToken) {
      try { this.cancelToken.cancel(); } catch { /* ignore */ }
      this.state.statusMessage = 'Cancelling download…';
      this.push();
    }
    return this.getState();
  }

  async restartAndInstall(): Promise<InstallResponse> {
    const appState = this.deps.orch.appGetState();
    const guard = evaluateInstallGuard({
      status: this.state.status,
      canAutoInstall: Boolean(this.canAutoInstallCache),
      squirrelReady: this.squirrelReady,
      activeRuns: Number(appState.activeRuns ?? 0),
      queuedJobs: Number(appState.queuedJobs ?? 0),
      openingJobs: Number(appState.openingJobs ?? 0),
      pendingApprovals: Number(appState.pendingApprovals ?? 0),
      cuLeaseActive: this.deps.orch.cu.getLease() !== null,
    });

    if (!guard.ok) {
      this.deps.orch.store.addAudit({
        actionClass: 'update_install_blocked',
        target: 'app-update',
        outcome: guard.code,
        metadata: { code: guard.code, reasonCount: guard.reasons.length },
      });
      return { ok: false, code: guard.code, message: guard.reasons.join('; '), reasons: guard.reasons };
    }

    try {
      await this.deps.orch.appCreateBackup({});
    } catch (err) {
      const msg = `Could not create pre-update safety backup; install cancelled for safety: ${String((err as Error).message).slice(0, 200)}`;
      return { ok: false, code: 'UPDATE_BACKUP_FAILED', message: msg, reasons: [msg] };
    }

    this.deps.prepareQuitForInstall();
    this.updater.quitAndInstall(false, true);
    return { ok: true, code: 'INSTALLING', message: 'Restarting Kimia to install the update…', reasons: [] };
  }

  dispose(): void {
    this.disposed = true;
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    if (this.cancelToken) {
      try { this.cancelToken.cancel(); } catch { /* ignore */ }
    }
  }
}
