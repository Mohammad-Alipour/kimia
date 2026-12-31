import { BrowserWindow, screen, type Rectangle, type Tray } from 'electron';

export interface PopoverRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const TRAY_POPOVER_WIDTH = 388;
export const TRAY_POPOVER_HEIGHT = 560;

/**
 * Computes screen-clamped coordinates anchoring the Control Center popover directly beneath
 * (or beside) the macOS Menu Bar Tray icon across single/multi-monitor setups.
 */
export function computeTrayPopoverBounds(
  trayBounds: Rectangle,
  workArea: Rectangle,
  width = TRAY_POPOVER_WIDTH,
  height = TRAY_POPOVER_HEIGHT,
): PopoverRect {
  const clampedW = Math.min(width, Math.max(320, workArea.width - 16));
  const clampedH = Math.min(height, Math.max(360, workArea.height - 16));
  const idealX = Math.round(trayBounds.x + trayBounds.width / 2 - clampedW / 2);
  const x = Math.max(workArea.x + 8, Math.min(idealX, workArea.x + workArea.width - clampedW - 8));
  const belowTrayY = Math.round(trayBounds.y + trayBounds.height + 6);
  const y = Math.max(workArea.y + 4, Math.min(belowTrayY, workArea.y + workArea.height - clampedH - 8));
  return { x, y, width: clampedW, height: clampedH };
}

export class TrayPopoverController {
  private win: BrowserWindow | null = null;
  private lastBlurAt = 0;

  constructor(
    private preloadPath: string,
    private rendererIndexPath: string,
  ) {}

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      width: TRAY_POPOVER_WIDTH,
      height: TRAY_POPOVER_HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      transparent: true,
      hasShadow: true,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {
      // platform fallback
    }
    win.on('blur', () => {
      this.lastBlurAt = Date.now();
      this.hide();
    });
    win.on('closed', () => {
      this.win = null;
    });
    void win.loadFile(this.rendererIndexPath, { query: { view: 'tray' } });
    this.win = win;
    return win;
  }

  toggle(tray: Tray | null): boolean {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.hide();
      return false;
    }
    // Avoid immediate re-open when clicking the tray icon itself caused blur right before click.
    if (Date.now() - this.lastBlurAt < 180) return false;
    this.show(tray);
    return true;
  }

  show(tray: Tray | null): void {
    const win = this.ensureWindow();
    const trayBounds = tray && !tray.isDestroyed() ? tray.getBounds() : { x: 0, y: 0, width: 28, height: 24 };
    const anchorPoint = trayBounds.width > 0
      ? { x: Math.round(trayBounds.x + trayBounds.width / 2), y: Math.round(trayBounds.y + trayBounds.height / 2) }
      : screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(anchorPoint);
    const bounds = computeTrayPopoverBounds(
      trayBounds.width > 0 ? trayBounds : { x: display.workArea.x + display.workArea.width - 140, y: display.bounds.y, width: 28, height: 24 },
      display.workArea,
    );
    win.setBounds(bounds, false);
    win.show();
    win.focus();
    win.webContents.send('kb:stream', { kind: 'run_event', data: { type: 'tray_refresh' } });
  }

  hide(): void {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.win.hide();
    }
  }

  broadcast(ev: unknown): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('kb:stream', ev);
    }
  }

  dispose(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
  }
}
