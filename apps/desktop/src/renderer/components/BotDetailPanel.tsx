import React, { useEffect, useState } from 'react';
import {
  X, Settings2, ChevronsRight, Clock3, Maximize2, Plus, ShieldCheck, Layers3, ChevronRight, BookOpen,
  PenTool, Pin, Archive, Monitor, ExternalLink, Plug, Sparkles, GitBranch, FolderOpen,
} from 'lucide-react';
import type { Agent, BrowserTabInfo, MemoryEntry, McpServerDef, SkillInfo } from '../types.js';
import { api, fmtDateTime, statusLabel } from '../api.js';
import { Modal, StatusBadge } from './common.js';
import { BotAvatar } from './BotAvatar.js';
import { WorkspaceFilesPanel, GitWorktreePanel } from './Inspector.js';
import { useApp } from '../store.js';
import { bi } from '../i18n.js';

export function BotDetailPanel(): React.ReactElement | null {
  const { panel, project, agents, conversations, activeConversationId, navigate } = useApp();
  if (!panel || !project) return null;

  const activeConv = conversations.find((c) => c.id === activeConversationId) ?? null;
  const isGroup = activeConv?.kind === 'group';
  const bot: Agent | null = !isGroup && activeConv
    ? (agents.find((a) => a.id === (activeConv.primaryAgentId ?? activeConv.agentIds[0])) ?? agents[0] ?? null)
    : !isGroup ? (agents[0] ?? null) : null;

  if (panel === 'plugins') return <PluginsPanel projectId={project.id} onOpenManager={() => navigate('tools')} />;

  if (panel === 'computer') {
    if (isGroup) return <GroupProfilePanel convId={activeConv!.id} />;
    if (!bot) return null;
    return <ComputerPanel bot={bot} projectId={project.id} />;
  }

  // profile
  if (isGroup && activeConv) return <GroupProfilePanel convId={activeConv.id} />;
  if (!bot) return null;
  return <BotProfilePanel bot={bot} />;
}

function PanelTopBar({ title, right, onClose }: { title: string; right?: React.ReactNode; onClose: () => void }): React.ReactElement {
  const __lang = useApp().lang;
  return (
    <div className="kb-panel-header">
      <span className="fill">{title}</span>
      {right}
      <button className="kb-icon-btn" onClick={onClose} aria-label={bi(__lang, 'Close panel', 'بستن پنل')} data-testid="close-detail-panel-btn"><X size={17} /></button>
    </div>
  );
}

// ---------------------------------------------------------------- Computer panel

function ComputerPanel({ bot, projectId }: { bot: Agent; projectId: string }): React.ReactElement {
  const __lang = useApp().lang;
  const { setPanel, navigate, showToast, browserTabs, securityState } = useApp();
  const [selectedTabId, setSelectedTabId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [viewMode, setViewMode] = useState<'snapshot' | 'live'>('snapshot');
  const [snapshotImg, setSnapshotImg] = useState<string | null>(null);
  const slotRef = React.useRef<HTMLDivElement>(null);

  const projectTabs = browserTabs.filter((t) => t.projectId === projectId);
  const current: BrowserTabInfo | undefined = projectTabs.find((t) => t.id === selectedTabId) ?? projectTabs[0];

  useEffect(() => {
    if (current) {
      setSelectedTabId(current.id);
      void api('browserTabActivate', { tabId: current.id }).catch(() => undefined);
    }
  }, [current?.id]);

  // Capture real screenshots for snapshot mode; attach native WebContentsView only in Live view mode.
  useEffect(() => {
    if (!current || viewMode !== 'snapshot') { setSnapshotImg(null); return; }
    let active = true;
    const grab = async () => {
      try {
        const r = await api('browserScreenshot', { tabId: current.id });
        if (active && r?.dataUrl) setSnapshotImg(r.dataUrl);
      } catch { /* keep previous frame */ }
    };
    void grab();
    const t = setInterval(() => void grab(), 4000);
    return () => { active = false; clearInterval(t); };
  }, [current?.id, current?.url, current?.loading, viewMode]);

  useEffect(() => {
    let raf = 0;
    const update = () => {
      const el = slotRef.current;
      if (!el || !current || viewMode !== 'live') {
        void api('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
        return;
      }
      const r = el.getBoundingClientRect();
      void api('browserSetBounds', { x: r.left, y: r.top, width: r.width, height: r.height, visible: r.width > 10 && r.height > 10 }).catch(() => undefined);
    };
    update();
    const timer = setTimeout(update, 120);
    const ro = new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update); });
    if (slotRef.current) ro.observe(slotRef.current);
    window.addEventListener('resize', update);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', update);
      void api('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
    };
  }, [current?.id, viewMode]);

  const openSession = async () => {
    setStarting(true);
    try {
      const opened = await api('browserTabOpen', { projectId, url: 'about:blank', activate: true });
      setSelectedTabId(opened.id);
      await api('browserReleaseLease', { tabId: opened.id, agentId: bot.id });
    } catch (err) {
      showToast(`Could not open browser session: ${(err as Error).message}`);
    } finally {
      setStarting(false);
    }
  };

  const takeControl = async () => {
    if (!current) return;
    try {
      setViewMode('live');
      await api('browserTakeOver', { tabId: current.id });
      showToast('You have control of this browser session — interact directly in the live view.');
    } catch (err) { showToast((err as Error).message); }
  };

  const handBack = async () => {
    if (!current) return;
    try {
      await api('browserReleaseLease', { tabId: current.id, agentId: bot.id });
      showToast(`Browser session handed back to ${bot.name}.`);
    } catch (err) { showToast((err as Error).message); }
  };

  const userInControl = !current || current.controller === 'user';

  return (
    <aside className="kb-detail-panel" aria-label="Agent computer" data-testid="computer-panel">
      <div className="kb-panel-header">
        <span className="fill" />
        <button className="kb-icon-btn" onClick={() => setPanel('profile')} aria-label={bi(__lang, 'Bot settings', 'تنظیمات ایجنت')}><Settings2 size={16} /></button>
        <button className="kb-icon-btn" onClick={() => setPanel(null)} aria-label={bi(__lang, 'Close computer', 'بستن نمای رایانه')} data-testid="close-computer-btn"><ChevronsRight size={17} /></button>
      </div>
      <div className="kb-panel-body">
        <div className="kb-computer-preview" data-testid="computer-preview">
          {current ? (
            <>
              <div className="kb-screen-mode-bar">
                <button className={viewMode === 'snapshot' ? 'active' : ''} onClick={() => setViewMode('snapshot')}>{bi(__lang, 'Snapshot', 'تصویر لحظه\u200cای')}</button>
                <button className={viewMode === 'live' ? 'active' : ''} onClick={() => setViewMode('live')} data-testid="computer-live-view-btn">{bi(__lang, 'Live view', 'نمای زنده')}</button>
              </div>
              <div className="kb-screen-slot" ref={slotRef} data-testid="computer-screen-slot">
                {viewMode === 'snapshot' && (snapshotImg ? (
                  <img src={snapshotImg} className="kb-screen-img" alt={`${bot.name} screen snapshot`} onClick={() => setViewMode('live')} title="Click to switch to live interactive view" />
                ) : <div className="kb-screen-empty"><Monitor size={22} /><p>{bi(__lang, 'Capturing screen…', 'در حال گرفتن تصویر صفحه…')}</p></div>)}
              </div>
              <div className="kb-screen-meta">
                <span className="small muted ellipsis">{bot.name}&apos;s screen · {current.url === 'about:blank' ? 'New tab' : safeHost(current.url)}</span>
                <StatusBadge status={current.controller === 'agent' ? 'agent control' : 'your control'} />
              </div>
            </>
          ) : (
            <div className="kb-screen-empty" ref={slotRef}>
              <Monitor size={26} />
              <p>No browser session is open for this workspace yet.</p>
              <button className="btn btn-sm btn-primary" disabled={starting} onClick={() => void openSession()} data-testid="open-bot-browser-btn">
                {starting ? 'Opening…' : `Open ${bot.name}'s browser`}
              </button>
            </div>
          )}
        </div>
        {current && (
          <div className="kb-computer-actions">
            <div className="kb-control-label">{userInControl ? 'You have control' : `${bot.name} has control`}</div>
            <div className="row" style={{ justifyContent: 'center', gap: 7 }}>
              {userInControl ? (
                <button className="btn btn-soft btn-sm" onClick={() => void handBack()} disabled={securityState?.emergencyStopped} data-testid="hand-back-btn">
                  <Monitor size={13} /> Hand back to {bot.name}
                </button>
              ) : (
                <button className="btn btn-soft btn-sm" onClick={() => void takeControl()} data-testid="take-control-btn">
                  <Maximize2 size={13} /> Take control
                </button>
              )}
              <button className="btn btn-sm" onClick={() => navigate('browser')} title="Open full browser workspace"><ExternalLink size={13} /></button>
            </div>
            <div className="kb-computer-note">Runs in isolated sandboxed Chromium view (no Node or app IPC). Desktop-wide mouse/keyboard control is not exposed as an untargeted tool.</div>
          </div>
        )}
        <BotRoutinesSection agentId={bot.id} compact />
        <section className="kb-panel-section">
          <button type="button" className="kb-line-item" onClick={() => navigate('cu')}>
            <span className="ic"><CpuIcon /></span>
            <span className="fill"><b>{bi(__lang, 'Native desktop control', 'کنترل بومی دسکتاپ')}</b><small>{bi(__lang, 'Target-locked window lease, off until granted in System Settings', 'دسترسی قفل\u200cشده به پنجره هدف؛ تا زمان اجازه در تنظیمات سیستم خاموش است')}</small></span>
            <ChevronRight size={15} />
          </button>
        </section>
      </div>
    </aside>
  );
}

function CpuIcon(): React.ReactElement {
  return <Monitor size={15} />;
}

function safeHost(u: string): string {
  try { return new URL(u).host || u; } catch { return u; }
}

// ---------------------------------------------------------------- Bot profile panel

export function BotProfilePanel({ bot }: { bot: Agent }): React.ReactElement {
  const __lang = useApp().lang;
  const { setPanel, setProfileTab, profileTab, setAgentModal, showToast, refreshProjectData, activeConversationId, project } = useApp();
  const tabs = ['Overview', 'Memory', 'Routines', 'Files'];
  const [memoryItems, setMemoryItems] = useState<MemoryEntry[]>([]);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [addMemOpen, setAddMemOpen] = useState(false);
  const [memBody, setMemBody] = useState('');
  const [gitOpen, setGitOpen] = useState(false);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [mcp, setMcp] = useState<McpServerDef[]>([]);

  useEffect(() => {
    if (profileTab !== 'Overview') return;
    void api('skillsList', { projectId: bot.projectId }).then((s: SkillInfo[]) => setSkills(s.filter((x) => x.reviewState !== 'staged' || x.enabledScopes.length > 0))).catch(() => undefined);
    void api('mcpList', { projectId: bot.projectId }).then(setMcp).catch(() => undefined);
  }, [profileTab, bot.projectId]);

  useEffect(() => {
    if (profileTab !== 'Memory') return;
    void loadMem();
  }, [profileTab, bot.id]);

  const loadMem = async () => {
    const list = await api('memoryList', { projectId: bot.projectId });
    setMemoryItems((list as MemoryEntry[]).filter((m) => (m.ownerType === 'agent' && m.ownerId === bot.id) || (m.ownerType === 'project' && m.visibility === 'project')));
  };

  return (
    <aside className="kb-detail-panel" aria-label="Bot details" data-testid="bot-profile-panel">
      <PanelTopBar title={bi(__lang, 'Bot profile', 'پروفایل ایجنت')} onClose={() => setPanel(null)} />
      <div className="kb-panel-body">
        <div className="kb-profile-card">
          <BotAvatar agent={bot} size={56} />
          <h2>{bot.name}</h2>
          <p>{statusLabel(bot.role.replace('-', ' '))}</p>
          <div className="kb-profile-actions">
            <button className="btn btn-soft btn-sm" onClick={() => setAgentModal({ open: true, agent: bot })} data-testid="edit-profile-btn"><PenTool size={12} />{bi(__lang, 'Edit profile', 'ویرایش پروفایل')}</button>
            <button className="btn btn-soft btn-sm" onClick={async () => { await api('agentUpdate', { agentId: bot.id, patch: { pinned: !bot.pinned } }); await refreshProjectData(); showToast(bot.pinned ? 'Unpinned' : 'Pinned to top of roster'); }} data-testid="pin-bot-btn">
              <Pin size={12} /> {bot.pinned ? 'Unpin' : 'Pin'}
            </button>
          </div>
        </div>
        <div className="kb-panel-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} role="tab" aria-selected={profileTab === t} className={profileTab === t ? 'active' : ''} onClick={() => setProfileTab(t)} data-testid={`profile-tab-${t.toLowerCase()}`}>{profileTabLabel(t, __lang)}</button>
          ))}
        </div>

        {profileTab === 'Overview' && (
          <>
            <section className="kb-panel-section">
              <h2>{bi(__lang, 'Role & responsibilities', 'نقش و مسئولیت\u200cها')}</h2>
              <p className="kb-body-muted" dir="auto">{bot.instructions || 'No custom standing instructions.'}</p>
            </section>
            <section className="kb-panel-section">
              <h2>{bi(__lang, 'Access', 'دسترسی')}</h2>
              <button className="kb-line-item" onClick={() => setPolicyOpen(true)} data-testid="policy-row-btn">
                <span className="ic"><ShieldCheck size={15} /></span>
                <span className="fill"><b>{bi(__lang, 'Approval policy', 'سیاست تأیید')}</b><small>{bot.modePref === 'plan' ? 'Plan mode (read-only planning)' : 'Ask before acting (Default mode)'}</small></span>
                <ChevronRight size={14} />
              </button>
              <button className="kb-line-item" onClick={() => setPanel('plugins')} data-testid="connected-tools-row-btn">
                <span className="ic"><Layers3 size={15} /></span>
                <span className="fill"><b>{bi(__lang, 'Connected tools & plugins', 'ابزارها و افزونه\u200cهای متصل')}</b><small>{mcp.filter((m) => m.enabled).length} MCP enabled · {skills.filter((s) => s.enabledScopes.length > 0).length} skills active</small></span>
                <ChevronRight size={14} />
              </button>
              <button className="kb-line-item" onClick={() => setAgentModal({ open: true, agent: bot })}>
                <span className="ic"><Settings2 size={15} /></span>
                <span className="fill"><b>{bi(__lang, 'Scope & permissions', 'محدوده و مجوزها')}</b><small>Delegation {bot.scope.allowDelegation ? 'on' : 'off'} · Browser {bot.scope.allowBrowser ? 'on' : 'off'} · Max depth {bot.scope.maxDelegationDepth}</small></span>
                <ChevronRight size={14} />
              </button>
              {project?.repos.some((r) => r.isGit) && (
                <button className="kb-line-item" onClick={() => setGitOpen(true)} data-testid="profile-git-btn">
                  <span className="ic"><GitBranch size={15} /></span>
                  <span className="fill"><b>{bi(__lang, 'Git & worktrees', 'Git و worktreeها')}</b><small>{bi(__lang, 'Diff, isolated branches, local commit and draft PR', 'تفاوت\u200cها، شاخه\u200cهای ایزوله، کامیت محلی و PR پیش\u200cنویس')}</small></span>
                  <ChevronRight size={14} />
                </button>
              )}
            </section>
            <section className="kb-panel-section">
              <div className="kb-line-item">
                <span className="ic"><Archive size={15} /></span>
                <span className="fill"><b>{bi(__lang, 'Hide from active chat list', 'مخفی کردن از فهرست گفتگوهای فعال')}</b><small>{bi(__lang, 'Archives this chat view; bot stays available via New chat', 'نمای این گفتگو را بایگانی می\u200cکند؛ ایجنت از طریق گفتگوی جدید در دسترس باقی می\u200cماند.')}</small></span>
                <button className="btn btn-sm" onClick={async () => {
                  if (!activeConversationId) return;
                  await api('conversationUpdate', { conversationId: activeConversationId, patch: { archived: true } });
                  await refreshProjectData();
                  showToast('Conversation archived');
                }}>{bi(__lang, 'Archive', 'بایگانی')}</button>
              </div>
            </section>
          </>
        )}

        {profileTab === 'Memory' && (
          <section className="kb-panel-section">
            <div className="row space-between" style={{ marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>{bi(__lang, 'Saved memory', 'حافظه\u200cهای ذخیره\u200cشده')}</h2>
              <button className="kb-icon-btn" onClick={() => { setAddMemOpen((v) => !v); setMemBody(''); }} aria-label="Add memory" data-testid="profile-memory-add-btn"><Plus size={16} /></button>
            </div>
            {addMemOpen && (
              <div className="form-grid-1" style={{ marginBottom: 10, gap: 8 }}>
                <textarea className="textarea" rows={3} value={memBody} onChange={(e) => setMemBody(e.target.value)} placeholder="Always ask before pushing changes." data-testid="profile-memory-input" />
                <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                  <button className="btn btn-sm" onClick={() => setAddMemOpen(false)}>{bi(__lang, 'Cancel', 'لغو')}</button>
                  <button className="btn btn-sm btn-primary" disabled={!memBody.trim()} onClick={async () => {
                    await api('memoryCreate', { projectId: bot.projectId, ownerType: 'agent', ownerId: bot.id, body: memBody.trim(), title: '', visibility: 'private', state: 'confirmed' });
                    setMemBody('');
                    setAddMemOpen(false);
                    await loadMem();
                  }} data-testid="profile-memory-save-btn">{bi(__lang, 'Save', 'ذخیره')}</button>
                </div>
              </div>
            )}
            {memoryItems.length === 0 && <p className="small dim">No saved memories for this bot or shared project yet. Memory proposals from the bot appear here as candidates to confirm.</p>}
            {memoryItems.map((m) => (
              <div key={m.id} className="kb-line-item">
                <span className="ic"><BookOpen size={14} /></span>
                <div className="fill">
                  {m.title && <b>{m.title}</b>}
                  <p dir="auto">{m.body}</p>
                  <small>{m.state === 'candidate' ? 'Candidate — needs your confirmation' : m.ownerType === 'project' ? 'Shared project memory' : 'Bot memory'}</small>
                  {m.state === 'candidate' && (
                    <div className="row mt-4" style={{ gap: 6 }}>
                      <button className="btn btn-sm btn-primary" onClick={async () => { await api('memorySetState', { memoryId: m.id, state: 'confirmed' }); await loadMem(); }}>{bi(__lang, 'Confirm', 'تأیید')}</button>
                      <button className="btn btn-sm" onClick={async () => { await api('memorySetState', { memoryId: m.id, state: 'rejected' }); await loadMem(); }}>{bi(__lang, 'Reject', 'رد کردن')}</button>
                    </div>
                  )}
                </div>
                <button className="kb-icon-btn" onClick={async () => { await api('memoryDelete', { memoryId: m.id }); await loadMem(); }} aria-label="Delete memory">×</button>
              </div>
            ))}
          </section>
        )}

        {profileTab === 'Routines' && <BotRoutinesSection agentId={bot.id} />}

        {profileTab === 'Files' && (
          <section className="kb-panel-section kb-files-embed">
            <WorkspaceFilesPanel conversationId={activeConversationId} />
          </section>
        )}
      </div>

      {policyOpen && (
        <Modal title="Action approval policy" onClose={() => setPolicyOpen(false)}>
          <div className="form-grid-1">
            <p className="small muted">Always Ask is enforced for non-read-only shell commands and every file write through the client boundary. Auto and YOLO modes are blocked by app policy.</p>
            <button className="btn" onClick={async () => {
              if (!activeConversationId) { showToast('Open a chat with this bot first'); return; }
              await api('conversationSetMode', { conversationId: activeConversationId, modeId: 'default' });
              await refreshProjectData();
              setPolicyOpen(false);
              showToast('Mode set to Always Ask (Default)');
            }}>Default · Always Ask {bot.modePref !== 'plan' ? '✓' : ''}</button>
            <button className="btn" onClick={async () => {
              if (!activeConversationId) { showToast('Open a chat with this bot first'); return; }
              await api('conversationSetMode', { conversationId: activeConversationId, modeId: 'plan' });
              await refreshProjectData();
              setPolicyOpen(false);
              showToast('Mode set to Plan mode');
            }}>Plan mode (read-only planning) {bot.modePref === 'plan' ? '✓' : ''}</button>
          </div>
        </Modal>
      )}
      {gitOpen && <Modal title={bi(__lang, 'Git & isolated worktrees', 'Git و worktreeهای ایزوله')} wide onClose={() => setGitOpen(false)}><GitWorktreePanel /></Modal>}
    </aside>
  );

}

function GroupProfilePanel({ convId }: { convId: string }): React.ReactElement {
  const __lang = useApp().lang;
  const { conversations, agents, setPanel, showToast, refreshProjectData, openDirectWithAgent } = useApp();
  const [tab, setTab] = useState<'Overview' | 'Members' | 'Files'>('Overview');
  const conv = conversations.find((c) => c.id === convId);
  if (!conv) return <aside className="kb-detail-panel" />;
  const members = conv.agentIds.map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => Boolean(a));

  return (
    <aside className="kb-detail-panel" aria-label={bi(__lang, 'Group details', 'جزئیات گروه')} data-testid="group-profile-panel">
      <PanelTopBar title={bi(__lang, 'Group info', 'اطلاعات گروه')} onClose={() => setPanel(null)} />
      <div className="kb-panel-body">
        <div className="kb-profile-card">
          <BotAvatar group seed={conv.id} size={56} />
          <h2>{conv.title}</h2>
          <p>{members.length} members</p>
        </div>
        <div className="kb-panel-tabs">
          {(['Overview', 'Members', 'Files'] as const).map((t) => <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{profileTabLabel(t, __lang)}</button>)}
        </div>
        {tab === 'Overview' && (
          <section className="kb-panel-section">
            <h2>{bi(__lang, 'About this group', 'درباره این گروه')}</h2>
            <p className="kb-body-muted">Bots in a group stay silent unless addressed with @Mention or delegated work. Shared history is visible to every member.</p>
            <div className="mt-8">
              <label className="field-label">{bi(__lang, 'Group name', 'نام گروه')}</label>
              <GroupTitleEditor initial={conv.title} onSave={async (title) => { await api('conversationUpdate', { conversationId: conv.id, patch: { title } }); await refreshProjectData(); showToast('Group renamed'); }} />
            </div>
            <button className="btn btn-sm mt-8" onClick={async () => {
              await api('conversationUpdate', { conversationId: conv.id, patch: { archived: true } });
              await refreshProjectData();
              setPanel(null);
              if (agents[0]) await openDirectWithAgent(agents[0].id);
            }}>{bi(__lang, 'Archive group', 'بایگانی گروه')}</button>
          </section>
        )}
        {tab === 'Members' && (
          <section className="kb-panel-section">
            {members.map((m) => (
              <button key={m.id} className="kb-line-item" onClick={() => { setPanel(null); void openDirectWithAgent(m.id); }}>
                <BotAvatar agent={m} size={30} showPresence={false} />
                <span className="col fill"><b>{m.name}</b><small>{statusLabel(m.role)}</small></span>
                <ChevronRight size={14} />
              </button>
            ))}
          </section>
        )}
        {tab === 'Files' && <section className="kb-panel-section kb-files-embed"><WorkspaceFilesPanel conversationId={conv.id} /></section>}
      </div>
    </aside>
  );
}

function GroupTitleEditor({ initial, onSave }: { initial: string; onSave: (t: string) => Promise<void> }): React.ReactElement {
  const __lang = useApp().lang;
  const [val, setVal] = useState(initial);
  return (
    <div className="row" style={{ gap: 6 }}>
      <input className="input" value={val} onChange={(e) => setVal(e.target.value)} />
      <button className="btn btn-sm" disabled={!val.trim() || val === initial} onClick={() => void onSave(val.trim())}>{bi(__lang, 'Save', 'ذخیره')}</button>
    </div>
  );
}

// ---------------------------------------------------------------- Routines (shared between Computer & Profile tabs)

function BotRoutinesSection({ agentId, compact }: { agentId: string; compact?: boolean }): React.ReactElement {
  const __lang = useApp().lang;
  const { routines, refreshProjectData, showToast } = useApp();
  const [createOpen, setCreateOpen] = useState(false);
  const list = routines.filter((r) => r.agentId === agentId);
  const shown = compact ? list.slice(0, 4) : list;

  return (
    <section className={`kb-routines-section ${compact ? 'compact' : ''}`} data-testid="routines-section">
      <div className={compact ? 'kb-comp-routines' : 'kb-panel-section'}>
        {compact && <div className="kb-routines-title">{bi(__lang, 'Routines', 'روتین\u200cها')}</div>}
        {!compact && <div className="row space-between" style={{ marginBottom: 6 }}><h2 style={{ margin: 0 }}>{bi(__lang, 'Scheduled routines', 'روتین\u200cهای زمان\u200cبندی\u200cشده')}</h2></div>}
        {shown.length === 0 && <p className="kb-routines-empty">{bi(__lang, 'Routines are recurring tasks this Bot runs on a schedule (while this Mac is awake).', 'روتین\u200cها تسک\u200cهای تکراری هستند که این ایجنت طبق زمان\u200cبندی اجرا می\u200cکند (تا وقتی مک بیدار است).')}</p>}
        {shown.map((r) => (
          <div key={r.id} className="kb-line-item">
            <span className="ic"><Clock3 size={14} /></span>
            <div className="fill">
              <b>{r.name}</b>
              <small>{r.cron} · {r.timezone} {r.enabled ? `· next ${r.nextAt ? fmtDateTime(r.nextAt) : '—'}` : '· Paused'}</small>
            </div>
            <button
              type="button"
              role="switch"
              className="kb-switch"
              aria-checked={r.enabled}
              aria-label={`Enable routine ${r.name}`}
              onClick={async () => {
                try {
                  await api('routineUpdate', { routineId: r.id, patch: { enabled: !r.enabled } });
                  await refreshProjectData();
                } catch (e) { showToast((e as Error).message); }
              }}
              data-testid={`routine-switch-${r.id}`}
            />
          </div>
        ))}
        <div style={{ textAlign: 'center', marginTop: 10 }}>
          <button className="btn btn-soft btn-sm" onClick={() => setCreateOpen(true)} data-testid="create-routine-btn">{bi(__lang, 'Create Routine', 'ساخت روتین')}</button>
        </div>
      </div>
      {createOpen && <RoutineFormModal agentId={agentId} onClose={() => setCreateOpen(false)} />}
    </section>
  );
}

function RoutineFormModal({ agentId, onClose }: { agentId: string; onClose: () => void }): React.ReactElement {
  const __lang = useApp().lang;
  const { projectId, refreshProjectData, showToast } = useApp();
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [cron, setCron] = useState('0 9 * * 1-5');
  const [tz, setTz] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [missedPolicy, setMissedPolicy] = useState<'skip' | 'catch_up_once'>('skip');
  const [maxRunMinutes, setMaxRunMinutes] = useState(30);
  const [preview, setPreview] = useState<string[]>([]);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      api('routinePreview', { cron, timezone: tz, count: 3 })
        .then((r) => { setPreview(r.runs); setPreviewErr(null); })
        .catch((e) => { setPreview([]); setPreviewErr((e as Error).message); });
    }, 180);
    return () => clearTimeout(timer);
  }, [cron, tz]);

  return (
    <Modal title="Create routine" onClose={onClose} footer={<><button className="btn" onClick={onClose}>{bi(__lang, 'Cancel', 'لغو')}</button><button className="btn btn-primary" disabled={busy || !name.trim() || !prompt.trim() || Boolean(previewErr)} onClick={async () => {
      if (!projectId) return;
      setBusy(true);
      try {
        await api('routineCreate', { projectId, agentId, name: name.trim(), prompt, cron, timezone: tz, missedPolicy, cooldownMinutes: 5, maxRunMinutes, enabled: false });
        await refreshProjectData();
        onClose();
        showToast('Routine created (paused by default; enable with its switch)');
      } catch (e) { showToast((e as Error).message); } finally { setBusy(false); }
    }} data-testid="save-routine-panel-btn">{bi(__lang, 'Create paused', 'ساخت به صورت متوقف')}</button></>}>
      <div className="form-grid-1">
        <label className="field-label">Name<input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={bi(__lang, 'Morning code review', 'مثلاً بازبینی کد صبحگاهی')} data-testid="routine-name-panel-input" /></label>
        <label className="field-label">Instructions<textarea className="textarea" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={bi(__lang, 'Summarize repo status and propose next tasks', 'وضعیت مخزن را خلاصه کن و تسک\u200cهای بعدی را پیشنهاد بده')} /></label>
        <div className="form-grid">
          <label className="field-label">Cron schedule<input className="input mono" dir="ltr" value={cron} onChange={(e) => setCron(e.target.value)} /></label>
          <label className="field-label">Timezone<input className="input" value={tz} onChange={(e) => setTz(e.target.value)} /></label>
        </div>
        <div className="form-grid">
          <label className="field-label">Missed run policy<select className="select" value={missedPolicy} onChange={(e) => setMissedPolicy(e.target.value as 'skip' | 'catch_up_once')}><option value="skip">{bi(__lang, 'Skip missed', 'رد کردن اجراهای جاافتاده')}</option><option value="catch_up_once">{bi(__lang, 'Catch up once', 'یک بار جبران از دست رفته')}</option></select></label>
          <label className="field-label">Max run minutes<input className="input" type="number" min={1} max={240} value={maxRunMinutes} onChange={(e) => setMaxRunMinutes(Number(e.target.value))} /></label>
        </div>
        {previewErr ? <div className="small red">{previewErr}</div> : <div className="small muted">Next runs: {preview.map((p) => fmtDateTime(p)).join(' · ') || '…'}</div>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Plugins panel

function PluginsPanel({ projectId, onOpenManager }: { projectId: string; onOpenManager: () => void }): React.ReactElement {
  const __lang = useApp().lang;
  const { setPanel, showToast, refreshProjectData } = useApp();
  const [mcps, setMcps] = useState<McpServerDef[]>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);

  const load = async () => {
    setMcps(await api('mcpList', { projectId }));
    setSkills(await api('skillsList', { projectId }));
  };

  useEffect(() => { void load(); }, [projectId]);

  return (
    <aside className="kb-detail-panel" aria-label="Plugins and connections" data-testid="plugins-panel">
      <PanelTopBar title={bi(__lang, 'Plugins', 'افزونه‌ها')} onClose={() => setPanel(null)} />
      <div className="kb-panel-body">
        <section className="kb-panel-section">
          <h2>{bi(__lang, 'MCP servers', 'سرورهای MCP')}</h2>
          {mcps.length === 0 && <p className="small dim" style={{ marginBottom: 8 }}>No MCP servers configured yet. Add a local stdio or HTTP server to extend your bots with tools.</p>}
          {mcps.map((m) => (
            <div key={m.id} className="kb-line-item">
              <span className="ic"><Plug size={14} /></span>
              <div className="fill">
                <b>{m.name}</b>
                <small>{m.enabled ? 'Enabled' : m.trusted ? 'Disabled' : m.lastStatus === 'ok' ? 'Tested · untrusted' : statusLabel(m.lastStatus)} · {m.tools.length} tools</small>
              </div>
              <button
                type="button"
                role="switch"
                className="kb-switch"
                aria-checked={m.enabled}
                aria-label={`Enable MCP ${m.name}`}
                onClick={async () => {
                  try {
                    await api('mcpSetEnabled', { mcpId: m.id, enabled: !m.enabled, trustConfirmed: !m.enabled });
                    await load();
                    showToast(m.enabled ? `${m.name} disabled (sessions reloaded)` : `${m.name} enabled`);
                  } catch (e) {
                    showToast(`${(e as Error).message} — use Manage to test & approve first`);
                  }
                }}
              />
            </div>
          ))}
        </section>
        <section className="kb-panel-section">
          <h2>{bi(__lang, 'Skills', 'اسکیل\u200cها')}</h2>
          {skills.length === 0 && <p className="small dim" style={{ marginBottom: 8 }}>No skills installed yet. Import SKILL.md files or write your own with review before enabling.</p>}
          {skills.slice(0, 12).map((s) => {
            const enabledHere = s.enabledScopes.includes(`project:${projectId}`) || s.enabledScopes.includes('user-native');
            return (
              <div key={s.id} className="kb-line-item">
                <span className="ic"><Sparkles size={14} /></span>
                <div className="fill"><b>{s.name}</b><small>{s.reviewState === 'staged' ? 'Staged — review required' : s.scope} · {enabledHere ? 'Active here' : 'Not active here'}</small></div>
                {s.reviewState !== 'staged' && (
                  <button type="button" role="switch" className="kb-switch" aria-checked={enabledHere} aria-label={`Enable skill ${s.name}`} onClick={async () => {
                    try {
                      await api('skillSetEnabled', { skillId: s.id, scope: 'project', projectId, enabled: !enabledHere });
                      await load();
                      await refreshProjectData();
                    } catch (e) { showToast((e as Error).message); }
                  }} />
                )}
              </div>
            );
          })}
        </section>
        <div style={{ padding: 14, textAlign: 'center' }}>
          <button className="btn btn-soft btn-sm" onClick={onOpenManager} data-testid="manage-plugins-full-btn"><FolderOpen size={13} />{bi(__lang, 'Add / test / review in full manager', 'افزودن / تست / بازبینی در مدیریت کامل')}</button>
        </div>
        <div style={{ padding: '0 14px 14px', fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.5 }}>
          Secrets in MCP env/headers are stored encrypted via macOS Keychain and never returned to this panel in plaintext.
        </div>
      </div>
    </aside>
  );
}

function profileTabLabel(key: string, lang: 'en' | 'fa'): string {
  if (lang !== 'fa') return key;
  switch (key) {
    case 'Overview': return 'نمای کلی';
    case 'Members': return 'اعضا';
    case 'Memory': return 'حافظه';
    case 'Routines': return 'روتین‌ها';
    case 'Files': return 'فایل‌ها';
    default: return key;
  }
}
