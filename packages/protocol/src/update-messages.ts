import type { UpdateState } from './index.js';

function fmtVar(v: string | number): string {
  return `\u2066${String(v)}\u2069`;
}

function argsOrEmpty(args: Record<string, string | number> | null | undefined): Record<string, string | number> {
  return args ?? {};
}

const FA_MESSAGES: Record<string, (a: Record<string, string | number>) => string> = {
  idle: () => 'به‌طور خودکار انتشارات رسمی GitHub Releases را برای نسخه‌های امضاشده بررسی می‌کند.',
  idle_homebrew: () => 'این نسخه با Homebrew نصب شده است. برای به‌روزرسانی دستور brew upgrade --cask mohammad-alipour/tap/kimia را اجرا کنید.',
  idle_manual: () => 'در این بیلد می‌توانید انتشارات را بررسی کنید؛ نصب به‌روزرسانی به‌صورت دستی از فایل DMG در GitHub Releases انجام می‌شود.',
  channel_changed: () => 'کانال به‌روزرسانی تغییر کرد. روی «بررسی به‌روزرسانی» کلیک کنید.',
  checking: () => 'در حال بررسی GitHub Releases برای آخرین نسخه…',
  prerelease_only: () => 'فقط نسخهٔ پیش‌انتشار منتشر شده است؛ کانال پایدار آن را پیشنهاد نمی‌کند.',
  available: (a) => `نسخهٔ Kimia ${fmtVar(String(a.version ?? ''))} در دسترس است (حجم دانلود حدود ${fmtVar(String(a.mb ?? ''))} مگابایت).`,
  up_to_date: (a) => `شما از آخرین نسخهٔ منتشرشده استفاده می‌کنید (${fmtVar(String(a.version ?? ''))}).`,
  ahead_of_latest: (a) => `نسخهٔ فعلی شما (${fmtVar(String(a.current ?? ''))}) جدیدتر از آخرین Release منتشرشده (${fmtVar('v' + String(a.latest ?? ''))}) است. نیازی به به‌روزرسانی نیست.`,
  updating_in_progress: () => 'نصب به‌روزرسانی قبلاً آغاز شده است.',
  brew_manual_cmd: () => 'این نسخه تحت مدیریت Homebrew است. دستور brew upgrade --cask mohammad-alipour/tap/kimia را اجرا کنید.',
  no_verified_download: () => 'نسخهٔ جدید و تأییدشده‌ای برای دانلود وجود ندارد (نصب نسخهٔ قدیمی‌تر مجاز نیست).',
  downloading: (a) => `در حال دانلود بستهٔ به‌روزرسانی… ${fmtVar(String(a.percent ?? 0))}٪`,
  retrying_download: (a) => `اتصال قطع شد — تلاش مجدد برای دانلود (${fmtVar(String(a.attempt ?? 1))} از ${fmtVar(String(a.max ?? 1))})…`,
  download_cancelled: () => 'دانلود لغو شد. هر زمان آماده بودید می‌توانید دوباره دانلود کنید.',
  preparing: () => 'در حال تأیید صحت فایل فشرده و آماده‌سازی بستهٔ Kimia.app…',
  downloaded_ready: (a) => `نسخهٔ ${fmtVar(String(a.version ?? ''))} تأیید شد (SHA-256 و امضای Ed25519) و برای نصب آماده است.`,
  downloaded_manual_only: () => 'بستهٔ به‌روزرسانی تأیید شد، اما جایگزینی خودکار برای این بیلد در دسترس نیست. فایل DMG را از صفحهٔ GitHub Releases نصب کنید.',
  cancelling: () => 'در حال لغو دانلود…',
  installing: () => 'در حال بستن امن Kimia برای نصب به‌روزرسانی و راه‌اندازی مجدد…',
  err_signature: () => 'امضای Release با کلید عمومی معتبر Kimia تأیید نشد. دانلود رد شد — نصب نکنید.',
  err_checksum: () => 'فایل دانلودشده تطابق SHA-256 نداشت و حذف شد. لطفاً دوباره دانلود کنید.',
  err_disk: () => 'فضای خالی دیسک برای دانلود و آماده‌سازی به‌روزرسانی کافی نیست. فضای خالی آزاد کنید و تلاش مجدد بزنید.',
  err_arch: () => 'بستهٔ به‌روزرسانی برای معماری پردازندهٔ دیگری (Intel یا Apple Silicon) است و نصب نشد.',
  err_zip: () => 'فایل فشردهٔ به‌روزرسانی نامعتبر است یا محتوای ناامن دارد و رد شد.',
  err_offline: () => 'در حال حاضر اتصال به سرور به‌روزرسانی برقرار نیست. اتصال اینترنت را بررسی کنید و دکمهٔ تلاش مجدد را بزنید.',
  err_feed: () => 'فهرست انتشارات در دسترس نیست (خطای HTTP 404 یا محدودیت نرخ GitHub). دسترسی به GitHub Releases عمومی لازم است.',
  err_manifest: () => 'Release منتشرشده فاقد فایل توضیحات امضاشده است و برای جلوگیری از خطر امنیتی پیشنهاد نمی‌شود.',
  err_upgradepath: (a) => `ارتقای مستقیم از نسخهٔ فعلی پشتیبانی نمی‌شود؛ حداقل نسخهٔ لازم ${fmtVar(String(a.min ?? ''))} است.`,
  err_generic: () => 'بررسی یا دانلود به‌روزرسانی ناموفق بود. دوباره تلاش کنید.',
};

const FA_NOTICES: Record<string, (a: Record<string, string | number>) => string> = {
  notice_success: (a) => `Kimia به نسخهٔ ${fmtVar(String(a.version ?? ''))} به‌طور کامل به‌روزرسانی شد.`,
  notice_gatekeeper: (a) => `منتظر تأیید Gatekeeper مک (Open Anyway) برای اجرای Kimia ${fmtVar(String(a.version ?? ''))} هستیم. بستهٔ نسخهٔ قبلی تا تأیید اجرا نگه داشته می‌شود.`,
  notice_rolled_back: (a) => `به‌روزرسانی کامل نشد و نسخهٔ قبلی پس از بررسی سازگاری داده‌ها بازگردانده شد (${fmtVar(String(a.code ?? ''))}).`,
  notice_rollback_blocked: (a) => `بازگردانی خودکار برای حفاظت از داده‌ها متوقف شد (${fmtVar(String(a.code ?? ''))})؛ پشتیبان نسخهٔ قبلی روی دیسک موجود است.`,
  notice_failed: (a) => `به‌روزرسانی کامل نشد و نسخهٔ فعلی تغییر نکرد (${fmtVar(String(a.code ?? ''))}).`,
};

/** Maps a friendlyUpdateError output string to a stable localization code. */
export function classifyUpdateErrorMessage(msg: string): string {
  if (/signature|ed25519/i.test(msg)) return 'err_signature';
  if (/checksum|SHA-256/i.test(msg)) return 'err_checksum';
  if (/disk space|فضای/i.test(msg)) return 'err_disk';
  if (/architecture/i.test(msg)) return 'err_arch';
  if (/archive is invalid|unsafe entries/i.test(msg)) return 'err_zip';
  if (/Cannot reach the update server/i.test(msg)) return 'err_offline';
  if (/release feed is unavailable|404/i.test(msg)) return 'err_feed';
  if (/missing the signed release manifest|minimum version|Direct update from/i.test(msg)) {
    if (/minimum version|Direct update from/i.test(msg)) return 'err_upgradepath';
    return 'err_manifest';
  }
  return 'err_generic';
}

export function updateMessageText(state: UpdateState, lang: 'en' | 'fa'): string {
  if (lang !== 'fa') return state.statusMessage;
  const code = state.statusMessageCode || classifyUpdateErrorMessage(state.lastError || state.statusMessage || '');
  const fn = FA_MESSAGES[code] ?? FA_NOTICES[code];
  if (fn) return fn(argsOrEmpty(state.statusMessageArgs));
  if (state.status === 'error') return FA_MESSAGES.err_generic!({});
  return state.statusMessage;
}

export function updateNoticeText(state: UpdateState, lang: 'en' | 'fa'): string | null {
  if (!state.postInstallNotice) return null;
  if (lang !== 'fa') return state.postInstallNotice;
  const code = state.postInstallNoticeCode;
  const fn = code ? FA_NOTICES[code] : undefined;
  return fn ? fn(argsOrEmpty(state.postInstallNoticeArgs)) : state.postInstallNotice;
}

export function installFeedbackText(code: string, fallbackMessage: string, lang: 'en' | 'fa'): string {
  if (lang !== 'fa') return fallbackMessage;
  switch (code) {
    case 'GUIDED_INSTALL_UNAVAILABLE':
      return 'نصب خودکار در محل برای این نسخه در دسترس نیست. برای نصب، فایل DMG را از صفحهٔ GitHub Releases دانلود کنید.';
    case 'UPDATE_NOT_DOWNLOADED':
      return 'پیش از نصب، بستهٔ به‌روزرسانی باید دانلود، از نظر هش تأیید و آماده شود.';
    case 'UPDATE_WORK_ACTIVE':
      return 'برای نصب امن، ابتدا اجرای ایجنت‌ها و درخواست‌های تأیید در انتظار را کامل یا متوقف کنید.';
    case 'UPDATE_BACKUP_FAILED':
      return 'ساخت نسخهٔ پشتیبان پیش از به‌روزرسانی ناموفق بود؛ نصب برای حفاظت از داده‌ها لغو شد.';
    case 'INSTALLING':
      return 'در حال بستن Kimia برای نصب به‌روزرسانی و راه‌اندازی مجدد…';
    default:
      return fallbackMessage || FA_MESSAGES.err_generic!({});
  }
}
