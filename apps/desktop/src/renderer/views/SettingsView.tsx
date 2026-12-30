import React, { useEffect, useState } from 'react';
import { RefreshCw, KeyRound, Download, DatabaseBackup, ArrowDownToLine, RotateCcw, ExternalLink, Plus, ShieldAlert } from 'lucide-react';
import { api, fmtDateTime } from '../api.js';
import { Badge, ConfirmModal, Modal, StatusBadge } from '../components/common.js';
import { BotAvatar } from '../components/BotAvatar.js';
import { useApp } from '../store.js';
import { updateMessageText, updateNoticeText, installFeedbackText } from '@kimi-bot/protocol';
import { useUpdateState } from '../useUpdates.js';
import { t, bi, type LanguageCode } from '../i18n.js';
import { te } from '../locales-extra.js';
import { settingsSectionLabel, settingsSectionSubtitle } from '../settings-sections.js';
import { MemoryView } from './MemoryView.js';
import type { Agent, AppIconMode } from '../types.js';

type PatchFn = (patch: Record<string, unknown>) => Promise<void>;

function usePatchSettings(): PatchFn {
  const { lang, showToast, refreshSettings } = useApp();
  return async (patch: Record<string, unknown>) => {
    await api('settingsUpdate', { patch });
    await refreshSettings();
    const nextLang: LanguageCode = patch.language === 'fa' ? 'fa' : patch.language === 'en' ? 'en' : lang;
    showToast(t('prefsSavedToast', nextLang));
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
  const { settingsSection, lang } = useApp();
  return (
    <div className="settings-pane" data-testid="settings-view" data-section={settingsSection}>
      <div className="settings-section-head">
        <h2 className="settings-section-title">{settingsSectionLabel(settingsSection, lang)}</h2>
        <p className="settings-section-sub">{settingsSectionSubtitle(settingsSection, lang)}</p>
      </div>
      {settingsSection === 'general' && <GeneralSection />}
      {settingsSection === 'appearance' && <AppearanceSection />}
      {settingsSection === 'language' && <LanguageSection />}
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
  const lang: LanguageCode = settings.language === 'fa' ? 'fa' : 'en';
  const set = usePatchSettings();
  const [backups, setBackups] = useState<Array<{ path: string; name: string; sizeBytes: number; createdAt: string }>>([]);
  const [restoreInfo, setRestoreInfo] = useState<{ path: string; report: Record<string, unknown> & { ok?: boolean } } | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState(false);

  const loadBackups = async () => setBackups(await api('appListBackups'));
  useEffect(() => { void loadBackups(); }, []);

  return (
    <div data-testid="section-general">
      <Group title={t('notificationsTitle', lang)}>
        <Row label={t('notifyApproval', lang)} desc={te('descNotifyApproval', lang)}>
          <SwitchToggle checked={settings.notifyOnApproval} label={t('notifyApproval', lang)} testid="notify-approval-toggle" onChange={(v) => void set({ notifyOnApproval: v })} />
        </Row>
        <Row label={t('notifyTaskComplete', lang)} desc={te('descNotifyTask', lang)}>
          <SwitchToggle checked={settings.notifyOnTaskComplete} label={t('notifyTaskComplete', lang)} testid="notify-task-toggle" onChange={(v) => void set({ notifyOnTaskComplete: v })} />
        </Row>
      </Group>

      <Group title={te('grpStartupBg', lang)} footer={bi(lang, String(appState?.sleepDisclosure ?? ''), 'اجرای پس‌زمینه فقط زمانی که مک روشن و بیدار است (یا به برق متصل است و خواب نمی‌رود) کار می‌کند. خوابیدن یا خاموش کردن سیستم، اجرای موتور محلی را متوقف می‌کند؛ روتین‌های ازدست‌رفته طبق سیاست اجرای عقب‌افتادهٔ خود اجرا می‌شوند.')}>
        <Row label={t('showInMenuBarLabel', lang)} desc={t('showInMenuBarDesc', lang)}>
          <SwitchToggle checked={settings.trayEnabled} label={t('showInMenuBarLabel', lang)} testid="tray-enabled-toggle" onChange={(v) => void set({ trayEnabled: v })} />
        </Row>
        <Row label={t('backgroundTray', lang)} desc={te('descBgTray', lang)}>
          <SwitchToggle checked={settings.backgroundModeEnabled} label={t('backgroundTray', lang)} testid="background-mode-toggle" onChange={(v) => void set({ backgroundModeEnabled: v })} />
        </Row>
        <Row label={t('launchAtLogin', lang)} desc={te('descLaunchLogin', lang)}>
          <SwitchToggle checked={settings.launchAtLogin} label={t('launchAtLogin', lang)} testid="launch-at-login-toggle" onChange={(v) => void set({ launchAtLogin: v })} />
        </Row>
      </Group>

      <Group title={t('dataLocationTitle', lang)} footer={te('dataDirPrivacyNote', lang)}>
        <div className="kb-set-row-block">
          <div className="pre-box" dir="ltr">{appState?.appDataDir}</div>
          <div className="row-wrap mt-12">
            <button className="btn btn-sm" onClick={() => void api('appRevealPath', { path: appState?.appDataDir })}>{t('revealFinder', lang)}</button>
            <button
              className="btn btn-sm btn-primary"
              onClick={async () => {
                const r = await api('appCreateBackup');
                showToast(te('backupCreatedToast', lang, { path: r.path }));
                await loadBackups();
              }}
              data-testid="create-backup-btn"
            >
              <DatabaseBackup size={13} /> {t('createBackup', lang)}
            </button>
            <button
              className="btn btn-sm"
              onClick={async () => {
                const r = await api('appExportDiagnostics', { includeConversationTitles: false });
                showToast(te('sanitizedSavedToast', lang, { path: r.path }));
              }}
            >
              <Download size={13} /> {t('exportDiag', lang)}
            </button>
          </div>
        </div>
      </Group>

      <Group title={t('backupsRestoreTitle', lang)}>
        <div className="kb-set-row-block">
          {backups.length === 0 && <div className="small muted">{te('noBackupsYet', lang)}</div>}
          <div className="kb-backup-list">
            {backups.map((b) => (
              <div key={b.path} className="kb-backup-row">
                <div className="truncate mono small grow" dir="ltr">{b.name} ({Math.round(b.sizeBytes / 1024)} KB)</div>
                <button className="btn btn-sm" onClick={async () => setRestoreInfo({ path: b.path, report: await api('appDryRunRestore', { backupPath: b.path }) })}>{te('dryRunRestoreBtn', lang)}</button>
              </div>
            ))}
          </div>
        </div>
      </Group>

      {restoreInfo && (
        <Modal
          title={te('restoreDryRunTitle', lang)}
          onClose={() => setRestoreInfo(null)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setRestoreInfo(null)}>{t('closeAction', lang)}</button>
              <button className="btn btn-danger" disabled={!restoreInfo.report.ok} onClick={() => setRestoreConfirm(true)}>{te('restoreRestartBtn', lang)}</button>
            </>
          }
        >
          <pre className="pre-box" dir="ltr">{JSON.stringify(restoreInfo.report, null, 2)}</pre>
        </Modal>
      )}
      {restoreInfo && restoreConfirm && (
        <ConfirmModal
          title={te('restoreDryRunTitle', lang)}
          body={te('restoringRestartToast', lang)}
          confirmLabel={te('restoreRestartBtn', lang)}
          danger
          onCancel={() => setRestoreConfirm(false)}
          onConfirm={async () => {
            await api('appRestoreBackup', { backupPath: restoreInfo.path, confirmed: true });
            setRestoreConfirm(false);
            setRestoreInfo(null);
            showToast(te('restoringRestartToast', lang));
          }}
        />
      )}
    </div>
  );
}

function LanguageSection(): React.ReactElement {
  const { settings } = useApp();
  const lang = useLang();
  const set = usePatchSettings();
  return (
    <div data-testid="section-language">
      <Group>
        <Row label={t('languageInterfaceLabel', lang)} desc={t('languageInterfaceDesc', lang)}>
          <select
            className="select kb-control-select"
            value={settings.language === 'fa' ? 'fa' : 'en'}
            onChange={(e) => void set({ language: e.target.value })}
            data-testid="ui-language-select"
          >
            <option value="en">English</option>
            <option value="fa">فارسی</option>
          </select>
        </Row>
      </Group>
    </div>
  );
}

function AppearanceSection(): React.ReactElement {
  const { settings } = useApp();
  const lang: LanguageCode = settings.language === 'fa' ? 'fa' : 'en';
  const set = usePatchSettings();
  const { refreshSettings } = useApp();
  return (
    <div data-testid="section-appearance">
      <Group title={te('grpInterface', lang)}>
        <Row label={t('interfaceTheme', lang)} desc={te('descTheme', lang)}>
          <select className="select kb-control-select" value={settings.theme} onChange={(e) => void set({ theme: e.target.value })} data-testid="theme-select">
            <option value="system">{t('themeSystem', lang)}</option>
            <option value="dark">{t('themeDark', lang)}</option>
            <option value="light">{t('themeLight', lang)}</option>
          </select>
        </Row>
        <Row label={t('reducedMotion', lang)} desc={te('descReducedMotion', lang)}>
          <select className="select kb-control-select" value={settings.reducedMotion ? 'yes' : 'no'} onChange={(e) => void set({ reducedMotion: e.target.value === 'yes' })} data-testid="reduced-motion-select">
            <option value="no">{t('off', lang)}</option>
            <option value="yes">{t('on', lang)}</option>
          </select>
        </Row>
      </Group>

      <Group title={t('composerGroupTitle', lang)}>
        <Row label={t('sendWithCmdEnterLabel', lang)} desc={t('sendWithCmdEnterDesc', lang)}>
          <SwitchToggle checked={settings.sendWithCmdEnter} label={t('sendWithCmdEnterLabel', lang)} testid="send-with-cmd-enter-toggle" onChange={(v) => void set({ sendWithCmdEnter: v })} />
        </Row>
        <Row label={t('renderMarkdownSettingLabel', lang)} desc={t('renderMarkdownSettingDesc', lang)}>
          <SwitchToggle checked={settings.renderMarkdownInComposer} label={t('renderMarkdownSettingLabel', lang)} testid="render-markdown-toggle" onChange={(v) => void set({ renderMarkdownInComposer: v })} />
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
  const lang = useLang();
  const { settings, engineStatus, setLoginModalOpen, refreshEngine, showToast } = useApp();
  const [overrideInput, setOverrideInput] = useState(settings.enginePathOverride ?? '');
  const [probing, setProbing] = useState(false);

  useEffect(() => setOverrideInput(settings.enginePathOverride ?? ''), [settings.enginePathOverride]);

  const probe = async (override?: string | null) => {
    setProbing(true);
    try {
      const res = await api('engineProbe', { overridePath: override, force: true });
      await refreshEngine();
      showToast(res?.detected && res?.authState === 'authenticated' ? te('engineConnectedToast', lang, { version: res.version }) : te('engineProbeFinishedToast', lang, { detail: String(res?.error ?? res?.authState ?? '') }));
    } catch (err) {
      showToast(te('probeFailedToast', lang, { msg: (err as Error).message }));
    } finally {
      setProbing(false);
    }
  };

  return (
    <div data-testid="section-providers">
      <Group title={t('engineTitle', lang)} footer={te('providerOnlyKimiNote', lang)}>
        <div className="kb-set-row-block" data-testid="engine-status-card">
          <div className="row space-between row-wrap">
            <div className="row small muted"><span>Kimi Code CLI</span></div>
            <div className="row">
              <StatusBadge status={engineStatus?.authState ?? 'unknown'} />
              {engineStatus?.detected && <Badge tone="ok">{engineStatus.version}</Badge>}
            </div>
          </div>
          <div className="pre-box mt-12" dir="ltr">
            Binary: {engineStatus?.path ?? te('cliNotFoundText', lang)}
            {'\n'}Arch: {engineStatus?.arch ?? '—'}
            {'\n'}Source: {engineStatus?.source ?? '—'} · Protocol version: {engineStatus?.protocolVersion ?? '—'}
            {'\n'}Auth detail: {engineStatus?.authDetail ?? engineStatus?.error ?? 'unknown'}
          </div>
          {engineStatus && engineStatus.availableModels.length > 0 && (
            <div className="small muted mt-8" dir="auto">
              {te('negotiatedModelsLabel', lang, { count: engineStatus.availableModels.length })} <span dir="ltr">{engineStatus.availableModels.map((m) => m.name).join(', ')}</span>
            </div>
          )}
          <div className="row-wrap mt-12">
            <button className="btn btn-sm btn-primary" onClick={() => setLoginModalOpen(true)} data-testid="settings-signin-btn">
              <KeyRound size={12} /> {t('signInKimi', lang)}
            </button>
            <button className="btn btn-sm" disabled={probing} onClick={() => void probe()}>
              <RefreshCw size={12} /> {probing ? te('probingLabel', lang) : t('reprobe', lang)}
            </button>
            <button className="btn btn-sm" onClick={async () => { await api('engineSelectBinary'); await refreshEngine(); }}>
              {t('chooseBinary', lang)}
            </button>
            <button className="btn btn-sm" onClick={() => void api('engineOpenInstallGuide')}>
              {te('officialInstallGuideBtn', lang)}
            </button>
          </div>
          <div className="row mt-12">
            <input className="input mono grow" value={overrideInput} onChange={(e) => setOverrideInput(e.target.value)} placeholder="/Users/you/.kimi-code/bin/kimi" style={{ direction: 'ltr' }} />
            <button className="btn btn-sm" onClick={() => void probe(overrideInput.trim() || null)}>{t('applyPath', lang)}</button>
            {settings.enginePathOverride && (
              <button className="btn btn-sm btn-ghost" onClick={() => { setOverrideInput(''); void probe(null); }}>{t('autoDetect', lang)}</button>
            )}
          </div>
        </div>
      </Group>

      <Group title={te('officialInstallOnlyTitle', lang)}>
        <div className="kb-set-row-block">
          <p className="small muted">{te('officialInstallHelp', lang)}</p>
          <pre className="pre-box mt-8" dir="ltr">{engineStatus?.officialInstallCommand ?? 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash'}</pre>
        </div>
      </Group>
    </div>
  );
}

function AgentsSection(): React.ReactElement {
  const { settings, engineStatus, agents, setAgentModal } = useApp();
  const lang = useLang();
  const set = usePatchSettings();
  const visibleAgents = agents.filter((a: Agent) => !a.archivedAt);

  return (
    <div data-testid="section-agents">
      <Group title={te('execDefaultsTitle', lang)}>
        <Row label={te('defaultModelLabel', lang)} desc={te('descDefaultModel', lang)}>
          <select className="select kb-control-select" value={settings.defaultModel ?? ''} onChange={(e) => void set({ defaultModel: e.target.value || null })} data-testid="default-model-select">
            <option value="">{te('cliSessionDefaultOpt', lang)}</option>
            {(engineStatus?.availableModels ?? []).map((m) => <option key={m.value} value={m.value}>{m.name} ({m.value})</option>)}
          </select>
        </Row>
        <Row label={te('defaultThinkingLabel', lang)} desc={te('descDefaultThinking', lang)}>
          <select className="select kb-control-select" value={settings.defaultThinking ?? ''} onChange={(e) => void set({ defaultThinking: e.target.value || null })} data-testid="default-thinking-select">
            <option value="">{te('cliSessionDefaultOpt', lang)}</option>
            {(engineStatus?.availableThinking ?? []).map((th) => <option key={th.value} value={th.value}>{th.name}</option>)}
          </select>
        </Row>
        <Row label={te('concurrencyLimitLabel', lang)} desc={te('descConcurrency', lang)}>
          <select className="select kb-control-select" value={settings.concurrencyLimit} onChange={(e) => void set({ concurrencyLimit: Number(e.target.value) })} data-testid="concurrency-select">
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{te('parallelRunsOpt', lang, { n })}</option>)}
          </select>
        </Row>
      </Group>

      <Group title={te('grpWsAgents', lang)}>
        <div className="kb-set-row-block">
          <div className="row space-between mb-8">
            <span className="small muted">{te('pluginsCountFmt', lang, { count: visibleAgents.length })}</span>
            <button className="btn btn-sm btn-primary" onClick={() => setAgentModal({ open: true, agent: null })} data-testid="settings-new-agent-btn"><Plus size={13} /> {t('newBot', lang)}</button>
          </div>
          <div className="kb-agent-mini-list">
            {visibleAgents.map((a) => (
              <div key={a.id} className="kb-agent-mini-row">
                <BotAvatar agent={a} size={28} showPresence />
                <div className="fill">
                  <b dir="auto">{a.name}</b>
                  <small className="dim block" dir="ltr">{a.role}{a.status ? ` · ${a.status}` : ''}</small>
                </div>
                <button className="btn btn-sm" onClick={() => setAgentModal({ open: true, agent: a })}>{t('editAction', lang)}</button>
              </div>
            ))}
          </div>
        </div>
      </Group>
    </div>
  );
}

function PermissionsSection(): React.ReactElement {
  const lang = useLang();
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
      <Group title={te('grpPermPolicy', lang)} footer={securityState?.isolationDisclosure}>
        <Row label={te('defaultPermModeLabel', lang)} desc={te('descPermMode', lang)}>
          <select className="select kb-control-select" value={settings.defaultPermissionMode} onChange={(e) => void set({ defaultPermissionMode: e.target.value })} data-testid="default-permission-select">
            <option value="default">{te('defaultAlwaysAskOpt', lang)}</option>
            <option value="plan">{te('planReadOnlyOpt', lang)}</option>
          </select>
        </Row>
        <div className="kb-set-row-block">
          <div className="row-wrap">
            <Badge tone="ok">{te('alwaysAskModeBadge', lang)}</Badge>
            <Badge>{te('planAllowedBadge', lang)}</Badge>
            <Badge tone="danger">{te('autoYoloBlockedBadge', lang)}</Badge>
          </div>
        </div>
      </Group>

      <Group title={te('grpEmergencyControl', lang)}>
        <Row label={te('emergencyShortLabel', lang)} desc={`${te('emergencyShortLabel', lang)}: ${securityState?.emergencyStopped ? te('emergencyActiveUpper', lang) : te('emergencyInactiveLower', lang)} · ${te('activeRunsCountLabel', lang, { count: appState?.activeRuns ?? securityState?.activeRuns ?? 0 })}`}>
          {securityState?.emergencyStopped ? (
            <button className="btn btn-sm btn-primary" onClick={async () => { await api('securityResumeAfterStop'); await refreshAppState(); }}>{t('resumeWorkspace', lang)}</button>
          ) : (
            <button className="btn btn-sm btn-danger" onClick={async () => { await api('securityEmergencyStop', { reason: 'Settings permissions emergency stop' }); await refreshAppState(); }} data-testid="settings-emergency-stop-btn">
              <ShieldAlert size={13} /> {t('emergencyStopMenu', lang)}
            </button>
          )}
        </Row>
      </Group>

      <Group title={te('grpAuditLog', lang)}>
        <div className="kb-set-row-block kb-audit-list">
          {audit.map((a) => (
            <div key={a.id} className="kb-audit-row">
              <span className="truncate small" dir="ltr"><strong>{a.actionClass}</strong> · {a.target}</span>
              <span className="muted mono small" dir="ltr">{a.outcome} · {new Date(a.createdAt).toLocaleTimeString()}</span>
            </div>
          ))}
          {audit.length === 0 && <div className="small muted">{te('noAuditYet', lang)}</div>}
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
  const lang = useLang();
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
      <Group title={te('grpExtOverview', lang)} footer={te('plgManageMcpNote', lang)}>
        <Row label={te('kimiPluginsRow', lang)}>
          <div className="row" style={{ gap: 8 }}>
            {pluginState && <Badge tone="ok">{te('pluginsEnabledFmt', lang, { count: pluginState.enabled })}</Badge>}
            <span className="small muted mono">{pluginState ? pluginState.total : pluginError ? '!' : '…'}</span>
          </div>
        </Row>
        <Row label={te('mcpConfiguredRow', lang)}>
          <span className="small muted mono">{mcpTotal ?? '—'}</span>
        </Row>
        <Row label={te('skillsAvailableRow', lang)}>
          <span className="small muted mono">{skillTotal ?? '—'}</span>
        </Row>
        {pluginError && (
          <div className="kb-set-row-block">
            <div className="small red" role="alert" dir="auto">{pluginError}</div>
          </div>
        )}
        <div className="kb-set-row-block">
          <div className="row-wrap">
            <button className="btn btn-sm btn-primary" onClick={() => openPlugins('discover')} data-testid="settings-open-plugins-discover">{te('plgDiscover', lang)}</button>
            <button className="btn btn-sm" onClick={() => openPlugins('installed')} data-testid="settings-open-plugins-installed">{te('plgInstalledTab', lang)}</button>
            <button className="btn btn-sm" onClick={() => openPlugins('skills')}>{t('skillsTabLabel', lang)}</button>
            <button className="btn btn-sm" onClick={() => openPlugins('mcp')}>{t('mcpServersTabLabel', lang)}</button>
          </div>
        </div>
      </Group>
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
      <div className="row space-between icon-picker-head">
        <label className="field-label" style={{ marginBottom: 0 }}>{t('appIconTitle', lang)}</label>
        <span className="small muted" data-testid="app-icon-effective" data-effective={state?.effective ?? mode}>{t('dockIcon', lang)}: {t(state?.effective === 'light' ? 'iconLight' : 'iconDark', lang)}</span>
      </div>
      <div className="kb-icon-options mt-8" role="group" aria-label={t('appIconTitle', lang)}>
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
      <div className="small muted mt-8" dir="auto">
        {t('currentVersionLabel', lang)}: <strong className="mono" data-testid="updates-current-version">{update?.currentVersion ?? appState?.version ?? '—'}</strong>
        {' · '}{t('lastCheckedLabel', lang)}: {update?.lastCheckedAt ? fmtDateTime(update.lastCheckedAt) : t('notCheckedYet', lang)}
      </div>

      <label className="check-row mt-12">
        <input type="checkbox" className="kb-switch-input" role="switch" checked={settings.autoCheckUpdates} onChange={(e) => void setPref({ autoCheckUpdates: e.target.checked })} data-testid="auto-check-updates-toggle" />
        {t('updatesAutoCheck', lang)}
      </label>
      <label className="check-row">
        <input type="checkbox" className="kb-switch-input" role="switch" disabled={Boolean(update && !update.canGuidedInstall)} checked={Boolean(settings.autoDownloadUpdates && (update?.canGuidedInstall ?? true))} title={update && !update.canGuidedInstall ? t('manualDownloadOnlyNote', lang) : undefined} onChange={(e) => void setPref({ autoDownloadUpdates: e.target.checked })} data-testid="auto-download-updates-toggle" />
        {t('updatesAutoDownload', lang)}
      </label>
      <div className="row mt-8 update-channel-row" style={{ gap: 12, alignItems: 'center' }}>
        <label className="field-label" style={{ marginBottom: 0 }}>{t('updatesChannel', lang)}</label>
        <select className="select" style={{ maxWidth: 200 }} value={settings.betaUpdates ? 'beta' : 'stable'} onChange={(e) => void setPref({ betaUpdates: e.target.value === 'beta' })} data-testid="update-channel-select">
          <option value="stable">{t('channelStable', lang)}</option>
          <option value="beta">{t('channelBeta', lang)}</option>
        </select>
      </div>

      {update?.postInstallNotice && (
        <div className="panel-banner mt-12" data-testid="post-install-notice">
          <div className="row space-between">
            <b className="small" dir="auto">{updateNoticeText(update, lang)}</b>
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
        <p className="small muted mt-4" dir="auto">{update ? updateMessageText(update, lang) : ''}</p>
        {(status === 'downloading' || status === 'preparing') && (
          <div className="mt-8" data-testid="updates-progress-wrap">
            <div className="kb-update-track"><div className="kb-update-fill" style={{ width: `${progress ?? 0}%` }} /></div>
            <div className="small muted mt-4 mono" dir="ltr" data-testid="updates-percent">{progress ?? 0}% · {fmtBytes(update?.transferredBytes)} / {fmtBytes(update?.totalBytes ?? update?.downloadSizeBytes)}</div>
          </div>
        )}
        {update?.releaseNotes && (status === 'available' || status === 'downloading' || status === 'preparing' || status === 'downloaded') && (
          <>
            <div className="small muted mt-8" style={{ fontWeight: 600 }}>{t('releaseNotesLabel', lang)}</div>
            <div className="pre-box small mt-4" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflowY: 'auto' }} dir="ltr" data-testid="updates-release-notes">{update.releaseNotes}</div>
          </>
        )}
        {feedback && <p className="small mt-8" data-testid="updates-install-feedback" dir="auto">{feedback}</p>}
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
        {status === 'available' && update?.canGuidedInstall && (
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run(() => api('updatesDownload'))} data-testid="updates-download-btn">
            <ArrowDownToLine size={12} /> {t('btnDownloadUpdate', lang)}
          </button>
        )}
        {(status === 'available' && update?.canGuidedInstall) && (
          <button className="btn btn-sm btn-ghost" onClick={async () => { await api('updatesSnooze'); showToast(t('snoozedVersionToast', lang)); }} data-testid="updates-later-btn">{t('btnLater', lang)}</button>
        )}
        {status === 'downloading' && (
          <button className="btn btn-sm" onClick={() => void run(() => api('updatesCancelDownload'))} data-testid="updates-cancel-btn">{t('btnCancel', lang)}</button>
        )}
        {status === 'error' && (
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(() => update?.canGuidedInstall && update.downloadSizeBytes && update.latestVersion ? api('updatesDownload') : api('updatesCheck', { manual: true }))} data-testid="updates-retry-btn">
            <RotateCcw size={12} /> {t('btnRetry', lang)}
          </button>
        )}
        {status === 'downloaded' && update?.canGuidedInstall && (
          <button
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() => void run(async () => {
              const res = await api('updatesRestartAndInstall');
              if (res && res.ok === false && res.message) setFeedback(installFeedbackText(res.code, res.message, lang));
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
      {update && !update.isHomebrewInstall && !update.canGuidedInstall && (
        <p className="small muted mt-8" dir="auto" data-testid="manual-download-only-note">{t('manualDownloadOnlyNote', lang)}</p>
      )}
      <div className="small muted mt-8" dir="auto">{t('gatekeeperNote', lang)}</div>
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

function AboutSection(): React.ReactElement {
  const { appState, engineStatus } = useApp();
  const lang = useLang();
  return (
    <div data-testid="section-about" className="form-grid-1">
      <div className="card">
        <div className="row" style={{ gap: 14, alignItems: 'center' }}>
          <img src="./icons/icon-dark.png" alt="Kimia logo" width={52} height={52} style={{ borderRadius: 12 }} data-testid="about-logo" />
          <div>
            <div className="card-title" data-testid="about-product-name" dir="ltr">Kimia {appState?.version ?? '0.4.0'}</div>
            <div className="small muted" dir="auto">{t('tagline', lang)}{' · '}{bi(lang, 'Powered by Kimi Code', 'قدرت‌گرفته از Kimi Code')}</div>
          </div>
        </div>
        <p className="small muted mt-8" dir="auto">
          {bi(
            lang,
            `Independent, unofficial local-first AI workspace for macOS (Apple Silicon and Intel), powered by the official Kimi Code CLI over the Agent Client Protocol (ACP). Not affiliated with, sponsored by or endorsed by Moonshot AI, xAI, Cursor or OpenBot. Database schema v${appState?.schemaVersion ?? '—'}.`,
            `فضای کاری هوش مصنوعی مستقل، غیررسمی و محلی برای macOS (Apple Silicon و Intel) که با Kimi Code CLI رسمی از طریق پروتکل ACP کار می‌کند. وابسته به Moonshot AI، xAI، Cursor یا OpenBot نیست و از سوی آن‌ها حمایت یا تأیید نشده است. نسخهٔ اسکیمای پایگاه‌داده: \u2066v${appState?.schemaVersion ?? '—'}\u2069.`,
          )}
        </p>
        <div className="small muted mt-8 third-party-note">
          <div>{te('thirdPartyNoticeLabel', lang)}</div>
          <div dir="ltr" className="ltr-block mt-4">Kimi Code CLI (MIT, Moonshot AI), Electron (MIT), ACP TypeScript SDK (Apache-2.0, Zed Industries), Model Context Protocol SDK (MIT), React (MIT), Vite (MIT), zod (MIT), croner (MIT), semver (ISC), yauzl (MIT), lucide-react (ISC), xterm.js (MIT), Vazirmatn (SIL OFL 1.1).</div>
          <div className="mt-4">{bi(lang, 'Kimi Code CLI remains a separate installed engine. No OpenBot PolyForm Noncommercial code or assets were used. App icon design #03 is original project artwork.', 'Kimi Code CLI یک موتور مستقلِ نصب‌شده است. هیچ کد یا دارایی با مجوز OpenBot PolyForm Noncommercial استفاده نشده و طرح آیکون شمارهٔ ۰۳ اثر اختصاصی این پروژه است.')}</div>
        </div>
        {engineStatus?.version && (
          <div className="small muted mt-8" dir="ltr">Engine: Kimi Code CLI {engineStatus.version}</div>
        )}
      </div>
      <div className="card">
        <div className="card-title">{t('keyboardShortcuts', lang)}</div>
        <div className="mt-8 small">
          {[
            ['⌘K', te('shortcutQuickSwitchLabel', lang)],
            ['⌘N', te('shortcutNewBotLabel', lang)],
            ['⌘,', t('settingsTitle', lang)],
            ['⌘B', bi(lang, 'Toggle sidebar', 'باز یا بسته کردن نوار کناری')],
            ['⌘Enter / Enter', te('shortcutSendLabel', lang)],
            ['Esc', te('shortcutDismissLabel', lang)],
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

function useLang(): LanguageCode {
  const { settings } = useApp();
  return settings.language === 'fa' ? 'fa' : 'en';
}
