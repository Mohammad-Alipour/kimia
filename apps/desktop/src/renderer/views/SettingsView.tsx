import React, { useEffect, useState } from 'react';
import { RefreshCw, KeyRound, Download, DatabaseBackup, ArrowDownToLine, RotateCcw, ExternalLink, Plus, ShieldAlert } from 'lucide-react';
import { api, fmtDateTime } from '../api.js';
import { Badge, ConfirmModal, Modal, StatusBadge } from '../components/common.js';
import { BotAvatar } from '../components/BotAvatar.js';
import { useApp } from '../store.js';
import { useUpdateState } from '../useUpdates.js';
import { t} from '../i18n.js';
import { te } from '../locales-extra.js';
import { settingsSectionLabel, settingsSectionSubtitle } from '../settings-sections.js';
import { MemoryView } from './MemoryView.js';
import { UniversalProvidersPanel } from '../components/ProvidersHub.js';
import type { Agent, AppIconMode } from '../types.js';

type PatchFn = (patch: Record<string, unknown>) => Promise<void>;

function usePatchSettings(): PatchFn {
  const { showToast, refreshSettings } = useApp();
  return async (patch: Record<string, unknown>) => {
    await api('settingsUpdate', { patch });
    await refreshSettings();
    showToast(t('prefsSavedToast'));
  };
}

function Group({ title, children, footer }: { title?: string; children: React.ReactNode; footer?: React.ReactNode }): React.ReactElement {
  return (
    <div className="kb-set-group">
      {title && <div className="kb-set-group-title">{title}</div>}
      <div className="kb-set-card">{children}</div>
      {footer && <div className="kb-set-group-foot">{footer}</div>}
    </div>
  );
}

function Row({ label, desc, children, testid }: { label: React.ReactNode; desc?: React.ReactNode; children: React.ReactNode; testid?: string }): React.ReactElement {
  return (
    <div className="kb-set-row" data-testid={testid}>
      <div className="kb-set-row-text">
        <div className="kb-set-row-label" dir="auto">{label}</div>
        {desc && <div className="kb-set-row-desc" dir="auto">{desc}</div>}
      </div>
      <div className="kb-set-row-control">{children}</div>
    </div>
  );
}

function SwitchToggle({ checked, onChange, testid, label }: { checked: boolean; onChange: (v: boolean) => void; testid?: string; label: string }): React.ReactElement {
  return (
    <input
      type="checkbox"
      role="switch"
      className="kb-switch-input"
      checked={checked}
      aria-label={label}
      data-testid={testid}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

export function SettingsView(): React.ReactElement {
  const { settingsSection} = useApp();
  return (
    <div className="settings-pane" data-testid="settings-view" data-section={settingsSection}>
      <div className="settings-section-head">
        <h2 className="settings-section-title">{settingsSectionLabel(settingsSection)}</h2>
        <p className="settings-section-sub">{settingsSectionSubtitle(settingsSection)}</p>
      </div>
      {settingsSection === 'general' && <GeneralSection />}
      {settingsSection === 'appearance' && <AppearanceSection />}
      {settingsSection === 'providers' && <ProvidersSection />}
      {settingsSection === 'agents' && <AgentsSection />}
      {settingsSection === 'permissions' && <PermissionsSection />}
      {settingsSection === 'memory' && <MemorySection />}
      {settingsSection === 'plugins' && <PluginsSettingsSection />}
      {settingsSection === 'updates' && <div data-testid="section-updates"><UpdatesCard /></div>}
      {settingsSection === 'about' && <AboutSection />}
    </div>
  );
}

function GeneralSection(): React.ReactElement {
  const { settings, appState, showToast } = useApp();
  const set = usePatchSettings();
  const [backups, setBackups] = useState<Array<{ path: string; name: string; sizeBytes: number; createdAt: string }>>([]);
  const [restoreInfo, setRestoreInfo] = useState<{ path: string; report: Record<string, unknown> & { ok?: boolean } } | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState(false);

  const loadBackups = async () => setBackups(await api('appListBackups'));
  useEffect(() => { void loadBackups(); }, []);

  return (
    <div data-testid="section-general">
      <Group title={t('notificationsTitle')}>
        <Row label={t('notifyApproval')} desc={te('descNotifyApproval')}>
          <SwitchToggle checked={settings.notifyOnApproval} label={t('notifyApproval')} testid="notify-approval-toggle" onChange={(v) => void set({ notifyOnApproval: v })} />
        </Row>
        <Row label={t('notifyTaskComplete')} desc={te('descNotifyTask')}>
          <SwitchToggle checked={settings.notifyOnTaskComplete} label={t('notifyTaskComplete')} testid="notify-task-toggle" onChange={(v) => void set({ notifyOnTaskComplete: v })} />
        </Row>
      </Group>

      <Group title={te('grpStartupBg')} footer={String(appState?.sleepDisclosure ?? '')}>
        <Row label={t('showInMenuBarLabel')} desc={t('showInMenuBarDesc')}>
          <SwitchToggle checked={settings.trayEnabled} label={t('showInMenuBarLabel')} testid="tray-enabled-toggle" onChange={(v) => void set({ trayEnabled: v })} />
        </Row>
        <Row label={t('backgroundTray')} desc={te('descBgTray')}>
          <SwitchToggle checked={settings.backgroundModeEnabled} label={t('backgroundTray')} testid="background-mode-toggle" onChange={(v) => void set({ backgroundModeEnabled: v })} />
        </Row>
        <Row label={t('launchAtLogin')} desc={te('descLaunchLogin')}>
          <SwitchToggle checked={settings.launchAtLogin} label={t('launchAtLogin')} testid="launch-at-login-toggle" onChange={(v) => void set({ launchAtLogin: v })} />
        </Row>
      </Group>

      <Group title={t('dataLocationTitle')} footer={te('dataDirPrivacyNote')}>
        <div className="kb-set-row-block">
          <div className="pre-box" dir="ltr">{appState?.appDataDir}</div>
          <div className="row-wrap mt-12">
            <button className="btn btn-sm" onClick={() => void api('appRevealPath', { path: appState?.appDataDir })}>{t('revealFinder')}</button>
            <button
              className="btn btn-sm btn-primary"
              onClick={async () => {
                const r = await api('appCreateBackup');
                showToast(te('backupCreatedToast', { path: r.path }));
                await loadBackups();
              }}
              data-testid="create-backup-btn"
            >
              <DatabaseBackup size={13} /> {t('createBackup')}
            </button>
            <button
              className="btn btn-sm"
              onClick={async () => {
                const r = await api('appExportDiagnostics', { includeConversationTitles: false });
                showToast(te('sanitizedSavedToast', { path: r.path }));
              }}
            >
              <Download size={13} /> {t('exportDiag')}
            </button>
          </div>
        </div>
      </Group>

      <Group title={t('backupsRestoreTitle')}>
        <div className="kb-set-row-block">
          {backups.length === 0 && <div className="small muted">{te('noBackupsYet')}</div>}
          <div className="kb-backup-list">
            {backups.map((b) => (
              <div key={b.path} className="kb-backup-row">
                <div className="truncate mono small grow" dir="ltr">{b.name} ({Math.round(b.sizeBytes / 1024)} KB)</div>
                <button className="btn btn-sm" onClick={async () => setRestoreInfo({ path: b.path, report: await api('appDryRunRestore', { backupPath: b.path }) })}>{te('dryRunRestoreBtn')}</button>
              </div>
            ))}
          </div>
        </div>
      </Group>

      {restoreInfo && (
        <Modal
          title={te('restoreDryRunTitle')}
          onClose={() => setRestoreInfo(null)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setRestoreInfo(null)}>{t('closeAction')}</button>
              <button className="btn btn-danger" disabled={!restoreInfo.report.ok} onClick={() => setRestoreConfirm(true)}>{te('restoreRestartBtn')}</button>
            </>
          }
        >
          <pre className="pre-box" dir="ltr">{JSON.stringify(restoreInfo.report, null, 2)}</pre>
        </Modal>
      )}
      {restoreInfo && restoreConfirm && (
        <ConfirmModal
          title={te('restoreDryRunTitle')}
          body={te('restoringRestartToast')}
          confirmLabel={te('restoreRestartBtn')}
          danger
          onCancel={() => setRestoreConfirm(false)}
          onConfirm={async () => {
            await api('appRestoreBackup', { backupPath: restoreInfo.path, confirmed: true });
            setRestoreConfirm(false);
            setRestoreInfo(null);
            showToast(te('restoringRestartToast'));
          }}
        />
      )}
    </div>
  );
}

function AppearanceSection(): React.ReactElement {
  const { settings } = useApp();
  const set = usePatchSettings();
  const { refreshSettings } = useApp();
  return (
    <div data-testid="section-appearance">
      <Group title={te('grpInterface')}>
        <Row label={t('interfaceTheme')} desc={te('descTheme')}>
          <select className="select kb-control-select" value={settings.theme} onChange={(e) => void set({ theme: e.target.value })} data-testid="theme-select">
            <option value="system">{t('themeSystem')}</option>
            <option value="dark">{t('themeDark')}</option>
            <option value="light">{t('themeLight')}</option>
          </select>
        </Row>
        <Row label={t('reducedMotion')} desc={te('descReducedMotion')}>
          <select className="select kb-control-select" value={settings.reducedMotion ? 'yes' : 'no'} onChange={(e) => void set({ reducedMotion: e.target.value === 'yes' })} data-testid="reduced-motion-select">
            <option value="no">{t('off')}</option>
            <option value="yes">{t('on')}</option>
          </select>
        </Row>
      </Group>

      <Group title={t('composerGroupTitle')}>
        <Row label={t('sendWithCmdEnterLabel')} desc={t('sendWithCmdEnterDesc')}>
          <SwitchToggle checked={settings.sendWithCmdEnter} label={t('sendWithCmdEnterLabel')} testid="send-with-cmd-enter-toggle" onChange={(v) => void set({ sendWithCmdEnter: v })} />
        </Row>
        <Row label={t('renderMarkdownSettingLabel')} desc={t('renderMarkdownSettingDesc')}>
          <SwitchToggle checked={settings.renderMarkdownInComposer} label={t('renderMarkdownSettingLabel')} testid="render-markdown-toggle" onChange={(v) => void set({ renderMarkdownInComposer: v })} />
        </Row>
      </Group>

      <Group>
        <div className="kb-set-row-block">
          <AppIconPicker onSaved={() => void refreshSettings()} />
        </div>
      </Group>
    </div>
  );
}

function ProvidersSection(): React.ReactElement {
  const { settings, engineStatus, setLoginModalOpen, refreshEngine, showToast } = useApp();
  const [overrideInput, setOverrideInput] = useState(settings.enginePathOverride ?? '');
  const [probing, setProbing] = useState(false);

  useEffect(() => setOverrideInput(settings.enginePathOverride ?? ''), [settings.enginePathOverride]);

  const probe = async (override?: string | null) => {
    setProbing(true);
    try {
      const res = await api('engineProbe', { overridePath: override, force: true });
      await refreshEngine();
      showToast(res?.detected && res?.authState === 'authenticated' ? te('engineConnectedToast', { version: res.version }) : te('engineProbeFinishedToast', { detail: String(res?.error ?? res?.authState ?? '') }));
    } catch (err) {
      showToast(te('probeFailedToast', { msg: (err as Error).message }));
    } finally {
      setProbing(false);
    }
  };

  return (
    <div data-testid="section-providers">
      <Group title={t('engineTitle')} footer={te('providerOnlyKimiNote')}>
        <div className="kb-set-row-block" data-testid="engine-status-card">
          <div className="row space-between row-wrap">
            <div className="row small muted"><span>Kimi Code CLI</span></div>
            <div className="row">
              <StatusBadge status={engineStatus?.authState ?? 'unknown'} />
              {engineStatus?.detected && <Badge tone="ok">{engineStatus.version}</Badge>}
            </div>
          </div>
          <div className="pre-box mt-12" dir="ltr">
            Binary: {engineStatus?.path ?? te('cliNotFoundText')}
            {'\n'}Arch: {engineStatus?.arch ?? '—'}
            {'\n'}Source: {engineStatus?.source ?? '—'} · Protocol version: {engineStatus?.protocolVersion ?? '—'}
            {'\n'}Auth detail: {engineStatus?.authDetail ?? engineStatus?.error ?? 'unknown'}
          </div>
          {engineStatus && engineStatus.availableModels.length > 0 && (
            <div className="small muted mt-8" dir="auto">
              {te('negotiatedModelsLabel', { count: engineStatus.availableModels.length })} <span dir="ltr">{engineStatus.availableModels.map((m) => m.name).join(', ')}</span>
            </div>
          )}
          <div className="row-wrap mt-12">
            <button className="btn btn-sm btn-primary" onClick={() => setLoginModalOpen(true)} data-testid="settings-signin-btn">
              <KeyRound size={12} /> {t('signInKimi')}
            </button>
            <button className="btn btn-sm" disabled={probing} onClick={() => void probe()}>
              <RefreshCw size={12} /> {probing ? te('probingLabel') : t('reprobe')}
            </button>
            <button className="btn btn-sm" onClick={async () => { await api('engineSelectBinary'); await refreshEngine(); }}>
              {t('chooseBinary')}
            </button>
            <button className="btn btn-sm" onClick={() => void api('engineOpenInstallGuide')}>
              {te('officialInstallGuideBtn')}
            </button>
          </div>
          <div className="row mt-12">
            <input className="input mono grow" value={overrideInput} onChange={(e) => setOverrideInput(e.target.value)} placeholder="/Users/you/.kimi-code/bin/kimi" style={{ direction: 'ltr' }} />
            <button className="btn btn-sm" onClick={() => void probe(overrideInput.trim() || null)}>{t('applyPath')}</button>
            {settings.enginePathOverride && (
              <button className="btn btn-sm btn-ghost" onClick={() => { setOverrideInput(''); void probe(null); }}>{t('autoDetect')}</button>
            )}
          </div>
        </div>
      </Group>

      <UniversalProvidersPanel />

      <Group title={te('officialInstallOnlyTitle')}>
        <div className="kb-set-row-block">
          <p className="small muted">{te('officialInstallHelp')}</p>
          <pre className="pre-box mt-8" dir="ltr">{engineStatus?.officialInstallCommand ?? 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash'}</pre>
        </div>
      </Group>
    </div>
  );
}

function AgentsSection(): React.ReactElement {
  const { settings, engineStatus, agents, setAgentModal } = useApp();
  const set = usePatchSettings();
  const visibleAgents = agents.filter((a: Agent) => !a.archivedAt);

  return (
    <div data-testid="section-agents">
      <Group title={te('execDefaultsTitle')}>
        <Row label={te('defaultModelLabel')} desc={te('descDefaultModel')}>
          <select className="select kb-control-select" value={settings.defaultModel ?? ''} onChange={(e) => void set({ defaultModel: e.target.value || null })} data-testid="default-model-select">
            <option value="">{te('cliSessionDefaultOpt')}</option>
            {(engineStatus?.availableModels ?? []).map((m) => <option key={m.value} value={m.value}>{m.name} ({m.value})</option>)}
          </select>
        </Row>
        <Row label={te('defaultThinkingLabel')} desc={te('descDefaultThinking')}>
          <select className="select kb-control-select" value={settings.defaultThinking ?? ''} onChange={(e) => void set({ defaultThinking: e.target.value || null })} data-testid="default-thinking-select">
            <option value="">{te('cliSessionDefaultOpt')}</option>
            {(engineStatus?.availableThinking ?? []).map((th) => <option key={th.value} value={th.value}>{th.name}</option>)}
          </select>
        </Row>
        <Row label={te('concurrencyLimitLabel')} desc={te('descConcurrency')}>
          <select className="select kb-control-select" value={settings.concurrencyLimit} onChange={(e) => void set({ concurrencyLimit: Number(e.target.value) })} data-testid="concurrency-select">
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{te('parallelRunsOpt', { n })}</option>)}
          </select>
        </Row>
      </Group>

      <Group title={te('grpWsAgents')}>
        <div className="kb-set-row-block">
          <div className="row space-between mb-8">
            <span className="small muted">{te('pluginsCountFmt', { count: visibleAgents.length })}</span>
            <button className="btn btn-sm btn-primary" onClick={() => setAgentModal({ open: true, agent: null })} data-testid="settings-new-agent-btn"><Plus size={13} /> {t('newBot')}</button>
          </div>
          <div className="kb-agent-mini-list">
            {visibleAgents.map((a) => (
              <div key={a.id} className="kb-agent-mini-row">
                <BotAvatar agent={a} size={28} showPresence />
                <div className="fill">
                  <b dir="auto">{a.name}</b>
                  <small className="dim block" dir="ltr">{a.role}{a.status ? ` · ${a.status}` : ''}</small>
                </div>
                <button className="btn btn-sm" onClick={() => setAgentModal({ open: true, agent: a })}>{t('editAction')}</button>
              </div>
            ))}
          </div>
        </div>
      </Group>
    </div>
  );
}

function PermissionsSection(): React.ReactElement {
  const { settings, securityState, appState, refreshAppState } = useApp();
  const set = usePatchSettings();
  const [audit, setAudit] = useState<Array<{ id: string; actionClass: string; target: string; outcome: string; createdAt: string }>>([]);

  useEffect(() => {
    void api('auditList', { limit: 100 }).then(setAudit);
    const unsub = window.kimiBot.onStream((ev) => {
      if (ev.kind === 'audit_event') setAudit((prev) => [ev.data as (typeof audit)[number], ...prev].slice(0, 100));
    });
    return unsub;
  }, []);

  return (
    <div data-testid="section-permissions">
      <Group title={te('grpPermPolicy')} footer={securityState?.isolationDisclosure}>
        <Row label={te('defaultPermModeLabel')} desc={te('descPermMode')}>
          <select className="select kb-control-select" value={settings.defaultPermissionMode} onChange={(e) => void set({ defaultPermissionMode: e.target.value })} data-testid="default-permission-select">
            <option value="default">{te('defaultAlwaysAskOpt')}</option>
            <option value="plan">{te('planReadOnlyOpt')}</option>
          </select>
        </Row>
        <div className="kb-set-row-block">
          <div className="row-wrap">
            <Badge tone="ok">{te('alwaysAskModeBadge')}</Badge>
            <Badge>{te('planAllowedBadge')}</Badge>
            <Badge tone="danger">{te('autoYoloBlockedBadge')}</Badge>
          </div>
        </div>
      </Group>

      <Group title={te('grpEmergencyControl')}>
        <Row label={te('emergencyShortLabel')} desc={`${te('emergencyShortLabel')}: ${securityState?.emergencyStopped ? te('emergencyActiveUpper') : te('emergencyInactiveLower')} · ${te('activeRunsCountLabel', { count: appState?.activeRuns ?? securityState?.activeRuns ?? 0 })}`}>
          {securityState?.emergencyStopped ? (
            <button className="btn btn-sm btn-primary" onClick={async () => { await api('securityResumeAfterStop'); await refreshAppState(); }}>{t('resumeWorkspace')}</button>
          ) : (
            <button className="btn btn-sm btn-danger" onClick={async () => { await api('securityEmergencyStop', { reason: 'Settings permissions emergency stop' }); await refreshAppState(); }} data-testid="settings-emergency-stop-btn">
              <ShieldAlert size={13} /> {t('emergencyStopMenu')}
            </button>
          )}
        </Row>
      </Group>

      <Group title={te('grpAuditLog')}>
        <div className="kb-set-row-block kb-audit-list">
          {audit.map((a) => (
            <div key={a.id} className="kb-audit-row">
              <span className="truncate small" dir="ltr"><strong>{a.actionClass}</strong> · {a.target}</span>
              <span className="muted mono small" dir="ltr">{a.outcome} · {new Date(a.createdAt).toLocaleTimeString()}</span>
            </div>
          ))}
          {audit.length === 0 && <div className="small muted">{te('noAuditYet')}</div>}
        </div>
      </Group>
    </div>
  );
}

function MemorySection(): React.ReactElement {
  return (
    <div data-testid="section-memory">
      <MemoryView embedded />
    </div>
  );
}

function PluginsSettingsSection(): React.ReactElement {
  const { projectId, openPlugins } = useApp();
  const [mcpTotal, setMcpTotal] = useState<number | null>(null);
  const [skillTotal, setSkillTotal] = useState<number | null>(null);
  const [pluginState, setPluginState] = useState<{ total: number; enabled: number } | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);

  useEffect(() => {
    void api('mcpList', { projectId }).then((l: unknown[]) => setMcpTotal(l.length)).catch(() => undefined);
    void api('skillsList', { projectId }).then((l: unknown[]) => setSkillTotal(l.length)).catch(() => undefined);
    void api('pluginsInstalled')
      .then((l: Array<{ enabled: boolean }>) => setPluginState({ total: l.length, enabled: l.filter((x) => x.enabled).length }))
      .catch((e: Error) => setPluginError(e.message));
  }, [projectId]);

  return (
    <div data-testid="section-plugins">
      <Group title={te('grpExtOverview')} footer={te('plgManageMcpNote')}>
        <Row label={te('kimiPluginsRow')}>
          <div className="row" style={{ gap: 8 }}>
            {pluginState && <Badge tone="ok">{te('pluginsEnabledFmt', { count: pluginState.enabled })}</Badge>}
            <span className="small muted mono">{pluginState ? pluginState.total : pluginError ? '!' : '…'}</span>
          </div>
        </Row>
        <Row label={te('mcpConfiguredRow')}>
          <span className="small muted mono">{mcpTotal ?? '—'}</span>
        </Row>
        <Row label={te('skillsAvailableRow')}>
          <span className="small muted mono">{skillTotal ?? '—'}</span>
        </Row>
        {pluginError && (
          <div className="kb-set-row-block">
            <div className="small red" role="alert" dir="auto">{pluginError}</div>
          </div>
        )}
        <div className="kb-set-row-block">
          <div className="row-wrap">
            <button className="btn btn-sm btn-primary" onClick={() => openPlugins('discover')} data-testid="settings-open-plugins-discover">{te('plgDiscover')}</button>
            <button className="btn btn-sm" onClick={() => openPlugins('installed')} data-testid="settings-open-plugins-installed">{te('plgInstalledTab')}</button>
            <button className="btn btn-sm" onClick={() => openPlugins('skills')}>{t('skillsTabLabel')}</button>
            <button className="btn btn-sm" onClick={() => openPlugins('mcp')}>{t('mcpServersTabLabel')}</button>
          </div>
        </div>
      </Group>
    </div>
  );
}

function AppIconPicker({ onSaved }: { onSaved: () => void }): React.ReactElement {
  const { settings } = useApp();
  const [state, setState] = useState<{ mode: AppIconMode; effective: 'dark' | 'light' } | null>(null);
  useEffect(() => {
    void api('appIconGetState').then(setState).catch(() => undefined);
    return window.kimiBot.onIconState((s) => setState({ mode: s.mode as AppIconMode, effective: s.effective }));
  }, [settings.appIcon]);
  const mode = settings.appIcon;
  const options: Array<{ id: AppIconMode; label: string; src: string }> = [
    { id: 'dark', label: t('iconDark'), src: './icons/icon-dark.png' },
    { id: 'light', label: t('iconLight'), src: './icons/icon-light.png' },
    { id: 'system', label: t('iconSystem'), src: `./icons/icon-${state?.effective === 'light' ? 'light' : 'dark'}.png` },
  ];
  return (
    <div data-testid="app-icon-picker">
      <div className="row space-between icon-picker-head">
        <label className="field-label" style={{ marginBottom: 0 }}>{t('appIconTitle')}</label>
        <span className="small muted" data-testid="app-icon-effective" data-effective={state?.effective ?? mode}>{t('dockIcon')}: {t(state?.effective === 'light' ? 'iconLight' : 'iconDark')}</span>
      </div>
      <div className="kb-icon-options mt-8" role="group" aria-label={t('appIconTitle')}>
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
        {t('appIconHelp')}</div>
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
    ? t('installModeBrew')
    : update?.installMode === 'manual-download'
      ? t('installModeManual')
      : t('installModeGuided');

  return (
    <div className="card" data-testid="updates-card">
      <div className="row space-between">
        <div className="card-title">{t('updatesTitle')}</div>
        <div className="row" style={{ gap: 6 }}>
          <Badge tone="info">{update?.arch ?? 'arm64'}</Badge>
          <Badge tone={update?.canGuidedInstall ? 'ok' : 'warn'} data-testid="updates-mode-badge">{installModeLabel}</Badge>
        </div>
      </div>
      <div className="small muted mt-8" dir="auto">
        {t('currentVersionLabel')}: <strong className="mono" data-testid="updates-current-version">{update?.currentVersion ?? appState?.version ?? '—'}</strong>
        {' · '}{t('lastCheckedLabel')}: {update?.lastCheckedAt ? fmtDateTime(update.lastCheckedAt) : t('notCheckedYet')}
      </div>

      <label className="check-row mt-12">
        <input type="checkbox" className="kb-switch-input" role="switch" checked={settings.autoCheckUpdates} onChange={(e) => void setPref({ autoCheckUpdates: e.target.checked })} data-testid="auto-check-updates-toggle" />
        {t('updatesAutoCheck')}
      </label>
      <label className="check-row">
        <input type="checkbox" className="kb-switch-input" role="switch" disabled={Boolean(update && !update.canGuidedInstall)} checked={Boolean(settings.autoDownloadUpdates && (update?.canGuidedInstall ?? true))} title={update && !update.canGuidedInstall ? t('manualDownloadOnlyNote') : undefined} onChange={(e) => void setPref({ autoDownloadUpdates: e.target.checked })} data-testid="auto-download-updates-toggle" />
        {t('updatesAutoDownload')}
      </label>
      <div className="row mt-8 update-channel-row" style={{ gap: 12, alignItems: 'center' }}>
        <label className="field-label" style={{ marginBottom: 0 }}>{t('updatesChannel')}</label>
        <select className="select" style={{ maxWidth: 200 }} value={settings.betaUpdates ? 'beta' : 'stable'} onChange={(e) => void setPref({ betaUpdates: e.target.value === 'beta' })} data-testid="update-channel-select">
          <option value="stable">{t('channelStable')}</option>
          <option value="beta">{t('channelBeta')}</option>
        </select>
      </div>

      {update?.postInstallNotice && (
        <div className="panel-banner mt-12" data-testid="post-install-notice">
          <div className="row space-between">
            <b className="small" dir="auto">{update.postInstallNotice}</b>
            <button className="btn btn-sm btn-ghost" onClick={() => void api('updatesDismissNotice')}>{t('btnDismiss')}</button>
          </div>
        </div>
      )}

      <div className="panel-banner mt-12" data-testid="updates-status-banner">
        <div className="row space-between">
          <b>{statusTitle(status)}{status === 'available' && update?.latestVersion ? `: ${update.latestVersion}` : ''}</b>
          {update?.latestVersion && <span className="mono small">v{update.latestVersion}</span>}
        </div>
        {status === 'available' && (
          <div className="small muted mt-4" data-testid="update-metadata-line">
            {t('releaseDateLabel')}: {update?.releaseDate ? fmtDateTime(update.releaseDate) : '—'} · {t('downloadSizeLabel')}: {fmtBytes(update?.downloadSizeBytes)}
          </div>
        )}
        <p className="small muted mt-4" dir="auto">{update ? update.statusMessage : ''}</p>
        {(status === 'downloading' || status === 'preparing') && (
          <div className="mt-8" data-testid="updates-progress-wrap">
            <div className="kb-update-track"><div className="kb-update-fill" style={{ width: `${progress ?? 0}%` }} /></div>
            <div className="small muted mt-4 mono" dir="ltr" data-testid="updates-percent">{progress ?? 0}% · {fmtBytes(update?.transferredBytes)} / {fmtBytes(update?.totalBytes ?? update?.downloadSizeBytes)}</div>
          </div>
        )}
        {update?.releaseNotes && (status === 'available' || status === 'downloading' || status === 'preparing' || status === 'downloaded') && (
          <>
            <div className="small muted mt-8" style={{ fontWeight: 600 }}>{t('releaseNotesLabel')}</div>
            <div className="pre-box small mt-4" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflowY: 'auto' }} dir="ltr" data-testid="updates-release-notes">{update.releaseNotes}</div>
          </>
        )}
        {feedback && <p className="small mt-8" data-testid="updates-install-feedback" dir="auto">{feedback}</p>}
      </div>

      {update?.isHomebrewInstall && (
        <div className="panel-banner mt-12" data-testid="homebrew-update-panel">
          <p className="small muted">{t('homebrewManagedNote')}</p>
          <div className="row-wrap mt-8">
            <button
              className="btn btn-sm btn-primary"
              onClick={() => void run(async () => {
                await api('updatesCopyHomebrewCommand');
                showToast(t('copiedToast'));
              })}
              data-testid="updates-copy-brew-btn"
            >
              {t('btnCopyBrew')}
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
          <RefreshCw size={12} /> {t('btnCheckUpdates')}
        </button>
        {status === 'available' && update?.canGuidedInstall && (
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run(() => api('updatesDownload'))} data-testid="updates-download-btn">
            <ArrowDownToLine size={12} /> {t('btnDownloadUpdate')}
          </button>
        )}
        {(status === 'available' && update?.canGuidedInstall) && (
          <button className="btn btn-sm btn-ghost" onClick={async () => { await api('updatesSnooze'); showToast(t('snoozedVersionToast')); }} data-testid="updates-later-btn">{t('btnLater')}</button>
        )}
        {status === 'downloading' && (
          <button className="btn btn-sm" onClick={() => void run(() => api('updatesCancelDownload'))} data-testid="updates-cancel-btn">{t('btnCancel')}</button>
        )}
        {status === 'error' && (
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(() => update?.canGuidedInstall && update.downloadSizeBytes && update.latestVersion ? api('updatesDownload') : api('updatesCheck', { manual: true }))} data-testid="updates-retry-btn">
            <RotateCcw size={12} /> {t('btnRetry')}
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
            <RotateCcw size={12} /> {t('btnInstallUpdate')}
          </button>
        )}
        {status === 'installing' && <span className="small muted">{t('statusInstalling')}</span>}
        <button className="btn btn-sm btn-ghost" onClick={() => void api('updatesOpenManualRelease')} data-testid="updates-manual-btn">
          <ExternalLink size={12} /> {t('btnDownloadReleases')}
        </button>
      </div>
      {update && !update.isHomebrewInstall && !update.canGuidedInstall && (
        <p className="small muted mt-8" dir="auto" data-testid="manual-download-only-note">{t('manualDownloadOnlyNote')}</p>
      )}
      <div className="small muted mt-8" dir="auto">{t('gatekeeperNote')}</div>
    </div>
  );
}

function statusTitle(status: string): string {
  switch (status) {
    case 'checking': return t('statusChecking');
    case 'downloading': return t('statusDownloading');
    case 'preparing': return t('statusPreparing');
    case 'downloaded': return t('statusDownloaded');
    case 'installing': return t('statusInstalling');
    case 'not-available': return t('statusUpToDate');
    case 'available': return t('statusAvailable');
    case 'error': return t('statusError');
    default: return t('statusIdle');
  }
}

function AboutSection(): React.ReactElement {
  const { appState, engineStatus } = useApp();
  return (
    <div data-testid="section-about" className="form-grid-1">
      <div className="card">
        <div className="row" style={{ gap: 14, alignItems: 'center' }}>
          <img src="./icons/icon-dark.png" alt="Kimia logo" width={52} height={52} style={{ borderRadius: 12 }} data-testid="about-logo" />
          <div>
            <div className="card-title" data-testid="about-product-name" dir="ltr">Kimia {appState?.version ?? '0.4.0'}</div>
            <div className="small muted" dir="auto">{t('tagline')}{' · '}{'Powered by Kimi Code'}</div>
          </div>
        </div>
        <p className="small muted mt-8" dir="auto">
          {`Independent, unofficial local-first AI workspace for macOS (Apple Silicon and Intel), powered by the official Kimi Code CLI over the Agent Client Protocol (ACP). Not affiliated with, sponsored by or endorsed by Moonshot AI, xAI, Cursor or OpenBot. Database schema v${appState?.schemaVersion ?? '—'}.`}
        </p>
        <div className="small muted mt-8 third-party-note">
          <div>{te('thirdPartyNoticeLabel')}</div>
          <div dir="ltr" className="ltr-block mt-4">Kimi Code CLI (MIT, Moonshot AI), Electron (MIT), ACP TypeScript SDK (Apache-2.0, Zed Industries), Model Context Protocol SDK (MIT), React (MIT), Vite (MIT), zod (MIT), croner (MIT), semver (ISC), yauzl (MIT), lucide-react (ISC), xterm.js (MIT), Vazirmatn (SIL OFL 1.1).</div>
          <div className="mt-4">{'Kimi Code CLI remains a separate installed engine. No OpenBot PolyForm Noncommercial code or assets were used. App icon design #03 is original project artwork.'}</div>
        </div>
        {engineStatus?.version && (
          <div className="small muted mt-8" dir="ltr">Engine: Kimi Code CLI {engineStatus.version}</div>
        )}
      </div>
      <div className="card">
        <div className="card-title">{t('keyboardShortcuts')}</div>
        <div className="mt-8 small">
          {[
            ['⌘K', te('shortcutQuickSwitchLabel')],
            ['⌘N', te('shortcutNewBotLabel')],
            ['⌘,', t('settingsTitle')],
            ['⌘B', 'Toggle sidebar'],
            ['⌘Enter / Enter', te('shortcutSendLabel')],
            ['Esc', te('shortcutDismissLabel')],
          ].map(([k, d]) => (
            <div key={k} className="row space-between shortcut-row" style={{ padding: '6px 0' }}>
              <span>{d}</span>
              <span className="kbd" dir="ltr">{k}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
