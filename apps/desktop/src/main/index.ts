import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, powerMonitor, shell, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Orchestrator } from '@kimi-bot/core';
import { BrowserWorkspace } from './browser.js';
import { registerIpcHandlers } from './ipc.js';
import { VoiceDictationManager } from './voice-dictation.js';
import { nativeMenuLabels } from './menu-i18n.js';
import { createElectronSecretCipher, prepareSecretStorageKey } from './secrets.js';
import { DockIconController } from './app-icon.js';
import { AppUpdateManager } from './updater.js';
import { KimiPluginManager } from './kimi-plugins.js';
import { shouldHideWindowOnClose, shouldKeepRunningOnWindowAllClosed } from './lifecycle-policy.js';
import { quitDialogContent, systemNotificationTitle, trayMenuLabels } from './native-i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..', '..');

const dataDirArg = process.argv.find((a) => a.startsWith('--kimia-data-dir='))?.slice('--kimia-data-dir='.length);
const dataDir = dataDirArg && dataDirArg.trim() && !dataDirArg.includes('\0')
  ? path.resolve(dataDirArg)
  : process.env.KIMI_BOT_DATA_DIR
    ? path.resolve(process.env.KIMI_BOT_DATA_DIR)
    : path.join(app.getPath('appData'), 'KimiBot');
const updateHealthFileName = process.argv.find((a) => a.startsWith('--kimia-update-health='))?.slice('--kimia-update-health='.length) ?? '';
const updateBootMarkerName = process.argv.find((a) => a.startsWith('--kimia-boot-marker='))?.slice('--kimia-boot-marker='.length) ?? '';
// Keep legacy name at module init so Electron's OSCrypt binds to the existing 'Kimi Bot Safe Storage' Keychain item.
// Switched to 'Kimia' inside whenReady after safeStorage warm-up in prepareSecretStorageKey().
app.setName('Kimi Bot');
app.setPath('userData', dataDir);
if (/^boot-marker-\d+\.json$/.test(updateBootMarkerName)) {
  try {
    const updatesDir = path.join(dataDir, 'updates');
    fs.mkdirSync(updatesDir, { recursive: true, mode: 0o700 });
    const markerPath = path.join(updatesDir, updateBootMarkerName);
    const tmpMarker = `${markerPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmpMarker, JSON.stringify({ version: app.getVersion(), pid: process.pid }), { mode: 0o600 });
    fs.renameSync(tmpMarker, markerPath);
  } catch { /* best-effort execution marker before DB init */ }
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let trayToolTipValue = 'Kimia';
let lastTrayState: 'idle' | 'running' | 'pending' | 'error' = 'idle';
let mainWindowReady = false;
let windowCreating: Promise<BrowserWindow> | null = null;
const pendingMenuActions: string[] = [];
let orch: Orchestrator | null = null;
let browser: BrowserWorkspace | null = null;
let isQuittingExplicitly = false;
let keepAliveInBackground = false;
let iconCtl: DockIconController | null = null;
let updater: AppUpdateManager | null = null;
let pluginManager: KimiPluginManager | null = null;
let voice: VoiceDictationManager | null = null;

function iconPath(name: string): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'resources', name),
    path.join(appRoot, 'resources', name),
  ];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  return '';
}

function nativeDir(): string {
  if (process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'native', 'kb-pty'))) return path.join(process.resourcesPath, 'native');
  return path.join(appRoot, 'resources', 'native');
}

function gatewayScriptPath(): string {
  const packed = process.resourcesPath ? path.join(process.resourcesPath, 'gateway.mjs') : '';
  if (packed && fs.existsSync(packed)) return packed;
  return path.join(appRoot, 'dist', 'gateway', 'gateway.mjs');
}

function sendToRenderer(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!orch) return;
    void ensureMainWindow()
      .then((w) => { if (w.isMinimized()) w.restore(); w.show(); w.focus(); })
      .catch(() => undefined);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function ensureMainWindow(): Promise<BrowserWindow> {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  if (windowCreating) return windowCreating;
  windowCreating = (async () => {
    const win = await createWindow();
    await win.loadFile(path.join(appRoot, 'dist', 'renderer', 'index.html'));
    return win;
  })().finally(() => { windowCreating = null; });
  return windowCreating;
}

function dispatchMenuAction(action: string): void {
  showMainWindow();
  if (mainWindowReady && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('kb:menu', action);
  } else {
    pendingMenuActions.push(action);
  }
}

function buildAppMenu(): void {
  const L = nativeMenuLabels();
  const sendMenu = (action: string) => () => {
    dispatchMenuAction(action);
  };
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Kimia',
      submenu: [
        { label: L.about, click: sendMenu('open-about') },
        { type: 'separator' },
        { label: L.settings, accelerator: 'CmdOrCtrl+,', click: sendMenu('open-settings') },
        { label: L.checkUpdates, click: sendMenu('open-updates') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { label: L.hideApp, role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { label: L.quitApp, accelerator: 'CmdOrCtrl+Q', click: () => void handleQuitRequest() },
      ],
    },
    {
      label: L.fileMenu,
      submenu: [
        { label: L.newBot, accelerator: 'CmdOrCtrl+N', click: sendMenu('new-bot') },
        { label: L.newGroup, accelerator: 'CmdOrCtrl+Shift+N', click: sendMenu('new-group') },
        { label: L.quickSwitch, accelerator: 'CmdOrCtrl+K', click: sendMenu('quick-switch') },
        { label: 'Open Plugins…', click: sendMenu('nav-plugins') },
        { type: 'separator' },
        {
          label: L.closeWindow,
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
          },
        },
      ],
    },
    {
      label: L.editMenu,
      submenu: [
        { label: L.undo, role: 'undo' },
        { label: L.redo, role: 'redo' },
        { type: 'separator' },
        { label: L.cut, role: 'cut' },
        { label: L.copy, role: 'copy' },
        { label: L.paste, role: 'paste' },
        { label: L.pastePlain, role: 'pasteAndMatchStyle' },
        { label: L.selectAll, role: 'selectAll' },
      ],
    },
    {
      label: L.viewMenu,
      submenu: [
        { label: L.toggleSidebar, accelerator: 'CmdOrCtrl+B', click: sendMenu('toggle-sidebar') },
        { label: 'Show Agent Details', click: sendMenu('toggle-agent-details') },
        { type: 'separator' },
        { label: L.chatWorkspace, click: sendMenu('nav-chat') },
        { label: L.tasks, accelerator: 'CmdOrCtrl+2', click: sendMenu('nav-tasks') },
        { label: L.approvals, accelerator: 'CmdOrCtrl+3', click: sendMenu('nav-approvals') },
        { label: L.routines, click: sendMenu('nav-routines') },
        { label: L.memory, click: sendMenu('nav-memory') },
        { label: L.browser, click: sendMenu('nav-browser') },
        { label: L.terminal, click: sendMenu('nav-terminal') },
        { label: L.skillsMcp, click: sendMenu('nav-tools') },
        { label: L.cu, click: sendMenu('nav-cu') },
        { type: 'separator' },
        { label: L.fullscreen, role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      role: 'windowMenu',
      submenu: [
        { label: L.minimize, role: 'minimize' },
        { label: L.zoom, role: 'zoom' },
        { type: 'separator' },
        { label: L.bringAllFront, role: 'front' },
      ],
    },
    {
      role: 'help',
      label: L.helpMenu,
      submenu: [
        { label: 'Keyboard Shortcuts', click: sendMenu('open-shortcuts') },
        { label: L.officialDocs, click: () => void shell.openExternal('https://moonshotai.github.io/kimi-code/en/') },
        { label: L.emergencyStop, click: () => void orch?.securityEmergencyStop({ reason: 'Native menu Emergency Stop' }) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let trayRefreshTimer: NodeJS.Timeout | null = null;
let trayTopLabels: string[] = [];

function scheduleTrayUpdate(): void {
  if (trayRefreshTimer) return;
  trayRefreshTimer = setTimeout(() => {
    trayRefreshTimer = null;
    try { updateTray(); } catch { /* best-effort tray refresh */ }
  }, 600);
}

function computeTrayState(): 'idle' | 'running' | 'pending' | 'error' {
  if (!orch) return 'idle';
  const sec = orch.securityGetState();
  if (sec.emergencyStopped) return 'error';
  if (orch.store.hasPendingApprovals()) return 'pending';
  const active = orch.turnEngine.activeJobSummaries().length;
  if (active > 0) return 'running';
  const es = orch.turnEngine.engineStatus;
  if (es.authState === 'auth_required' && !es.healthy) return 'error';
  return 'idle';
}

function buildTrayImage(state: 'idle' | 'running' | 'pending' | 'error'): Electron.NativeImage {
  const file = state === 'idle' ? 'trayTemplate.png' : `trayTemplate-${state}.png`;
  const p = iconPath(file) || iconPath('trayTemplate.png');
  const img = p ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
  if (!img.isEmpty()) img.setTemplateImage(true);
  return img;
}

function buildNativeTrayMenu(): Electron.Menu {
  const state = computeTrayState();
  const activeJobs = orch ? orch.turnEngine.activeJobSummaries() : [];
  const allTasks = orch ? orch.store.listTasks({}) : [];
  const runningTasks = allTasks.filter((t) => String(t.status) === 'RUNNING');
  const uniqueActiveAgents = new Set(activeJobs.map((j) => j.agentId));
  const pendingApprovals = orch ? orch.store.listApprovals({ status: 'pending', limit: 10 }) : [];
  const pendingApprovalCount = orch ? orch.store.countApprovals('pending') : 0;
  const emergencyStopped = orch ? orch.securityGetState().emergencyStopped : false;
  const stateLabel = emergencyStopped
    ? 'Stopped'
    : state === 'pending'
      ? 'Needs Approval'
      : state === 'running'
        ? 'Running'
        : state === 'error'
          ? 'Attention'
          : 'Idle';

  const agentSubmenu: Electron.MenuItemConstructorOptions[] = activeJobs.length
    ? activeJobs.slice(0, 12).map((j) => {
        const ag = orch!.store.getAgent(j.agentId);
        const secs = Math.max(1, Math.round((Date.now() - Date.parse(j.startedAt)) / 1000));
        return {
          label: `${ag?.name ?? 'Agent'} · ${secs}s`,
          submenu: [
            { label: 'Open Chat', click: () => dispatchMenuAction(`open-conv:${j.conversationId}`) },
            {
              label: 'Stop Agent',
              click: () => {
                void orch?.turnEngine.conversationCancel({ conversationId: j.conversationId, agentId: j.agentId });
                scheduleTrayUpdate();
              },
            },
          ],
        };
      })
    : [];

  const taskSubmenu: Electron.MenuItemConstructorOptions[] = runningTasks.length
    ? runningTasks.slice(0, 12).map((t) => {
        const ag = orch!.store.getAgent(t.agentId);
        return {
          label: `${t.brief.slice(0, 42)}${t.brief.length > 42 ? '…' : ''} · ${ag?.name ?? 'Agent'} (${String(t.status).replace('_', ' ')})`,
          click: () => {
            if (t.conversationId) dispatchMenuAction(`open-conv:${t.conversationId}`);
            else dispatchMenuAction('nav-tasks');
          },
        };
      })
    : [];

  const approvalSubmenu: Electron.MenuItemConstructorOptions[] = pendingApprovals.length
    ? [
        ...pendingApprovals.slice(0, 10).map((a) => ({
          label: `${a.toolTitle} — ${a.description.slice(0, 38)}`,
          click: () => dispatchMenuAction('nav-approvals'),
        })),
        { type: 'separator' as const },
        { label: 'Review All Approvals…', click: () => dispatchMenuAction('nav-approvals') },
      ]
    : [];

  const upd = updater?.getState();
  const updLabel = upd?.status === 'available' && upd.latestVersion
    ? `Check for Updates… (${upd.latestVersion} available)`
    : 'Check for Updates…';

  const template: Electron.MenuItemConstructorOptions[] = [
    { label: `Kimia — ${stateLabel}`, enabled: false },
    { label: 'Open Kimia', click: () => showMainWindow() },
    { label: 'New Agent', click: () => dispatchMenuAction('new-bot') },
    { label: 'New Chat', click: () => dispatchMenuAction('new-chat') },
    { type: 'separator' },
    uniqueActiveAgents.size
      ? { label: `Active Agents (${uniqueActiveAgents.size})`, submenu: agentSubmenu }
      : { label: 'Active Agents (0)', enabled: false },
    runningTasks.length
      ? { label: `Running Tasks (${runningTasks.length})`, submenu: taskSubmenu }
      : { label: 'Running Tasks (0)', enabled: false },
    pendingApprovalCount
      ? { label: `Pending Approvals (${pendingApprovalCount})`, submenu: approvalSubmenu }
      : { label: 'Pending Approvals (0)', enabled: false },
    { type: 'separator' },
    { label: 'Settings…', click: () => dispatchMenuAction('open-settings') },
    { label: updLabel, click: () => { dispatchMenuAction('open-updates'); void updater?.check(true).catch(() => undefined); } },
    { type: 'separator' },
    emergencyStopped
      ? {
          label: 'Resume Agents',
          click: () => {
            try { orch?.securityResumeAfterStop(); } catch { /* stop cancellation still in flight; keep stopped state visible */ }
            scheduleTrayUpdate();
          },
        }
      : {
          label: 'Stop All Agents…',
          click: async () => {
            const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
            const opts: Electron.MessageBoxOptions = {
              type: 'warning',
              title: 'Stop All Agents',
              message: 'Stop all active agent work?',
              detail: 'This cancels all running turns and pauses scheduled execution until you resume.',
              buttons: ['Cancel', 'Stop All Agents'],
              defaultId: 0,
              cancelId: 0,
            };
            const res = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
            if (res.response === 1) {
              await orch?.securityEmergencyStop({ reason: 'Menu bar Stop All Agents' });
              scheduleTrayUpdate();
            }
          },
        },
    { label: 'Quit Kimia', click: () => void handleQuitRequest(true) },
  ];

  trayTopLabels = template.map((it) => it.label || '').filter(Boolean);
  return Menu.buildFromTemplate(template);
}

function updateTray(): void {
  if (!orch) return;
  const settings = orch.settingsGet();
  const shouldShow = Boolean(settings.trayEnabled || settings.backgroundModeEnabled || keepAliveInBackground);
  const nextState = computeTrayState();
  if (shouldShow && !tray) {
    tray = new Tray(buildTrayImage(nextState));
    lastTrayState = nextState;
    tray.setToolTip('Kimia');
  } else if (!shouldShow && tray) {
    tray.destroy();
    tray = null;
  }
  if (tray) {
    if (nextState !== lastTrayState) {
      tray.setImage(buildTrayImage(nextState));
      lastTrayState = nextState;
    }
    const activeJobs = orch.turnEngine.activeJobSummaries();
    const pending = orch.store.countApprovals('pending');
    const uniqueAgentsCount = new Set(activeJobs.map((j) => j.agentId)).size;
    const runningCount = orch.store.listTasks({}).filter((t) => String(t.status) === 'RUNNING').length;
    const L = trayMenuLabels({ active: uniqueAgentsCount, running: runningCount, pending });
    trayToolTipValue = L.tooltip;
    tray.setToolTip(L.tooltip);
    // Native macOS NSMenu provides authentic Liquid Glass / frosted vibrancy, submenus, and zero extra renderer overhead.
    tray.setContextMenu(buildNativeTrayMenu());
  }
}

async function handleQuitRequest(forceQuit = false): Promise<void> {
  if (!orch) {
    isQuittingExplicitly = true;
    app.quit();
    return;
  }
  const hasActive = orch.hasActiveWork();
  const settings = orch.settingsGet();

  if (hasActive || forceQuit) {
    const opts = quitDialogContent({
      hasActive,
      backgroundModeEnabled: settings.backgroundModeEnabled,
      forceQuit,
    });
    const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
    const res = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    if (opts.keepRunningIndex !== null && res.response === opts.keepRunningIndex) {
      keepAliveInBackground = true;
      isQuittingExplicitly = false;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
      updateTray();
      return;
    }
    if (res.response !== opts.quitIndex) return;
  }

  keepAliveInBackground = false;
  isQuittingExplicitly = true;
  await cleanupAndQuit();
}

async function cleanupAndQuit(): Promise<void> {
  if (trayRefreshTimer) { clearTimeout(trayRefreshTimer); trayRefreshTimer = null; }
  if (tray) {
    try { tray.destroy(); } catch { /* best effort */ }
    tray = null;
  }
  updater?.dispose();
  voice?.dispose();
  pluginManager?.dispose();
  iconCtl?.stop();
  try {
    browser?.disposeAll();
    await orch?.close();
  } catch {
    // best-effort shutdown
  }
  app.exit(0);
}

async function createWindow(): Promise<BrowserWindow> {
  if (!orch) throw new Error('Orchestrator not initialized');
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 720,
    title: 'Kimia',
    backgroundColor: '#000000',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 15 },
    show: false,
    webPreferences: {
      preload: path.join(appRoot, 'dist', 'preload', 'index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() ?? '';
    if (url !== current && !url.startsWith('http://localhost:') && !url.startsWith('http://127.0.0.1:')) {
      const stripHash = (s: string) => s.split('#')[0];
      if (stripHash(url) !== stripHash(current)) event.preventDefault();
    }
  });

  browser?.disposeAll();
  browser = new BrowserWorkspace(mainWindow, orch.store, orch.appDataDir, (input) => {
    orch?.turnEngine.emitStream(input);
  });
  orch.setBrowserBridge(browser);
  browser.setSafetyHooks({ isEmergencyStopped: () => Boolean(orch!.store.getKv('security.emergencyStopped', false)) });

  mainWindow.webContents.on('did-finish-load', () => {
    mainWindowReady = true;
    setTimeout(() => {
      while (pendingMenuActions.length) {
        const action = pendingMenuActions.shift()!;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('kb:menu', action);
      }
    }, 120);
  });

  const winRef = mainWindow;
  winRef.on('close', (event) => {
    if (isQuittingExplicitly) return;
    const s = orch?.settingsGet();
    const opts = {
      isQuittingExplicitly,
      keepAliveInBackground,
      backgroundModeEnabled: Boolean(s?.backgroundModeEnabled),
      trayEnabled: Boolean(s?.trayEnabled),
      hasActiveWork: Boolean(orch?.hasActiveWork()),
    };
    if (shouldHideWindowOnClose(opts)) {
      event.preventDefault();
      winRef.hide();
    } else if (opts.hasActiveWork) {
      event.preventDefault();
      void handleQuitRequest();
    }
  });
  winRef.on('closed', () => {
    mainWindowReady = false;
    if (mainWindow === winRef) mainWindow = null;
  });

  return mainWindow;
}

const gotLock = process.env.KIMI_BOT_DISABLE_SINGLE_INSTANCE === '1' || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.on('before-quit', (event) => {
    if (isQuittingExplicitly) return;
    if (orch?.hasActiveWork()) {
      event.preventDefault();
      void handleQuitRequest();
      return;
    }
    // Native macOS quit (Dock Quit, Cmd+Q, system logout, app.quit()) must allow window close events to complete.
    isQuittingExplicitly = true;
    keepAliveInBackground = false;
  });

  void app.whenReady().then(async () => {
    prepareSecretStorageKey();
    app.setAboutPanelOptions({
      applicationName: 'Kimia',
      applicationVersion: app.getVersion(),
      version: app.getVersion(),
      copyright: 'Copyright © 2026 Kimia contributors. Unofficial independent project.',
    });
    process.env.KB_NATIVE_DIR = nativeDir();

    const nDir = nativeDir();
    orch = new Orchestrator({
      appDataDir: dataDir,
      appVersion: app.getVersion(),
      gatewayScriptPath: gatewayScriptPath(),
      ptyHelperPath: path.join(nDir, 'kb-pty'),
      cuHelperPath: path.join(nDir, 'kb-cu-helper'),
      secretCipher: createElectronSecretCipher(),
    });

    orch.setNotifyListener(({ title, body, kind }) => {
      const settings = orch!.settingsGet();
      if (kind === 'approval' && !settings.notifyOnApproval) return;
      if (kind === 'complete' && !settings.notifyOnTaskComplete) return;
      if (Notification.isSupported()) {
        const n = new Notification({ title: systemNotificationTitle(title, kind), body: body.slice(0, 200) });
        n.on('click', () => {
          showMainWindow();
          if (kind === 'approval') sendToRenderer('kb:menu', 'nav-approvals');
        });
        n.show();
      }
    });

    const settings = orch.settingsGet();
    if (settings.launchAtLogin) app.setLoginItemSettings({ openAtLogin: true });
    keepAliveInBackground = settings.backgroundModeEnabled;

    orch.onStream((ev) => {
      sendToRenderer('kb:stream', ev);
      scheduleTrayUpdate();
    });
    powerMonitor.on('resume', () => { scheduleTrayUpdate(); });

    await orch.init({ autoProbeEngine: false });
    iconCtl = new DockIconController(appRoot, () => orch!.settingsGet().appIcon, (s) => sendToRenderer('kb:icon-state', s));
    iconCtl.start();
    updater = new AppUpdateManager({
      orch: orch!,
      currentVersion: app.getVersion(),
      emit: (state) => sendToRenderer('kb:updates', state),
      prepareQuitForInstall: async () => {
        isQuittingExplicitly = true;
        keepAliveInBackground = false;
        await cleanupAndQuit();
      },
    });
    updater.start();
    const win = await createWindow();
    pluginManager = new KimiPluginManager({ getEnginePathOverride: () => orch?.settingsGet().enginePathOverride ?? null });

    voice = new VoiceDictationManager({ helperPath: process.env.KIMI_BOT_SPEECH_HELPER_PATH || path.join(nDir, 'kb-speech'), emit: (snap) => sendToRenderer('kb:voice', snap) });
    registerIpcHandlers({
      win,
      voice,
      orch: orch!,
      browser: browser!,
      iconCtl,
      updater,
      plugins: pluginManager,
      refreshMenu: () => buildAppMenu(),
      getTrayStatus: () => ({ visible: Boolean(tray && !tray.isDestroyed()), itemLabels: trayTopLabels, tooltip: trayToolTipValue }),
      onSettingsApplied: (updated) => {
        keepAliveInBackground = Boolean(updated.backgroundModeEnabled || keepAliveInBackground);
        updateTray();
      },
      onRequestQuitMode: (mode) => {
        if (mode === 'background') {
          keepAliveInBackground = true;
          if (mainWindow) mainWindow.hide();
          updateTray();
        } else if (mode === 'quit_stop') {
          keepAliveInBackground = false;
          isQuittingExplicitly = true;
          void cleanupAndQuit();
        }
      },
    });

    buildAppMenu();
    updateTray();
    mainWindow?.once('ready-to-show', () => mainWindow?.show());
    await mainWindow!.loadFile(path.join(appRoot, 'dist', 'renderer', 'index.html'));
    if (process.env.KIMI_BOT_AUTO_SHOW !== '0') mainWindow?.show();
    if (/^launch-health-\d+\.json$/.test(updateHealthFileName)) {
      try {
        const updatesDir = path.join(dataDir, 'updates');
        fs.mkdirSync(updatesDir, { recursive: true, mode: 0o700 });
        const healthPath = path.join(updatesDir, updateHealthFileName);
        const tmpHealth = `${healthPath}.tmp-${process.pid}`;
        fs.writeFileSync(tmpHealth, JSON.stringify({ version: app.getVersion(), pid: process.pid }), { mode: 0o600 });
        fs.renameSync(tmpHealth, healthPath);
      } catch { /* best-effort health handshake signal */ }
    }
    try { updater?.finalizePendingHealthyInstall(); } catch { /* never block UI on cleanup */ }
    void orch.turnEngine.engineProbe().catch(() => undefined);
  });

  app.on('activate', () => {
    showMainWindow();
  });

  app.on('will-quit', () => {
    voice?.dispose();
    pluginManager?.dispose();
    updater?.dispose();
    iconCtl?.stop();
  });

  app.on('window-all-closed', () => {
    const s = orch?.settingsGet();
    const keep = shouldKeepRunningOnWindowAllClosed({
      isQuittingExplicitly,
      keepAliveInBackground,
      backgroundModeEnabled: Boolean(s?.backgroundModeEnabled),
      trayEnabled: Boolean(s?.trayEnabled),
    });
    if (!keep && !isQuittingExplicitly) {
      void handleQuitRequest(true).catch(() => app.exit(0));
    }
  });
}
