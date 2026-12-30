import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, shell, dialog } from 'electron';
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
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function buildAppMenu(): void {
  const L = nativeMenuLabels();
  const sendMenu = (action: string) => () => {
    showMainWindow();
    sendToRenderer('kb:menu', action);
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
            if (mainWindow) {
              if (keepAliveInBackground || (orch?.settingsGet().backgroundModeEnabled && !isQuittingExplicitly)) {
                mainWindow.hide();
              } else {
                mainWindow.close();
              }
            }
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
let trayMenuLabels: string[] = [];

function scheduleTrayUpdate(): void {
  if (trayRefreshTimer) return;
  trayRefreshTimer = setTimeout(() => {
    trayRefreshTimer = null;
    try { updateTray(); } catch { /* best-effort tray refresh */ }
  }, 600);
}

function updateTray(): void {
  if (!orch) return;
  const settings = orch.settingsGet();
  const shouldShow = Boolean(settings.trayEnabled || settings.backgroundModeEnabled);
  if (shouldShow && !tray) {
    const p = iconPath('trayTemplate.png');
    const img = p ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
    if (!img.isEmpty()) img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('Kimia');
  } else if (!shouldShow && tray) {
    tray.destroy();
    tray = null;
  }
  if (tray) {
    const activeJobs = orch.turnEngine.activeJobSummaries();
    const pending = orch.store.listApprovals({ status: 'pending' }).length;
    tray.setToolTip(`Kimia — ${activeJobs.length} active run(s), ${pending} pending approval(s)`);

    const agentMenuItems: Electron.MenuItemConstructorOptions[] = [];
    const seenAgents = new Set<string>();
    for (const j of activeJobs) {
      if (seenAgents.has(j.agentId)) continue;
      seenAgents.add(j.agentId);
      const ag = orch.store.getAgent(j.agentId);
      agentMenuItems.push({
        label: `${ag?.name ?? 'Agent'} — running`,
        click: () => { showMainWindow(); sendToRenderer('kb:menu', `open-conv:${j.conversationId}`); },
      });
    }

    const taskMenuItems: Electron.MenuItemConstructorOptions[] = activeJobs.length
      ? activeJobs.slice(0, 12).map((j) => {
          const ag = orch!.store.getAgent(j.agentId);
          const secs = Math.max(1, Math.round((Date.now() - Date.parse(j.startedAt)) / 1000));
          return {
            label: `${ag?.name ?? 'Run'} · ${secs}s`,
            click: () => { showMainWindow(); sendToRenderer('kb:menu', `open-conv:${j.conversationId}`); },
          };
        })
      : [{ label: 'No running tasks', enabled: false }];

    const menu = Menu.buildFromTemplate([
      { label: 'Open Kimia', click: () => showMainWindow() },
      { type: 'separator' },
      { label: `Active agents (${activeJobs.length})`, submenu: agentMenuItems.length ? agentMenuItems : [{ label: 'No active agents', enabled: false }] },
      { label: `Running tasks (${activeJobs.length})`, submenu: taskMenuItems },
      { label: pending > 0 ? `Pending approvals (${pending})` : 'Pending approvals', click: sendMenuOpenApprovals },
      { type: 'separator' },
      { label: 'New Agent', click: () => { showMainWindow(); sendToRenderer('kb:menu', 'new-bot'); } },
      { label: 'Settings', click: () => { showMainWindow(); sendToRenderer('kb:menu', 'open-settings'); } },
      { label: 'Check for updates', click: () => { void updater?.check(true).catch(() => undefined); } },
      { type: 'separator' },
      { label: 'Emergency Stop All Agent Work', click: () => void orch?.securityEmergencyStop({ reason: 'Tray emergency stop' }) },
      { label: 'Quit Kimia', click: () => void handleQuitRequest(true) },
    ]);
    tray.setContextMenu(menu);
    trayMenuLabels = menu.items.map((it) => it.label).filter((l) => Boolean(l));
  }
}

function sendMenuOpenApprovals(): void {
  showMainWindow();
  sendToRenderer('kb:menu', 'nav-approvals');
}

async function handleQuitRequest(forceQuit = false): Promise<void> {
  if (!orch) {
    isQuittingExplicitly = true;
    app.quit();
    return;
  }
  const hasActive = orch.hasActiveWork();
  const settings = orch.settingsGet();

  if (hasActive && settings.backgroundModeEnabled && !forceQuit) {
    keepAliveInBackground = true;
    isQuittingExplicitly = false;
    if (mainWindow) mainWindow.hide();
    updateTray();
    return;
  }

  if (hasActive || forceQuit) {
    const res = await dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      title: 'Quit Kimia?',
      message: hasActive ? 'Agent runs are currently active.' : 'Quit Kimia?',
      detail: hasActive
        ? 'Quit and stop tasks interrupts in-flight Kimi turns. External side effects already completed cannot be undone. Or keep running in the background while this Mac is awake.'
        : 'Active background runs will stop if you quit.',
      buttons: settings.backgroundModeEnabled && !forceQuit ? ['Keep Running in Background', 'Quit and Stop Tasks', 'Cancel'] : ['Quit and Stop Tasks', 'Cancel'],
      defaultId: 0,
      cancelId: settings.backgroundModeEnabled && !forceQuit ? 2 : 1,
    });
    if (settings.backgroundModeEnabled && !forceQuit) {
      if (res.response === 0) {
        keepAliveInBackground = true;
        if (mainWindow) mainWindow.hide();
        updateTray();
        return;
      }
      if (res.response !== 1) return;
    } else {
      if (res.response !== 0) return;
    }
  }

  keepAliveInBackground = false;
  isQuittingExplicitly = true;
  await cleanupAndQuit();
}

async function cleanupAndQuit(): Promise<void> {
  if (trayRefreshTimer) { clearTimeout(trayRefreshTimer); trayRefreshTimer = null; }
  updater?.dispose();
  voice?.dispose();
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

  browser = new BrowserWorkspace(mainWindow, orch.store, orch.appDataDir, (input) => {
    orch?.turnEngine.emitStream(input);
  });
  orch.setBrowserBridge(browser);
  browser.setSafetyHooks({ isEmergencyStopped: () => Boolean(orch!.store.getKv('security.emergencyStopped', false)) });

  mainWindow.on('close', (event) => {
    if (!isQuittingExplicitly) {
      if (keepAliveInBackground || (orch?.settingsGet().backgroundModeEnabled && !mainWindow!.isDestroyed())) {
        event.preventDefault();
        mainWindow?.hide();
      } else if (orch?.hasActiveWork()) {
        event.preventDefault();
        void handleQuitRequest();
      }
    }
  });

  return mainWindow;
}

const gotLock = process.env.KIMI_BOT_DISABLE_SINGLE_INSTANCE === '1' || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());

  app.on('before-quit', (event) => {
    if (!isQuittingExplicitly && orch?.hasActiveWork()) {
      event.preventDefault();
      void handleQuitRequest();
    }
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
        const n = new Notification({ title, body: body.slice(0, 200) });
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
      getTrayStatus: () => ({ visible: Boolean(tray && !tray.isDestroyed()), itemLabels: trayMenuLabels }),
      onSettingsApplied: (updated) => {
        keepAliveInBackground = Boolean(updated.backgroundModeEnabled);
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
    if (!keepAliveInBackground && !isQuittingExplicitly) {
      void handleQuitRequest(true).catch(() => app.exit(0));
    }
  });
}
