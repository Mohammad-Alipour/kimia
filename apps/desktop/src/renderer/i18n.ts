export const en = {
  appName: 'Kimi Bot',
  tagline: 'Local AI teammate workspace',
  disclaimer: 'Independent, unofficial application. Not endorsed by Moonshot AI, xAI, Cursor or OpenBot.',
  newAgent: 'New Agent',
  newGroupChat: 'New Group Chat',
  newChat: 'New Chat',
  searchPlaceholder: 'Search agents, chats, tasks… (⌘K)',
  chooseWorkspace: 'Choose workspace folder…',
  addProject: 'Add Project',
  chat: 'Chats',
  pinned: 'Pinned',
  groups: 'Groups',
  workspace: 'Workspace',
  integrations: 'Integrations',
  views: {
    chat: 'Chat',
    tasks: 'Tasks',
    approvals: 'Approvals',
    routines: 'Routines',
    memory: 'Memory',
    browser: 'Browser',
    terminal: 'Terminal',
    tools: 'Skills & MCP',
    cu: 'Computer Use',
    settings: 'Settings',
  },
  send: 'Send',
  stop: 'Stop',
  queue: 'Queue',
  composerPlaceholder: 'Message your teammate… Use @Name to address agents in groups.',
  alwaysAskNote: 'Always Ask is enforced: Default and Plan modes only. File writes go through Kimi Bot approval cards (including git worktree files); non-read-only shell commands ask via Kimi. Kimi read-only shell commands and file reads may run locally without prompts.',
  engineMissing: 'Kimi Code CLI 2.x not found',
  authRequired: 'Kimi sign-in required',
  signInWithKimi: 'Sign in with Kimi',
  checkAgain: 'Check again',
  chooseBinary: 'Choose kimi binary…',
  officialInstall: 'Official install guide',
} as const;

export type StringKey = Exclude<keyof typeof en, 'views'>;
export function t(key: StringKey): string {
  return en[key];
}
