import React, { useEffect, useState } from 'react';
import { RefreshCw, KeyRound, Download, DatabaseBackup, Info, Cpu, ShieldAlert, Palette, ArrowDownToLine, RotateCcw, ExternalLink } from 'lucide-react';
import { api, fmtDateTime } from '../api.js';
import { Badge, Modal, StatusBadge } from '../components/common.js';
import { useApp } from '../store.js';
import { useUpdateState } from '../useUpdates.js';
import type { AppIconMode } from '../types.js';
import { t, type LanguageCode } from '../i18n.js';

type Tab = 'engine' | 'general' | 'security' | 'data' | 'about';

export function SettingsView(): React.ReactElement {
  const { settings } = useApp();
  const lang: LanguageCode = settings.language === 'fa' ? 'fa' : 'en';
  const [tab, setTab] = useState<Tab>(() => {
    const saved = sessionStorage.getItem('kb.settingsTab');
    sessionStorage.removeItem('kb.settingsTab');
    return saved === 'about' || saved === 'general' || saved === 'engine' || saved === 'security' || saved === 'data' ? saved : 'engine';
  });
  useEffect(() => {
    const handler = (ev: Event) => {
      const next = (ev as CustomEvent<string>).detail;
      if (next === 'about' || next === 'general' || next === 'engine' || next === 'security' || next === 'data') setTab(next);
    };
    window.addEventListener('kb:settings-tab', handler);
    return () => window.removeEventListener('kb:settings-tab', handler);
  }, []);
  return (
    <div className="center-pane" data-testid="settings-view">
      <div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>{t('settingsTitle', lang)}</strong>
          <div className="small muted">{t('settingsSubtitle', lang)}</div>
        </div>
      </div>
      <div className="tabs-bar">
        <button className={`tab-btn ${tab === 'engine' ? 'active' : ''}`} onClick={() => setTab('engine')}><Cpu size={13} style={{ display: 'inline', marginRight: 4 }} />{t('tabEngine', lang)}</button>
        <button className={`tab-btn ${tab === 'general' ? 'active' : ''}`} onClick={() => setTab('general')}><Palette size={13} style={{ display: 'inline', marginRight: 4 }} />{t('tabGeneral', lang)}</button>
        <button className={`tab-btn ${tab === 'security' ? 'active' : ''}`} onClick={() => setTab('security')}><ShieldAlert size={13} style={{ display: 'inline', marginRight: 4 }} />{t('tabSecurity', lang)}</button>
        <button className={`tab-btn ${tab === 'data' ? 'active' : ''}`} onClick={() => setTab('data')}><DatabaseBackup size={13} style={{ display: 'inline', marginRight: 4 }} />{t('tabData', lang)}</button>
        <button className={`tab-btn ${tab === 'about' ? 'active' : ''}`} onClick={() => setTab('about')}><Info size={13} style={{ display: 'inline', marginRight: 4 }} />{t('tabAbout', lang)}</button>
      </div>
      <div className="view-body">
        <div className="content-wrap">
          {tab === 'engine' && <EngineTab />}
          {tab === 'general' && <GeneralTab />}
          {tab === 'security' && <SecurityTab />}
          {tab === 'data' && <DataTab />}
          {tab === 'about' && <AboutTab />}
        </div>
      </div>
    </div>
  );
}

function EngineTab(): React.ReactElement {
  const { engineStatus, settings, setLoginModalOpen, refreshEngine, showToast } = useApp();
  const [overrideInput, setOverrideInput] = useState(settings.enginePathOverride ?? '');
  const [probing, setProbing] = useState(false);

  useEffect(() => setOverrideInput(settings.enginePathOverride ?? ''), [settings.enginePathOverride]);

  const probe = async (override?: string | null) => {
    setProbing(true);
    try {
      const res = await api('engineProbe', { overridePath: override, force: true });
      await refreshEngine();
      showToast(res?.detected && res?.authState === 'authenticated' ? `Kimi CLI ${res.version} connected` : `Engine probe finished: ${res?.error ?? res?.authState}`);
    } catch (err) {
      showToast(`Probe failed: ${(err as Error).message}`);
    } finally {
      setProbing(false);
    }
  };

  const updatePref = async (patch: Record<string, unknown>) => {
    await api('settingsUpdate', { patch });
  };

  return (
    <div className="form-grid-1">
      <div className="card" data-testid="engine-status-card">
        <div className="row space-between row-wrap">
          <div className="card-title">Kimi Code CLI Engine</div>
          <div className="row">
            <StatusBadge status={engineStatus?.authState ?? 'unknown'} />
            {engineStatus?.detected && <Badge tone="ok">{engineStatus.version}</Badge>}
          </div>
        </div>
        <div className="pre-box mt-8">
          Binary: {engineStatus?.path ?? 'not found'}
          {'\n'}Arch: {engineStatus?.arch ?? '—'}
          {'\n'}Source: {engineStatus?.source ?? '—'} · Protocol version: {engineStatus?.protocolVersion ?? '—'}
          {'\n'}Auth detail: {engineStatus?.authDetail ?? engineStatus?.error ?? 'unknown'}
        </div>

        {engineStatus && engineStatus.availableModels.length > 0 && (
          <div className="small muted mt-8">
            Negotiated models ({engineStatus.availableModels.length}): {engineStatus.availableModels.map((m) => m.name).join(', ')}
          </div>
        )}

        <div className="row-wrap mt-12">
          <button className="btn btn-sm btn-primary" onClick={() => setLoginModalOpen(true)} data-testid="settings-signin-btn">
            <KeyRound size={12} /> Sign in with official Kimi
          </button>
          <button className="btn btn-sm" disabled={probing} onClick={() => void probe()}>
            <RefreshCw size={12} /> {probing ? 'Probing…' : 'Re-probe engine'}
          </button>
          <button className="btn btn-sm" onClick={async () => { await api('engineSelectBinary'); await refreshEngine(); }}>
            Choose binary…
          </button>
          <button className="btn btn-sm btn-ghost" onClick={() => void api('engineOpenInstallGuide')}>
            Official install guide
          </button>
        </div>

        <div className="row mt-12">
          <input className="input mono" value={overrideInput} onChange={(e) => setOverrideInput(e.target.value)} placeholder="/Users/you/.kimi-code/bin/kimi" />
          <button className="btn btn-sm" onClick={() => void probe(overrideInput.trim() || null)}>Apply path</button>
          {settings.enginePathOverride && (
            <button className="btn btn-sm btn-ghost" onClick={() => { setOverrideInput(''); void probe(null); }}>
              Auto-detect
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-title">Official installation (only if CLI missing)</div>
        <p className="small muted">If Kimi CLI is not installed, run this official installer yourself or copy it below. Kimia never silently downloads/replaces your CLI and never copies credentials.</p>
        <div className="row">
          <pre className="pre-box grow">{engineStatus?.officialInstallCommand ?? 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash'}</pre>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Execution defaults (app-local)</div>
        <div className="form-grid mt-8">
          <div>
            <label className="field-label">Default model</label>
            <select className="select" value={settings.defaultModel ?? ''} onChange={(e) => void updatePref({ defaultModel: e.target.value || null })}>
              <option value="">CLI session default</option>
              {(engineStatus?.availableModels ?? []).map((m) => (
                <option key={m.value} value={m.value}>
                  {m.name} ({m.value})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label">Default thinking</label>
            <select className="select" value={settings.defaultThinking ?? ''} onChange={(e) => void updatePref({ defaultThinking: e.target.value || null })}>
              <option value="">CLI session default</option>
              {(engineStatus?.availableThinking ?? []).map((t) => (
                <option key={t.value} value={t.value}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label">Global concurrency limit (1–4)</label>
            <select className="select" value={settings.concurrencyLimit} onChange={(e) => void updatePref({ concurrencyLimit: Number(e.target.value) })}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>{n} parallel runs</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label">Default permission mode</label>
            <select className="select" value={settings.defaultPermissionMode} onChange={(e) => void updatePref({ defaultPermissionMode: e.target.value })}>
              <option value="default">Default (Always Ask)</option>
              <option value="plan">Plan (read-only)</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}

function GeneralTab(): React.ReactElement {
  const { settings, appState, showToast, refreshSettings } = useApp();
  const lang: LanguageCode = settings.language === 'fa' ? 'fa' : 'en';
  const set = async (patch: Record<string, unknown>) => {
    await api('settingsUpdate', { patch });
    showToast(lang === 'fa' ? 'تنظیمات ذخیره شد' : 'Preferences saved');
  };
  return (
    <div className="form-grid-1">
      <div className="card" data-testid="appearance-card">
        <div className="card-title">{t('appearance', lang)}</div>
        <div className="form-grid mt-8">
          <div>
            <label className="field-label">{t('interfaceTheme', lang)}</label>
            <select className="select" value={settings.theme} onChange={(e) => void set({ theme: e.target.value })} data-testid="theme-select">
              <option value="system">{t('themeSystem', lang)}</option>
              <option value="dark">{t('themeDark', lang)}</option>
              <option value="light">{t('themeLight', lang)}</option>
            </select>
          </div>
          <div>
            <label className="field-label">{t('reducedMotion', lang)}</label>
            <select className="select" value={settings.reducedMotion ? 'yes' : 'no'} onChange={(e) => void set({ reducedMotion: e.target.value === 'yes' })}>
              <option value="no">{t('off', lang)}</option>
              <option value="yes">{t('on', lang)}</option>
            </select>
          </div>
          <div>
            <label className="field-label">{t('languageLabel', lang)}</label>
            <select className="select" value={settings.language} onChange={(e) => void set({ language: e.target.value })} data-testid="language-select">
              <option value="en">English</option>
              <option value="fa">فارسی</option>
            </select>
          </div>
        </div>

        <div className="mt-16" style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
          <AppIconPicker onSaved={() => void refreshSettings()} />
        </div>
      </div>

      <div className="card">
        <div className="card-title">{t('backgroundTitle', lang)}</div>
        <label className="check-row mt-8">
          <input type="checkbox" checked={settings.backgroundModeEnabled} onChange={(e) => void set({ backgroundModeEnabled: e.target.checked })} data-testid="background-mode-toggle" />
          {t('backgroundTray', lang)}
        </label>
        <label className="check-row">
          <input type="checkbox" checked={settings.launchAtLogin} onChange={(e) => void set({ launchAtLogin: e.target.checked })} />
          {t('launchAtLogin', lang)}
        </label>
        <div className="small muted mt-8">{String(appState?.sleepDisclosure ?? '')}</div>
      </div>

      <div className="card">
        <div className="card-title">{t('notificationsTitle', lang)}</div>
        <label className="check-row mt-8">
          <input type="checkbox" checked={settings.notifyOnApproval} onChange={(e) => void set({ notifyOnApproval: e.target.checked })} />
          {t('notifyApproval', lang)}
        </label>
        <label className="check-row">
          <input type="checkbox" checked={settings.notifyOnTaskComplete} onChange={(e) => void set({ notifyOnTaskComplete: e.target.checked })} />
          {t('notifyTaskComplete', lang)}
        </label>
      </div>
    </div>
  );
}

function SecurityTab(): React.ReactElement {
  const { securityState, appState } = useApp();
  const [audit, setAudit] = useState<any[]>([]);
  useEffect(() => {
    void api('auditList', { limit: 100 }).then(setAudit);
    const unsub = window.kimiBot.onStream((ev) => {
      if (ev.kind === 'audit_event') setAudit((prev) => [ev.data as any, ...prev].slice(0, 100));
    });
    return unsub;
  }, []);

  return (
    <div className="form-grid-1">
      <div className="card">
        <div className="card-title">Execution mode: Trusted local (not an OS sandbox)</div>
        <p className="small muted">{securityState?.isolationDisclosure}</p>
        <div className="small">
          Default permission policy: <Badge tone="ok">Always Ask (mode default)</Badge> <Badge>Plan mode allowed</Badge> <Badge tone="danger">Auto / YOLO blocked by app policy</Badge>
        </div>
        <div className="small muted mt-8">
          Emergency stop: <strong>{securityState?.emergencyStopped ? 'ACTIVE' : 'inactive'}</strong> · Active runs: {appState?.activeRuns ?? 0}
        </div>
        {securityState?.emergencyStopped && (
          <button className="btn btn-primary mt-8" onClick={async () => { await api('securityResumeAfterStop'); }}>Resume workspace</button>
        )}
      </div>

      <div className="card">
        <div className="card-title">Audit log (action metadata only, prompts & secrets excluded)</div>
        <div style={{ maxHeight: 340, overflowY: 'auto' }} className="mt-8">
          {audit.map((a) => (
            <div key={a.id} className="small row space-between" style={{ padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
              <span>
                <strong>{a.actionClass}</strong> · {a.target}
              </span>
              <span className="muted">
                {a.outcome} · {new Date(a.createdAt).toLocaleTimeString()}
              </span>
            </div>
          ))}
          {audit.length === 0 && <div className="small muted">No audit events yet.</div>}
        </div>
      </div>
    </div>
  );
}

function DataTab(): React.ReactElement {
  const { appState, showToast } = useApp();
  const [backups, setBackups] = useState<Array<{ path: string; name: string; sizeBytes: number; createdAt: string }>>([]);
  const [restoreInfo, setRestoreInfo] = useState<{ path: string; report: any } | null>(null);

  const loadBackups = async () => setBackups(await api('appListBackups'));
  useEffect(() => { void loadBackups(); }, []);

  return (
    <div className="form-grid-1">
      <div className="card">
        <div className="card-title">Local data location</div>
        <div className="pre-box mt-8">{appState?.appDataDir}</div>
        <div className="row-wrap mt-8">
          <button className="btn btn-sm" onClick={() => void api('appRevealPath', { path: appState?.appDataDir })}>
            Reveal in Finder
          </button>
          <button
            className="btn btn-sm btn-primary"
            onClick={async () => {
              const r = await api('appCreateBackup');
              showToast(`Backup created: ${r.path}`);
              await loadBackups();
            }}
            data-testid="create-backup-btn"
          >
            <DatabaseBackup size={13} /> Create SQLite backup
          </button>
          <button
            className="btn btn-sm"
            onClick={async () => {
              const r = await api('appExportDiagnostics', { includeConversationTitles: false });
              showToast(`Sanitized diagnostics saved: ${r.path}`);
            }}
          >
            <Download size={13} /> Export sanitized diagnostics (.tar.gz)
          </button>
        </div>
        <div className="small muted mt-8">Secrets, Kimi OAuth tokens and prompt bodies are never written into diagnostic bundles. SQLite files are stored in a user-only directory (0700); encryption at rest depends on macOS FileVault.</div>
      </div>

      <div className="card">
        <div className="card-title">Backups & restore (with dry-run)</div>
        {backups.length === 0 && <div className="small muted mt-8">No backups in default folder yet.</div>}
        {backups.map((b) => (
          <div key={b.path} className="row space-between small mt-8">
            <div className="grow truncate mono">{b.name} ({Math.round(b.sizeBytes / 1024)} KB)</div>
            <button
              className="btn btn-sm"
              onClick={async () => {
                const report = await api('appDryRunRestore', { backupPath: b.path });
                setRestoreInfo({ path: b.path, report });
              }}
            >
              Dry-run & restore…
            </button>
          </div>
        ))}
      </div>

      {restoreInfo && (
        <Modal
          title="Restore dry-run report"
          onClose={() => setRestoreInfo(null)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setRestoreInfo(null)}>
                Close
              </button>
              <button
                className="btn btn-danger"
                disabled={!restoreInfo.report.ok}
                onClick={async () => {
                  await api('appRestoreBackup', { backupPath: restoreInfo.path, confirmed: true });
                  showToast('Restoring database and restarting Kimia…');
                }}
              >
                Restore & restart app
              </button>
            </>
          }
        >
          <pre className="pre-box">{JSON.stringify(restoreInfo.report, null, 2)}</pre>
        </Modal>
      )}
    </div>
  );
}

function AppIconPicker({ onSaved }: { onSaved: () => void }): React.ReactElement {
  const { settings } = useApp();
  const lang: LanguageCode = settings.language === 'fa' ? 'fa' : 'en';
  const [state, setState] = useState<{ mode: AppIconMode; effective: 'dark' | 'light' } | null>(null);
  useEffect(() => {
    void api('appIconGetState').then(setState).catch(() => undefined);
    return window.kimiBot.onIconState((s) => setState({ mode: s.mode as AppIconMode, effective: s.effective }));
  }, [settings.appIcon]);
  const mode = settings.appIcon;
  const options: Array<{ id: AppIconMode; label: string; src: string }> = [
    { id: 'dark', label: t('iconDark', lang), src: './icons/icon-dark.png' },
    { id: 'light', label: t('iconLight', lang), src: './icons/icon-light.png' },
    { id: 'system', label: t('iconSystem', lang), src: `./icons/icon-${state?.effective === 'light' ? 'light' : 'dark'}.png` },
  ];
  return (
    <div data-testid="app-icon-picker">
      <div className="row space-between">
        <label className="field-label" style={{ marginBottom: 0 }}>{t('appIconTitle', lang)}</label>
        <span className="small muted" data-testid="app-icon-effective">{t('dockIcon', lang)}: {state?.effective ?? mode}</span>
      </div>
      <div className="kb-icon-options mt-8" role="group" aria-label="App Icon">
        {options.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`kb-icon-option ${mode === opt.id ? 'selected' : ''}`}
            aria-pressed={mode === opt.id}
            data-testid={`app-icon-${opt.id}`}
            onClick={async () => {
              const next = await api('appIconSet', { mode: opt.id });
              setState(next);
              onSaved();
            }}
          >
            <img src={opt.src} alt={`${opt.label} app icon`} width={52} height={52} draggable={false} />
            <span>{opt.label}</span>
          </button>
        ))}
      </div>
      <div className="small muted mt-8">
        {t('appIconHelp', lang)}</div>
    </div>
  );
}

function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function UpdatesCard(): React.ReactElement {
  const { appState, settings, showToast } = useApp();
  const lang: LanguageCode = settings.language === 'fa' ? 'fa' : 'en';
  const update = useUpdateState();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setFeedback((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const setPref = async (patch: Record<string, unknown>) => {
    await api('settingsUpdate', { patch });
  };

  const status = update?.status ?? 'idle';
  const progress = update?.percent;
  const installModeLabel = update?.installMode === 'homebrew-managed'
    ? t('installModeBrew', lang)
    : update?.installMode === 'manual-download'
      ? t('installModeManual', lang)
      : t('installModeGuided', lang);

  return (
    <div className="card" data-testid="updates-card">
      <div className="row space-between">
        <div className="card-title">{t('updatesTitle', lang)}</div>
        <div className="row" style={{ gap: 6 }}>
          <Badge tone="info">{update?.arch ?? 'arm64'}</Badge>
          <Badge tone={update?.canGuidedInstall ? 'ok' : 'warn'} data-testid="updates-mode-badge">{installModeLabel}</Badge>
        </div>
      </div>
      <div className="small muted mt-8">
        {t('currentVersionLabel', lang)}: <strong className="mono" data-testid="updates-current-version">{update?.currentVersion ?? appState?.version ?? '—'}</strong>
        {' · '}{t('lastCheckedLabel', lang)}: {update?.lastCheckedAt ? fmtDateTime(update.lastCheckedAt) : t('notCheckedYet', lang)}
      </div>

      <label className="check-row mt-12">
        <input type="checkbox" checked={settings.autoCheckUpdates} onChange={(e) => void setPref({ autoCheckUpdates: e.target.checked })} data-testid="auto-check-updates-toggle" />
        {t('updatesAutoCheck', lang)}
      </label>
      <label className="check-row">
        <input type="checkbox" checked={settings.autoDownloadUpdates} onChange={(e) => void setPref({ autoDownloadUpdates: e.target.checked })} data-testid="auto-download-updates-toggle" />
        {t('updatesAutoDownload', lang)}
      </label>
      <div className="row mt-8" style={{ gap: 12, alignItems: 'center' }}>
        <label className="field-label" style={{ marginBottom: 0 }}>{t('updatesChannel', lang)}</label>
        <select className="select" style={{ maxWidth: 200 }} value={settings.betaUpdates ? 'beta' : 'stable'} onChange={(e) => void setPref({ betaUpdates: e.target.value === 'beta' })} data-testid="update-channel-select">
          <option value="stable">{t('channelStable', lang)}</option>
          <option value="beta">{t('channelBeta', lang)}</option>
        </select>
      </div>

      {update?.postInstallNotice && (
        <div className="panel-banner mt-12" data-testid="post-install-notice">
          <div className="row space-between">
            <b className="small">{update.postInstallNotice}</b>
            <button className="btn btn-sm btn-ghost" onClick={() => void api('updatesDismissNotice')}>{t('btnDismiss', lang)}</button>
          </div>
        </div>
      )}

      <div className="panel-banner mt-12" data-testid="updates-status-banner">
        <div className="row space-between">
          <b>{statusTitle(status, lang)}{status === 'available' && update?.latestVersion ? `: ${update.latestVersion}` : ''}</b>
          {update?.latestVersion && <span className="mono small">v{update.latestVersion}</span>}
        </div>
        {status === 'available' && (
          <div className="small muted mt-4" data-testid="update-metadata-line">
            {t('releaseDateLabel', lang)}: {update?.releaseDate ? fmtDateTime(update.releaseDate) : '—'} · {t('downloadSizeLabel', lang)}: {fmtBytes(update?.downloadSizeBytes)}
          </div>
        )}
        <p className="small muted mt-4">{update?.statusMessage ?? ''}</p>
        {(status === 'downloading' || status === 'preparing') && (
          <div className="mt-8" data-testid="updates-progress-wrap">
            <div className="kb-update-track"><div className="kb-update-fill" style={{ width: `${progress ?? 0}%` }} /></div>
            <div className="small muted mt-4 mono" data-testid="updates-percent">{progress ?? 0}% · {fmtBytes(update?.transferredBytes)} / {fmtBytes(update?.totalBytes ?? update?.downloadSizeBytes)}</div>
          </div>
        )}
        {update?.releaseNotes && (status === 'available' || status === 'downloading' || status === 'preparing' || status === 'downloaded') && (
          <>
            <div className="small muted mt-8" style={{ fontWeight: 600 }}>{t('releaseNotesLabel', lang)}</div>
            <div className="pre-box small mt-4" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflowY: 'auto' }} data-testid="updates-release-notes">{update.releaseNotes}</div>
          </>
        )}
        {feedback && <p className="small mt-8" data-testid="updates-install-feedback">{feedback}</p>}
      </div>

      {update?.isHomebrewInstall && (
        <div className="panel-banner mt-12" data-testid="homebrew-update-panel">
          <p className="small muted">{t('homebrewManagedNote', lang)}</p>
          <div className="row-wrap mt-8">
            <button
              className="btn btn-sm btn-primary"
              onClick={() => void run(async () => {
                await api('updatesCopyHomebrewCommand');
                showToast(t('copiedToast', lang));
              })}
              data-testid="updates-copy-brew-btn"
            >
              {t('btnCopyBrew', lang)}
            </button>
          </div>
        </div>
      )}

      <div className="row-wrap mt-12">
        <button
          className="btn btn-sm"
          disabled={busy || status === 'checking' || status === 'downloading' || status === 'installing'}
          onClick={() => void run(() => api('updatesCheck', { manual: true }))}
          data-testid="updates-check-btn"
        >
          <RefreshCw size={12} /> {t('btnCheckUpdates', lang)}
        </button>
        {status === 'available' && !update?.isHomebrewInstall && (
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run(() => api('updatesDownload'))} data-testid="updates-download-btn">
            <ArrowDownToLine size={12} /> {t('btnDownloadUpdate', lang)}
          </button>
        )}
        {(status === 'available' && !update?.isHomebrewInstall) && (
          <button className="btn btn-sm btn-ghost" onClick={() => void api('updatesSnooze')} data-testid="updates-later-btn">
            {t('btnLater', lang)}
          </button>
        )}
        {status === 'downloading' && (
          <button className="btn btn-sm" onClick={() => void run(() => api('updatesCancelDownload'))} data-testid="updates-cancel-btn">
            {t('btnCancel', lang)}
          </button>
        )}
        {status === 'error' && (
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(() => update?.latestVersion ? api('updatesDownload') : api('updatesCheck', { manual: true }))} data-testid="updates-retry-btn">
            <RotateCcw size={12} /> {t('btnRetry', lang)}
          </button>
        )}
        {status === 'downloaded' && update?.canGuidedInstall && (
          <button
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() => void run(async () => {
              const res = await api('updatesRestartAndInstall');
              if (res && res.ok === false && res.message) setFeedback(res.message);
            })}
            data-testid="updates-install-btn"
          >
            <RotateCcw size={12} /> {t('btnInstallUpdate', lang)}
          </button>
        )}
        {status === 'installing' && <span className="small muted">{t('statusInstalling', lang)}</span>}
        <button className="btn btn-sm btn-ghost" onClick={() => void api('updatesOpenManualRelease')} data-testid="updates-manual-btn">
          <ExternalLink size={12} /> {t('btnDownloadReleases', lang)}
        </button>
      </div>
      <div className="small muted mt-8">{t('gatekeeperNote', lang)}</div>
    </div>
  );
}

function statusTitle(status: string, lang: LanguageCode): string {
  switch (status) {
    case 'checking': return t('statusChecking', lang);
    case 'downloading': return t('statusDownloading', lang);
    case 'preparing': return t('statusPreparing', lang);
    case 'downloaded': return t('statusDownloaded', lang);
    case 'installing': return t('statusInstalling', lang);
    case 'not-available': return t('statusUpToDate', lang);
    case 'available': return t('statusAvailable', lang);
    case 'error': return t('statusError', lang);
    default: return t('statusIdle', lang);
  }
}

function AboutTab(): React.ReactElement {
  const { appState, settings } = useApp();
  const lang: LanguageCode = settings.language === 'fa' ? 'fa' : 'en';
  return (
    <div className="form-grid-1">
      <div className="card">
        <div className="row" style={{ gap: 14, alignItems: 'center' }}>
          <img src="./icons/icon-dark.png" alt="Kimia logo" width={52} height={52} style={{ borderRadius: 12 }} data-testid="about-logo" />
          <div>
            <div className="card-title" data-testid="about-product-name">Kimia {appState?.version ?? '0.2.0'}</div>
            <div className="small muted">{t('tagline', lang)} · Powered by Kimi Code</div>
          </div>
        </div>
        <p className="small muted mt-8">
          Independent, unofficial local-first AI workspace for macOS (Apple Silicon and Intel), powered by the official Kimi Code CLI over the Agent Client Protocol (ACP).
          Not affiliated with, sponsored by or endorsed by Moonshot AI, xAI, Cursor or OpenBot. Database schema v{appState?.schemaVersion ?? '—'}.
        </p>
        <p className="small muted">
          Third-party notices: Kimi Code CLI (MIT, Moonshot AI) remains a separate installed engine. Electron (MIT), ACP TypeScript SDK (Apache-2.0, Zed Industries), Model Context Protocol SDK (MIT), React (MIT), Vite (MIT), zod (MIT), croner (MIT), semver (ISC), yauzl (MIT), lucide-react (ISC), xterm.js (MIT). No OpenBot PolyForm Noncommercial code or assets were used. App icon design #03 is original project artwork.
        </p>
      </div>
      <UpdatesCard />
      <div className="card">
        <div className="card-title">{t('keyboardShortcuts', lang)}</div>
        <div className="mt-8 small">
          {[
            ['⌘K', 'Quick Switch (search chats, agents, tasks, views)'],
            ['⌘N', 'New teammate / thread'],
            ['⌘,', 'Settings'],
            ['⌘Enter / Enter', 'Send message (IME composition safe)'],
            ['Esc', 'Dismiss menus and dialogs'],
          ].map(([k, d]) => (
            <div key={k} className="row space-between" style={{ padding: '4px 0' }}>
              <span>{d}</span>
              <span className="kbd">{k}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
