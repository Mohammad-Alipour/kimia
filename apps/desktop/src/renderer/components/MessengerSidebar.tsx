import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Plus, Plug, BarChart3, ChevronRight, Settings2, Layers3, Activity,
  PanelLeft, Pencil, Pin, ArrowUp, ArrowDown, EyeOff, Users, Trash2, ShieldCheck, Terminal, Cpu, ListChecks, ShieldAlert, Database, Download, Palette, Bot, Info, MoreHorizontal,
} from 'lucide-react';
import type { Agent, Conversation, Project } from '../types.js';
import { api } from '../api.js';
import { Modal, ConfirmModal } from './common.js';
import { BotAvatar } from './BotAvatar.js';
import { useApp, type ViewKey } from '../store.js';
import { FloatingMenu } from './MenuOverlay.js';
import { SETTINGS_SECTION_IDS, settingsSectionLabel, type SettingsSection } from '../settings-sections.js';
import { te } from '../locales-extra.js';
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
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function MessengerSidebar(): React.ReactElement {
  const {
    project, projects, projectId, agents, conversations, activeConversationId, previews, unread,
    openConversation, openDirectWithAgent, selectProject, setAgentModal, setPanel,
    navigate, showToast, refreshProjects, refreshProjectData, engineStatus, securityState, refreshAppState, t,
    activeView, settingsSection, setSettingsSection, openSettings, openPlugins, sidebarCollapsed, setQuickSwitchOpen, pendingApprovals, refreshSettings,
  } = useApp();

  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const updateState = useUpdateState();
  const openUpdatesPage = () => {
    setAccountOpen(false);
    openSettings('updates');
  };
  const [groupModal, setGroupModal] = useState<{ preselectAgentId?: string; edit?: Conversation | null } | null>(null);
  const [renameBot, setRenameBot] = useState<Agent | null>(null);
  const [renameConv, setRenameConv] = useState<Conversation | null>(null);
  const [deleteBot, setDeleteBot] = useState<Agent | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [hiddenMap, setHiddenMap] = useState<Record<string, string[]>>(() => loadJson('kb.hiddenBots.v1', {}));
  const [orderMap, setOrderMap] = useState<Record<string, string[]>>(() => loadJson('kb.rosterOrder.v1', {}));
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; item: RosterItem } | null>(null);
  const [workspaceSubmenu, setWorkspaceSubmenu] = useState(false);
  const [settingsFilter, setSettingsFilter] = useState('');
  const accountRef = useRef<HTMLDivElement>(null);
  const newTopBtnRef = useRef<HTMLButtonElement>(null);
  const accountMenuBtnRef = useRef<HTMLButtonElement>(null);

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



  const { items, hiddenItems } = useMemo(() => {
    const list: RosterItem[] = [];
    const hid: RosterItem[] = [];
    for (const a of agents) {
      if (a.archivedAt) continue;
      const direct = conversations.find((c) => c.kind === 'direct' && c.agentIds.length === 1 && (c.primaryAgentId === a.id || c.agentIds[0] === a.id));
      const pv = direct ? previews[direct.id] : undefined;
      const item: RosterItem = {
        key: `a:${a.id}`, kind: 'bot', name: a.name, preview: pv?.text || t('readyFirstMessage'), time: pv?.time || a.updatedAt,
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
        key: `g:${c.id}`, kind: 'group', name: c.title, preview: pv?.text || t('teammatesCount', { count: c.agentIds.length }), time: pv?.time || c.updatedAt,
        pinned: c.pinned, unread: Boolean(unread[c.id]), conv: c,
      });
      void anyWorking;
    }
    const customOrder = projectId ? (orderMap[projectId] ?? []) : [];
    const ordIdx = (k: string) => { const i = customOrder.indexOf(k); return i === -1 ? 9999 : i; };
    list.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (ordIdx(a.key) - ordIdx(b.key)) || Date.parse(b.time) - Date.parse(a.time));
    return { items: list, hiddenItems: hid };
  }, [agents, conversations, previews, unread, hiddenIds, orderMap, projectId, t]);


  const togglePin = async (it: RosterItem) => {
    setContextMenu(null);
    if (it.kind === 'bot') await api('agentUpdate', { agentId: it.agent.id, patch: { pinned: !it.pinned } });
    else await api('conversationUpdate', { conversationId: it.conv.id, patch: { pinned: !it.pinned } });
    await refreshProjectData();
  };

  const renderPinnedTile = (it: RosterItem) => (
    <button
      key={`pin:${it.key}`}
      type="button"
      className={`kb-pin-tile ${isItemSelected(it) ? 'active' : ''}`}
      onClick={() => void chooseItem(it)}
      onDoubleClick={() => { if (it.kind === 'bot') setRenameBot(it.agent); else setRenameConv(it.conv); }}
      onContextMenu={(e) => { e.preventDefault(); setContextMenu({ x: e.clientX, y: e.clientY, item: it }); }}
      aria-label={it.name}
      aria-current={isItemSelected(it) ? 'true' : undefined}
      title={it.name}
      data-testid="roster-entry"
      data-pin-tile="true"
      data-entry-kind={it.kind}
      data-agent-id={it.kind === 'bot' ? it.agent.id : undefined}
      data-conv-id={it.kind === 'group' ? it.conv.id : (it.conversationId ?? undefined)}
    >
      <BotAvatar
        size={60}
        agent={it.kind === 'bot' ? it.agent : null}
        seed={it.kind === 'group' ? it.conv.id : undefined}
        group={it.kind === 'group'}
        status={it.kind === 'group' ? (it.conv.agentIds.some((id) => agents.find((a) => a.id === id)?.status === 'working') ? 'working' : 'idle') : it.agent.status}
      />
      <span className="kb-pin-tile-caption" dir="auto">{it.name}</span>
    </button>
  );

  const renderRosterItem = (it: RosterItem) => (
    <div key={it.key} className={`kb-entry-wrap ${isItemSelected(it) ? 'selected' : ''}`}>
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
          size={36}
          agent={it.kind === 'bot' ? it.agent : null}
          seed={it.kind === 'group' ? it.conv.id : undefined}
          group={it.kind === 'group'}
          status={it.kind === 'group' ? (it.conv.agentIds.some((id) => agents.find((a) => a.id === id)?.status === 'working') ? 'working' : 'idle') : it.agent.status}
        />
        <span className="kb-entry-col">
          <span className="kb-entry-top">
            <span className="kb-entry-name ellipsis" dir="auto">{it.name}</span>
            <time dir="ltr">{formatClock(it.time)}</time>
          </span>
          <span className="kb-entry-bottom">
            {(() => {
              const convId = it.kind === 'group' ? it.conv.id : it.conversationId;
              const hasApproval = convId ? pendingApprovals.some((ap) => ap.conversationId === convId) : false;
              const working = it.kind === 'bot' ? it.agent.status === 'working' : it.conv.agentIds.some((id) => agents.find((a) => a.id === id)?.status === 'working');
              if (hasApproval) return <span className="kb-row-status needs" dir="auto">{t('statusNeedsApproval')}</span>;
              if (working) return <span className="kb-row-status working" dir="auto">{t('statusWorking')}</span>;
              return null;
            })()}
            <span className="kb-preview ellipsis" dir="auto">{it.preview.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').slice(0, 120)}</span>
            {it.unread && <span className="kb-unread" aria-label={t('unreadMessagesAria')} />}
          </span>
        </span>
      </button>
      <div className="kb-entry-actions-inline">
        <button
          type="button"
          className={`kb-entry-quick-btn ${it.pinned ? 'pinned' : ''}`}
          aria-label={it.pinned ? t('unpinAction') : t('pinAction')}
          data-testid="quick-pin-btn"
          data-pinned={it.pinned ? 'true' : 'false'}
          title={it.pinned ? t('unpinAction') : t('pinAction')}
          onClick={(e) => { e.stopPropagation(); void togglePin(it); }}
        >
          <Pin size={12} />
        </button>
        <button
          type="button"
          className="kb-entry-more"
          aria-label={`${t('editAction')} ${it.name}`}
          title={t('editAction')}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            setContextMenu((cur) => (cur?.item.key === it.key ? null : { x: r.right + 8, y: r.top - 4, item: it }));
          }}
        >
          <MoreHorizontal size={14} />
        </button>
      </div>
    </div>
  );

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

  const workspaceLabel = project?.name ?? t('selectWorkspaceLabel');
  const sectionIcons: Record<SettingsSection, React.ComponentType<{ size?: number }>> = {
    general: Settings2,
    appearance: Palette,
    providers: Cpu,
    agents: Bot,
    permissions: ShieldCheck,
    memory: Database,
    plugins: Plug,
    updates: Download,
    about: Info,
  };
  const visibleSettingsSections = SETTINGS_SECTION_IDS.filter((id) => {
    const q = settingsFilter.trim().toLowerCase();
    return !q || settingsSectionLabel(id).toLowerCase().includes(q);
  });

  if (sidebarCollapsed) {
    return (
      <aside className="kb-sidebar kb-rail-sidebar" aria-label={t('sidebarAria')} data-testid="sidebar" data-collapsed="true">
        <RailSidebar items={items} />
      </aside>
    );
  }

  return (
    <aside className="kb-sidebar" aria-label={t('sidebarAria')} data-testid="sidebar">
      <div className="kb-window-head">
        <button
          className="kb-window-circle-btn"
          onClick={() => setQuickSwitchOpen(true)}
          aria-label={t('globalSearchAction')}
          title={`${t('globalSearchAction')} (⌘K)`}
          data-testid="sidebar-search-toggle-btn"
        >
          <Search size={14} strokeWidth={1.8} />
        </button>
        <div style={{ position: 'relative', WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <button ref={newTopBtnRef} className="kb-window-circle-btn" onClick={() => setNewMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={newMenuOpen} aria-label={t('newBotOrGroup')} title={t('newBotOrGroup')} data-testid="new-agent-btn">
            <Plus size={16} strokeWidth={1.8} />
          </button>
          {newMenuOpen && (
            <FloatingMenu anchorRef={newTopBtnRef} placement="bottom" align="end" className="kb-menu-pop" onClose={() => setNewMenuOpen(false)} style={{ minWidth: 200 }}>
              <button role="menuitem" onClick={() => { setNewMenuOpen(false); setAgentModal({ open: true, agent: null }); }} data-testid="create-bot-menu-btn">
                <BotAvatar size={20} seed="new" showPresence={false} /> <span className="fill">{t('newBot')}</span>
              </button>
              <button role="menuitem" onClick={() => { setNewMenuOpen(false); setGroupModal({}); }} data-testid="create-group-menu-btn">
                <Users size={15} /> <span className="fill">{t('newGroupChat')}</span>
              </button>
            </FloatingMenu>
          )}
        </div>
      </div>

      {activeView === 'settings' ? (
        <div className="kb-settings-nav-wrap" data-testid="settings-sidebar-nav">
          <div className="kb-sidebar-top">
            <label className="kb-search">
              <Search size={14} />
              <input
                type="search"
                value={settingsFilter}
                onChange={(e) => setSettingsFilter(e.target.value)}
                placeholder={te('setSearchPh')}
                aria-label={te('setSearchPh')}
                data-testid="settings-search-input"
              />
            </label>
          </div>
          <nav className="kb-settings-nav-list" aria-label={t('settingsTitle')}>
            {visibleSettingsSections.map((id) => {
              const Icon = sectionIcons[id];
              const active = settingsSection === id;
              return (
                <button
                  key={id}
                  type="button"
                  className={`kb-settings-nav-item ${active ? 'active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setSettingsSection(id)}
                  data-testid={`settings-nav-${id}`}
                >
                  <Icon size={15} />
                  <span className="fill" dir="auto">{settingsSectionLabel(id)}</span>
                </button>
              );
            })}
            {visibleSettingsSections.length === 0 && (
              <div className="kb-settings-no-match small muted">{te('setNoMatch')}</div>
            )}
          </nav>
        </div>
      ) : (
        <>
      <div className="kb-roster" data-testid="bot-roster">
        {items.length === 0 && (
          <div className="kb-roster-empty">
            {project ? (
              <>
                <p>{t('noBotsHereYet')}</p>
                <button className="btn btn-sm" onClick={() => setAgentModal({ open: true, agent: null })}>{t('createBotBtn')}</button>
              </>
            ) : (
              <button className="btn btn-sm btn-primary" onClick={() => void addWorkspace()}>{t('addWorkspaceBtn')}</button>
            )}
          </div>
        )}
        {(() => {
          const pinnedList = items.filter((x) => x.pinned);
          const restList = items.filter((x) => !x.pinned);
          return (
            <>
              {pinnedList.length > 0 && (
                <div className="kb-pinned-grid" data-testid="pinned-section" role="group" aria-label={t('pinnedLabel')}>
                  {pinnedList.map(renderPinnedTile)}
                </div>
              )}
              {pinnedList.length > 0 && restList.length > 0 && <div className="kb-pinned-divider" aria-hidden="true" />}
              <div className="kb-roster-rows">
                {restList.map((it) => renderRosterItem(it))}
              </div>
            </>
          );
        })()}

        {hiddenItems.length > 0 && (
          <div className="kb-hidden-section">
            <button className="kb-hidden-toggle" onClick={() => setShowHidden((v) => !v)} aria-expanded={showHidden}>
              <EyeOff size={12} /> <span className="fill">{t('hiddenFromSidebar')}</span> <span className="mono">{hiddenItems.length}</span>
            </button>
            {showHidden && hiddenItems.map((it) => it.kind === 'bot' && (
              <div key={it.key} className="kb-hidden-row">
                <span className="ellipsis">{it.name}</span>
                <button className="kb-link-btn" onClick={() => toggleHideBot(it.agent.id)}>{t('showAction')}</button>
              </div>
            ))}
          </div>
        )}
      </div>
        </>
      )}

      <div className="kb-side-foot" ref={accountRef}>
        {updateState && (updateState.status === 'downloading' || updateState.status === 'downloaded' || (updateState.status === 'available' && updateState.latestVersion !== updateState.snoozedVersion)) && (
          <div className="kb-update-pill" data-testid="sidebar-update-pill">
            <button className="kb-update-pill-main" onClick={openUpdatesPage} data-testid="sidebar-update-open">
              <Download size={14} /> <span className="ellipsis">{updateState.status === 'downloaded' ? t('updateReadyPill', { version: updateState.latestVersion ?? '' }) : updateState.status === 'downloading' ? t('downloadingPctPill', { percent: updateState.percent ?? 0 }) : t('updateAvailablePill', { version: updateState.latestVersion ?? '' })}</span>
            </button>
            {updateState.status === 'available' && (
              <button className="kb-update-pill-later" data-testid="sidebar-update-later" onClick={() => void api('updatesSnooze')}>{t('laterLabel')}</button>
            )}
          </div>
        )}
        <button className={`kb-side-action ${activeView === 'insights' ? 'active' : ''}`} onClick={() => navigate('insights')} data-testid="open-insights-btn">
          <span className="kb-round"><BarChart3 size={15} /></span> <span className="fill">{t('insightsLabel')}</span>
        </button>
        <button className={`kb-side-action ${activeView === 'plugins' ? 'active' : ''}`} onClick={() => openPlugins('discover')} data-testid="open-plugins-btn">
          <span className="kb-round"><Plug size={15} /></span> <span className="fill">{t('pluginsLabel')}</span>
        </button>
        {activeView !== 'settings' ? (
          <>
            <div className="kb-account-anchor">
            <button ref={accountMenuBtnRef} className="kb-account" onClick={() => setAccountOpen((v) => !v)} aria-haspopup="menu" aria-expanded={accountOpen} data-testid="account-menu-btn">
              <span className="kb-user-avatar">{(workspaceLabel || 'K').slice(0, 2).toUpperCase()}</span>
              <span className="kb-col fill">
                <b className="ellipsis">{workspaceLabel}</b>
                <small>{engineStatus?.authState === 'authenticated' ? t('kimiConnected') : engineStatus?.authState === 'checking' ? t('checkingKimi') : t('engineSetupShort')}</small>
              </span>
            </button>

            {accountOpen && (
              <FloatingMenu anchorRef={accountMenuBtnRef} placement="top" matchAnchorWidth onClose={() => { setAccountOpen(false); setWorkspaceSubmenu(false); }} className="kb-account-menu" testId="account-menu" autoFocus={false}>
                <button role="menuitem" onClick={() => setWorkspaceSubmenu((v) => !v)} data-testid="switch-workspace-menu-item">
                  <Layers3 size={15} /> <span className="fill">{t('switchWorkspace')}</span> <ChevronRight size={13} />
                </button>
                {workspaceSubmenu && (
                  <div className="kb-submenu-list">
                    {projects.map((p) => (
                      <button key={p.id} className="kb-sub-item" data-testid="workspace-option" data-project-id={p.id} onClick={() => { selectProject(p.id); setAccountOpen(false); setWorkspaceSubmenu(false); }}>
                        <span className="fill ellipsis">{p.name}</span> {p.id === projectId && '✓'}
                      </button>
                    ))}
                    <button className="kb-sub-item" onClick={() => { setAccountOpen(false); void addWorkspace(); }}>{t('newWorkspaceFolder')}</button>
                  </div>
                )}
                <div className="kb-menu-sep" />
                <button role="menuitem" onClick={() => navigateOverlay('tasks')} data-testid="nav-tasks"><ListChecks size={15} /> <span className="fill">{t('tasksShort')}</span></button>
                <button role="menuitem" onClick={() => navigateOverlay('approvals')} data-testid="nav-approvals"><ShieldCheck size={15} /> <span className="fill">{t('viewApprovals')}</span></button>
                <button role="menuitem" onClick={() => navigateOverlay('memory')} data-testid="nav-memory"><Database size={15} /> <span className="fill">{t('memoryShort')}</span></button>
                <button role="menuitem" onClick={() => navigateOverlay('routines')} data-testid="nav-routines"><Activity size={15} /> <span className="fill">{t('allRoutines')}</span></button>
                <div className="kb-menu-sep" />
                <button role="menuitem" onClick={() => navigateOverlay('browser')} data-testid="nav-browser"><PanelLeft size={15} /> <span className="fill">{t('browserWorkspaceItem')}</span></button>
                <button role="menuitem" onClick={() => navigateOverlay('terminal')} data-testid="nav-terminal"><Terminal size={15} /> <span className="fill">{t('terminalItem')}</span></button>
                <button role="menuitem" onClick={() => navigateOverlay('cu')} data-testid="nav-cu"><Cpu size={15} /> <span className="fill">{t('computerUseNative')}</span></button>
                <div className="kb-menu-sep" />
                <button role="menuitem" onClick={() => { setAccountOpen(false); openSettings(); }} data-testid="open-settings-item"><Settings2 size={15} /> <span className="fill">{t('settings')}</span> <kbd className="menu-kbd mono">⌘,</kbd></button>
                <div className="kb-menu-sep" />
                {securityState?.emergencyStopped ? (
                  <button role="menuitem" onClick={async () => { await api('securityResumeAfterStop'); await refreshAppState(); setAccountOpen(false); showToast(t('emergencyClearedToast')); }} data-testid="menu-resume-stop">
                    <ShieldAlert size={15} /> <span className="fill green">{t('resumeEmergencyStopMenu')}</span>
                  </button>
                ) : (
                  <button role="menuitem" onClick={async () => { await api('securityEmergencyStop', { reason: 'Account menu emergency stop' }); await refreshAppState(); setAccountOpen(false); showToast(t('emergencyEngagedToast')); }} data-testid="menu-emergency-stop">
                    <ShieldAlert size={15} /> <span className="fill red">{t('emergencyStopMenu')}</span>
                  </button>
                )}
              </FloatingMenu>
            )}
            </div>
          </>
        ) : (
          <div className="kb-settings-foot-status">
            <span className={`kb-status-dot ${engineStatus?.authState === 'authenticated' ? 'ok' : ''}`} />
            <span className="small muted ellipsis">{engineStatus?.authState === 'authenticated' ? t('kimiConnected') : t('engineSetupShort')}</span>
          </div>
        )}
      </div>

      {contextMenu && (
        <FloatingMenu point={{ x: contextMenu.x, y: contextMenu.y }} className="kb-context-menu" onClose={() => setContextMenu(null)} testId="roster-context-menu">
            <button role="menuitem" onClick={() => void chooseItem(contextMenu.item)}><ChevronRight size={14} /> {t('openChat')}</button>
            <button role="menuitem" onClick={async () => {
              if (contextMenu.item.kind === 'bot') await api('agentUpdate', { agentId: contextMenu.item.agent.id, patch: { pinned: !contextMenu.item.pinned } });
              else await api('conversationUpdate', { conversationId: contextMenu.item.conv.id, patch: { pinned: !contextMenu.item.pinned } });
              await refreshProjectData();
              setContextMenu(null);
            }}>
              <Pin size={14} /> {contextMenu.item.pinned ? t('unpinAction') : t('pinAction')}
            </button>
            <button role="menuitem" onClick={() => {
              if (contextMenu.item.kind === 'bot') setRenameBot(contextMenu.item.agent); else setRenameConv(contextMenu.item.conv);
              setContextMenu(null);
            }}>
              <Pencil size={14} /> {t('renameAction')}
            </button>
            <button role="menuitem" onClick={() => moveItem(contextMenu.item, -1)}><ArrowUp size={14} /> {t('moveUpAction')}</button>
            <button role="menuitem" onClick={() => moveItem(contextMenu.item, 1)}><ArrowDown size={14} /> {t('moveDownAction')}</button>
            {contextMenu.item.kind === 'bot' ? (
              <>
                <button role="menuitem" onClick={() => { toggleHideBot(contextMenu.item.kind === 'bot' ? contextMenu.item.agent.id : ''); }}><EyeOff size={14} /> {t('hideFromSidebarMenu')}</button>
                <button role="menuitem" onClick={() => { setGroupModal({ preselectAgentId: contextMenu.item.kind === 'bot' ? contextMenu.item.agent.id : undefined }); setContextMenu(null); }}><Users size={14} /> {t('newGroupWithBot')}</button>
                <div className="kb-menu-sep" />
                <button role="menuitem" className="danger" onClick={() => { setDeleteBot(contextMenu.item.kind === 'bot' ? contextMenu.item.agent : null); setContextMenu(null); }}><Trash2 size={14} /> {t('deleteBotMenu')}</button>
              </>
            ) : (
              <button role="menuitem" className="danger" onClick={async () => { await api('conversationUpdate', { conversationId: contextMenu.item.kind === 'group' ? contextMenu.item.conv.id : '', patch: { archived: true } }); await refreshProjectData(); if (activeConversationId === (contextMenu.item.kind === 'group' ? contextMenu.item.conv.id : contextMenu.item.conversationId) && agents[0]) void openDirectWithAgent(agents[0].id); setContextMenu(null); }}><EyeOff size={14} /> {t('archiveGroupMenu')}</button>
            )}
        </FloatingMenu>
      )}

      {groupModal && <GroupModal initialMembers={groupModal.preselectAgentId ? [groupModal.preselectAgentId] : []} onClose={() => setGroupModal(null)} />}
      {renameBot && (
        <RenameModal
          title={t('renameBotTitle')}
          initial={renameBot.name}
          onClose={() => setRenameBot(null)}
          onSave={async (name) => { await api('agentUpdate', { agentId: renameBot.id, patch: { name } }); await refreshProjectData(); setRenameBot(null); }}
        />
      )}
      {renameConv && (
        <RenameModal
          title={t('renameGroupTitle')}
          initial={renameConv.title}
          onClose={() => setRenameConv(null)}
          onSave={async (title) => { await api('conversationUpdate', { conversationId: renameConv.id, patch: { title } }); await refreshProjectData(); setRenameConv(null); }}
        />
      )}
      <div
        className="kb-sidebar-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={'Resize sidebar'}
        data-testid="sidebar-resizer"
        onMouseDown={(e) => startSidebarResize(e, refreshSettings)}
      />

      {deleteBot && (
        <ConfirmModal
          title={t('deleteNamedTitle', { name: deleteBot.name })}
          body={t('deleteBotFullBody')}
          confirmLabel={t('deleteBotBtnLabel')}
          danger
          onConfirm={async () => {
            await api('agentDelete', { agentId: deleteBot.id, deleteProviderSessions: false });
            setDeleteBot(null);
            await refreshProjectData();
            showToast(t('botDeletedToast', { name: deleteBot.name }));
          }}
          onCancel={() => setDeleteBot(null)}
        />
      )}
    </aside>
  );

  async function addWorkspace(): Promise<void> {
    try {
      const created: Project | null = await api('projectCreate', {});
      if (created) {
        await refreshProjects();
        selectProject(created.id);
        showToast(t('workspaceAddedToast', { name: created.name }));
      }
    } catch (err) {
      showToast((err as Error).message);
    }
  }
}

export function GroupModal({ initialMembers, onClose }: { initialMembers: string[]; onClose: () => void }): React.ReactElement {
  const { projectId, agents, openConversation, refreshProjectData, showToast, t } = useApp();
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
      showToast(t('groupCreatedToast', { title: c.title }));
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t('newGroupChat')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>{t('cancelAction')}</button>
          <button className="btn btn-primary" disabled={busy || !title.trim() || selected.length < 2} onClick={() => void create()} data-testid="create-group-submit-btn">{t('createGroupBtn')}</button>
        </>
      }
    >
      <div className="form-grid-1" data-testid="group-modal">
        <label className="field-label">{t('groupNameLabel')}
          <input dir="auto" className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('groupNameRoomPh')} maxLength={120} data-testid="group-name-input" />
        </label>
        <div className="small muted">{t('chooseBotsHelp')}</div>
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
  const { t } = useApp();
  const [val, setVal] = useState(initial);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('cancelAction')}</button><button className="btn btn-primary" disabled={busy || !val.trim()} onClick={async () => { setBusy(true); try { await onSave(val.trim()); } finally { setBusy(false); } }}>{t('saveAction')}</button></>}>
      <label className="field-label">{t('nameLabelField')}
        <input dir="auto" className="input" value={val} onChange={(e) => setVal(e.target.value)} maxLength={120} autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && val.trim()) void onSave(val.trim()); }} />
      </label>
    </Modal>
  );
}


function RailSidebar({ items }: { items: RosterItem[] }): React.ReactElement {
  const app = useApp();
  const { openPlugins, t, openConversation, openDirectWithAgent, activeConversationId } = app;
  const [railNewOpen, setRailNewOpen] = useState(false);
  const [railAccOpen, setRailAccOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const newBtnRef = useRef<HTMLButtonElement>(null);
  const accBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setRailNewOpen(false); setRailAccOpen(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openRailItem = async (it: (typeof items)[number]) => {
    app.setPanel(null);
    if (it.kind === 'bot' && it.agent) {
      if (it.conversationId) openConversation(it.conversationId);
      else await openDirectWithAgent(it.agent.id);
    } else if (it.kind === 'group' && it.conv) {
      openConversation(it.conv.id);
    }
  };

  return (
    <div className="kb-rail-inner" data-testid="sidebar-rail">
      <div className="kb-rail-avatars" data-testid="rail-agent-list">
        {items.map((it) => {
          const selected = it.kind === 'bot' ? Boolean(it.conversationId && it.conversationId === activeConversationId) : Boolean(it.conv && it.conv.id === activeConversationId);
          return (
            <button
              key={it.key}
              type="button"
              className={`kb-rail-avatar-btn ${selected ? 'active' : ''}`}
              title={it.name}
              aria-label={it.name}
              onClick={() => void openRailItem(it)}
              data-testid="sidebar-rail-avatar"
            >
              <BotAvatar
                agent={it.kind === 'bot' ? (it.agent ?? null) : null}
                seed={it.kind === 'group' ? it.conv?.id : undefined}
                group={it.kind === 'group'}
                size={36}
              />
            </button>
          );
        })}
      </div>

      <div className="kb-rail-bottom">
        <button
          ref={newBtnRef}
          type="button"
          className={`kb-rail-icon-btn ${railNewOpen ? 'active' : ''}`}
          onClick={() => {
            setRailNewOpen((v) => !v);
            setRailAccOpen(false);
          }}
          title={t('newBotOrGroup')}
          aria-label={t('newBotOrGroup')}
          data-testid="new-agent-btn"
        >
          <Plus size={20} />
        </button>
        <button
          type="button"
          className="kb-rail-icon-btn"
          onClick={() => app.setQuickSwitchOpen(true)}
          title={t('globalSearchAction')}
          aria-label={t('searchAction')}
          data-testid="rail-search-btn"
        >
          <Search size={17} />
        </button>
        <button
          type="button"
          className={`kb-rail-icon-btn ${app.activeView === 'insights' ? 'active' : ''}`}
          onClick={() => app.navigate('insights')}
          title={t('insightsLabel')}
          aria-label={t('insightsLabel')}
          data-testid="rail-insights-btn"
        >
          <BarChart3 size={18} />
        </button>
        <button
          type="button"
          className={`kb-rail-icon-btn ${app.activeView === 'plugins' ? 'active' : ''}`}
          onClick={() => openPlugins('discover')}
          title={t('pluginsLabel')}
          aria-label={t('pluginsLabel')}
          data-testid="rail-plugins-btn"
        >
          <Plug size={18} />
        </button>

        <div style={{ position: 'relative' }}>
          <button
            ref={accBtnRef}
            type="button"
            className="kb-rail-avatar-account"
            onClick={() => { setRailAccOpen((v) => !v); setRailNewOpen(false); }}
            aria-expanded={railAccOpen}
            aria-label={'Workspace menu'}
            data-testid="account-menu-btn"
          >
            <span className="kb-user-avatar">{((app.project?.name || 'K').slice(0, 2)).toUpperCase()}</span>
          </button>
          {railAccOpen && (
            <FloatingMenu anchorRef={accBtnRef} placement="right" className="kb-account-menu kb-rail-menu" onClose={() => setRailAccOpen(false)} testId="account-menu" style={{ width: 248, minWidth: 248 }} autoFocus={false}>
              <button role="menuitem" onClick={() => { setRailAccOpen(false); app.openSettings(); }} data-testid="open-settings-item"><Settings2 size={15} /> <span className="fill">{t('settings')}</span> <kbd className="menu-kbd mono">⌘,</kbd></button>
              <button role="menuitem" onClick={() => { setRailAccOpen(false); app.navigate('tasks'); }} data-testid="nav-tasks"><ListChecks size={15} /> <span className="fill">{t('tasksShort')}</span></button>
              <button role="menuitem" onClick={() => { setRailAccOpen(false); app.navigate('memory'); }} data-testid="nav-memory"><Database size={15} /> <span className="fill">{t('memoryShort')}</span></button>
            </FloatingMenu>
          )}
        </div>
      </div>

      {railNewOpen && (
        <FloatingMenu anchorRef={newBtnRef} placement="right" className="kb-menu-pop" onClose={() => setRailNewOpen(false)} style={{ minWidth: 210 }}>
          <button role="menuitem" onClick={() => { setRailNewOpen(false); app.setAgentModal({ open: true, agent: null }); }} data-testid="create-bot-menu-btn">
            <BotAvatar size={20} seed="new" showPresence={false} /> <span className="fill">{t('newBot')}</span>
          </button>
          <button role="menuitem" onClick={() => { setRailNewOpen(false); setGroupOpen(true); }} data-testid="create-group-menu-btn">
            <Users size={15} /> <span className="fill">{t('newGroupChat')}</span>
          </button>
        </FloatingMenu>
      )}
      {groupOpen && <GroupModal initialMembers={[]} onClose={() => setGroupOpen(false)} />}
    </div>
  );
}

function startSidebarResize(e: React.MouseEvent, refreshSettings: () => Promise<void>): void {
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const appEl = document.querySelector<HTMLElement>('.kb-app');
  const csW = appEl ? parseFloat(getComputedStyle(appEl).getPropertyValue('--sidebar-w')) : NaN;
  const startW = !Number.isNaN(csW) ? csW : 272;
  let latest = startW;
  const onMove = (ev: MouseEvent) => {
    latest = Math.max(232, Math.min(360, Math.round(startW + (ev.clientX - startX))));
    if (appEl) appEl.style.setProperty('--sidebar-w', `${latest}px`);
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    if (appEl) appEl.classList.remove('sidebar-resizing');
    document.body.style.cursor = '';
    void api('settingsUpdate', { patch: { sidebarWidth: latest } }).then(() => refreshSettings()).catch(() => undefined);
  };
  if (appEl) appEl.classList.add('sidebar-resizing');
  document.body.style.cursor = 'col-resize';
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}
