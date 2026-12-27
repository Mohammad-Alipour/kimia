import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, shell, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Orchestrator } from '@kimi-bot/core';
import { BrowserWorkspace } from './browser.js';
import { registerIpcHandlers } from './ipc.js';
import { createElectronSecretCipher } from './secrets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..', '..');

const dataDir = process.env.KIMI_BOT_DATA_DIR ? path.resolve(process.env.KIMI_BOT_DATA_DIR) : path.join(app.getPath('appData'), 'KimiBot');
app.setName('Kimi Bot');
app.setPath('userData', dataDir);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let orch: Orchestrator | null = null;
let browser: BrowserWorkspace | null = null;
let isQuittingExplicitly = false;
let keepAliveInBackground = false;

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
  const sendMenu = (action: string) => () => {
    showMainWindow();
    sendToRenderer('kb:menu', action);
  };
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Kimi Bot',
      submenu: [
        { label: 'About Kimi Bot', click: sendMenu('open-about') },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: sendMenu('open-settings') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide Kimi Bot' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { label: 'Quit Kimi Bot…', accelerator: 'CmdOrCtrl+Q', click: () => void handleQuitRequest() },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'New Bot', accelerator: 'CmdOrCtrl+N', click: sendMenu('new-bot') },
        { label: 'New Group Chat', accelerator: 'CmdOrCtrl+Shift+N', click: sendMenu('new-group') },
        { label: 'Quick Switch…', accelerator: 'CmdOrCtrl+K', click: sendMenu('quick-switch') },
        { type: 'separator' },
        {
          label: 'Close Window',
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
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Chat Workspace', click: sendMenu('nav-chat') },
        { label: 'Tasks', accelerator: 'CmdOrCtrl+2', click: sendMenu('nav-tasks') },
        { label: 'Approvals', accelerator: 'CmdOrCtrl+3', click: sendMenu('nav-approvals') },
        { label: 'Routines', click: sendMenu('nav-routines') },
        { label: 'Memory', click: sendMenu('nav-memory') },
        { label: 'Browser', click: sendMenu('nav-browser') },
        { label: 'Terminal', click: sendMenu('nav-terminal') },
        { label: 'Skills & MCP', click: sendMenu('nav-tools') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      role: 'windowMenu',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }],
    },
    {
      role: 'help',
      submenu: [
        { label: 'Kimi Code Official Documentation', click: () => void shell.openExternal('https://moonshotai.github.io/kimi-code/en/') },
        { label: 'Emergency Stop All Agent Work', click: () => void orch?.securityEmergencyStop({ reason: 'Native menu Emergency Stop' }) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function updateTray(): void {
  if (!orch) return;
  const settings = orch.settingsGet();
  if (settings.backgroundModeEnabled && !tray) {
    const p = iconPath('trayTemplate.png');
    const img = p ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
    if (!img.isEmpty()) img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('Kimi Bot');
    tray.on('click', () => showMainWindow());
  } else if (!settings.backgroundModeEnabled && tray) {
    tray.destroy();
    tray = null;
  }
  if (tray) {
    const activeCount = orch.turnEngine.activeJobSummaries().length;
    const pending = orch.store.listApprovals({ status: 'pending' }).length;
    tray.setToolTip(`Kimi Bot — ${activeCount} active run(s), ${pending} approval(s)`);
    const menu = Menu.buildFromTemplate([
      { label: activeCount > 0 ? `${activeCount} agent run(s) active` : 'Kimi Bot idle', enabled: false },
      { type: 'separator' },
      { label: 'Open Kimi Bot', click: () => showMainWindow() },
      { label: pending > 0 ? `Review ${pending} pending approval(s)` : 'No pending approvals', enabled: pending > 0, click: sendMenuOpenApprovals },
      { type: 'separator' },
      { label: 'Emergency Stop All Agent Work', click: () => void orch?.securityEmergencyStop({ reason: 'Tray emergency stop' }) },
      { label: 'Quit and stop all runs…', click: () => void handleQuitRequest(true) },
    ]);
    tray.setContextMenu(menu);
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
      title: 'Quit Kimi Bot?',
      message: hasActive ? 'Agent runs are currently active.' : 'Quit Kimi Bot?',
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
    title: 'Kimi Bot',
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
    process.env.KB_NATIVE_DIR = nativeDir();
    const iconP = iconPath('icon.png');
    if (iconP && app.dock) app.dock.setIcon(nativeImage.createFromPath(iconP));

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
    });

    await orch.init({ autoProbeEngine: false });
    const win = await createWindow();

    registerIpcHandlers({
      win,
      orch: orch!,
      browser: browser!,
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
    void orch.turnEngine.engineProbe().catch(() => undefined);
  });

  app.on('activate', () => {
    showMainWindow();
  });

  app.on('window-all-closed', () => {
    if (!keepAliveInBackground && !isQuittingExplicitly) {
      void handleQuitRequest(true).catch(() => app.exit(0));
    }
  });
}
