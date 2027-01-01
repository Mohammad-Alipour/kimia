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

**پلتفرم پشتیبانی‌شدهٔ فعلی:** **macOS** با بسته‌های جداگانه برای **Apple Silicon (`arm64`)** و **Intel (`x64`)** و هلپرهای بومی universal (`arm64` + `x86_64`). نسخهٔ `arm64` به‌صورت بومی روی macOS 27.2.1 (Apple M4 Pro) نصب و اجرا و تست شده است. بسته‌های `x64` از نظر معماری دقیق `x86_64`، شناسه باندل و امضا جداگانه تأیید شده‌اند، اما **اجرای بومی آن روی سخت‌افزار Intel تست نشده است** (Rosetta روی مک تست نصب نیست و با `sudo` هم نصب نشد). ویندوز و لینوکس پشتیبانی نمی‌شوند.

## تصاویر واقعی رابط کاربری (با دادهٔ دمو)

این فایل ترجمهٔ اختیاری فارسیِ مستندات پروژه است؛ خودِ **رابط کاربری برنامه Kimia به‌طور کامل و فقط انگلیسی است** (تمام صفحه‌ها، دکمه‌ها، منوها، Tooltipها، اعلان‌ها و پیام‌های سیستمی انگلیسی هستند و بخش تغییر زبان در تنظیمات وجود ندارد و تنظیمات نسخه‌های قبلی به‌صورت خودکار به انگلیسی منتقل می‌شود). با این حال **محتوای چندزبانهٔ کاربر و مدل به‌طور کامل پشتیبانی می‌شود**: پیام‌ها و پاراگراف‌های فارسی و عربی به‌صورت خودکار راست‌چین و راست به چپ با فونت Vazirmatn نمایش داده می‌شوند، جدول‌ها و لیست‌های فارسی چیدمان درست دارند و بلوک‌های کد، کد درون خطی، ترمینال و مسیر فایل‌ها همیشه چپ‌چین و LTR باقی می‌مانند. تصاویر مستندات نیز از نسخهٔ نصب‌شدهٔ واقعی با محیط ایزوله و بدون اطلاعات شخصی گرفته شده‌اند.

![محیط کار کاری Kimia در تم تیره](docs/media/chat-dark-rtl-content.png)

![رابط انگلیسی Kimia با متن فارسی راست‌چین و کد LTR](docs/media/chat-persian-rtl-content.png)

![صفحهٔ کشف پلاگین‌های Kimia](docs/media/plugins-discover.png)

- فضای کاری تیره، جدول و بلوک کد: `docs/media/chat-dark-rtl-content.png`
- رابط انگلیسی با متن فارسی راست‌چین داخل پیام‌ها: `docs/media/chat-persian-rtl-content.png`
- تم روشن رابط کاربری: `docs/media/chat-light.png`
- بخش Appearance → App Icon (حالت‌های Dark / Light / System): `docs/media/app-icon-settings.png`
- مارکت‌پلیس پلاگین‌ها (Discover / Installed / Skills / MCP Servers): `docs/media/plugins-discover.png`
- تنظیمات Updates و Permissions: `docs/media/updates-settings.png` و `docs/media/settings-permissions.png`

## وضعیت فعلی و دسترسی به Release

- هر نسخهٔ برنامه با نام `Kimia.app` داخل `Kimia-<version>-arm64.dmg` و `Kimia-<version>-x64.dmg` (به‌همراه فایل‌های `.zip` مخصوص به‌روزرسانی درون‌برنامه) ساخته می‌شود و با امضای رایگان **Ad-hoc** امضا می‌شود — **نیازی به خرید حساب Apple Developer ID و Notarization نیست**.
- صحت آپدیت با **امضای دیجیتال Ed25519 روی مانیفست انتشار (`kimia-release.json` و فایل `.sig`)** با کلید عمومی جاسازی‌شده درون برنامه و هش **SHA-256** فایل‌ها تضمین می‌شود. جزئیات در [راهنمای انتشار و به‌روزرسانی](docs/guides/fa/release-update.md).
- **آخرین نسخهٔ رسمی عمومی منتشرشده در GitHub Releases (تأییدشده در ۲۰۲۷-۰۱-۰۱) [`0.6.1`](https://github.com/Mohammad-Alipour/kimia/releases/tag/v0.6.1) است** (نسخهٔ `package.json` روی `main` ممکن است جلوتر باشد) و در [GitHub Releases](https://github.com/Mohammad-Alipour/kimia/releases/latest) در دسترس است و بررسی آپدیت ناشناس درون برنامه فعال کار می‌کند. نسخه‌ها توسط گردش‌کار `release.yml` از کامیت دقیق تگ روی شاخهٔ `main` ساخته می‌شوند و با تأیید مالک منتشر می‌شوند.
- **مجوز نرم‌افزار:** تحت مجوز متن‌باز **Apache License 2.0** (`LICENSE` و `NOTICE`) منتشر می‌شود، با حفظ حقوق علامت تجاری نام و لوگوی Kimia برای مالک (طبق بند ۶ مجوز).

### دانلود و راستی‌آزمایی فایل DMG

فایل DMG مناسب تراشهٔ مک خود را از **[GitHub Releases](https://github.com/Mohammad-Alipour/kimia/releases)** دانلود کنید:
</div>

```bash
uname -m   # arm64 -> Kimia-<version>-arm64.dmg ; x86_64 -> Kimia-<version>-x64.dmg
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

<div dir="rtl" lang="fa">

### نحوهٔ اجرای اولیه با Open Anyway استاندارد (بدون خاموش کردن Gatekeeper)

بسته‌های انتشار با امضای **Ad-hoc** و بدون Notarization ساخته می‌شوند. پس از تطبیق هش SHA-256، DMG را باز کنید، `Kimia.app` را به پوشهٔ `Applications` بکشید و یک بار آن را اجرا کنید. اگر پنجرهٔ *"Not Opened"* ظاهر شد روی **Done** بزنید (نه Move to Trash)، سپس به **System Settings → Privacy & Security → Security** بروید و دکمهٔ **Open Anyway** مقابل `Kimia.app` را بزنید و با رمز مک یا Touch ID تأیید کنید و **Open** را بزنید. Gatekeeper به‌صورت سراسری روشن می‌ماند.

**هرگز** دستورهای `sudo spctl --master-disable` یا `xattr -dr com.apple.quarantine` / `xattr -cr` را اجرا نکنید. خود Kimia و سیستم آپدیت آن هم هرگز این دستورها را اجرا نمی‌کنند.

## پیش‌نیازها

1. **مک با تراشهٔ Apple Silicon (arm64) یا Intel (`x86_64`)** (ساختار بستهٔ Intel تأیید شده و اجرای بومی آن هنوز تست نشده است).
2. **Kimi Code CLI رسمی نسخهٔ 2.x** به‌صورت جداگانه نصب و وارد حساب شده باشد (نسخهٔ `2.11.0` با SDK پروتکل `1.9.0` تست شده است):
</div>

```bash
curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
kimi login
```

<div dir="rtl" lang="fa">

یا می‌توانید داخل خود برنامه در **Settings → Providers → Sign in with official Kimi** این فرآیند را از طریق ترمینال داخلی برنامه انجام دهید. Kimia هرگز توکن‌های شما را نمی‌خواند، کپی نمی‌کند و فایل سراسری `~/.kimi-code/config.toml` را تغییر نمی‌دهد.

3. فقط برای ساخت از سورس: **Node.js نسخهٔ `>= 24.15`**، **npm 11** و ابزارهای توسعهٔ اپل (**Xcode Command Line Tools** با دستور `xcode-select --install` برای `swiftc`، `sips` و `iconutil`).

## نصب و شروع سریع

### روش اول — نصب از فایل DMG رسمی

1. فایل DMG مناسب معماری مک (`Kimia-0.4.0-arm64.dmg` برای Apple Silicon و `Kimia-0.4.0-x64.dmg` برای Intel) را باز کنید و **`Kimia.app`** را به پوشهٔ **`Applications`** بکشید.
2. یک بار برنامه را اجرا کنید؛ بسته‌ها Ad-hoc امضا و بدون Notarization هستند. اگر پیام عدم تأیید امنیتی ظاهر شد روی **Done** بزنید و از مسیر **System Settings → Privacy & Security → Open Anyway** اجازهٔ اجرا بدهید (**Gatekeeper را هرگز غیرفعال نکنید**).
3. وارد **Settings → Providers** شوید و مطمئن شوید Kimi Code CLI شناسایی شده و وارد حساب است (یا دکمهٔ **Sign in with official Kimi** را بزنید).
4. یک پوشهٔ پروژه انتخاب یا بسازید، یک Bot بسازید و شروع به گفتگو کنید.

### نصب با Homebrew (تپ رسمی فعال و تست‌شده)

تپ رسمی [mohammad-alipour/tap](https://github.com/Mohammad-Alipour/homebrew-tap) به‌صورت عمومی فعال است:

```bash
brew install --cask mohammad-alipour/tap/kimia
# ارتقای نسخه‌های نصب‌شده با Homebrew:
brew upgrade --cask mohammad-alipour/tap/kimia
```

Homebrew روی بسته ویژگی `quarantine` قرار می‌دهد؛ در اولین اجرا همان مسیر استاندارد **Open Anyway** را دنبال کنید. خود برنامه نصب Homebrew را شناسایی کرده و نصب درون‌برنامه را در آن غیرفعال می‌کند تا با Homebrew تداخلی نداشته باشد.

### روش دوم — ساخت و اجرا از سورس روی Apple Silicon
</div>

```bash
git clone https://github.com/Mohammad-Alipour/kimia.git
cd kimia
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

### نصب Homebrew (ساختار آماده — دستور راه دور هنوز فعال نیست)

ساختار Tap و Cask در `packaging/homebrew-tap/Casks/kimia.rb` (با هش SHA-256 جداگانه برای arm64 و Intel) آماده است و نصب و ارتقای واقعی آن با یک تاپ محلی موقت تست شده است.

**تا قبل از ساخت مخزن عمومی `Mohammad-Alipour/homebrew-tap` و انتشار اولین Release عمومی توسط مالک، دستور `brew install --cask mohammad-alipour/tap/kimia` فعال و قابل استفاده نیست.** در نصب‌های تحت مدیریت Homebrew، آپدیت داخلی برنامه فایل‌ها را تغییر نمی‌دهد و دستور `brew upgrade --cask` را برای کپی کردن در اختیارتان می‌گذارد.

برای ساخت بسته‌های محلی با امضای **Ad-hoc** و نصب و بررسی خودکار در `~/Applications/Kimia.app`:
</div>

```bash
npm run dist            # بسته‌های arm64
npm run dist:x64        # بسته‌های Intel x64
npm run dist:both       # هر دو معماری
npm run verify:dist     # بررسی arm64، bundle id، امضا، نصب و اجرا با LaunchServices
```

<div dir="rtl" lang="fa">

`npm run dist` در `electron-builder.yml` از `identity: null` استفاده کرده و در `scripts/after-pack.cjs` امضای رایگان **Ad-hoc** (`codesign --force --deep --sign -`) را اعمال و با `codesign --verify --deep --strict` تأیید می‌کند؛ بنابراین هیچ فایلی آپلود نمی‌شود و گواهی Apple لازم نیست.

## ارتقا از نسخهٔ قبلی (Kimi Bot یا Kimia 0.2.x) به Kimia 0.3.x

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
- **انتخاب آیکون و آپدیت:** انتخاب آیکون Dock به‌صورت **Dark / Light / System** مستقل از تم داخلی UI، و بخش **Settings → About → Updates** با آپدیت اختصاصی تأییدشده با Ed25519، با رابط کاربری انگلیسی و حفظ راست‌چینی خودکار متن‌های فارسی محتوا.

## واقعیت سیستم آپدیت روی macOS (بدون نیاز به Apple Developer ID)

- از آپدیتر اختصاصی Kimia (`AppUpdateManager`) و **GitHub Releases** مخزن `Mohammad-Alipour/kimia` استفاده می‌کند (نه `electron-updater` یا Squirrel.Mac). کانال Stable از `releases/latest` و کانال اختیاری Beta (`Update Channel = Beta`) از نسخه‌های پیش‌انتشار SemVer استفاده می‌کند. نسخهٔ قدیمی‌تر یا برابر هرگز پیشنهاد یا نصب نمی‌شود.
- ابتدا **امضای Ed25519 مانیفست انتشار** `kimia-release.json` را روی بایت‌های خام فایل بررسی می‌کند (کلید عمومی داخل برنامه جاسازی شده و کلید خصوصی فقط در GitHub Secret `KIMIA_RELEASE_SIGNING_KEY` و بکاپ آفلاین مالک است) و سپس هش **SHA-256** فایل ZIP را حین دانلود چک می‌کند. فقط دامنه‌های HTTPS مجاز گیت‌هاب و ریدایرکت‌های معتبر مجاز هستند و هیچ توکن GitHub داخل بسته قرار نمی‌گیرد.
- نمایش نسخهٔ فعلی و جدید، تاریخ انتشار، حجم دانلود و Release Notes متنی، درصد پیشرفت واقعی، دکمه‌های **Cancel**، **Retry** (به‌علاوه تا ۲ تلاش خودکار روی قطع موقت سوکت)، **Later** (موکول‌کردن همان نسخه)، انتخاب کانال و کنترل فضای خالی دیسک پیش از دانلود. بررسی خودکار بعد از اجرا و هر ۴ ساعت قابل خاموش کردن است؛ **دانلود خودکار پیش‌فرض خاموش** است و **نصب هرگز بدون تأیید شما شروع نمی‌شود**.
- **نصب هدایت‌شده با گارد امنیتی و Rollback خودکار:** در صورت وجود هر turn فعال/در حال باز شدن، job در صف، approval منتظر تصمیم یا Computer Use lease فعال اجرا نمی‌شود. در زمان نصب از شروع تسک جدید جلوگیری می‌کند (Maintenance Mode)، بکاپ آنلاین SQLite می‌گیرد، پس از مراحل Async هم بسته و هم کار فعال را دوباره بررسی می‌کند، برنامه را به‌صورت تمیز می‌بندد (اسکریپت کمکی حداکثر ۱۲۰ ثانیه بدون کشتن پروسه منتظر می‌ماند)، بستهٔ قبلی را در کنار خود نگه می‌دارد، امضا/نسخه/معماری بستهٔ جدید را بعد از جایگزینی چک می‌کند و در صورت شکست **خودکار به نسخهٔ قبلی برمی‌گردد و آن را باز می‌کند**. استخراج ZIP هم در برابر Path Traversal و symlinkهای خارج از بسته محافظت می‌شود.
- **حفظ داده‌ها و Keychain:** شناسهٔ `ai.kimibot.desktop`، مسیر داده `~/Library/Application Support/KimiBot` و سرویس Keychain `Kimi Bot Safe Storage` ثابت می‌مانند؛ چت‌ها، sessionها، پروژه‌ها، تنظیمات، احراز هویت CLI، MCPها و رازها، Skills و ایجنت‌ها حفظ می‌شوند. چون اثرانگشت کد (CDHASH) بستهٔ Ad-hoc با هر بیلد تغییر می‌کند، macOS ممکن است **یک بار پس از آپدیت** برای اجازهٔ Keychain سؤال کند؛ در صورت اعتماد به بستهٔ تأییدشده **Always Allow** بزنید. جزئیات بیشتر در [راهنمای انتشار و به‌روزرسانی](docs/guides/fa/release-update.md).
- **محدودیت مخزن Private:** هیچ توکن شخصی (PAT) داخل بستهٔ کاربران قرار نمی‌گیرد. بنابراین feed آپدیت GitHub Releases برای عموم پس از **Public شدن مخزن و انتشار Release عمومی** فعال می‌شود؛ تا آن زمان وضعیت خطای قابل فهم نمایش داده می‌شود.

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
- [چک‌لیست آمادگی Public شدن](docs/guides/public-release-checklist.md)، [راهنمای گام‌به‌گام انتشار عمومی و حفاظت از شاخه/محیط انتشار](docs/guides/public-release-runbook.md)، [مجوز Apache-2.0](LICENSE)، [`NOTICE`](NOTICE)، [CONTRIBUTING.md](CONTRIBUTING.md)، [SECURITY.md](SECURITY.md)، [CHANGELOG.md](CHANGELOG.md)، [ROADMAP.md](ROADMAP.md)، [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## گزارش باگ و مشارکت

پس از Public شدن مخزن، برای گزارش باگ از [فرم Bug report](https://github.com/Mohammad-Alipour/kimia/issues/new?template=bug_report.yml) و برای پیشنهاد قابلیت از [فرم Feature request](https://github.com/Mohammad-Alipour/kimia/issues/new?template=feature_request.yml) استفاده کنید. **آسیب‌پذیری‌های امنیتی را در issue عمومی ننویسید** و از مسیرهای امن ذکرشده در [SECURITY.md](SECURITY.md) ارسال کنید.

## مجوز (License)

کد این پروژه تحت مجوز **[Apache License 2.0](LICENSE)** است — حق کپی‌رایت (c) ۲۰۲۶ Mohammad Alipour (همچنین به فایل [`NOTICE`](NOTICE) مراجعه کنید). بر اساس این مجوز می‌توانید کد را استفاده، تغییر و بازتوزیع کنید و از پوشش صریح ثبت اختراع و الزام‌های حفظ متن مجوز/اعلان‌های آن بهره‌مند شوید. **توجه دربارهٔ علامت تجاری (مادهٔ ۶ Apache-2.0):** این مجوز حق استفاده از نام **Kimia** یا طراحی لوگو (طرح #03) را به‌جز معرفی منشأ اثر اعطا نمی‌کند و علامت/نام برند نزد مالک باقی می‌ماند. Kimia یک پروژهٔ مستقل و غیررسمی است؛ نام‌های «Kimi» و «Kimi Code» متعلق به Moonshot AI هستند و هیچ تأیید رسمی از طرف آن‌ها ادعا نمی‌شود. مجوز و اعلان‌های اجزای شخص ثالث (از جمله ACP SDK تحت Apache-2.0 و Electron تحت MIT) در [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) فهرست شده‌اند. ممیزی کامل و سازگاری وابستگی‌ها در [سند بررسی مجوز](docs/guides/license-final-review.md) ثبت شده است.

</div>
