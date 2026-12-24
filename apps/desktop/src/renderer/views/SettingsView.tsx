import React, { useEffect, useState } from 'react';
import { RefreshCw, KeyRound, Download, DatabaseBackup, Info, Cpu, ShieldAlert, Palette } from 'lucide-react';
import { api } from '../api.js';
import { Badge, Modal, StatusBadge } from '../components/common.js';
import { useApp } from '../store.js';

type Tab = 'engine' | 'general' | 'security' | 'data' | 'about';

export function SettingsView(): React.ReactElement {
  const [tab, setTab] = useState<Tab>('engine');
  return (
    <div className="center-pane" data-testid="settings-view">
      <div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>Settings</strong>
          <div className="small muted">App-local preferences vs CLI global configuration — Kimi Bot never modifies global Kimi config.</div>
        </div>
      </div>
      <div className="tabs-bar">
        <button className={`tab-btn ${tab === 'engine' ? 'active' : ''}`} onClick={() => setTab('engine')}><Cpu size={13} style={{ display: 'inline', marginRight: 4 }} />Engine</button>
        <button className={`tab-btn ${tab === 'general' ? 'active' : ''}`} onClick={() => setTab('general')}><Palette size={13} style={{ display: 'inline', marginRight: 4 }} />General</button>
        <button className={`tab-btn ${tab === 'security' ? 'active' : ''}`} onClick={() => setTab('security')}><ShieldAlert size={13} style={{ display: 'inline', marginRight: 4 }} />Security</button>
        <button className={`tab-btn ${tab === 'data' ? 'active' : ''}`} onClick={() => setTab('data')}><DatabaseBackup size={13} style={{ display: 'inline', marginRight: 4 }} />Data & Backup</button>
        <button className={`tab-btn ${tab === 'about' ? 'active' : ''}`} onClick={() => setTab('about')}><Info size={13} style={{ display: 'inline', marginRight: 4 }} />About</button>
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
        <p className="small muted">If Kimi CLI is not installed, run this official installer yourself or copy it below. Kimi Bot never silently downloads/replaces your CLI and never copies credentials.</p>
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
  const { settings, appState, showToast } = useApp();
  const set = async (patch: Record<string, unknown>) => {
    await api('settingsUpdate', { patch });
    showToast('Preferences saved');
  };
  return (
    <div className="form-grid-1">
      <div className="card">
        <div className="form-grid">
          <div>
            <label className="field-label">Appearance</label>
            <select className="select" value={settings.theme} onChange={(e) => void set({ theme: e.target.value })} data-testid="theme-select">
              <option value="system">System</option>
              <option value="dark">Dark (slate)</option>
              <option value="light">Light (warm ivory)</option>
            </select>
          </div>
          <div>
            <label className="field-label">Reduced motion</label>
            <select className="select" value={settings.reducedMotion ? 'yes' : 'no'} onChange={(e) => void set({ reducedMotion: e.target.value === 'yes' })}>
              <option value="no">Off</option>
              <option value="yes">On</option>
            </select>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">Background execution & lifecycle</div>
        <label className="check-row mt-8">
          <input type="checkbox" checked={settings.backgroundModeEnabled} onChange={(e) => void set({ backgroundModeEnabled: e.target.checked })} data-testid="background-mode-toggle" />
          Keep running in menu bar when window closes (while Mac is awake)
        </label>
        <label className="check-row">
          <input type="checkbox" checked={settings.launchAtLogin} onChange={(e) => void set({ launchAtLogin: e.target.checked })} />
          Launch at login (macOS Login Items — reversible)
        </label>
        <div className="small muted mt-8">{String(appState?.sleepDisclosure ?? '')}</div>
      </div>

      <div className="card">
        <div className="card-title">Notifications</div>
        <label className="check-row mt-8">
          <input type="checkbox" checked={settings.notifyOnApproval} onChange={(e) => void set({ notifyOnApproval: e.target.checked })} />
          Notify on permission / approval needed
        </label>
        <label className="check-row">
          <input type="checkbox" checked={settings.notifyOnTaskComplete} onChange={(e) => void set({ notifyOnTaskComplete: e.target.checked })} />
          Notify when delegated task is ready for review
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
                  showToast('Restoring database and restarting Kimi Bot…');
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

function AboutTab(): React.ReactElement {
  const { appState } = useApp();
  return (
    <div className="form-grid-1">
      <div className="card">
        <div className="card-title">Kimi Bot {appState?.version ?? '0.1.0'}</div>
        <p className="small muted mt-8">
          Independent, unofficial local-first AI teammate workspace for macOS Apple Silicon, powered by the official Kimi Code CLI over the Agent Client Protocol (ACP).
          Not affiliated with or endorsed by Moonshot AI, xAI, Cursor or OpenBot. Database schema v{appState?.schemaVersion ?? '—'}.
        </p>
        <p className="small muted">
          Third-party notices: Kimi Code CLI (MIT, Moonshot AI) remains a separate installed engine. ACP TypeScript SDK (Apache-2.0, Zed Industries), Model Context Protocol SDK (MIT), React (MIT), Vite (MIT), zod (MIT), croner (MIT), lucide-react (ISC), xterm.js (MIT). No OpenBot PolyForm Noncommercial code or assets were used.
        </p>
      </div>
      <div className="card">
        <div className="card-title">Keyboard shortcuts</div>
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
