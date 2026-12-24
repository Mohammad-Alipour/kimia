import React, { useRef, useState } from 'react';
import { MessageSquare, Plus, Search, Settings2, FolderPlus, Hash, Pin, Bot, CheckSquare, Clock, Brain, Globe, TerminalSquare, Plug, Monitor, Settings } from 'lucide-react';
import type { Agent, Conversation } from '../types.js';
import { api } from '../api.js';
import { GeometricAvatar, LogoMark, StatusDot, Modal } from './common.js';
import { useApp, type ViewKey } from '../store.js';
import { en } from '../i18n.js';

export function Sidebar(): React.ReactElement {
  const {
    projects,
    projectId,
    project,
    agents,
    conversations,
    activeConversationId,
    activeView,
    navigate,
    selectProject,
    openConversation,
    openDirectWithAgent,
    pendingApprovals,
    tasks,
    routines,
    engineStatus,
    securityState,
    settings,
    setAgentModal,
    showToast,
    refreshProjects,
    refreshProjectData,
  } = useApp();

  const [query, setQuery] = useState('');
  const [groupModal, setGroupModal] = useState(false);
  const [groupTitle, setGroupTitle] = useState('');
  const [groupSelected, setGroupSelected] = useState<string[]>([]);
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false);
  const [editingAgentMenu, setEditingAgentMenu] = useState<string | null>(null);
  const [width, setWidth] = useState(settings.sidebarWidth || 272);
  const widthRef = useRef(width);
  widthRef.current = width;

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = widthRef.current;
    const onMove = (ev: MouseEvent) => {
      const w = Math.max(220, Math.min(420, startW + (ev.clientX - startX)));
      widthRef.current = w;
      setWidth(w);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      void api('settingsUpdate', { patch: { sidebarWidth: widthRef.current } }).catch(() => undefined);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const q = query.trim().toLowerCase();
  const filteredAgents = agents.filter((a) => !q || a.name.toLowerCase().includes(q) || a.role.toLowerCase().includes(q));
  const nonArchivedChats = conversations.filter((c) => (c.kind === 'group' || c.kind === 'direct') && !c.archivedAt);
  const groupChats = nonArchivedChats.filter((c) => c.kind === 'group' && (!q || c.title.toLowerCase().includes(q)));
  const pinnedChats = nonArchivedChats.filter((c) => c.pinned && (!q || c.title.toLowerCase().includes(q)));

  const tasksCount = tasks.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status)).length;

  const navItem = (key: ViewKey, label: string, badgeCount?: number, icon?: React.ReactNode) => (
    <button key={key} className={`nav-item ${activeView === key ? 'active' : ''}`} onClick={() => navigate(key)} data-testid={`nav-${key}`}>
      {icon ?? <MessageSquare size={15} />}
      <span className="nav-item-label">{label}</span>
      {badgeCount !== undefined && badgeCount > 0 && <span className="count-pill">{badgeCount}</span>}
    </button>
  );

  const createProjectFlow = async () => {
    try {
      const created = await api('projectCreate', {});
      if (created && created.id) {
        await refreshProjects();
        selectProject(created.id);
        showToast(`Added workspace ${created.name}`);
      }
    } catch (err) {
      showToast(`Add project failed: ${(err as Error).message}`);
    }
  };

  const createGroup = async () => {
    if (!projectId || groupSelected.length < 2) {
      showToast('Select at least 2 agents for a group channel.');
      return;
    }
    try {
      const conv = await api('conversationCreate', {
        projectId,
        kind: 'group',
        agentIds: groupSelected,
        title: groupTitle.trim() || groupSelected.map((id) => agents.find((a) => a.id === id)?.name ?? '').join(' + '),
      });
      setGroupModal(false);
      setGroupTitle('');
      setGroupSelected([]);
      await refreshProjectData();
      openConversation(conv.id);
    } catch (err) {
      showToast(`Create group failed: ${(err as Error).message}`);
    }
  };

  return (
    <aside className="sidebar" style={{ width }} data-testid="sidebar">
      <div className="sidebar-top titlebar-drag">
        <div className="brand-row">
          <LogoMark size={28} />
          <div>
            <div>{en.appName}</div>
            <div className="brand-sub" style={{ marginLeft: 0 }}>
              {en.tagline}
            </div>
          </div>
        </div>

        <div className="project-select-row">
          {projects.length > 0 ? (
            <select className="select" value={projectId ?? ''} onChange={(e) => selectProject(e.target.value)} aria-label="Active project" data-testid="project-select">
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="small muted" style={{ padding: '6px 2px' }}>
              No workspace yet
            </div>
          )}
          {project && (
            <button className="icon-btn" title="Workspace settings & repositories" onClick={() => setProjectSettingsOpen(true)}>
              <Settings2 size={15} />
            </button>
          )}
          <button className="icon-btn" title={en.addProject} onClick={() => void createProjectFlow()} aria-label="Add project" data-testid="add-project-btn">
            <FolderPlus size={15} />
          </button>
        </div>
      </div>

      <div className="row" style={{ padding: '4px 12px 2px', gap: 6 }}>
        <button className="btn btn-sm grow" onClick={() => setAgentModal({ open: true, agent: null })} data-testid="new-agent-btn">
          <Plus size={13} /> {en.newAgent}
        </button>
        <button className="btn btn-sm" disabled={agents.length < 2} title={agents.length < 2 ? 'Create at least 2 agents to start a group' : 'New group channel'} onClick={() => { setGroupSelected(agents.slice(0, 2).map((a) => a.id)); setGroupModal(true); }}>
          <Hash size={13} /> Group
        </button>
      </div>

      <div className="sidebar-search">
        <div className="row" style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '0 8px' }}>
          <Search size={13} className="muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter… (⌘K)"
            style={{ border: 'none', background: 'transparent', outline: 'none', padding: '6px 4px', width: '100%', fontSize: 12.5 }}
            aria-label="Filter sidebar"
          />
        </div>
      </div>

      <div className="sidebar-scroll">
        {pinnedChats.length > 0 && (
          <>
            <div className="sidebar-section-label">
              <span>{en.pinned}</span>
              <Pin size={11} />
            </div>
            {pinnedChats.map((c) => (
              <ConversationRow key={c.id} c={c} active={activeView === 'chat' && activeConversationId === c.id} onClick={() => openConversation(c.id)} agents={agents} />
            ))}
          </>
        )}

        <div className="sidebar-section-label">
          <span>Agents ({filteredAgents.length})</span>
        </div>
        {filteredAgents.map((a) => {
          const dm = nonArchivedChats.find((c) => c.kind === 'direct' && c.primaryAgentId === a.id && c.agentIds.length === 1);
          const isActive = Boolean(dm && activeView === 'chat' && activeConversationId === dm.id);
          return (
            <div key={a.id} style={{ position: 'relative' }}>
              <button className={`nav-item ${isActive ? 'active' : ''}`} onClick={() => void openDirectWithAgent(a.id)} data-testid={`agent-row-${a.name.replace(/\s+/g, '-')}`}>
                <GeometricAvatar seed={a.avatarSeed} name={a.name} size={26} />
                <div className="nav-item-label">
                  <div className="truncate">{a.name}</div>
                  <div className="nav-item-sub truncate">{a.status === 'idle' ? a.role : a.status.replace('_', ' ')}</div>
                </div>
                <StatusDot status={a.status} />
              </button>
              <button
                className="icon-btn"
                style={{ position: 'absolute', right: 24, top: 3, width: 22, height: 22 }}
                aria-label={`Actions for ${a.name}`}
                onClick={() => setEditingAgentMenu(editingAgentMenu === a.id ? null : a.id)}
              >
                ⋯
              </button>
              {editingAgentMenu === a.id && (
                <div
                  className="card"
                  style={{ position: 'absolute', right: 10, marginTop: 0, top: 30, zIndex: 60, width: 190, padding: 6, boxShadow: 'var(--shadow)' }}
                  onMouseLeave={() => setEditingAgentMenu(null)}
                >
                  <button className="nav-item" style={{ width: '100%', margin: 0 }} onClick={() => { setAgentModal({ open: true, agent: a }); setEditingAgentMenu(null); }}>
                    Edit profile & scope
                  </button>
                  <button
                    className="nav-item"
                    style={{ width: '100%', margin: 0 }}
                    onClick={async () => {
                      await api('agentUpdate', { agentId: a.id, patch: { pinned: !a.pinned } });
                      await refreshProjectData();
                      setEditingAgentMenu(null);
                    }}
                  >
                    {a.pinned ? 'Unpin agent' : 'Pin agent'}
                  </button>
                  <button
                    className="nav-item"
                    style={{ width: '100%', margin: 0 }}
                    onClick={async () => {
                      try {
                        await api('agentDelete', { agentId: a.id, deleteProviderSessions: false });
                        await refreshProjectData();
                        setEditingAgentMenu(null);
                        showToast('Teammate removed; chat history archived');
                      } catch (err) {
                        showToast(`Delete failed: ${(err as Error).message}`);
                      }
                    }}
                  >
                    Remove teammate (archive chats)
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {groupChats.length > 0 && (
          <>
            <div className="sidebar-section-label">
              <span>{en.groups}</span>
            </div>
            {groupChats.map((c) => (
              <ConversationRow key={c.id} c={c} active={activeView === 'chat' && activeConversationId === c.id} onClick={() => openConversation(c.id)} agents={agents} />
            ))}
          </>
        )}

        <div className="sidebar-section-label">
          <span>{en.workspace}</span>
        </div>
        {navItem('tasks', en.views.tasks, tasksCount, <CheckSquare size={15} />)}
        {navItem('approvals', en.views.approvals, pendingApprovals.length, <Bot size={15} />)}
        {navItem('routines', `${en.views.routines}${routines.filter((r) => r.enabled).length ? ` (${routines.filter((r) => r.enabled).length})` : ''}`, undefined, <Clock size={15} />)}
        {navItem('memory', en.views.memory, undefined, <Brain size={15} />)}

        <div className="sidebar-section-label">
          <span>{en.integrations}</span>
        </div>
        {navItem('browser', en.views.browser, undefined, <Globe size={15} />)}
        {navItem('terminal', en.views.terminal, undefined, <TerminalSquare size={15} />)}
        {navItem('tools', en.views.tools, undefined, <Plug size={15} />)}
        {navItem('cu', en.views.cu, undefined, <Monitor size={15} />)}

        {navItem('settings', en.views.settings, undefined, <Settings size={15} />)}
      </div>

      <div className="sidebar-bottom">
        {securityState?.emergencyStopped ? (
          <button className="badge danger" style={{ width: '100%', justifyContent: 'center', padding: '5px 8px' }} onClick={() => navigate('approvals')}>
            Emergency stop active — Resume
          </button>
        ) : (
          <button className="nav-item" style={{ width: '100%', margin: 0 }} onClick={() => navigate('settings')} data-testid="sidebar-engine-status">
            <StatusDot status={!engineStatus?.checkedAt || engineStatus.authState === 'checking' ? 'working' : engineStatus?.authState === 'authenticated' && engineStatus.detected ? 'working' : engineStatus?.detected ? 'needs_you' : 'unavailable'} />
            <div className="nav-item-label">
              <div className="truncate small">{!engineStatus?.checkedAt || engineStatus.authState === 'checking' ? 'Checking Kimi engine…' : engineStatus?.detected ? `Kimi CLI ${engineStatus.version ?? ''}` : 'Kimi CLI not found'}</div>
              <div className="nav-item-sub">
                {!engineStatus?.checkedAt || engineStatus.authState === 'checking' ? 'Probing CLI & capabilities…' : engineStatus?.authState === 'authenticated' ? 'Connected · Always Ask' : engineStatus?.authState === 'auth_required' ? 'Sign-in required' : 'Setup needed'}
              </div>
            </div>
          </button>
        )}
      </div>

      <div className="sidebar-resize-handle" onMouseDown={startResize} />

      {groupModal && (
        <Modal
          title="Create group channel"
          onClose={() => setGroupModal(false)}
          footer={
            <>
              <button className="btn" onClick={() => setGroupModal(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => void createGroup()}>
                Create group
              </button>
            </>
          }
        >
          <div className="form-grid-1">
            <div>
              <label className="field-label">Channel name (optional)</label>
              <input className="input" value={groupTitle} onChange={(e) => setGroupTitle(e.target.value)} placeholder="Engineering team" />
            </div>
            <div>
              <div className="field-label">Members (select 2+; members only speak when @mentioned or delegated)</div>
              {agents.map((a) => (
                <label key={a.id} className="check-row" style={{ padding: '5px 0' }}>
                  <input
                    type="checkbox"
                    checked={groupSelected.includes(a.id)}
                    onChange={(e) => setGroupSelected((prev) => (e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id)))}
                  />
                  <GeometricAvatar seed={a.avatarSeed} size={22} />
                  {a.name} <span className="muted small">({a.role})</span>
                </label>
              ))}
            </div>
          </div>
        </Modal>
      )}

      {projectSettingsOpen && project && <ProjectSettingsModal onClose={() => setProjectSettingsOpen(false)} />}
    </aside>
  );
}

function ConversationRow({ c, active, onClick, agents }: { c: Conversation; active: boolean; onClick: () => void; agents: Agent[] }): React.ReactElement {
  const firstAgent = agents.find((a) => a.id === c.primaryAgentId);
  return (
    <button className={`nav-item ${active ? 'active' : ''}`} onClick={onClick} data-testid={`conversation-${c.id}`}>
      {c.kind === 'group' ? <Hash size={15} className="muted" /> : <GeometricAvatar seed={firstAgent?.avatarSeed ?? c.id} size={22} />}
      <div className="nav-item-label">
        <div className="truncate">{c.title}</div>
        {c.kind === 'group' && <div className="nav-item-sub">{c.agentIds.length} members</div>}
      </div>
    </button>
  );
}

function ProjectSettingsModal({ onClose }: { onClose: () => void }): React.ReactElement {
  const { project, refreshProjects, refreshProjectData, showToast } = useApp();
  const [name, setName] = useState(project?.name ?? '');
  const [rules, setRules] = useState(project?.rules ?? '');
  const [concurrency, setConcurrency] = useState(project?.policy.concurrencyLimit ?? 2);

  if (!project) return <></>;

  const save = async () => {
    await api('projectUpdate', { projectId: project.id, patch: { name: name.trim() || project.name, rules, policy: { concurrencyLimit: concurrency } } });
    await refreshProjects();
    await refreshProjectData();
    showToast('Workspace updated');
    onClose();
  };

  const addRepo = async () => {
    try {
      const r = await api('repoAdd', { projectId: project.id });
      if (r) {
        await refreshProjects();
        await refreshProjectData();
        showToast('Repository added');
      }
    } catch (err) {
      showToast(`Add repo failed: ${(err as Error).message}`);
    }
  };

  return (
    <Modal
      title={`Workspace: ${project.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn btn-primary" onClick={() => void save()}>
            Save
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <div>
          <label className="field-label">Project name</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="field-label">Workspace rules injected into teammate context</label>
          <textarea className="textarea" rows={4} value={rules} onChange={(e) => setRules(e.target.value)} placeholder="Conventions, test commands, boundaries…" />
        </div>
        <div>
          <label className="field-label">Project concurrency preference (global cap applies)</label>
          <select className="select" value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))}>
            {[1, 2, 3, 4, 6].map((n) => (
              <option key={n} value={n}>
                {n} concurrent task(s)
              </option>
            ))}
          </select>
        </div>
        <div>
          <div className="row space-between mb-8">
            <span className="field-label" style={{ margin: 0 }}>
              Repositories & folders
            </span>
            <button className="btn btn-sm" onClick={() => void addRepo()}>
              <FolderPlus size={13} /> Add repository
            </button>
          </div>
          {project.repos.map((r) => (
            <div key={r.id} className="row space-between list-item-row" style={{ cursor: 'default' }}>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="mono truncate">{r.canonicalPath}</div>
                <div className="small muted">
                  {r.isGit ? `Git · branch ${r.branch ?? 'unknown'}${r.remoteUrl ? ` · ${r.remoteUrl}` : ''}` : 'Plain folder (no git)'}
                </div>
              </div>
              {project.repos.length > 1 && (
                <button
                  className="btn btn-sm btn-danger"
                  onClick={async () => {
                    await api('repoRemove', { repoId: r.id });
                    await refreshProjects();
                  }}
                >
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
