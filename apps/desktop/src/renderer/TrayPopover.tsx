import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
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
} from 'lucide-react';
import { api } from './api.js';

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

type SubView = null | 'agents' | 'tasks' | 'approvals';

function statusLabel(s: TrayDashboardSnapshot['overallState'], emergency: boolean): { text: string; tone: string } {
  if (emergency) return { text: 'Stopped', tone: 'danger' };
  if (s === 'pending') return { text: 'Needs Approval', tone: 'warn' };
  if (s === 'running') return { text: 'Running', tone: 'ok' };
  if (s === 'error') return { text: 'Attention', tone: 'danger' };
  return { text: 'Idle', tone: 'muted' };
}

function fmtElapsed(sec: number): string {
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

export function TrayPopover(): React.ReactElement {
  const [snap, setSnap] = useState<TrayDashboardSnapshot | null>(null);
  const [subView, setSubView] = useState<SubView>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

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
    }, 3000);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (subView) setSubView(null);
        else if (confirmStop) setConfirmStop(false);
        else void api('trayAction', { action: 'hide-popover' }).catch(() => undefined);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('tray-popover-body');
      unsub();
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [load, subView, confirmStop]);

  // Dynamically fit native BrowserWindow height to exact content height (no dead space).
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const sync = () => {
      const h = Math.ceil(el.getBoundingClientRect().height) + 12;
      if (h > 80) void api('trayAction', { action: 'resize-popover', height: h }).catch(() => undefined);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [snap, subView, confirmStop, errorMsg]);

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

  const st = statusLabel(snap?.overallState ?? 'idle', Boolean(snap?.emergencyStopped));
  const activeCount = snap?.activeAgents.length ?? 0;
  const taskCount = snap?.runningTasksCount ?? 0;
  const approvalCount = snap?.pendingApprovals.length ?? 0;

  return (
    <div className="tm-root" data-testid="tray-popover-root">
      <div className="tm-menu" ref={cardRef} role="menu" aria-label="Kimia Menu">
        {subView === null ? (
          <>
            <div className="tm-status-head">
              <span className={`tm-dot tm-dot-${st.tone}`} aria-hidden="true" />
              <span className="tm-status-text">Kimia — {st.text}</span>
            </div>

            {errorMsg && (
              <div className="tm-inline-err" role="alert">{errorMsg}</div>
            )}

            <button type="button" role="menuitem" className="tm-item" onClick={() => void act('open-main')}>
              <ExternalLink size={14} className="tm-ico" />
              <span className="tm-label">Open Kimia</span>
            </button>
            <button type="button" role="menuitem" className="tm-item" onClick={() => void act('new-agent')}>
              <Bot size={14} className="tm-ico" />
              <span className="tm-label">New Agent</span>
            </button>
            <button type="button" role="menuitem" className="tm-item" onClick={() => void act('new-chat')}>
              <MessageSquarePlus size={14} className="tm-ico" />
              <span className="tm-label">New Chat</span>
            </button>

            <div className="tm-sep" role="separator" />

            <button
              type="button"
              role="menuitem"
              className="tm-item"
              disabled={activeCount === 0}
              onClick={() => activeCount > 0 && setSubView('agents')}
            >
              <Activity size={14} className="tm-ico" />
              <span className="tm-label">Active Agents</span>
              <span className="tm-count">{activeCount}</span>
              {activeCount > 0 && <ChevronRight size={13} className="tm-chev" />}
            </button>
            <button
              type="button"
              role="menuitem"
              className="tm-item"
              disabled={taskCount === 0 && (snap?.tasks.length ?? 0) === 0}
              onClick={() => (snap?.tasks.length ?? 0) > 0 && setSubView('tasks')}
            >
              <ListChecks size={14} className="tm-ico" />
              <span className="tm-label">Running Tasks</span>
              <span className="tm-count">{taskCount}</span>
              {(snap?.tasks.length ?? 0) > 0 && <ChevronRight size={13} className="tm-chev" />}
            </button>
            <button
              type="button"
              role="menuitem"
              className={`tm-item ${approvalCount > 0 ? 'tm-item-warn' : ''}`}
              disabled={approvalCount === 0}
              onClick={() => approvalCount > 0 && setSubView('approvals')}
            >
              <ShieldAlert size={14} className="tm-ico" />
              <span className="tm-label">Pending Approvals</span>
              <span className={`tm-count ${approvalCount > 0 ? 'tm-count-warn' : ''}`}>{approvalCount}</span>
              {approvalCount > 0 && <ChevronRight size={13} className="tm-chev" />}
            </button>

            <div className="tm-sep" role="separator" />

            <button type="button" role="menuitem" className="tm-item" onClick={() => void act('open-settings')}>
              <Settings size={14} className="tm-ico" />
              <span className="tm-label">Settings</span>
            </button>
            <button type="button" role="menuitem" className="tm-item" onClick={() => void act('open-updates')}>
              <RefreshCw size={14} className="tm-ico" />
              <span className="tm-label">Check for Updates</span>
              {snap?.updateAvailableVersion && <span className="tm-badge-upd">{snap.updateAvailableVersion}</span>}
            </button>

            <div className="tm-sep" role="separator" />

            {snap?.emergencyStopped ? (
              <button type="button" role="menuitem" className="tm-item" onClick={() => void act('resume-after-stop')}>
                <Activity size={14} className="tm-ico" />
                <span className="tm-label">Resume Agents</span>
              </button>
            ) : confirmStop ? (
              <div className="tm-confirm-row">
                <span className="tm-label">Stop all agents?</span>
                <button type="button" className="tm-chip-btn" onClick={() => setConfirmStop(false)}>Cancel</button>
                <button type="button" className="tm-chip-btn danger" onClick={() => void act('emergency-stop')}>Stop</button>
              </div>
            ) : (
              <button type="button" role="menuitem" className="tm-item tm-item-danger" onClick={() => setConfirmStop(true)}>
                <OctagonX size={14} className="tm-ico" />
                <span className="tm-label">Stop All Agents</span>
              </button>
            )}

            <button type="button" role="menuitem" className="tm-item" onClick={() => void act('quit')}>
              <Power size={14} className="tm-ico" />
              <span className="tm-label">Quit Kimia</span>
            </button>
          </>
        ) : (
          <div className="tm-sub">
            <button type="button" className="tm-back" onClick={() => setSubView(null)}>
              <ChevronLeft size={14} />
              <span>{subView === 'agents' ? 'Active Agents' : subView === 'tasks' ? 'Tasks' : 'Pending Approvals'}</span>
            </button>
            <div className="tm-sep" role="separator" />
            <div className="tm-sub-scroll">
              {subView === 'agents' && snap?.activeAgents.map((ag) => (
                <div key={`${ag.agentId}-${ag.conversationId}`} className="tm-detail-row">
                  <div className="tm-detail-main" onClick={() => void act('open-conv', { conversationId: ag.conversationId })}>
                    <strong className="ellipsis">{ag.name}</strong>
                    <small className="ellipsis">{ag.projectName} · {fmtElapsed(ag.elapsedSeconds)}</small>
                  </div>
                  <button type="button" className="tm-mini-x" title="Stop" onClick={() => void act('cancel-turn', { conversationId: ag.conversationId, agentId: ag.agentId })}>
                    <Square size={10} />
                  </button>
                </div>
              ))}
              {subView === 'tasks' && snap?.tasks.slice(0, 12).map((t) => (
                <button key={t.id} type="button" className="tm-detail-row clickable" onClick={() => void act('open-task', { taskId: t.id, conversationId: t.conversationId })}>
                  <div className="tm-detail-main">
                    <strong className="ellipsis" dir="auto">{t.title}</strong>
                    <small className="ellipsis">{t.agentName} · {t.status.replace('_', ' ')}</small>
                  </div>
                </button>
              ))}
              {subView === 'approvals' && snap?.pendingApprovals.map((ap) => {
                const allowOpt = ap.options.find((o) => o.kind.includes('allow'))?.optionId;
                const rejectOpt = ap.options.find((o) => o.kind.includes('reject'))?.optionId;
                return (
                  <div key={ap.id} className="tm-ap-row">
                    <div className="tm-ap-title ellipsis">{ap.toolTitle} · <small>{ap.agentName}</small></div>
                    <p className="tm-ap-desc" dir="auto">{ap.description}</p>
                    {ap.command && <code className="tm-ap-cmd" dir="ltr">{ap.command}</code>}
                    <div className="tm-ap-btns">
                      <button type="button" className="tm-chip-btn" disabled={busyId === ap.id} onClick={() => void decideApproval(ap, rejectOpt || 'reject_once')}><X size={11} /> Reject</button>
                      <button type="button" className="tm-chip-btn primary" disabled={busyId === ap.id} onClick={() => void decideApproval(ap, allowOpt || 'allow_once')}><Check size={11} /> Allow</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
