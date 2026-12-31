import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  ExternalLink,
  ListChecks,
  MessageSquarePlus,
  OctagonX,
  Power,
  RefreshCw,
  Settings,
  ShieldAlert,
  Square,
  X,
  Cpu,
} from 'lucide-react';
import { api } from './api.js';
import { BotAvatar } from './components/BotAvatar.js';
import { ProviderIcon } from './components/provider-ui.js';

interface TrayAgentItem {
  agentId: string;
  name: string;
  avatarSeed: string;
  projectName: string;
  providerId: string;
  providerLabel: string;
  model: string | null;
  activity: string;
  elapsedSeconds: number;
  conversationId: string;
  taskId: string | null;
}

interface TrayTaskItem {
  id: string;
  title: string;
  status: string;
  agentName: string;
  conversationId: string | null;
  updatedAt: string;
}

interface TrayApprovalItem {
  id: string;
  agentName: string;
  kind: string;
  toolTitle: string;
  description: string;
  command: string | null;
  locations: string[];
  digest: string;
  expiresAt: string;
  options: Array<{ optionId: string; name: string; kind: string }>;
}

export interface TrayDashboardSnapshot {
  overallState: 'idle' | 'running' | 'pending' | 'error';
  activeAgents: TrayAgentItem[];
  tasks: TrayTaskItem[];
  runningTasksCount: number;
  pendingApprovals: TrayApprovalItem[];
  engineHealthy: boolean;
  engineAuthState: string;
  emergencyStopped: boolean;
  theme: 'dark' | 'light' | 'system';
  updateAvailableVersion: string | null;
}

function fmtElapsed(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function statusPillLabel(s: TrayDashboardSnapshot['overallState'], emergency: boolean): { text: string; tone: string } {
  if (emergency) return { text: 'Emergency Stop', tone: 'danger' };
  if (s === 'pending') return { text: 'Needs Approval', tone: 'warn' };
  if (s === 'running') return { text: 'Running', tone: 'ok' };
  if (s === 'error') return { text: 'Attention', tone: 'danger' };
  return { text: 'Idle', tone: 'muted' };
}

export function TrayPopover(): React.ReactElement {
  const [snap, setSnap] = useState<TrayDashboardSnapshot | null>(null);
  const [tab, setTab] = useState<'overview' | 'tasks' | 'approvals'>('overview');
  const [confirmStop, setConfirmStop] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = (await api('trayDashboard')) as TrayDashboardSnapshot;
      setSnap(data);
      const effectiveTheme = data.theme === 'system'
        ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
        : data.theme;
      document.documentElement.dataset.theme = effectiveTheme;
      document.documentElement.lang = 'en';
      document.documentElement.dir = 'ltr';
      setErrorMsg(null);
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  }, []);

  useEffect(() => {
    document.body.classList.add('tray-popover-body');
    void load();
    const unsub = window.kimiBot.onStream(() => { void load(); });
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 2500);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void api('trayAction', { action: 'hide-popover' }).catch(() => undefined);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('tray-popover-body');
      unsub();
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [load]);

  const act = async (action: string, extra?: Record<string, unknown>) => {
    try {
      await api('trayAction', { action, ...extra });
      if (action === 'cancel-turn' || action === 'emergency-stop' || action === 'resume-after-stop') {
        setConfirmStop(false);
        await load();
      }
    } catch (e) {
      setErrorMsg((e as Error).message);
    }
  };

  const decideApproval = async (ap: TrayApprovalItem, optionId: string) => {
    setBusyId(ap.id);
    try {
      await api('approvalDecide', { approvalId: ap.id, optionId, digest: ap.digest });
      await load();
    } catch (e) {
      setErrorMsg((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const pill = statusPillLabel(snap?.overallState ?? 'idle', Boolean(snap?.emergencyStopped));
  const pendingCount = snap?.pendingApprovals.length ?? 0;

  return (
    <div className="tp-root" data-testid="tray-popover-root">
      <div className="tp-card">
        <header className="tp-header">
          <div className="tp-brand">
            <img src="./icons/icon-dark.png" alt="" className="tp-logo" />
            <div className="col">
              <strong className="tp-title">Kimia</strong>
              <span className="tp-sub">Agent Control Center</span>
            </div>
          </div>
          <div className="tp-header-right">
            <span className={`tp-pill tp-pill-${pill.tone}`}>
              <span className="tp-pill-dot" />
              {pill.text}
            </span>
            <button type="button" className="tp-icon-btn" title="Open Kimia" aria-label="Open Kimia" onClick={() => void act('open-main')}>
              <ExternalLink size={14} />
            </button>
          </div>
        </header>

        <div className="tp-stats">
          <button type="button" className={`tp-stat ${tab === 'overview' ? 'active' : ''}`} onClick={() => setTab('overview')}>
            <span className="tp-stat-val">{snap?.activeAgents.length ?? 0}</span>
            <span className="tp-stat-lbl">Active Agents</span>
          </button>
          <button type="button" className={`tp-stat ${tab === 'tasks' ? 'active' : ''}`} onClick={() => setTab('tasks')}>
            <span className="tp-stat-val">{snap?.runningTasksCount ?? 0}</span>
            <span className="tp-stat-lbl">Running Tasks</span>
          </button>
          <button type="button" className={`tp-stat ${tab === 'approvals' ? 'active' : ''} ${pendingCount > 0 ? 'warn' : ''}`} onClick={() => setTab('approvals')}>
            <span className="tp-stat-val">{pendingCount}</span>
            <span className="tp-stat-lbl">Approvals</span>
          </button>
        </div>

        <div className="tp-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'overview'} className={`tp-tab ${tab === 'overview' ? 'active' : ''}`} onClick={() => setTab('overview')}>Overview</button>
          <button type="button" role="tab" aria-selected={tab === 'tasks'} className={`tp-tab ${tab === 'tasks' ? 'active' : ''}`} onClick={() => setTab('tasks')}>Tasks</button>
          <button type="button" role="tab" aria-selected={tab === 'approvals'} className={`tp-tab ${tab === 'approvals' ? 'active' : ''}`} onClick={() => setTab('approvals')}>
            Approvals{pendingCount > 0 ? ` (${pendingCount})` : ''}
          </button>
        </div>

        {errorMsg && (
          <div className="tp-error" role="alert">
            <AlertTriangle size={13} />
            <span className="fill">{errorMsg}</span>
          </div>
        )}

        <main className="tp-body">
          {tab === 'overview' && (
            <>
              {snap?.emergencyStopped && (
                <div className="tp-banner-danger">
                  <OctagonX size={14} />
                  <span className="fill">Emergency Stop is active.</span>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => void act('resume-after-stop')}>Resume</button>
                </div>
              )}

              {pendingCount > 0 && (
                <div className="tp-section">
                  <div className="tp-section-title">Pending approval</div>
                  {snap!.pendingApprovals.slice(0, 1).map((ap) => (
                    <div key={ap.id} className="tp-approval-mini">
                      <div className="tp-row-head">
                        <ShieldAlert size={13} className="tp-warn-ico" />
                        <strong className="ellipsis fill">{ap.toolTitle}</strong>
                        <small>{ap.agentName}</small>
                      </div>
                      <p className="tp-muted-line ellipsis" dir="auto">{ap.description}</p>
                      <div className="tp-btn-row">
                        <button type="button" className="btn btn-sm" onClick={() => setTab('approvals')}>Details</button>
                        <button type="button" className="btn btn-sm btn-primary" onClick={() => void act('open-approvals')}>Review</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="tp-section">
                <div className="tp-section-title">Active agents</div>
                {snap && snap.activeAgents.length > 0 ? (
                  <div className="tp-list">
                    {snap.activeAgents.map((ag) => (
                      <div key={`${ag.agentId}-${ag.conversationId}`} className="tp-agent-row">
                        <BotAvatar seed={ag.avatarSeed} size={30} workingOverride />
                        <div className="col fill min-w-0">
                          <div className="tp-row-head">
                            <strong className="ellipsis">{ag.name}</strong>
                            <span className="tp-time">{fmtElapsed(ag.elapsedSeconds)}</span>
                          </div>
                          <small className="tp-sub-line ellipsis">
                            <ProviderIcon brandKey={ag.providerId} size={12} iconSize={9} />
                            <span>{ag.projectName} · {ag.providerLabel}{ag.model ? ` · ${ag.model}` : ''}</span>
                          </small>
                        </div>
                        <div className="tp-row-actions">
                          <button type="button" className="tp-mini-btn" title="Open chat" onClick={() => void act('open-conv', { conversationId: ag.conversationId })}>
                            <ExternalLink size={12} />
                          </button>
                          <button type="button" className="tp-mini-btn danger" title="Stop turn" onClick={() => void act('cancel-turn', { conversationId: ag.conversationId, agentId: ag.agentId })}>
                            <Square size={11} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="tp-empty">
                    <Bot size={16} />
                    <span>All agents are idle right now.</span>
                  </div>
                )}
              </div>

              {snap?.updateAvailableVersion && (
                <button type="button" className="tp-update-banner" onClick={() => void act('open-updates')}>
                  <RefreshCw size={13} />
                  <span className="fill">Kimia {snap.updateAvailableVersion} is available</span>
                  <span>View ›</span>
                </button>
              )}
            </>
          )}

          {tab === 'tasks' && (
            <div className="tp-section">
              <div className="tp-section-title">Recent & active tasks</div>
              {snap && snap.tasks.length > 0 ? (
                <div className="tp-list">
                  {snap.tasks.map((t) => (
                    <button key={t.id} type="button" className="tp-task-row" onClick={() => void act('open-task', { taskId: t.id, conversationId: t.conversationId })}>
                      <ListChecks size={14} className="tp-task-ico" />
                      <span className="col fill min-w-0">
                        <strong className="ellipsis" dir="auto">{t.title}</strong>
                        <small className="tp-sub-line ellipsis">{t.agentName}</small>
                      </span>
                      <span className={`tp-badge tp-badge-${t.status.toLowerCase()}`}>{t.status.replace('_', ' ')}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="tp-empty">
                  <ListChecks size={16} />
                  <span>No active or recent tasks.</span>
                </div>
              )}
            </div>
          )}

          {tab === 'approvals' && (
            <div className="tp-section">
              <div className="tp-section-title">Pending approvals</div>
              {snap && snap.pendingApprovals.length > 0 ? (
                <div className="tp-list">
                  {snap.pendingApprovals.map((ap) => {
                    const allowOpt = ap.options.find((o) => o.kind.includes('allow'))?.optionId;
                    const rejectOpt = ap.options.find((o) => o.kind.includes('reject'))?.optionId;
                    return (
                      <div key={ap.id} className="tp-approval-card">
                        <div className="tp-row-head">
                          <ShieldAlert size={14} className="tp-warn-ico" />
                          <strong className="ellipsis fill">{ap.toolTitle}</strong>
                          <small>{ap.agentName}</small>
                        </div>
                        <p className="tp-muted-line" dir="auto">{ap.description}</p>
                        {ap.command && <code className="tp-cmd" dir="ltr">{ap.command}</code>}
                        <div className="tp-btn-row">
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busyId === ap.id}
                            onClick={() => void decideApproval(ap, rejectOpt || 'reject_once')}
                          >
                            <X size={12} /> Reject
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={busyId === ap.id}
                            onClick={() => void decideApproval(ap, allowOpt || 'allow_once')}
                          >
                            <Check size={12} /> Allow once
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="tp-empty">
                  <Check size={16} />
                  <span>No approvals waiting right now.</span>
                </div>
              )}
            </div>
          )}
        </main>

        <footer className="tp-footer">
          <div className="tp-actions-grid">
            <button type="button" className="tp-action" onClick={() => void act('new-agent')}><Bot size={13} /> New Agent</button>
            <button type="button" className="tp-action" onClick={() => void act('new-chat')}><MessageSquarePlus size={13} /> New Chat</button>
            <button type="button" className="tp-action" onClick={() => void act('open-providers')}><Cpu size={13} /> Providers</button>
            <button type="button" className="tp-action" onClick={() => void act('open-settings')}><Settings size={13} /> Settings</button>
          </div>
          <div className="tp-footer-bar">
            {confirmStop ? (
              <div className="tp-confirm-stop">
                <span>Stop all active work?</span>
                <button type="button" className="btn btn-sm" onClick={() => setConfirmStop(false)}>Cancel</button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void act('emergency-stop')}>Confirm</button>
              </div>
            ) : (
              <>
                <button type="button" className="tp-link-btn danger" onClick={() => setConfirmStop(true)}>
                  <OctagonX size={13} /> Emergency Stop
                </button>
                <div className="tp-footer-right">
                  <button type="button" className="tp-link-btn" onClick={() => void act('open-updates')} title="Check for Updates">
                    <RefreshCw size={12} />
                  </button>
                  <button type="button" className="tp-link-btn" onClick={() => void act('quit')} title="Quit Kimia">
                    <Power size={12} /> Quit
                  </button>
                </div>
              </>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
