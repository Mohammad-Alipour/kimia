export type NativeUiLang = 'en' | 'fa';

export function toNativeUiLang(value: string | null | undefined): NativeUiLang {
  return value === 'fa' ? 'fa' : 'en';
}

export interface TrayCounts {
  active: number;
  running: number;
  pending: number;
}

export function trayMenuLabels(lang: NativeUiLang, counts: TrayCounts) {
  const en = {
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
  if (lang === 'en') return en;
  return {
    tooltip: `Kimia — ${counts.active} ایجنت فعال، ${counts.running} تسک در حال اجرا، ${counts.pending} تأیید در انتظار`,
    open: 'باز کردن Kimia',
    activeAgents: `ایجنت‌های فعال (${counts.active})`,
    activeAgentsEmpty: 'ایجنت فعالی نیست',
    runningTasks: `تسک‌های در حال اجرا (${counts.running})`,
    runningTasksEmpty: 'تسکی در حال اجرا نیست',
    runningSuffix: 'در حال اجرا',
    pendingApprovals: counts.pending > 0 ? `تأییدهای در انتظار (${counts.pending})` : 'تأییدهای در انتظار',
    newAgent: 'ایجنت جدید',
    settings: 'تنظیمات',
    checkUpdates: 'بررسی به‌روزرسانی',
    emergencyStop: 'توقف اضطراری همهٔ کارهای ایجنت',
    quit: 'خروج از Kimia',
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

export function quitDialogContent(lang: NativeUiLang, opts: { hasActive: boolean; backgroundModeEnabled: boolean; forceQuit: boolean }): QuitDialogContent {
  const threeWay = opts.backgroundModeEnabled && !opts.forceQuit;
  const fa = lang === 'fa';
  const title = fa ? (opts.hasActive ? 'خروج از Kimia با تسک فعال؟' : 'خروج از Kimia؟') : (opts.hasActive ? 'Quit Kimia?' : 'Quit Kimia?');
  const message = fa
    ? (opts.hasActive ? 'اجرای ایجنت‌ها در حال حاضر فعال است.' : 'از Kimia خارج می‌شوید؟')
    : (opts.hasActive ? 'Agent runs are currently active.' : 'Quit Kimia?');
  const detail = fa
    ? (opts.hasActive
        ? 'با خروج و توقف، اجرای نیمه‌تمام Kimi قطع می‌شود و عوارض جانبی خارجی که قبلاً انجام شده برگشت‌ناپذیر است. در صورت تمایل می‌توانید Kimia را تا بیدار بودن مک در پس‌زمینه نگه دارید.'
        : 'اجراهای فعال پس‌زمینه با خروج از برنامه متوقف می‌شوند.')
    : (opts.hasActive
        ? 'Quit and stop tasks interrupts in-flight Kimi turns. External side effects already completed cannot be undone. Or keep running in the background while this Mac is awake.'
        : 'Active background runs will stop if you quit.');
  const buttons = fa
    ? (threeWay ? ['ادامهٔ اجرا در پس‌زمینه', 'خروج و توقف تسک‌ها', 'لغو'] : ['خروج و توقف تسک‌ها', 'لغو'])
    : (threeWay ? ['Keep Running in Background', 'Quit and Stop Tasks', 'Cancel'] : ['Quit and Stop Tasks', 'Cancel']);
  return {
    type: 'warning',
    title,
    message,
    detail,
    buttons,
    defaultId: threeWay ? 2 : 1,
    cancelId: threeWay ? 2 : 1,
    keepRunningIndex: threeWay ? 0 : null,
    quitIndex: threeWay ? 1 : 0,
  };
}

export function systemNotificationTitle(title: string, kind: 'approval' | 'complete' | 'auth', lang: NativeUiLang): string {
  if (lang !== 'fa') return title;
  if (kind === 'auth') {
    if (/expired/i.test(title)) return 'نشست Kimi منقضی شد';
    return 'ورود به Kimi لازم است';
  }
  if (title === 'Approval needed') return 'نیاز به تأیید مجوز';
  if (title === 'Teammate question') return 'پرسش ایجنت';
  if (title === 'Task ready for review' || kind === 'complete') return 'تسک آمادهٔ بازبینی است';
  return title;
}
