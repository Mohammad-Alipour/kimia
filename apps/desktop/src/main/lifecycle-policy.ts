export interface WindowCloseInput {
  isQuittingExplicitly: boolean;
  keepAliveInBackground: boolean;
  backgroundModeEnabled: boolean;
  trayEnabled: boolean;
  hasActiveWork: boolean;
}

export interface WindowAllClosedInput {
  isQuittingExplicitly: boolean;
  keepAliveInBackground: boolean;
  backgroundModeEnabled: boolean;
  trayEnabled: boolean;
}

/**
 * On macOS, closing the window hides it (keeping agents and the Tray status icon alive) whenever
 * background execution or the menu-bar Tray icon is enabled. Otherwise active agent runs prompt
 * the explicit quit dialog and idle windows close normally.
 */
export function shouldHideWindowOnClose(input: WindowCloseInput): boolean {
  if (input.isQuittingExplicitly) return false;
  return input.keepAliveInBackground || input.backgroundModeEnabled || input.trayEnabled;
}

export function shouldKeepRunningOnWindowAllClosed(input: WindowAllClosedInput): boolean {
  if (input.isQuittingExplicitly) return false;
  return input.keepAliveInBackground || input.backgroundModeEnabled || input.trayEnabled;
}
