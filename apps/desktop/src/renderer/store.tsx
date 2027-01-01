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
import { ChatStreamCoordinator, CHAT_MESSAGE_PAGE_SIZE, CHAT_ACTIVITY_LIMIT, collectMessageBatch, mergeOlderMessages, mergeUpsertsById } from './chat-state.js';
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
  hasOlderMessages: boolean;
  loadingOlderMessages: boolean;
  loadOlderMessages(): Promise<void>;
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
  refreshProjects(): Promise<Project[]>;
  refreshProjectData(projectId?: string): Promise<Conversation[]>;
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
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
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
  const coordinatorRef = useRef<ChatStreamCoordinator | null>(null);
  if (!coordinatorRef.current) coordinatorRef.current = new ChatStreamCoordinator();
  const unreadRef = useRef(unread);
  unreadRef.current = unread;
  const hasOlderRef = useRef(false);
  hasOlderRef.current = hasOlderMessages;
  const loadingOlderRef = useRef(false);
  const oldestCursorRef = useRef<{ createdAt: string; id: string } | null>(null);
  const overflowInFlightRef = useRef(false);
  const overflowPendingRef = useRef(false);
  const approvalsRef = useRef(pendingApprovals); approvalsRef.current = pendingApprovals;
  const tasksRef = useRef(tasks); tasksRef.current = tasks;
  const projectsRef = useRef(projects); projectsRef.current = projects;
  const agentsRef = useRef(agents); agentsRef.current = agents;
  const routinesRef = useRef(routines); routinesRef.current = routines;

  const commitUnread = useCallback((next: Record<string, boolean>) => {
    unreadRef.current = next;
    setUnread(next);
    try { localStorage.setItem('kb.unread.v1', JSON.stringify(next)); } catch { /* ignore */ }
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const refreshProjects = useCallback(async (): Promise<Project[]> => {
    const list: Project[] = await api('projectsList', { includeArchived: false });
    setProjects(list);
    let nextId: string | null = projectIdRef.current;
    if (!nextId || !list.some((p) => p.id === nextId)) {
      const saved = localStorage.getItem('kb.activeProjectId');
      nextId = (saved && list.some((p) => p.id === saved) ? saved : list[0]?.id) ?? null;
      projectIdRef.current = nextId;
      setProjectId(nextId);
    }
    return list;
  }, []);

  const refreshProjectData = useCallback(async (pid?: string): Promise<Conversation[]> => {
    const coordinator = coordinatorRef.current!;
    const target = pid ?? projectIdRef.current;
    if (!target) {
      setAgents([]);
      setConversations([]);
      setTasks([]);
      setRoutines([]);
      return [];
    }
    const pTok = coordinator.beginProjectRequest(target);
    const [a, c, t, r, previewRows] = await Promise.all([
      api('agentsList', { projectId: target }),
      api('conversationsList', { projectId: target, includeArchived: false }),
      api('tasksList', { projectId: target }),
      api('routinesList', { projectId: target }),
      api('conversationPreviewsList', { projectId: target, limit: 1000 }),
    ]);
    if (projectIdRef.current !== target || !coordinator.isProjectRequestCurrent(pTok)) return [];
    const convList: Conversation[] = c;
    setAgents(a);
    setConversations(convList);
    setTasks(t);
    setRoutines(r);
    const previewMap = new Map<string, { text: string; time: string }>();
    if (Array.isArray(previewRows)) {
      for (const row of previewRows as Array<{ conversationId: string; text: string; createdAt: string }>) {
        previewMap.set(row.conversationId, { text: row.text, time: row.createdAt });
      }
    }
    const chatIds = new Set(convList.filter((x) => x.kind === 'direct' || x.kind === 'group').map((x) => x.id));
    setPreviews((prev) => {
      const next: Record<string, { text: string; time: string }> = { ...prev };
      for (const id of chatIds) delete next[id];
      for (const [cid, val] of previewMap) next[cid] = val;
      return next;
    });
    return convList;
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
    const coordinator = coordinatorRef.current!;
    const cid = activeConvRef.current;
    if (!cid) {
      coordinator.invalidateAllConversations();
      coordinator.setActiveConversation(null);
      setMessages([]);
      setActivities([]);
      setHasOlderMessages(false);
      oldestCursorRef.current = null;
      return;
    }
    const tok = coordinator.beginConversationRequest(cid);
    try {
      const [m, a] = await Promise.all([api('messagesGet', { conversationId: cid, limit: CHAT_MESSAGE_PAGE_SIZE }), api('activitiesGet', { conversationId: cid, limit: CHAT_ACTIVITY_LIMIT })]);
      if (!coordinator.isConversationRequestCurrent(tok) || activeConvRef.current !== cid) return;
      setMessages(coordinator.reconcileMessages(tok, m));
      setActivities(coordinator.reconcileActivities(tok, a));
      setHasOlderMessages(m.length >= CHAT_MESSAGE_PAGE_SIZE);
      oldestCursorRef.current = m[0] ? { createdAt: m[0].createdAt, id: m[0].id } : null;
    } catch { /* keep current live state on reload failure */ }
  }, []);

  const loadOlderMessages = useCallback(async () => {
    const coordinator = coordinatorRef.current!;
    const cid = activeConvRef.current;
    const cursor = oldestCursorRef.current;
    if (!cid || !cursor || loadingOlderRef.current || !hasOlderRef.current) return;
    const genAtStart = coordinator.getConversationGen(cid);
    loadingOlderRef.current = true;
    setLoadingOlderMessages(true);
    try {
      const page: Message[] = await api('messagesGet', {
        conversationId: cid, beforeCreatedAt: cursor.createdAt, beforeId: cursor.id, limit: CHAT_MESSAGE_PAGE_SIZE,
      });
      if (activeConvRef.current !== cid || coordinator.getConversationGen(cid) !== genAtStart) return;
      setMessages((prev) => mergeOlderMessages(prev, page).merged);
      if (page[0]) oldestCursorRef.current = { createdAt: page[0].createdAt, id: page[0].id };
      const more = page.length >= CHAT_MESSAGE_PAGE_SIZE;
      hasOlderRef.current = more;
      setHasOlderMessages(more);
    } catch { /* keep existing history on failure */ } finally {
      loadingOlderRef.current = false;
      setLoadingOlderMessages(false);
    }
  }, []);

  const openConversation = useCallback((id: string) => {
    const coordinator = coordinatorRef.current!;
    const prevId = activeConvRef.current;
    activeConvRef.current = id;
    setActiveConversationId(id);
    setActiveView('chat');
    if (projectIdRef.current) localStorage.setItem(`kb.lastConv.${projectIdRef.current}`, id);
    if (prevId !== id) {
      setMessages([]);
      setActivities([]);
      setHasOlderMessages(false);
      oldestCursorRef.current = null;
    }
    if (unreadRef.current[id]) {
      const next = { ...unreadRef.current };
      delete next[id];
      commitUnread(next);
    }
    const tok = coordinator.beginConversationRequest(id);
    void (async () => {
      try {
        const [m, a] = await Promise.all([api('messagesGet', { conversationId: id, limit: CHAT_MESSAGE_PAGE_SIZE }), api('activitiesGet', { conversationId: id, limit: CHAT_ACTIVITY_LIMIT })]);
        if (!coordinator.isConversationRequestCurrent(tok) || activeConvRef.current !== id) return;
        setMessages(coordinator.reconcileMessages(tok, m));
        setActivities(coordinator.reconcileActivities(tok, a));
        setHasOlderMessages(m.length >= CHAT_MESSAGE_PAGE_SIZE);
        oldestCursorRef.current = m[0] ? { createdAt: m[0].createdAt, id: m[0].id } : null;
      } catch { /* leave current state on read failure */ }
    })();
  }, [commitUnread]);

  const selectProject = useCallback(
    (id: string) => {
      setProjectId(id);
      projectIdRef.current = id;
      localStorage.setItem('kb.activeProjectId', id);
      setActiveConversationId(null);
      activeConvRef.current = null;
      coordinatorRef.current!.invalidateAllConversations();
      coordinatorRef.current!.setActiveConversation(null);
      setMessages([]);
      setActivities([]);
      setHasOlderMessages(false);
      oldestCursorRef.current = null;
      setSelectedTaskId(null);
      // Navigate outside any state updater using the scoped refresh's returned list.
      void refreshProjectData(id).then((convList) => {
        if (projectIdRef.current !== id) return;
        const first = convList.find((c) => c.kind === 'direct' || c.kind === 'group');
        if (first) openConversation(first.id);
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
        const [settingsRes, engineRes, stateRes, secRes] = await Promise.all([
          api('settingsGet'),
          api('engineGetStatus'),
          api('appGetState'),
          api('securityGetState'),
        ]);
        setSettings(settingsRes);
        setEngineStatus(engineRes);
        setAppState(stateRes);
        setSecurityState(secRes);
        const list = await refreshProjects();
        await refreshApprovals();
        const pids = list.map((p: Project) => p.id);
        const chosen = projectIdRef.current && pids.includes(projectIdRef.current) ? projectIdRef.current : pids[0] ?? null;
        if (chosen) {
          projectIdRef.current = chosen;
          setProjectId(chosen);
          const c = await refreshProjectData(chosen);
          const chatConvs = c.filter((x: Conversation) => x.kind === 'direct' || x.kind === 'group');
          const lastSaved = localStorage.getItem(`kb.lastConv.${chosen}`);
          const preferred = chatConvs.find((x: Conversation) => x.id === lastSaved) ?? chatConvs.find((x: Conversation) => x.kind === 'direct') ?? chatConvs[0];
          if (preferred) openConversation(preferred.id);
        }
        setBooted(true);
      } catch (err) {
        showToast(`Startup error: ${(err as Error).message}`);
        setBooted(true);
      }
    })();
  }, [openConversation, refreshApprovals, refreshProjects, refreshProjectData, showToast]);

  // Recover authoritative scoped snapshots after buffer overflow (coalesced while reload is in flight).
  const handleOverflowRecovery = useCallback(async () => {
    if (overflowInFlightRef.current) { overflowPendingRef.current = true; return; }
    overflowInFlightRef.current = true;
    try {
      do {
        overflowPendingRef.current = false;
        coordinatorRef.current!.invalidateAllConversations();
        await Promise.all([
          reloadActiveConversation(),
          refreshProjectData(),
          refreshApprovals(),
          refreshTasks(),
        ]).catch(() => undefined);
      } while (overflowPendingRef.current);
    } finally {
      overflowInFlightRef.current = false;
    }
  }, [refreshApprovals, refreshProjectData, refreshTasks, reloadActiveConversation]);

  // Stream subscription with 35ms batching
  useEffect(() => {
    const coordinator = coordinatorRef.current!;
    const flush = () => {
      flushTimer.current = null;
      const batch = eventBuffer.current.splice(0);
      if (batch.length === 0) return;

      // Hot path: aggregate message/activity deltas once per flush (one setState per slice).
      const reduced = collectMessageBatch(batch, activeConvRef.current);
      if (reduced.previewUpdates.length) {
        setPreviews((prev) => {
          const next = { ...prev };
          for (const u of reduced.previewUpdates) next[u.conversationId] = { text: u.text, time: u.time };
          return next;
        });
      }
      if (reduced.unreadConvIds.size) {
        const cur = unreadRef.current;
        const next = { ...cur };
        let changed = false;
        for (const id of reduced.unreadConvIds) if (!next[id]) { next[id] = true; changed = true; }
        if (changed) commitUnread(next); // one localStorage write per flush
      }
      if (reduced.msgUpserts.length) setMessages((prev) => mergeUpsertsById(prev, reduced.msgUpserts));
      if (reduced.activityUpserts.length) setActivities((prev) => mergeUpsertsById(prev, reduced.activityUpserts));

      // Remaining event kinds: apply ordered per-item logic onto local working copies, one setState per slice.
      let approvalsNext: Approval[] | null = null;
      let tasksNext: Task[] | null = null;
      let projectsNext: Project[] | null = null;
      let agentsNext: Agent[] | null = null;
      let routinesNext: Routine[] | null = null;
      const convUpserts: Conversation[] = [];
      let taskDetailDelta = 0;
      let terminalDelta = 0;
      let sessionConfigDelta = 0;
      let settingsUpdated = false;
      let latestEngine: EngineStatus | null = null;
      let latestJobs: AppContextValue['activeJobs'] | null = null;
      let latestTabs: BrowserTabInfo[] | null = null;
      let emergencyStop = false;

      // Non-message slices applied via single lazy-copy pass over non-message events:
      for (const ev of batch) {
        if (ev.kind === 'message_upsert' || ev.kind === 'activity_upsert') continue;
        switch (ev.kind) {
          case 'approval_upsert': {
            if (!approvalsNext) approvalsNext = [...approvalsRef.current];
            const ap = ev.data as Approval;
            approvalsNext = approvalsNext.filter((x) => x.id !== ap.id);
            if (ap.status === 'pending') approvalsNext.push(ap);
            break;
          }
          case 'task_upsert': {
            const t = ev.data as Task & { deleted?: boolean };
            taskDetailDelta++;
            if (t.deleted || projectIdRef.current !== t.projectId) break;
            const baseTasks: Task[] = tasksNext ?? tasksRef.current;
            const idx = baseTasks.findIndex((x) => x.id === t.id);
            const nextArr: Task[] = baseTasks.slice();
            if (idx === -1) nextArr.unshift(t); else nextArr[idx] = t;
            tasksNext = nextArr;
            break;
          }
          case 'conversation_upsert': {
            const c = ev.data as Conversation;
            if (c.projectId === projectIdRef.current) convUpserts.push(c);
            break;
          }
          case 'project_upsert': {
            const p = ev.data as Project & { deleted?: boolean };
            const nextArr: Project[] = (projectsNext ?? projectsRef.current).slice();
            const idx = nextArr.findIndex((x) => x.id === p.id);
            if (p.deleted) { if (idx !== -1) nextArr.splice(idx, 1); }
            else if (idx === -1) nextArr.unshift(p);
            else nextArr[idx] = p;
            projectsNext = nextArr;
            break;
          }
          case 'agent_status': {
            const d = ev.data as { agentId: string; status: Agent['status'] };
            const nextArr: Agent[] = (agentsNext ?? agentsRef.current).map((a: Agent) => (a.id === d.agentId ? { ...a, status: d.status } : a));
            agentsNext = nextArr;
            break;
          }
          case 'engine_status': {
            const d = ev.data as EngineStatus & { settingsUpdated?: boolean };
            if (d.settingsUpdated) settingsUpdated = true;
            else if (d && typeof d.detected === 'boolean') latestEngine = d;
            break;
          }
          case 'routine_upsert': {
            const r = ev.data as Routine;
            const nextArr: Routine[] = (routinesNext ?? routinesRef.current).slice();
            const idx = nextArr.findIndex((x) => x.id === r.id);
            if (idx === -1) { if (r.projectId === projectIdRef.current) nextArr.unshift(r); }
            else nextArr[idx] = r;
            routinesNext = nextArr;
            break;
          }
          case 'terminal_output':
            terminalDelta++;
            break;
          case 'browser_event': {
            const d = ev.data as { type?: string; tabs?: BrowserTabInfo[] };
            if (d?.type === 'tabs_updated' && Array.isArray(d.tabs)) latestTabs = d.tabs;
            break;
          }
          case 'run_event': {
            const d = ev.data as { type?: string; jobs?: AppContextValue['activeJobs'] };
            if (d.type === 'emergency_stop') emergencyStop = true;
            if (d.type === 'active_jobs' && Array.isArray(d.jobs)) latestJobs = d.jobs;
            if (d.type === 'session_config_changed') sessionConfigDelta++;
            break;
          }
          default:
            break;
        }
      }

      if (approvalsNext) setPendingApprovals(approvalsNext);
      if (tasksNext) setTasks(tasksNext);
      if (reduced.convUpdatedAt.size || convUpserts.length) {
        setConversations((prev) => {
          let next = prev;
          if (reduced.convUpdatedAt.size) {
            next = next.map((cv) => {
              const t = reduced.convUpdatedAt.get(cv.id);
              return t && cv.updatedAt !== t ? { ...cv, updatedAt: t } : cv;
            });
          }
          for (const c of convUpserts) {
            const idx = next.findIndex((x) => x.id === c.id);
            if (idx === -1) { if (!c.archivedAt) next = [c, ...next]; }
            else if (c.archivedAt) next = next.filter((x) => x.id !== c.id);
            else { const copy = next.slice(); copy[idx] = c; next = copy; }
          }
          return next;
        });
      }
      if (projectsNext) setProjects(projectsNext);
      if (agentsNext) setAgents(agentsNext);
      if (routinesNext) setRoutines(routinesNext);
      if (latestEngine) setEngineStatus(latestEngine);
      if (settingsUpdated) void api('settingsGet').then(setSettings);
      if (latestJobs) setActiveJobs(latestJobs);
      if (latestTabs) setBrowserTabs(latestTabs);
      if (terminalDelta) setTerminalRevision((n) => n + terminalDelta);
      if (taskDetailDelta) setTaskDetailRevision((r) => r + taskDetailDelta);
      if (sessionConfigDelta) setSessionConfigRevision((n) => n + sessionConfigDelta);
      if (emergencyStop) void refreshAppState();
    };

    const unsub = window.kimiBot.onStream((ev) => {
      coordinator.recordEvents([ev]);
      eventBuffer.current.push(ev);
      if (eventBuffer.current.length > 2000) {
        // Overflow protection: drop buffered events and recover authoritative scoped snapshots.
        eventBuffer.current = [];
        void handleOverflowRecovery();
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
  }, [navigate, refreshAppState, refreshApprovals, refreshEngine, refreshTasks, reloadActiveConversation, toggleSidebar, openSettings, openPlugins, togglePanel, openConversation, commitUnread, handleOverflowRecovery]);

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
    hasOlderMessages,
    loadingOlderMessages,
    loadOlderMessages,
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
