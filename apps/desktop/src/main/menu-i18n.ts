const enLabels = {
  about: 'About Kimia',
  settings: 'Settings…',
  checkUpdates: 'Check for Updates…',
  hideApp: 'Hide Kimia',
  quitApp: 'Quit Kimia…',
  fileMenu: 'File',
  newBot: 'New Bot',
  newGroup: 'New Group Chat',
  quickSwitch: 'Quick Switch…',
  closeWindow: 'Close Window',
  editMenu: 'Edit',
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  pastePlain: 'Paste and Match Style',
  selectAll: 'Select All',
  viewMenu: 'View',
  toggleSidebar: 'Toggle Sidebar',
  chatWorkspace: 'Chat Workspace',
  tasks: 'Tasks',
  approvals: 'Approvals',
  routines: 'Routines',
  memory: 'Memory',
  browser: 'Browser',
  terminal: 'Terminal',
  skillsMcp: 'Plugins',
  cu: 'Computer Use',
  fullscreen: 'Toggle Full Screen',
  minimize: 'Minimize',
  zoom: 'Zoom',
  bringAllFront: 'Bring All to Front',
  helpMenu: 'Help',
  officialDocs: 'Kimi Code Official Documentation',
  emergencyStop: 'Emergency Stop All Agent Work',
} as const;

export type MenuLabelKey = keyof typeof enLabels;

export function nativeMenuLabels(): Record<MenuLabelKey, string> {
  return enLabels;
}
