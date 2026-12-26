import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Plus, Plug, ChevronRight, Settings2, Sun, Moon, Layers3, Activity, CircleHelp,
  PanelLeft, Pencil, Pin, ArrowUp, ArrowDown, EyeOff, Users, Trash2, ShieldCheck, Terminal, Cpu, ListChecks, ShieldAlert, Database, Download,
} from 'lucide-react';
import type { Agent, Conversation, Project } from '../types.js';
import { api } from '../api.js';
import { Modal, ConfirmModal } from './common.js';
import { BotAvatar } from './BotAvatar.js';
import { useApp, type ViewKey } from '../store.js';
import { useUpdateState } from '../useUpdates.js';

type RosterItem =
  | { key: string; kind: 'bot'; name: string; preview: string; time: string; pinned: boolean; unread: boolean; agent: Agent; conversationId: string | null }
  | { key: string; kind: 'group'; name: string; preview: string; time: string; pinned: boolean; unread: boolean; conv: Conversation };

function loadJson<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}

function saveJson(key: string, val: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* ignore */ }
}

export function formatClock(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function MessengerSidebar(): React.ReactElement {
  const {
    project, projects, projectId, agents, conversations, activeConversationId, previews, unread,
    openConversation, openDirectWithAgent, selectProject, setAgentModal, setPanel,
    togglePanel, panel, navigate, showToast, refreshProjects, refreshProjectData, engineStatus, securityState, refreshAppState, refreshSettings,
  } = useApp();

  const [filter, setFilter] = useState('');
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const updateState = useUpdateState();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => loadJson<string | null>('kb.dismissedUpdateVersion', null));
  const openUpdatesPage = () => {
    setAccountOpen(false);
    sessionStorage.setItem('kb.settingsTab', 'about');
    navigate('settings');
    window.dispatchEvent(new CustomEvent('kb:settings-tab', { detail: 'about' }));
  };
  const [groupModal, setGroupModal] = useState<{ preselectAgentId?: string; edit?: Conversation | null } | null>(null);
  const [renameBot, setRenameBot] = useState<Agent | null>(null);
  const [renameConv, setRenameConv] = useState<Conversation | null>(null);
  const [deleteBot, setDeleteBot] = useState<Agent | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [hiddenMap, setHiddenMap] = useState<Record<string, string[]>>(() => loadJson('kb.hiddenBots.v1', {}));
  const [orderMap, setOrderMap] = useState<Record<string, string[]>>(() => loadJson('kb.rosterOrder.v1', {}));
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: RosterItem } | null>(null);
  const [workspaceSubmenu, setWorkspaceSubmenu] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);

  const hiddenIds: string[] = projectId ? (hiddenMap[projectId] ?? []) : [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setNewMenuOpen(false);
        setAccountOpen(false);
      }
    };
    const onMenu = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (detail === 'new-group') setGroupModal({});
      if (detail === 'new-bot') setAgentModal({ open: true, agent: null });
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('kb:internal-menu', onMenu);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('kb:internal-menu', onMenu); };
  }, [setAgentModal]);

  useEffect(() => {
    if (!accountOpen && !newMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
        setWorkspaceSubmenu(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [accountOpen, newMenuOpen]);

  const { items, hiddenItems } = useMemo(() => {
    const list: RosterItem[] = [];
    const hid: RosterItem[] = [];
    for (const a of agents) {
      if (a.archivedAt) continue;
      const direct = conversations.find((c) => c.kind === 'direct' && c.agentIds.length === 1 && (c.primaryAgentId === a.id || c.agentIds[0] === a.id));
      const pv = direct ? previews[direct.id] : undefined;
      const item: RosterItem = {
        key: `a:${a.id}`, kind: 'bot', name: a.name, preview: pv?.text || 'Ready for your first message', time: pv?.time || a.updatedAt,
        pinned: a.pinned, unread: direct ? Boolean(unread[direct.id]) : false, agent: a, conversationId: direct?.id ?? null,
      };
      if (hiddenIds.includes(a.id)) hid.push(item);
      else list.push(item);
    }
    for (const c of conversations) {
      if (c.kind !== 'group' || c.archivedAt) continue;
      const anyWorking = c.agentIds.some((id) => agents.find((a) => a.id === id)?.status === 'working');
      const pv = previews[c.id];
      list.push({
        key: `g:${c.id}`, kind: 'group', name: c.title, preview: pv?.text || `${c.agentIds.length} teammates`, time: pv?.time || c.updatedAt,
        pinned: c.pinned, unread: Boolean(unread[c.id]), conv: c,
      });
      void anyWorking;
    }
    const customOrder = projectId ? (orderMap[projectId] ?? []) : [];
    const ordIdx = (k: string) => { const i = customOrder.indexOf(k); return i === -1 ? 9999 : i; };
    list.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (ordIdx(a.key) - ordIdx(b.key)) || Date.parse(b.time) - Date.parse(a.time));
    const q = filter.trim().toLowerCase();
    const visible = q ? list.filter((it) => `${it.name} ${it.preview}`.toLowerCase().includes(q)) : list;
    const visHid = q ? hid.filter((it) => `${it.name} ${it.preview}`.toLowerCase().includes(q)) : hid;
    return { items: visible, hiddenItems: visHid };
  }, [agents, conversations, previews, unread, hiddenIds, orderMap, projectId, filter]);


  const chooseItem = async (it: RosterItem) => {
    setContextMenu(null);
    setPanel(null);
    if (it.kind === 'bot') {
      if (it.conversationId) openConversation(it.conversationId);
      else await openDirectWithAgent(it.agent.id);
    } else {
      openConversation(it.conv.id);
    }
  };

  const moveItem = (it: RosterItem, dir: -1 | 1) => {
    if (!projectId) return;
    const visibleKeys = items.map((x) => x.key);
    const idx = visibleKeys.indexOf(it.key);
    const swapWith = idx + dir;
    if (idx === -1 || swapWith < 0 || swapWith >= visibleKeys.length) return;
    const nextOrder = [...(orderMap[projectId] ?? [])];
    const clean = nextOrder.filter((k) => !visibleKeys.includes(k));
    const seq = [...visibleKeys];
    const [moved] = seq.splice(idx, 1);
    seq.splice(swapWith, 0, moved);
    const merged = [...seq, ...clean];
    const nextMap = { ...orderMap, [projectId]: merged };
    setOrderMap(nextMap);
    saveJson('kb.rosterOrder.v1', nextMap);
  };

  const toggleHideBot = (agentId: string) => {
    if (!projectId) return;
    const cur = hiddenMap[projectId] ?? [];
    const next = cur.includes(agentId) ? cur.filter((x) => x !== agentId) : [...cur, agentId];
    const map = { ...hiddenMap, [projectId]: next };
    setHiddenMap(map);
    saveJson('kb.hiddenBots.v1', map);
    setContextMenu(null);
  };

  const isItemSelected = (it: RosterItem): boolean => {
    if (it.kind === 'group') return activeConversationId === it.conv.id;
    return it.conversationId ? activeConversationId === it.conversationId : false;
  };

  const navigateOverlay = (v: ViewKey) => {
    setAccountOpen(false);
    setPanel(null);
    navigate(v);
  };

  const handleThemeToggle = async () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    await api('settingsUpdate', { patch: { theme: cur === 'dark' ? 'light' : 'dark' } });
    await refreshSettings();
    setAccountOpen(false);
  };

  const workspaceLabel = project?.name ?? 'Select workspace';

  return (
    <aside className="kb-sidebar" aria-label="Conversations" data-testid="sidebar">
      <div className="kb-window-head">
        <span className="kb-brand-label">Kimia</span>
        <div style={{ position: 'relative', WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <button className="kb-icon-btn" onClick={() => setNewMenuOpen((v) => !v)} aria-label="Create bot or group" title="New bot or group" data-testid="new-agent-btn">
            <Plus size={19} />
          </button>
          {newMenuOpen && (
            <>
              <div className="kb-pop-backdrop" onClick={() => setNewMenuOpen(false)} />
              <div className="kb-menu-pop" role="menu" style={{ left: 0, right: 'auto', minWidth: 200 }}>
                <button role="menuitem" onClick={() => { setNewMenuOpen(false); setAgentModal({ open: true, agent: null }); }} data-testid="create-bot-menu-btn">
                  <BotAvatar size={20} seed="new" showPresence={false} /> <span className="fill">New bot</span>
                </button>
                <button role="menuitem" onClick={() => { setNewMenuOpen(false); setGroupModal({}); }} data-testid="create-group-menu-btn">
                  <Users size={15} /> <span className="fill">New group chat</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="kb-sidebar-top">
        <label className="kb-search">
          <Search size={15} />
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search" aria-label="Search conversations" data-testid="sidebar-search" />
        </label>
      </div>

      <div className="kb-roster" data-testid="bot-roster">
        {items.length === 0 && (
          <div className="kb-roster-empty">
            {project ? (
              <>
                <p>{filter ? 'No conversations found.' : 'No bots here yet.'}</p>
                {!filter && <button className="btn btn-sm" onClick={() => setAgentModal({ open: true, agent: null })}>Create a bot</button>}
              </>
            ) : (
              <button className="btn btn-sm btn-primary" onClick={() => void addWorkspace()}>Add workspace</button>
            )}
          </div>
        )}
        {items.map((it) => (
          <div key={it.key} className="kb-entry-wrap">
            <button
              className={`kb-chat-entry ${isItemSelected(it) ? 'active' : ''}`}
              onClick={() => void chooseItem(it)}
              onDoubleClick={() => { if (it.kind === 'bot') setRenameBot(it.agent); else setRenameConv(it.conv); }}
              onContextMenu={(e) => { e.preventDefault(); setContextMenu({ x: e.clientX, y: e.clientY, item: it }); }}
              aria-current={isItemSelected(it) ? 'true' : undefined}
              data-testid="roster-entry"
              data-entry-kind={it.kind}
              data-agent-id={it.kind === 'bot' ? it.agent.id : undefined}
              data-conv-id={it.kind === 'group' ? it.conv.id : (it.conversationId ?? undefined)}
            >
              <BotAvatar
                agent={it.kind === 'bot' ? it.agent : null}
                seed={it.kind === 'group' ? it.conv.id : undefined}
                group={it.kind === 'group'}
                status={it.kind === 'group' ? (it.conv.agentIds.some((id) => agents.find((a) => a.id === id)?.status === 'working') ? 'working' : 'idle') : it.agent.status}
              />
              <span className="kb-entry-col">
                <span className="kb-entry-top">
                  <span className="kb-entry-name ellipsis">{it.name}</span>
                  <time>{formatClock(it.time)}</time>
                </span>
                <span className="kb-entry-bottom">
                  <span className="kb-preview ellipsis" dir="auto">{it.preview.replace(/\s+/g, ' ').slice(0, 120)}</span>
                  {it.unread && <span className="kb-unread" aria-label="Unread messages" />}
                </span>
              </span>
            </button>
          </div>
        ))}

        {hiddenItems.length > 0 && (
          <div className="kb-hidden-section">
            <button className="kb-hidden-toggle" onClick={() => setShowHidden((v) => !v)} aria-expanded={showHidden}>
              <EyeOff size={12} /> <span className="fill">Hidden from sidebar</span> <span>{hiddenItems.length}</span>
            </button>
            {showHidden && hiddenItems.map((it) => it.kind === 'bot' && (
              <div key={it.key} className="kb-hidden-row">
                <span className="ellipsis">{it.name}</span>
                <button className="kb-link-btn" onClick={() => toggleHideBot(it.agent.id)}>Show</button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="kb-side-foot" ref={accountRef}>
        {updateState && (updateState.status === 'downloading' || updateState.status === 'downloaded' || (updateState.status === 'available' && updateState.latestVersion !== dismissedVersion)) && (
          <div className="kb-update-pill" data-testid="sidebar-update-pill">
            <button className="kb-update-pill-main" onClick={openUpdatesPage} data-testid="sidebar-update-open">
              <Download size={14} /> <span className="ellipsis">{updateState.status === 'downloaded' ? `Update v${updateState.latestVersion} ready` : updateState.status === 'downloading' ? `Downloading ${updateState.percent ?? 0}%` : `Update v${updateState.latestVersion} available`}</span>
            </button>
            {updateState.status === 'available' && (
              <button className="kb-update-pill-later" data-testid="sidebar-update-later" onClick={() => { const v = updateState.latestVersion || ''; setDismissedVersion(v); saveJson('kb.dismissedUpdateVersion', v); }}>Later</button>
            )}
          </div>
        )}
        <button className={`kb-side-action ${panel === 'plugins' ? 'active' : ''}`} onClick={() => togglePanel('plugins')} data-testid="open-plugins-btn">
          <span className="kb-round"><Plug size={15} /></span> <span className="fill">Plugins</span>
        </button>
        <button className="kb-account" onClick={() => setAccountOpen((v) => !v)} aria-expanded={accountOpen} data-testid="account-menu-btn">
          <span className="kb-user-avatar">{(workspaceLabel || 'K').slice(0, 2).toUpperCase()}</span>
          <span className="kb-col fill">
            <b className="ellipsis">{workspaceLabel}</b>
            <small>{engineStatus?.authState === 'authenticated' ? 'Kimi connected' : engineStatus?.authState === 'checking' ? 'Checking Kimi…' : 'Engine setup'}</small>
          </span>
        </button>

        {accountOpen && (
          <div className="kb-account-menu" role="menu" data-testid="account-menu">
            <button role="menuitem" onClick={() => setWorkspaceSubmenu((v) => !v)} data-testid="switch-workspace-menu-item">
              <Layers3 size={15} /> <span className="fill">Switch workspace</span> <ChevronRight size={13} />
            </button>
            {workspaceSubmenu && (
              <div className="kb-submenu-list">
                {projects.map((p) => (
                  <button key={p.id} className="kb-sub-item" data-testid="workspace-option" data-project-id={p.id} onClick={() => { selectProject(p.id); setAccountOpen(false); setWorkspaceSubmenu(false); }}>
                    <span className="fill ellipsis">{p.name}</span> {p.id === projectId && '✓'}
                  </button>
                ))}
                <button className="kb-sub-item" onClick={() => { setAccountOpen(false); void addWorkspace(); }}>+ New workspace folder…</button>
              </div>
            )}
            <div className="kb-menu-sep" />
            <button role="menuitem" onClick={() => navigateOverlay('tasks')} data-testid="nav-tasks"><ListChecks size={15} /> <span className="fill">Tasks & delegation</span></button>
            <button role="menuitem" onClick={() => navigateOverlay('approvals')} data-testid="nav-approvals"><ShieldCheck size={15} /> <span className="fill">Approvals</span></button>
            <button role="menuitem" onClick={() => navigateOverlay('memory')} data-testid="nav-memory"><Database size={15} /> <span className="fill">Memory</span></button>
            <button role="menuitem" onClick={() => navigateOverlay('routines')} data-testid="nav-routines"><Activity size={15} /> <span className="fill">All routines</span></button>
            <button role="menuitem" onClick={() => navigateOverlay('browser')} data-testid="nav-browser"><PanelLeft size={15} /> <span className="fill">Browser workspace</span></button>
            <button role="menuitem" onClick={() => navigateOverlay('terminal')} data-testid="nav-terminal"><Terminal size={15} /> <span className="fill">Terminal</span></button>
            <button role="menuitem" onClick={() => navigateOverlay('tools')} data-testid="nav-tools"><Plug size={15} /> <span className="fill">Skills &amp; MCP manager</span></button>
            <button role="menuitem" onClick={() => navigateOverlay('cu')} data-testid="nav-cu"><Cpu size={15} /> <span className="fill">Computer Use (native)</span></button>
            <div className="kb-menu-sep" />
            <button role="menuitem" onClick={() => navigateOverlay('settings')} data-testid="open-settings-item"><Settings2 size={15} /> <span className="fill">Settings</span></button>
            <button role="menuitem" onClick={() => void handleThemeToggle()} data-testid="theme-toggle-menu-item">
              {document.documentElement.getAttribute('data-theme') === 'light' ? <Moon size={15} /> : <Sun size={15} />}
              <span className="fill">Appearance</span>
              <span className="dim">{document.documentElement.getAttribute('data-theme') === 'light' ? 'Light' : 'Dark'}</span>
            </button>
            <button role="menuitem" onClick={() => { setAccountOpen(false); setBackupOpen(true); }}><Database size={15} /> <span className="fill">Backup & diagnostics</span></button>
            <button role="menuitem" onClick={openUpdatesPage} data-testid="open-updates-item"><Download size={15} /> <span className="fill">Check for Updates</span>{updateState?.status === 'available' ? <span className="dim">New</span> : null}</button>
            <button role="menuitem" onClick={() => { setAccountOpen(false); setAboutOpen(true); }}><CircleHelp size={15} /> <span className="fill">About Kimia</span></button>
            <div className="kb-menu-sep" />
            {securityState?.emergencyStopped ? (
              <button role="menuitem" onClick={async () => { await api('securityResumeAfterStop'); await refreshAppState(); setAccountOpen(false); showToast('Emergency Stop cleared'); }} data-testid="menu-resume-stop">
                <ShieldAlert size={15} /> <span className="fill green">Resume after Emergency Stop</span>
              </button>
            ) : (
              <button role="menuitem" onClick={async () => { await api('securityEmergencyStop', { reason: 'Account menu emergency stop' }); await refreshAppState(); setAccountOpen(false); showToast('Emergency Stop engaged'); }} data-testid="menu-emergency-stop">
                <ShieldAlert size={15} /> <span className="fill red">Emergency Stop all agent work</span>
              </button>
            )}
          </div>
        )}
      </div>

      {contextMenu && (
        <>
          <div className="kb-pop-backdrop" onClick={() => setContextMenu(null)} onContextMenu={(e) => { e.preventDefault(); setContextMenu(null); }} />
          <div className="kb-context-menu" role="menu" style={{ left: Math.min(contextMenu.x, window.innerWidth - 230), top: Math.min(contextMenu.y, window.innerHeight - 340) }} data-testid="roster-context-menu">
            <button role="menuitem" onClick={() => void chooseItem(contextMenu.item)}><ChevronRight size={14} /> Open chat</button>
            <button role="menuitem" onClick={async () => {
              if (contextMenu.item.kind === 'bot') await api('agentUpdate', { agentId: contextMenu.item.agent.id, patch: { pinned: !contextMenu.item.pinned } });
              else await api('conversationUpdate', { conversationId: contextMenu.item.conv.id, patch: { pinned: !contextMenu.item.pinned } });
              await refreshProjectData();
              setContextMenu(null);
            }}>
              <Pin size={14} /> {contextMenu.item.pinned ? 'Unpin' : 'Pin'}
            </button>
            <button role="menuitem" onClick={() => {
              if (contextMenu.item.kind === 'bot') setRenameBot(contextMenu.item.agent); else setRenameConv(contextMenu.item.conv);
              setContextMenu(null);
            }}>
              <Pencil size={14} /> Rename
            </button>
            <button role="menuitem" onClick={() => moveItem(contextMenu.item, -1)}><ArrowUp size={14} /> Move up</button>
            <button role="menuitem" onClick={() => moveItem(contextMenu.item, 1)}><ArrowDown size={14} /> Move down</button>
            {contextMenu.item.kind === 'bot' ? (
              <>
                <button role="menuitem" onClick={() => { toggleHideBot(contextMenu.item.kind === 'bot' ? contextMenu.item.agent.id : ''); }}><EyeOff size={14} /> Hide from sidebar</button>
                <button role="menuitem" onClick={() => { setGroupModal({ preselectAgentId: contextMenu.item.kind === 'bot' ? contextMenu.item.agent.id : undefined }); setContextMenu(null); }}><Users size={14} /> New group with this bot</button>
                <div className="kb-menu-sep" />
                <button role="menuitem" className="danger" onClick={() => { setDeleteBot(contextMenu.item.kind === 'bot' ? contextMenu.item.agent : null); setContextMenu(null); }}><Trash2 size={14} /> Delete bot…</button>
              </>
            ) : (
              <button role="menuitem" className="danger" onClick={async () => { await api('conversationUpdate', { conversationId: contextMenu.item.kind === 'group' ? contextMenu.item.conv.id : '', patch: { archived: true } }); await refreshProjectData(); if (activeConversationId === (contextMenu.item.kind === 'group' ? contextMenu.item.conv.id : contextMenu.item.conversationId) && agents[0]) void openDirectWithAgent(agents[0].id); setContextMenu(null); }}><EyeOff size={14} /> Archive group</button>
            )}
          </div>
        </>
      )}

      {groupModal && <GroupModal initialMembers={groupModal.preselectAgentId ? [groupModal.preselectAgentId] : []} onClose={() => setGroupModal(null)} />}
      {renameBot && (
        <RenameModal
          title="Rename bot"
          initial={renameBot.name}
          onClose={() => setRenameBot(null)}
          onSave={async (name) => { await api('agentUpdate', { agentId: renameBot.id, patch: { name } }); await refreshProjectData(); setRenameBot(null); }}
        />
      )}
      {renameConv && (
        <RenameModal
          title="Rename group"
          initial={renameConv.title}
          onClose={() => setRenameConv(null)}
          onSave={async (title) => { await api('conversationUpdate', { conversationId: renameConv.id, patch: { title } }); await refreshProjectData(); setRenameConv(null); }}
        />
      )}
      {deleteBot && (
        <ConfirmModal
          title={`Delete ${deleteBot.name}?`}
          body={`This removes the bot profile and its agent-specific memories, and archives its direct chat history locally. Worktrees and files on disk are not deleted. To keep the bot active in the background use "Hide from sidebar" instead.`}
          confirmLabel="Delete bot"
          danger
          onConfirm={async () => {
            await api('agentDelete', { agentId: deleteBot.id, deleteProviderSessions: false });
            setDeleteBot(null);
            await refreshProjectData();
            showToast(`${deleteBot.name} deleted`);
          }}
          onCancel={() => setDeleteBot(null)}
        />
      )}
      {aboutOpen && <AboutModal onClose={() => setAboutOpen(false)} engineVersion={engineStatus?.version ?? null} />}
      {backupOpen && <BackupModal onClose={() => setBackupOpen(false)} />}
    </aside>
  );

  async function addWorkspace(): Promise<void> {
    try {
      const created: Project | null = await api('projectCreate', {});
      if (created) {
        await refreshProjects();
        selectProject(created.id);
        showToast(`Workspace added: ${created.name}`);
      }
    } catch (err) {
      showToast((err as Error).message);
    }
  }
}

export function GroupModal({ initialMembers, onClose }: { initialMembers: string[]; onClose: () => void }): React.ReactElement {
  const { projectId, agents, openConversation, refreshProjectData, showToast } = useApp();
  const [title, setTitle] = useState('');
  const [selected, setSelected] = useState<string[]>(initialMembers.length ? initialMembers : agents.filter((a) => !a.archivedAt).map((a) => a.id));
  const [busy, setBusy] = useState(false);

  const create = async () => {
    if (!projectId || selected.length < 2 || !title.trim()) return;
    setBusy(true);
    try {
      const c = await api('conversationCreate', { projectId, kind: 'group', agentIds: selected, title: title.trim() });
      await refreshProjectData();
      openConversation(c.id);
      onClose();
      showToast(`Group "${c.title}" created`);
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="New group chat"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !title.trim() || selected.length < 2} onClick={() => void create()} data-testid="create-group-submit-btn">Create group</button>
        </>
      }
    >
      <div className="form-grid-1" data-testid="group-modal">
        <label className="field-label">Group name
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Release room" maxLength={120} data-testid="group-name-input" />
        </label>
        <div className="small muted">Choose participating bots (at least 2). Unmentioned bots stay silent unless addressed or delegated.</div>
        <div className="kb-member-check-list">
          {agents.filter((a) => !a.archivedAt).map((a) => (
            <label key={a.id} className="kb-member-check">
              <input
                type="checkbox"
                checked={selected.includes(a.id)}
                onChange={(e) => setSelected((prev) => e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id))}
                data-testid={`group-member-${a.id}`}
              />
              <BotAvatar agent={a} size={26} showPresence={false} />
              <span className="fill"><b>{a.name}</b><small className="dim block">{a.role}</small></span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function RenameModal({ title, initial, onClose, onSave }: { title: string; initial: string; onClose: () => void; onSave: (val: string) => Promise<void> }): React.ReactElement {
  const [val, setVal] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !val.trim()} onClick={async () => { setBusy(true); try { await onSave(val.trim()); } finally { setBusy(false); } }}>Save</button></>}>
      <label className="field-label">Name
        <input className="input" value={val} onChange={(e) => setVal(e.target.value)} maxLength={120} autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && val.trim()) void onSave(val.trim()); }} />
      </label>
    </Modal>
  );
}

function AboutModal({ onClose, engineVersion }: { onClose: () => void; engineVersion: string | null }): React.ReactElement {
  const { appState } = useApp();
  return (
    <Modal title="About Kimia" onClose={onClose} footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}>
      <div className="form-grid-1">
        <div className="row" style={{ gap: 14, alignItems: 'center' }}>
          <img src="./icons/icon-dark.png" alt="Kimia logo" width={56} height={56} style={{ borderRadius: 13 }} />
          <div>
            <strong style={{ fontSize: 18 }}>Kimia {appState?.version ?? ''}</strong>
            <div className="small muted">Your personal AI workspace · Powered by Kimi Code</div>
          </div>
        </div>
        <p className="small">Independent local macOS workspace for persistent AI teammate agents, powered by the official Kimi Code CLI over ACP.</p>
        <p className="small muted">Kimia is an independent project and is not affiliated with, sponsored by or endorsed by Moonshot AI (Kimi), xAI (Grok Bot) or Cursor. Execution uses your own local Kimi Code subscription.</p>
        <div className="panel-banner"><b>Engine</b><p className="mono">{engineVersion ? `Kimi Code CLI ${engineVersion}` : 'Kimi engine not detected yet'}</p></div>
      </div>
    </Modal>
  );
}

function BackupModal({ onClose }: { onClose: () => void }): React.ReactElement {
  const { showToast, appState } = useApp();
  const dir = String(appState?.appDataDir ?? '');
  return (
    <Modal title="Backup & diagnostics" onClose={onClose} footer={<button className="btn" onClick={onClose}>Close</button>}>
      <div className="form-grid-1">
        <div className="panel-banner"><b>Local data directory</b><p className="mono small" dir="ltr">{dir}</p></div>
        <div className="row-wrap">
          <button className="btn" onClick={async () => { try { const r = await api('appCreateBackup', {}); showToast(`Backup saved: ${r.path.split('/').pop()}`); } catch (e) { showToast((e as Error).message); } }}>Create SQLite backup</button>
          <button className="btn" onClick={async () => { try { const r = await api('appExportDiagnostics', {}); showToast(`Diagnostics bundle: ${r.path.split('/').pop()}`); } catch (e) { showToast((e as Error).message); } }}>Export sanitized diagnostics</button>
          {dir && <button className="btn" onClick={() => void api('appRevealPath', { path: dir })}>Reveal in Finder</button>}
        </div>
        <p className="small muted">MCP secrets are encrypted with macOS Keychain (Electron safeStorage) and never appear in plaintext in backups or diagnostics exports. Settings → Data also provides dry-run restore validation.</p>
      </div>
    </Modal>
  );
}
