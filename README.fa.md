<div align="center" dir="ltr">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/kimia-icon-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/kimia-icon-light.png" />
    <img src="assets/brand/kimia-icon-dark.png" alt="Kimia logo" width="128" height="128" />
  </picture>

  # Kimia

  **Your personal AI workspace** · Powered by Kimi Code

  [![CI](https://github.com/Mohammad-Alipour/kimia/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Mohammad-Alipour/kimia/actions/workflows/ci.yml)
  [![Latest Release](https://img.shields.io/github/v/release/Mohammad-Alipour/kimia)](https://github.com/Mohammad-Alipour/kimia/releases/latest)

  [English](README.md) · فارسی
</div>

<div dir="rtl" lang="fa">

> **مستقل و غیررسمی:** Kimia یک پروژهٔ دسکتاپ مستقل است که روی موتور جداگانهٔ رسمی **Kimi Code CLI** از طریق پروتکل رسمی **ACP** (Agent Client Protocol) اجرا می‌شود. این برنامه محصول رسمی Moonshot AI (Kimi)، xAI (Grok Bot)، Cursor یا OpenBot نیست و مورد تأیید یا حمایت آن‌ها هم نیست. مدل و سهمیهٔ اجرا از حساب و اشتراک محلی خود شما در Kimi Code استفاده می‌کند.

## Kimia چیست؟

Kimia یک فضای کاری دسکتاپ محلی (local-first) برای مک است که در آن می‌توانید تیمی از ایجنت‌های (Bot) ماندگار با نقش و دستورالعمل مشخص، گروه‌های چت با `@mention`، تسک‌های قابل واگذاری با git worktree، حافظهٔ قابل بازبینی، روتین‌های زمان‌بندی‌شده، مرورگر ایزوله، Skills و MCPهای سفارشی بسازید — و همهٔ این‌ها از طریق فرآیندهای واقعی `kimi acp` تحت حساب خود شما اجرا می‌شوند.

**پلتفرم پشتیبانی‌شدهٔ فعلی:** فقط **macOS روی Apple Silicon (arm64)**. روی macOS 27.2 (Apple M4 Pro) به‌صورت محلی و در GitHub Actions روی یک runner محلی self-hosted با معماری Apple Silicon (`arm64`) تأیید شده است. نسخه‌های Intel، ویندوز و لینوکس ساخته یا تست نشده‌اند و به‌عنوان پشتیبانی‌شده معرفی نمی‌شوند.

## تصاویر واقعی رابط کاربری (با دادهٔ دمو)

این تصاویر از UI واقعی برنامه در یک محیط دمو ایزوله و با **داده‌های کاملاً ساختگی و پاسخ‌دهندهٔ آزمایشی (demo fixture)** گرفته شده‌اند؛ هیچ کلید API، ایمیل، مسیر خصوصی یا حساب حقیقی در آن‌ها دیده نمی‌شود.

![محیط کار کاری Kimia در تم تیره](docs/media/demo-chat-dark.png)

- فضای کاری تیره و چت گروهی: `docs/media/demo-chat-dark.png`
- تم روشن رابط کاربری: `docs/media/demo-chat-light.png`
- بخش Appearance → App Icon (حالت‌های Dark / Light / System): `docs/media/demo-app-icon-settings.png`
- تنظیمات About / Updates و Security: `docs/media/demo-updates-settings.png` و `docs/media/demo-security-settings.png`

## وضعیت فعلی و دسترسی به Release

- نسخهٔ `0.2.0` با نام `Kimia.app` داخل فایل `Kimia-<version>-arm64.dmg` (به‌همراه فایل `ZIP` مخصوص updater در ریلیزهای امضاشده) ساخته می‌شود.
- **هنوز هیچ Release عمومی و پایداری منتشر نشده است.** انتشار Release عمومی فقط با تگ `vX.Y.Z`، پس از Merge مجاز و تأیید صریح مالک، و با امضای معتبر Apple Developer ID و Notarization انجام می‌شود.
- تصویر badgeهای CI و Release تا وقتی مخزن `Private` است، برای عموم قابل نمایش نیستند و پس از Public شدن فعال خواهند شد.

### دانلود آخرین نسخه (Download Latest Release)

پس از انتشار یک Release امضاشده، فایل **`Kimia-<version>-arm64.dmg`** را از **[آخرین Release در GitHub](https://github.com/Mohammad-Alipour/kimia/releases/latest)** دانلود کنید و هش SHA-256 آن را با فایل `SHA256SUMS.txt` تطبیق دهید:

</div>

```bash
shasum -a 256 Kimia-0.2.0-arm64.dmg
grep "Kimia-0.2.0-arm64.dmg" SHA256SUMS.txt
```

<div dir="rtl" lang="fa">

فایل DMG امضانشده را با عنوان «قابل آپدیت خودکار» نصب نکنید؛ macOS برای نصب خودکار آپدیت، امضای معتبر کد را اجباری می‌کند. جزئیات در [راهنمای انتشار و به‌روزرسانی](docs/guides/fa/release-update.md).

## پیش‌نیازها

1. **مک با تراشهٔ Apple Silicon (arm64).**
2. **Kimi Code CLI رسمی نسخهٔ 2.x** به‌صورت جداگانه نصب و وارد حساب شده باشد (نسخهٔ `2.11.0` با SDK پروتکل `1.9.0` تست شده است):
</div>

```bash
curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
kimi login
```

<div dir="rtl" lang="fa">

یا می‌توانید داخل خود برنامه در **Settings → Engine → Sign in with official Kimi** این فرآیند را از طریق ترمینال داخلی برنامه انجام دهید. Kimia هرگز توکن‌های شما را نمی‌خواند، کپی نمی‌کند و فایل سراسری `~/.kimi-code/config.toml` را تغییر نمی‌دهد.

3. فقط برای ساخت از سورس: **Node.js نسخهٔ `>= 24.15`**، **npm 11** و ابزارهای توسعهٔ اپل (**Xcode Command Line Tools** با دستور `xcode-select --install` برای `swiftc`، `sips` و `iconutil`).

## نصب و شروع سریع

### روش اول — نصب از فایل DMG (پس از انتشار رسمی)

1. فایل `Kimia-<version>-arm64.dmg` را باز کنید و **`Kimia.app`** را به پوشهٔ **`Applications`** بکشید.
2. برنامه را اجرا کنید. در نسخهٔ امضاشده و Notarizeشده، Gatekeeper به‌طور طبیعی آن را تأیید می‌کند. اگر macOS نسخه را unsigned تشخیص داد، **Gatekeeper را غیرفعال نکنید**؛ از نسخهٔ امضاشده استفاده کنید یا برای استفادهٔ شخصی از سورس بسازید.
3. وارد **Settings → Engine** شوید و مطمئن شوید Kimi Code CLI شناسایی شده و وارد حساب است (یا دکمهٔ **Sign in with official Kimi** را بزنید).
4. یک پوشهٔ پروژه انتخاب یا بسازید، یک Bot بسازید و شروع به گفتگو کنید.

### روش دوم — ساخت و اجرا از سورس روی Apple Silicon
</div>

```bash
git clone https://github.com/Mohammad-Alipour/kimia.git
cd kimi-bot
npm ci --no-audit --no-fund

# در npm 11 اسکریپت‌های postinstall به‌صورت پیش‌فرض اجرا نمی‌شوند:
(cd node_modules/electron && node install.js)
node node_modules/esbuild/install.js

npm run lint
npm run typecheck
npm test
npm run build
npm start
```

<div dir="rtl" lang="fa">

برای ساخت DMG توسعه (unsigned) و نصب و بررسی خودکار آن در `~/Applications/Kimia.app`:
</div>

```bash
npm run dist
npm run verify:dist
```

<div dir="rtl" lang="fa">

اسکریپت `npm run dist` با `identity: null` و `--publish never` اجرا می‌شود، بنابراین هیچ فایلی را آپلود نمی‌کند و هیچ گواهی امضایی را هم استفاده نمی‌کند.

## ارتقا از نسخهٔ قبلی (Kimi Bot) به Kimia

نام نمایشی از `Kimi Bot` به **`Kimia`** تغییر کرده، اما شناسه‌های داخلی برای جلوگیری از ایجاد دیتابیس خالی یا ناپدید شدن اطلاعات ثابت نگه داشته شده‌اند:

- `bundle identifier` همچنان **`ai.kimibot.desktop`** است.
- مسیر ذخیرهٔ داده‌ها همچنان **`~/Library/Application Support/KimiBot`** و نام دیتابیس `kimi-bot.sqlite` است؛ چت‌ها، پروژه‌ها، draftها، تسک‌ها، sessionها، دسترسی‌ها و تنظیمات حفظ می‌شوند.
- سرویس Keychain همچنان **`Kimi Bot Safe Storage`** است. Kimia پیش از تغییر نام پروسه به Kimia، کلید `safeStorage` را آماده (warm-up) می‌کند تا **اطلاعات رمزنگاری‌شدهٔ MCP نسخه‌های قبلی بدون تغییر قابل رمزگشایی باقی بمانند**.
- نام منوهای بالای مک، عنوان پنجره، About، آیکون Dock و نام دیسک نصب (DMG) به **Kimia** تغییر کرده است.
- توصیه می‌شود `Kimi Bot.app` قدیمی را با `Kimia.app` جایگزین کنید و دو نسخه را هم‌زمان روی یک دیتابیس باز نگه ندارید. پیش از هر مهاجرت schema یک فایل بکاپ خودکار `pre-migrate-*.sqlite` در پوشهٔ `backups` ساخته می‌شود.

## قابلیت‌های واقعی فعلی

- **Botها و گروه‌های ماندگار:** قالب‌های نقش، دستورالعمل سفارشی، پین/آرشیو، چت خصوصی و گروهی چند ایجنته با `@mention` و جریان هماهنگ‌کننده (Tech Lead).
- **اتصال واقعی به Kimi Code از طریق ACP:** انتخاب مدل و سطح thinking بر اساس قابلیت‌های مذاکره‌شده با CLI، استریم پاسخ، توقف (Stop) واقعی فرآیندها، بازیابی session و محدودیت هم‌زمانی قابل تنظیم.
- **سیاست Always Ask:** فقط حالت‌های `default` و `plan` مجاز هستند و حالت‌های auto/YOLO توسط سیاست برنامه مسدود می‌شوند. نوشتن فایل و دستورهای شل غیرخوانشی نیازمند کارت تأیید هستند و digest هر تأیید به همان عملیات، مسیر/محتوا و turn فعال گره می‌خورد (فقط یک بار قابل استفاده و با انقضا).
- **مرورگر امن ایزوله:** تب‌های `WebContentsView` بدون دسترسی به IPC اپلیکیشن، lease اختصاصی هر ایجنت روی تب، اسنپ‌شات و اسکرین‌شات، ضبط workflow به skill پیش‌نویس، و **الزام تأیید برای هر دو `browser_click` و `browser_type`** (حتی تایپ بدون submit چون ممکن است رویدادهای `input`/`change` باعث ارسال درخواست شبکه شوند).
- **مدیریت Skills و MCP:** درون‌ریزی skill در وضعیت staged و نیاز به تأیید صریح؛ سرورهای MCP دلخواه (stdio/HTTP) با تأیید اعتماد، امکان تغییر/حذف API Key، و رمزنگاری در Keychain با `safeStorage` (در SQLite فقط مرجع `secret-ref:` ذخیره می‌شود).
- **تسک‌ها، واگذاری و Git:** تسک‌های ماندگار، گراف وابستگی (DAG)، مرحلهٔ Review و Accept، محدودیت عمق و تعداد واگذاری، commit در worktree انتخاب‌شده و ساخت Draft PR با تأیید صریح.
- **حافظه، روتین و ترمینال:** حافظه با جستجوی تمام‌متن SQLite FTS5 و تأیید کاربر، روتین‌های cron (فقط زمانی که مک روشن و بیدار است)، و ترمینال واقعی xterm PTY با کمک‌کنندهٔ بومی Swift.
- **Computer Use (اختیاری و قفل‌شده روی هدف):** نیازمند مجوزهای Accessibility و Screen Recording در macOS، lease زمان‌دار برای پنجرهٔ مشخص، بررسی pid/p bounds پنجره، و توقف فوری فرآیند در حال اجرا هنگام Stop، Emergency Stop، انقضا یا تغییر پنجره. ورودی فیزیکی کلیک/تایپ بدون مجوز TCC کاربر در macOS اجرا نمی‌شود و در این سیستم بدون TCC تست نشده است.
- **امنیت و پایش چرخهٔ حیات:** Emergency Stop برای لغو توکن‌های gateway، leaseهای مرورگر و Computer Use و توقف turnهای فعال؛ خروجی گرفتن diagnostics پاک‌سازی‌شده؛ بکاپ آنلاین SQLite با Dry-run پیش از بازیابی؛ حالت نوار منو (فقط وقتی مک بیدار است).
- **انتخاب آیکون و آپدیت:** انتخاب آیکون Dock به‌صورت **Dark / Light / System** مستقل از تم داخلی UI، و بخش **Settings → About → Updates** با بررسی و دانلود واقعی از طریق `electron-updater`.

## واقعیت Auto Update روی macOS

- بر اساس `electron-updater` نسخهٔ `6.8.11` و `electron-builder` با provider نوع GitHub Releases (کانال پایدار `latest` با فایل `latest-mac.yml` و امکان opt-in برای `beta` با غیرفعال بودن downgrade).
- بررسی خودکار پس از باز شدن اپ و هر ۴ ساعت قابل تنظیم است؛ **دانلود خودکار به‌صورت پیش‌فرض خاموش** است و نصب و ری‌استارت هرگز خودکار و بی‌اعلام انجام نمی‌شود.
- اگر turn فعال یا در حال باز شدن باشد، job در صف باشد، approval در انتظار تصمیم باشد یا Computer Use lease فعال باشد، دکمهٔ **Restart & Install** اجرا نمی‌شود و دلیل آن نمایش داده می‌شود.
- **محدودیت امضای مک:** برای نصب خودکار آپدیت در macOS (Squirrel.Mac) بسته باید با گواهی Apple Developer ID امضا و Notarize شده باشد. بسته‌های unsigned فقط بررسی و دانلود/بررسی checksum را انجام می‌دهند و دکمهٔ نصب خودکار به کاربر پیام شفاف و لینک دانلود دستی DMG می‌دهد.
- **محدودیت مخزن Private:** هیچ توکن شخصی (PAT) داخل بستهٔ کاربران قرار نمی‌گیرد. بنابراین feed آپدیت GitHub Releases برای عموم پس از **Public شدن مخزن** فعال می‌شود؛ تا آن زمان وضعیت خطای قابل فهم «release feed در دسترس نیست» نمایش داده می‌شود.

## مدل امنیتی و دسترسی‌ها (قبل از استفاده بخوانید)

- **اجرای محلی با اعتماد (Trusted-Local) و نه OS Sandbox.** فرآیندهای `kimi acp` با همان کاربر مک شما اجرا می‌شوند. Always Ask جلوی بسیاری از عملیات بدون تأیید را می‌گیرد اما یک مرز ایزوله‌سازی سطح هسته (sandbox/VM) نیست.
- پوشهٔ داده‌ها با سطح دسترسی `0700` و بکاپ‌ها و فایل‌های حساس با `0600` ذخیره می‌شوند. دیتابیس SQLite به خودی خود رمزنگاری نشده است (به FileVault تکیه کنید)، اما **مقادیر رازهای MCP با Keychain رمزنگاری می‌شوند** و در ردیف‌های دیتابیس فقط `secret-ref:` می‌نشیند.
- صفحات مرورگر در `WebContentsView` ایزوله با `nodeIntegration: false` و بدون دسترسی به IPC اپلیکیشن اجرا می‌شوند. عملیات کلیک و تایپ ایجنت در مرورگر به scope مجزا، lease تب و تأیید هر عملیات نیاز دارند.
- بکاپ‌های قدیمی پیش از مهاجرت رمزنگاری یا فایل‌های `pre-migrate-*.sqlite` خودکار پاک نمی‌شوند؛ پس از اطمینان از مهاجرت موفق، بکاپ‌های قدیمی را حذف کنید.
- جزئیات کامل در [راهنمای امنیت و حریم خصوصی](docs/guides/fa/security-privacy.md) و [SECURITY.md](SECURITY.md).

## معماری خلاصه

- `packages/protocol`: اسکیماهای Zod، تایپ‌ها، قرارداد `IPC_CONTRACT` و توابع خالص سیاست آیکون و آپدیت (بدون وابستگی به Electron).
- `packages/kimi-adapter`: کشف مسیر `kimi`، محیط محدود فرآیند (حذف متغیرهای `*_KEY` و `*_TOKEN` از محیط ابزارها) و لایهٔ ACP بر پایهٔ `@agentclientprotocol/sdk`.
- `packages/storage`: پایگاه‌داده `node:sqlite` در حالت WAL، migrationهای تراکنشی به‌همراه بکاپ پیش از migration، جستجوی FTS5 و repositoryها.
- `packages/core`: منطق مرکزی (`Orchestrator`، `TurnEngine`، تأییدها، gateway اختصاصی MCP روی Unix socket با توکن تصادفی هر session، مدیریت تسک/worktree، حافظه، روتین و امنیت مرورگر/MCP).
- `apps/desktop`: لایهٔ main در Electron (پنجره، مرورگر، آپدیت، آیکون Dock و `secrets`)، preload امن با `contextBridge` و رابط React + Vite.
- `native/`: کمک‌کننده‌های بومی Swift برای PTY (`kb-pty`) و Computer Use (`kb-cu-helper`).

## مستندات بیشتر

- [نصب و راه‌اندازی](docs/guides/fa/installation.md) — [English](docs/guides/installation.md)
- [راهنمای استفاده](docs/guides/fa/usage.md) — [English](docs/guides/usage.md)
- [تنظیمات و آیکون برنامه](docs/guides/fa/settings.md) — [English](docs/guides/settings.md)
- [امنیت و حریم خصوصی](docs/guides/fa/security-privacy.md) — [English](docs/guides/security-privacy.md)
- [انتشار و به‌روزرسانی خودکار](docs/guides/fa/release-update.md) — [English](docs/guides/release-update.md)
- [رفع مشکلات و محدودیت‌ها](docs/guides/fa/troubleshooting.md) — [English](docs/guides/troubleshooting.md)
- [معماری](docs/guides/architecture.md) و [توسعه](docs/guides/development.md)
- [چک‌لیست آمادگی Public شدن](docs/guides/public-release-checklist.md)، [CONTRIBUTING.md](CONTRIBUTING.md)، [SECURITY.md](SECURITY.md)، [CHANGELOG.md](CHANGELOG.md)، [ROADMAP.md](ROADMAP.md)، [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## گزارش باگ و مشارکت

پس از Public شدن مخزن، برای گزارش باگ از [فرم Bug report](https://github.com/Mohammad-Alipour/kimia/issues/new?template=bug_report.yml) و برای پیشنهاد قابلیت از [فرم Feature request](https://github.com/Mohammad-Alipour/kimia/issues/new?template=feature_request.yml) استفاده کنید. **آسیب‌پذیری‌های امنیتی را در issue عمومی ننویسید** و از مسیرهای امن ذکرشده در [SECURITY.md](SECURITY.md) ارسال کنید.

## مجوز (License)

**هیچ مجوز نرم‌افزاری هنوز انتخاب نشده است (`UNLICENSED` در `package.json`).** تا زمانی که مالک پروژه صراحتاً یکی از گزینه‌ها (مانند MIT، Apache-2.0 یا AGPL-3.0) را انتخاب نکند، تمام حقوق متعلق به مالک است و هیچ مجوزی به‌صورت پیش‌فرض اعمال نشده است. مجوز وابستگی‌های شخص ثالث در [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) آمده است. لوگوی Kimia (طرح ۰۳) اثر اختصاصی تأییدشده توسط مالک پروژه است و نام Kimi / Kimi Code متعلق به Moonshot AI است.

</div>
