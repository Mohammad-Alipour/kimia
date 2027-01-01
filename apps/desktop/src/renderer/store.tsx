import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Activity,
  Agent,
  AppSettings,
  Approval,
  BrowserTabInfo,
  Conversation,
  EngineStatus,
  Message,
  Project,
  Routine,
  Task,
  UiStreamEvent,
  Artifact,
} from './types.js';
import type { ProviderLoginFlow } from '@kimi-bot/protocol';
import { api } from './api.js';
import { makeT, type TranslateFn } from './i18n.js';
import { isSettingsSection, mapLegacySettingsTab, type SettingsSection } from './settings-sections.js';
export type { SettingsSection } from './settings-sections.js';
export type PluginsTab = 'discover' | 'installed' | 'skills' | 'mcp';

export type ViewKey = 'chat' | 'tasks' | 'approvals' | 'routines' | 'memory' | 'browser' | 'terminal' | 'tools' | 'plugins' | 'insights' | 'cu' | 'settings';
export type DetailPanelKind = 'computer' | 'profile' | null;

interface AppContextValue {
  booted: boolean;
  projects: Project[];
  project: Project | null;
  projectId: string | null;
  agents: Agent[];
  conversations: Conversation[];
  activeConversationId: string | null;
  messages: Message[];
  activities: Activity[];
  pendingApprovals: Approval[];
  tasks: Task[];
  routines: Routine[];
  engineStatus: EngineStatus | null;
  settings: AppSettings;
  setSidebarCollapsed(on: boolean): void;
  setSidebarRailMode(on: boolean): void;
  t: TranslateFn;
  sidebarCollapsed: boolean;
  settingsSection: SettingsSection;
  pluginsTab: PluginsTab;
  appState: Record<string, any> | null;
  securityState: { emergencyStopped: boolean; activeRuns: number; pendingApprovals: number; isolationDisclosure: string } | null;
  activeView: ViewKey;
  inspectorOpen: boolean;
  quickSwitchOpen: boolean;
  agentModal: { open: boolean; agent: Agent | null } | null;
  loginModalOpen: boolean;
  providerLoginFlow: ProviderLoginFlow | null;
  startProviderLoginFlow(flow: ProviderLoginFlow): void;
  toast: string | null;
  browserTabs: BrowserTabInfo[];
  terminalRevision: number;
  taskDetailRevision: number;
  selectedTaskId: string | null;
  activeJobs: Array<{ conversationId: string; agentId: string; taskId: string | null; startedAt: string }>;
  sessionConfigRevision: number;
  menuAction: { action: string; at: number } | null;
  panel: DetailPanelKind;
  profileTab: string;
  previews: Record<string, { text: string; time: string }>;
  unread: Record<string, boolean>;
  artifacts: Artifact[];

  navigate(view: ViewKey): void;
  selectProject(id: string): void;
  openConversation(id: string): void;
  openDirectWithAgent(agentId: string): Promise<void>;
  setPanel(p: DetailPanelKind): void;
  togglePanel(p: Exclude<DetailPanelKind, null>): void;
  toggleSidebar(): void;
  setSettingsSection(sec: SettingsSection): void;
  setPluginsTab(tab: PluginsTab): void;
  openSettings(sec?: SettingsSection): void;
  openPlugins(tab?: PluginsTab): void;
  setProfileTab(t: string): void;
  refreshArtifacts(): Promise<void>;
  setInspectorOpen(open: boolean): void;
  setQuickSwitchOpen(open: boolean): void;
  setAgentModal(m: { open: boolean; agent: Agent | null } | null): void;
  setLoginModalOpen(open: boolean): void;
  setSelectedTaskId(id: string | null): void;
  showToast(msg: string): void;
  refreshProjects(): Promise<void>;
  refreshProjectData(projectId?: string): Promise<void>;
  refreshApprovals(): Promise<void>;
  refreshTasks(): Promise<void>;
  refreshEngine(): Promise<void>;
  refreshSettings(): Promise<void>;
  refreshAppState(): Promise<void>;
  reloadActiveConversation(): Promise<void>;
}

const Ctx = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp must be used inside AppProvider');
  return v;
}

const defaultSettings: AppSettings = {
  theme: 'dark',
  language: 'en',
  appIcon: 'dark',
  autoCheckUpdates: true,
  autoDownloadUpdates: false,
  betaUpdates: false,
  enginePathOverride: null,
  concurrencyLimit: 2,
  defaultPermissionMode: 'default',
  backgroundModeEnabled: false,
  launchAtLogin: false,
  notifyOnApproval: true,
  notifyOnTaskComplete: true,
  defaultModel: null,
  defaultThinking: null,
  sidebarWidth: 272,
  trayEnabled: true,
  sendWithCmdEnter: false,
  renderMarkdownInComposer: true,
  inspectorWidth: 360,
  reducedMotion: false,
  onboardingCompleted: false,
};

export function AppProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [booted, setBooted] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string | null>(() => localStorage.getItem('kb.activeProjectId'));
  const [agents, setAgents] = useState<Agent[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<Approval[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [engineStatus, setEngineStatus] = useState<EngineStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  // Rail mode (88px compact icon rail) is a distinct mode from full collapse.
  const [sidebarCollapsed, setSidebarCollapsedState] = useState<boolean>(() => {
    try { return localStorage.getItem('kb.sidebarCollapsed.v1') === '1'; } catch { return false; }
  });
  const setSidebarCollapsed = useCallback((on: boolean) => {
    setSidebarCollapsedState(on);
    try { localStorage.setItem('kb.sidebarCollapsed.v1', on ? '1' : '0'); } catch { /* ignore */ }
  }, []);
  // Toggle Sidebar switches between full sidebar and the 88px Compact Icon Rail (never hides to 0px, so traffic lights never overlap buttons).
  useEffect(() => {
    try { localStorage.removeItem('kb.sidebarHidden.v2'); } catch { /* ignore */ }
  }, []);
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed(!sidebarCollapsed);
  }, [sidebarCollapsed, setSidebarCollapsed]);
  const setSidebarRailMode = useCallback((on: boolean) => {
    setSidebarCollapsed(on);
  }, [setSidebarCollapsed]);
  const [settingsSection, setSettingsSectionState] = useState<SettingsSection>(() => {
    try {
      const saved = localStorage.getItem('kb.settingsSection.v1');
      return isSettingsSection(saved) ? saved : 'general';
    } catch { return 'general'; }
  });
  const [pluginsTab, setPluginsTab] = useState<PluginsTab>('discover');
  const [appState, setAppState] = useState<Record<string, any> | null>(null);
  const [securityState, setSecurityState] = useState<AppContextValue['securityState']>(null);
  const [activeView, setActiveView] = useState<ViewKey>('chat');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [quickSwitchOpen, setQuickSwitchOpen] = useState(false);
  const [agentModal, setAgentModal] = useState<{ open: boolean; agent: Agent | null } | null>(null);
  const [loginModalOpen, setLoginModalOpenState] = useState(false);
  const [providerLoginFlow, setProviderLoginFlowState] = useState<ProviderLoginFlow | null>(null);
  const setLoginModalOpen = useCallback((open: boolean) => {
    setProviderLoginFlowState(null);
    setLoginModalOpenState(open);
  }, []);
  const startProviderLoginFlow = useCallback((flow: ProviderLoginFlow) => {
    setProviderLoginFlowState(flow);
    setLoginModalOpenState(true);
  }, []);
  const [toast, setToast] = useState<string | null>(null);
  const [browserTabs, setBrowserTabs] = useState<BrowserTabInfo[]>([]);
  const [terminalRevision, setTerminalRevision] = useState(0);
  const [taskDetailRevision, setTaskDetailRevision] = useState(0);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [activeJobs, setActiveJobs] = useState<AppContextValue['activeJobs']>([]);
  const [sessionConfigRevision, setSessionConfigRevision] = useState(0);
  const [menuAction, setMenuAction] = useState<{ action: string; at: number } | null>(null);
  const [panel, setPanel] = useState<DetailPanelKind>(null);
  const [profileTab, setProfileTab] = useState('Overview');
  const [previews, setPreviews] = useState<Record<string, { text: string; time: string }>>({});
  const [unread, setUnread] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('kb.unread.v1') || '{}'); } catch { return {}; }
  });
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);

  const activeConvRef = useRef<string | null>(null);
  activeConvRef.current = activeConversationId;
  const projectIdRef = useRef<string | null>(projectId);
  projectIdRef.current = projectId;
  const eventBuffer = useRef<UiStreamEvent[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const refreshProjects = useCallback(async () => {
    const list: Project[] = await api('projectsList', { includeArchived: false });
    setProjects(list);
    const cur = projectIdRef.current;
    if (!cur || !list.some((p) => p.id === cur)) {
      const saved = localStorage.getItem('kb.activeProjectId');
      const nextId = (saved && list.some((p) => p.id === saved) ? saved : list[0]?.id) ?? null;
      setProjectId(nextId);
    }
  }, []);

  const refreshProjectData = useCallback(async (pid?: string) => {
    const target = pid ?? projectIdRef.current;
    if (!target) {
      setAgents([]);
      setConversations([]);
      setTasks([]);
      setRoutines([]);
      return;
    }
    const [a, c, t, r] = await Promise.all([
      api('agentsList', { projectId: target }),
      api('conversationsList', { projectId: target, includeArchived: false }),
      api('tasksList', { projectId: target }),
      api('routinesList', { projectId: target }),
    ]);
    if (projectIdRef.current !== target) return;
    setAgents(a);
    setConversations(c.filter((x: Conversation) => x.kind !== 'task' || Boolean(x.taskId && false)));
    setTasks(t);
    setRoutines(r);
    const chatConvs = c.filter((x: Conversation) => x.kind === 'direct' || x.kind === 'group');
    const entries = await Promise.all(chatConvs.map(async (cv: Conversation) => {
      try {
        const last = await api('messagesGet', { conversationId: cv.id, limit: 1 });
        const m = Array.isArray(last) && last.length ? last[last.length - 1] : null;
        return [cv.id, m && m.kind !== 'notice' ? { text: String(m.content), time: m.createdAt } : null] as const;
      } catch {
        return [cv.id, null] as const;
      }
    }));
    if (projectIdRef.current !== target) return;
    setPreviews((prev) => {
      const next = { ...prev };
      for (const [id, val] of entries) if (val) next[id] = val;
      return next;
    });
  }, []);

  const refreshApprovals = useCallback(async () => {
    const list = await api('approvalsList', { status: 'pending', limit: 200 });
    setPendingApprovals(list);
  }, []);

  const refreshTasks = useCallback(async () => {
    const target = projectIdRef.current;
    if (!target) return;
    setTasks(await api('tasksList', { projectId: target }));
  }, []);

  const refreshSettings = useCallback(async () => {
    setSettings(await api('settingsGet'));
  }, []);

  const refreshEngine = useCallback(async () => {
    setEngineStatus(await api('engineGetStatus'));
  }, []);

  const refreshAppState = useCallback(async () => {
    const [st, sec] = await Promise.all([api('appGetState'), api('securityGetState')]);
    setAppState(st);
    setSecurityState(sec);
  }, []);

  const reloadActiveConversation = useCallback(async () => {
    const cid = activeConvRef.current;
    if (!cid) {
      setMessages([]);
      setActivities([]);
      return;
    }
    const [m, a] = await Promise.all([api('messagesGet', { conversationId: cid, limit: 250 }), api('activitiesGet', { conversationId: cid, limit: 300 })]);
    if (activeConvRef.current !== cid) return;
    setMessages(m);
    setActivities(a);
  }, []);

  const openConversation = useCallback((id: string) => {
    activeConvRef.current = id;
    setActiveConversationId(id);
    setActiveView('chat');
    if (projectIdRef.current) localStorage.setItem(`kb.lastConv.${projectIdRef.current}`, id);
    setUnread((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      try { localStorage.setItem('kb.unread.v1', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    void (async () => {
      const [m, a] = await Promise.all([api('messagesGet', { conversationId: id, limit: 250 }), api('activitiesGet', { conversationId: id, limit: 300 })]);
      if (activeConvRef.current !== id) return;
      setMessages(m);
      setActivities(a);
    })();
  }, []);

  const selectProject = useCallback(
    (id: string) => {
      setProjectId(id);
      projectIdRef.current = id;
      localStorage.setItem('kb.activeProjectId', id);
      setActiveConversationId(null);
      activeConvRef.current = null;
      setMessages([]);
      setActivities([]);
      setSelectedTaskId(null);
      void refreshProjectData(id).then(() => {
        setConversations((prev) => {
          const first = prev.find((c) => c.kind === 'direct' || c.kind === 'group');
          if (first) openConversation(first.id);
          return prev;
        });
      });
    },
    [openConversation, refreshProjectData],
  );

  const openDirectWithAgent = useCallback(
    async (agentId: string) => {
      const existing = conversations.find((c) => c.kind === 'direct' && !c.archivedAt && c.primaryAgentId === agentId && c.agentIds.length === 1);
      if (existing) {
        openConversation(existing.id);
        return;
      }
      const a = agents.find((x) => x.id === agentId);
      const conv = await api('conversationCreate', { projectId: projectIdRef.current, kind: 'direct', agentIds: [agentId], title: a?.name });
      await refreshProjectData();
      openConversation(conv.id);
    },
    [agents, conversations, openConversation, refreshProjectData],
  );

  const refreshArtifacts = useCallback(async () => {
    const pid = projectIdRef.current;
    if (!pid) { setArtifacts([]); return; }
    const list = await api('artifactList', { projectId: pid });
    if (projectIdRef.current === pid) setArtifacts(list);
  }, []);

  const togglePanel = useCallback((p: Exclude<DetailPanelKind, null>) => {
    setPanel((prev) => (prev === p ? null : p));
    if (p === 'profile') setProfileTab('Overview');
  }, []);

  const navigate = useCallback((view: ViewKey) => {
    if (view !== 'browser') {
      void api('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
    }
    if (view === 'tools') {
      setPluginsTab('skills');
      setActiveView('plugins');
      return;
    }
    setActiveView(view);
  }, []);

  const setSettingsSection = useCallback((sec: SettingsSection) => {
    setSettingsSectionState(sec);
    try { localStorage.setItem('kb.settingsSection.v1', sec); } catch { /* ignore */ }
  }, []);

  const openSettings = useCallback((sec?: SettingsSection) => {
    if (sec) setSettingsSection(sec);
    setActiveView('settings');
  }, [setSettingsSection]);

  const openPlugins = useCallback((tab?: PluginsTab) => {
    setPluginsTab(tab ?? 'discover');
    void api('browserSetBounds', { x: 0, y: 0, width: 0, height: 0, visible: false }).catch(() => undefined);
    setActiveView('plugins');
  }, []);

  // Initial boot
  useEffect(() => {
    void (async () => {
      try {
        const [settingsRes, engineRes, stateRes, secRes, engStatus] = await Promise.all([
          api('settingsGet'),
          api('engineGetStatus'),
          api('appGetState'),
          api('securityGetState'),
          api('engineGetStatus'),
        ]);
        void engStatus;
        setSettings(settingsRes);
        setEngineStatus(engineRes);
        setAppState(stateRes);
        setSecurityState(secRes);
        await refreshProjects();
        await refreshApprovals();
        const pids = (await api('projectsList', { includeArchived: false })).map((p: Project) => p.id);
        const chosen = projectIdRef.current && pids.includes(projectIdRef.current) ? projectIdRef.current : pids[0] ?? null;
        if (chosen) {
          projectIdRef.current = chosen;
          setProjectId(chosen);
          const [a, c] = await Promise.all([api('agentsList', { projectId: chosen }), api('conversationsList', { projectId: chosen, includeArchived: false })]);
          setAgents(a);
          setConversations(c);
          const chatConvs = c.filter((x: Conversation) => x.kind === 'direct' || x.kind === 'group');
          const lastSaved = localStorage.getItem(`kb.lastConv.${chosen}`);
          const preferred = chatConvs.find((x: Conversation) => x.id === lastSaved) ?? chatConvs.find((x: Conversation) => x.kind === 'direct') ?? chatConvs[0];
          if (preferred) openConversation(preferred.id);
          else if (a[0]) void api('conversationsList', { projectId: chosen, includeArchived: false }).then(() => undefined);
          await refreshProjectData(chosen);
        }
        setBooted(true);
      } catch (err) {
        showToast(`Startup error: ${(err as Error).message}`);
        setBooted(true);
      }
    })();
  }, [openConversation, refreshApprovals, refreshProjects, refreshProjectData, showToast]);

  // Stream subscription with 35ms batching
  useEffect(() => {
    const flush = () => {
      flushTimer.current = null;
      const batch = eventBuffer.current.splice(0);
      if (batch.length === 0) return;

      for (const ev of batch) {
        switch (ev.kind) {
          case 'message_upsert': {
            const m = ev.data as Message;
            if (m.kind !== 'notice') setPreviews((prev) => ({ ...prev, [m.conversationId]: { text: m.content, time: m.createdAt } }));
            setConversations((prev) => prev.map((cv) => (cv.id === m.conversationId ? { ...cv, updatedAt: m.createdAt } : cv)));
            if (m.conversationId !== activeConvRef.current && m.senderType !== 'system') {
              setUnread((prev) => {
                const next = { ...prev, [m.conversationId]: true };
                try { localStorage.setItem('kb.unread.v1', JSON.stringify(next)); } catch { /* ignore */ }
                return next;
              });
            }
            if (m.conversationId === activeConvRef.current) {
              setMessages((prev) => {
                const idx = prev.findIndex((x) => x.id === m.id);
                if (idx === -1) return [...prev, m];
                const copy = [...prev];
                copy[idx] = m;
                return copy;
              });
            }
            break;
          }
          case 'activity_upsert': {
            const a = ev.data as Activity;
            if (a.conversationId === activeConvRef.current) {
              setActivities((prev) => {
                const idx = prev.findIndex((x) => x.id === a.id);
                if (idx === -1) return [...prev, a];
                const copy = [...prev];
                copy[idx] = a;
                return copy;
              });
            }
            break;
          }
          case 'approval_upsert': {
            const ap = ev.data as Approval;
            setPendingApprovals((prev) => {
              const filtered = prev.filter((x) => x.id !== ap.id);
              return ap.status === 'pending' ? [...filtered, ap] : filtered;
            });
            break;
          }
          case 'task_upsert': {
            const t = ev.data as Task & { deleted?: boolean };
            if (!t.deleted) {
              setTasks((prev) => {
                if (projectIdRef.current !== t.projectId) return prev;
                const idx = prev.findIndex((x) => x.id === t.id);
                if (idx === -1) return [t, ...prev];
                const copy = [...prev];
                copy[idx] = t;
                return copy;
              });
            }
            setTaskDetailRevision((r) => r + 1);
            break;
          }
          case 'conversation_upsert': {
            const c = ev.data as Conversation;
            if (c.projectId === projectIdRef.current) {
              setConversations((prev) => {
                const idx = prev.findIndex((x) => x.id === c.id);
                if (idx === -1) return c.archivedAt ? prev : [c, ...prev];
                if (c.archivedAt) return prev.filter((x) => x.id !== c.id);
                const copy = [...prev];
                copy[idx] = c;
                return copy;
              });
            }
            break;
          }
          case 'project_upsert': {
            const p = ev.data as Project & { deleted?: boolean };
            if (p.deleted) setProjects((prev) => prev.filter((x) => x.id !== p.id));
            else setProjects((prev) => (prev.some((x) => x.id === p.id) ? prev.map((x) => (x.id === p.id ? p : x)) : [p, ...prev]));
            break;
          }
          case 'agent_status': {
            const d = ev.data as { agentId: string; status: Agent['status'] };
            setAgents((prev) => prev.map((a) => (a.id === d.agentId ? { ...a, status: d.status } : a)));
            break;
          }
          case 'engine_status': {
            const d = ev.data as EngineStatus & { settingsUpdated?: boolean };
            if (d.settingsUpdated) {
              void api('settingsGet').then(setSettings);
            } else if (d && typeof d.detected === 'boolean') {
              setEngineStatus(d);
            }
            break;
          }
          case 'routine_upsert': {
            const r = ev.data as Routine;
            setRoutines((prev) => {
              const idx = prev.findIndex((x) => x.id === r.id);
              if (idx === -1) return r.projectId === projectIdRef.current ? [r, ...prev] : prev;
              const copy = [...prev];
              copy[idx] = r;
              return copy;
            });
            break;
          }
          case 'terminal_output':
            setTerminalRevision((n) => n + 1);
            break;
          case 'browser_event': {
            const d = ev.data as { type?: string; tabs?: BrowserTabInfo[] };
            if (d?.type === 'tabs_updated' && Array.isArray(d.tabs)) setBrowserTabs(d.tabs);
            break;
          }
          case 'run_event': {
            const d = ev.data as { type?: string; jobs?: AppContextValue['activeJobs'] };
            if (d.type === 'emergency_stop') void refreshAppState();
            if (d.type === 'active_jobs' && Array.isArray(d.jobs)) setActiveJobs(d.jobs);
            if (d.type === 'session_config_changed') setSessionConfigRevision((n) => n + 1);
            break;
          }
          default:
            break;
        }
      }
    };

    const unsub = window.kimiBot.onStream((ev) => {
      eventBuffer.current.push(ev);
      if (eventBuffer.current.length > 2000) {
        // Overflow protection: drop buffered deltas and reload authoritative snapshot.
        eventBuffer.current = [];
        void reloadActiveConversation();
        void refreshApprovals();
        void refreshTasks();
        return;
      }
      if (!flushTimer.current) flushTimer.current = setTimeout(flush, 35);
    });

    const unsubMenu = window.kimiBot.onMenu((action) => {
      setMenuAction({ action, at: Date.now() });
      if (action === 'toggle-sidebar') toggleSidebar();
      else if (action === 'toggle-rail') setSidebarRailMode(!sidebarCollapsed);
      else if (action === 'open-settings') openSettings();
      else if (action === 'open-settings:providers') openSettings('providers');
      else if (action === 'new-bot') setAgentModal({ open: true, agent: null });
      else if (action === 'new-chat') navigate('chat');
      else if (action === 'new-group') window.dispatchEvent(new CustomEvent('kb:internal-menu', { detail: 'new-group' }));
      else if (action === 'open-about') openSettings('about');
      else if (action === 'open-updates') openSettings('updates');
      else if (action === 'quick-switch') setQuickSwitchOpen(true);
      else if (action === 'nav-tasks') navigate('tasks');
      else if (action === 'nav-approvals') navigate('approvals');
      else if (action === 'nav-routines') navigate('routines');
      else if (action === 'nav-memory') navigate('memory');
      else if (action === 'nav-browser') navigate('browser');
      else if (action === 'nav-terminal') navigate('terminal');
      else if (action === 'nav-tools') openPlugins('discover');
      else if (action === 'nav-plugins') openPlugins('discover');
      else if (action === 'toggle-agent-details') togglePanel('profile');
      else if (action === 'open-shortcuts') openSettings('about');
      else if (action.startsWith('open-conv:')) openConversation(action.slice('open-conv:'.length));
      else if (action === 'nav-chat') navigate('chat');
    });

    const interval = setInterval(() => {
      void refreshAppState().catch(() => undefined);
      if (trayNeedsRefresh) void refreshEngine().catch(() => undefined);
    }, 15000);
    const trayNeedsRefresh = true;

    return () => {
      unsub();
      unsubMenu();
      clearInterval(interval);
      if (flushTimer.current) clearTimeout(flushTimer.current);
    };
  }, [navigate, refreshAppState, refreshApprovals, refreshEngine, refreshTasks, reloadActiveConversation, toggleSidebar, openSettings, openPlugins, togglePanel, openConversation]);

  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<string>).detail;
      const mapped = mapLegacySettingsTab(String(detail || ''));
      if (mapped) setSettingsSection(mapped);
    };
    window.addEventListener('kb:settings-tab', handler);
    return () => window.removeEventListener('kb:settings-tab', handler);
  }, [setSettingsSection]);

  // Apply theme & reduced motion on document root
  useEffect(() => {
    const root = document.documentElement;
    const applyTheme = () => {
      const theme = settings.theme === 'system' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : settings.theme;
      root.setAttribute('data-theme', theme);
      root.setAttribute('dir', 'ltr');
      root.setAttribute('lang', 'en');
    };
    applyTheme();
    root.style.setProperty('--reduced-motion', settings.reducedMotion ? '1' : '0');
    root.classList.toggle('reduced-motion', settings.reducedMotion);
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [settings.theme, settings.reducedMotion]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSwitchOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
      } else if (e.key === 'Escape') {
        if (quickSwitchOpen) setQuickSwitchOpen(false);
        else if (!document.querySelector('.modal-backdrop')) setPanel(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickSwitchOpen, toggleSidebar]);

  const project = useMemo(() => projects.find((p) => p.id === projectId) ?? null, [projects, projectId]);
  const t = useMemo(() => makeT(), []);

  const value: AppContextValue = {
    booted,
    projects,
    project,
    projectId,
    agents,
    conversations,
    activeConversationId,
    messages,
    activities,
    pendingApprovals,
    tasks,
    routines,
    engineStatus,
    settings,
    t,
    sidebarCollapsed,
    setSidebarCollapsed,
    setSidebarRailMode,
    settingsSection,
    pluginsTab,
    appState,
    securityState,
    activeView,
    inspectorOpen,
    quickSwitchOpen,
    agentModal,
    loginModalOpen,
    providerLoginFlow,
    startProviderLoginFlow,
    toast,
    browserTabs,
    terminalRevision,
    taskDetailRevision,
    selectedTaskId,
    activeJobs,
    sessionConfigRevision,
    menuAction,
    panel,
    profileTab,
    previews,
    unread,
    artifacts,
    navigate,
    selectProject,
    openConversation,
    openDirectWithAgent,
    setPanel,
    togglePanel,
    toggleSidebar,
    setSettingsSection,
    setPluginsTab,
    openSettings,
    openPlugins,
    setProfileTab,
    refreshArtifacts,
    setInspectorOpen,
    setQuickSwitchOpen,
    setAgentModal,
    setLoginModalOpen,
    setSelectedTaskId,
    showToast,
    refreshProjects,
    refreshProjectData,
    refreshApprovals,
    refreshTasks,
    refreshEngine,
    refreshSettings,
    refreshAppState,
    reloadActiveConversation,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
