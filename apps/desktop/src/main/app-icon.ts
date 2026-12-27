import { app, nativeImage, nativeTheme } from 'electron';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { AppError, resolveEffectiveIconMode, type AppIconMode } from '@kimi-bot/protocol';

export interface AppIconState {
  mode: AppIconMode;
  effective: 'dark' | 'light';
  systemUsesDark: boolean;
  dockIconFile: string;
  dockBitmapSha256: string;
  dockImageSize: { width: number; height: number };
}

export class DockIconController {
  private mode: AppIconMode = 'dark';
  private lastIconFile = '';
  private lastBitmapSha256 = '';
  private lastImageSize: { width: number; height: number } = { width: 0, height: 0 };
  private readonly onNativeThemeUpdated = () => {
    if (this.mode === 'system') this.apply('system');
  };

  constructor(
    private readonly appRoot: string,
    private readonly getSettingsMode: () => AppIconMode,
    private readonly onState?: (state: AppIconState) => void,
  ) {}

  start(): void {
    nativeTheme.on('updated', this.onNativeThemeUpdated);
    this.apply(this.getSettingsMode());
  }

  stop(): void {
    nativeTheme.removeListener('updated', this.onNativeThemeUpdated);
  }

  apply(mode: AppIconMode): AppIconState {
    if (mode !== 'dark' && mode !== 'light' && mode !== 'system') {
      throw new AppError('INVALID_APP_ICON', 'App icon mode must be dark, light or system');
    }
    this.mode = mode;
    const effective = resolveEffectiveIconMode(mode, nativeTheme.shouldUseDarkColors);
    const fileName = `icon-${effective}.png`;
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'resources', 'icons', fileName) : '',
      path.join(this.appRoot, 'resources', 'icons', fileName),
    ];
    const chosen = candidates.find((c) => c && fs.existsSync(c));
    if (chosen && app.dock) {
      const img = nativeImage.createFromPath(chosen);
      if (!img.isEmpty()) {
        app.dock.setIcon(img);
        this.lastIconFile = chosen;
        this.lastBitmapSha256 = createHash('sha256').update(img.toPNG()).digest('hex');
        this.lastImageSize = img.getSize();
      }
    }
    const state = this.getState();
    this.onState?.(state);
    return state;
  }

  getState(): AppIconState {
    const mode = this.getSettingsMode() ?? this.mode;
    return {
      mode,
      effective: resolveEffectiveIconMode(mode, nativeTheme.shouldUseDarkColors),
      systemUsesDark: nativeTheme.shouldUseDarkColors,
      dockIconFile: this.lastIconFile,
      dockBitmapSha256: this.lastBitmapSha256,
      dockImageSize: { ...this.lastImageSize },
    };
  }
}
