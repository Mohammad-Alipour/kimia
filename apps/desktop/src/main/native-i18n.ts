export interface TrayCounts {
  active: number;
  running: number;
  pending: number;
}

export function trayMenuLabels(counts: TrayCounts) {
  return {
    tooltip: `Kimia — ${counts.active} active agent(s), ${counts.running} running task(s), ${counts.pending} pending approval(s)`,
    open: 'Open Kimia',
    activeAgents: `Active agents (${counts.active})`,
    activeAgentsEmpty: 'No active agents',
    runningTasks: `Running tasks (${counts.running})`,
    runningTasksEmpty: 'No running tasks',
    runningSuffix: 'running',
    pendingApprovals: counts.pending > 0 ? `Pending approvals (${counts.pending})` : 'Pending approvals',
    newAgent: 'New Agent',
    settings: 'Settings',
    checkUpdates: 'Check for updates',
    emergencyStop: 'Emergency Stop All Agent Work',
    quit: 'Quit Kimia',
  };
}

export interface QuitDialogContent {
  type: 'warning';
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
  keepRunningIndex: number | null;
  quitIndex: number;
}

export function quitDialogContent(opts: { hasActive: boolean; backgroundModeEnabled: boolean; forceQuit: boolean }): QuitDialogContent {
  const threeWay = opts.backgroundModeEnabled && !opts.forceQuit;
  return {
    type: 'warning',
    title: opts.hasActive ? 'Quit Kimia?' : 'Quit Kimia?',
    message: opts.hasActive ? 'Agent runs are currently active.' : 'Quit Kimia?',
    detail: opts.hasActive
      ? 'Quit and stop tasks interrupts in-flight Kimi turns. External side effects already completed cannot be undone. Or keep running in the background while this Mac is awake.'
      : 'Active background runs will stop if you quit.',
    buttons: threeWay ? ['Keep Running in Background', 'Quit and Stop Tasks', 'Cancel'] : ['Quit and Stop Tasks', 'Cancel'],
    defaultId: threeWay ? 2 : 1,
    cancelId: threeWay ? 2 : 1,
    keepRunningIndex: threeWay ? 0 : null,
    quitIndex: threeWay ? 1 : 0,
  };
}

export function systemNotificationTitle(title: string, _kind: 'approval' | 'complete' | 'auth'): string {
  return title;
}
