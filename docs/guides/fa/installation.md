<div dir="rtl" lang="fa">

# راهنمای نصب و راه‌اندازی (macOS — Apple Silicon و Intel)

[English](../installation.md) · بازگشت به [README.fa.md](../../../README.fa.md)

## سیستم پشتیبانی‌شده

- **سخت‌افزار و سیستم‌عامل:** مک با پردازندهٔ **Apple Silicon (`arm64`)** یا **Intel (`x86_64` / `x64`)**. برای هر دو معماری فایل DMG و ZIP جداگانه ساخته می‌شود. بستهٔ `arm64` به‌صورت بومی روی macOS 27.2.1 (Apple M4 Pro) نصب و اجرا و تأیید شده است.
- **وضعیت صادقانهٔ تست Intel (`x64`):** فایل‌های DMG و ZIP معماری `x64` ساخته و **جداگانه** از نظر برش دقیق `x86_64` در باینری اصلی و هلپرهای universal، شناسه باندل، امضای Ad-hoc و آیکون‌ها بررسی و تأیید شده‌اند. اما **اجرای واقعی بستهٔ `x64` روی سخت‌افزار Intel تست نشده است**؛ همچنین Rosetta 2 روی مک بررسی نصب نیست و برای جلوگیری از هر تغییر سیستمی با `sudo` نصب نشده است.
- **پشتیبانی نشده در حال حاضر:** ویندوز و لینوکس.
- **موتور اجرا:** **Kimi Code CLI رسمی نسخهٔ 2.x** (تأییدشده روی نسخهٔ `2.11.0` و `@agentclientprotocol/sdk` نسخهٔ `1.9.0`). Kimia خود CLI را داخل بسته نمی‌بندد، بی‌صدا دانلود نمی‌کند و فایل پیکربندی سراسری آن را تغییر نمی‌دهد.

## ۱. نصب و ورود به Kimi Code CLI

دستور رسمی نصب (همان دستوری که در Settings → Providers هم نمایش داده می‌شود):

</div>

```bash
curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
kimi login
```

<div dir="rtl" lang="fa">

دستور `kimi login` از جریان رسمی OAuth (device-code) استفاده می‌کند و اطلاعات ورود را در `~/.kimi-code` ذخیره می‌کند. Kimia هرگز فایل‌های توکن را نمی‌خواند، کپی نمی‌کند یا ذخیره نمی‌کند؛ فقط فرآیندهای `kimi acp` را با همان ورود رسمی اجرا می‌کند.

برنامه به‌صورت خودکار مسیرهای رایج (`~/.kimi-code/bin/kimi`، `~/.local/bin/kimi`، `/opt/homebrew/bin/kimi`، `/usr/local/bin/kimi`) را بررسی می‌کند. اگر `kimi` در مسیر دیگری نصب است، می‌توانید از **Settings → Providers → Choose binary…** یا فیلد مسیر انتخابی استفاده کنید.

## ۲. نصب از فایل DMG (پس از انتشار Release عمومی)

۱. وارد صفحهٔ **[GitHub Releases (latest)](https://github.com/Mohammad-Alipour/kimia/releases/latest)** شوید. توجه: تا وقتی مخزن `Private` باشد یا هنوز Release عمومی منتشر نشده باشد، این صفحه فقط برای همکاران دارای دسترسی باز است.
۲. فایل DMG متناسب با تراشهٔ مک خود و فایل `SHA256SUMS.txt` (و در صورت تمایل `kimia-release.json` و `kimia-release.json.sig` برای راستی‌آزمایی امضای مانیفست) را دانلود کنید:
- برای Apple Silicon (`uname -m` خروجی `arm64`): `Kimia-<version>-arm64.dmg`
- برای Intel (`uname -m` خروجی `x86_64`): `Kimia-<version>-x64.dmg`

۳. صحت هش SHA-256 را بررسی کنید:

</div>

```bash
uname -m
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

<div dir="rtl" lang="fa">

بررسی اختیاری امضای Ed25519 مانیفست انتشار با کلید عمومی موجود در سورس (`resources/keys/release-ed25519-public.pem`):

</div>

```bash
node -e '
const fs = require("node:fs"), crypto = require("node:crypto");
const pem = fs.existsSync("resources/keys/release-ed25519-public.pem")
  ? fs.readFileSync("resources/keys/release-ed25519-public.pem")
  : `-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAyHYOjuQLVUEHp+IgX6m29rjv+uA1ypq+DzrJr486XZY=\n-----END PUBLIC KEY-----\n`;
const ok = crypto.verify(null, fs.readFileSync("kimia-release.json"), crypto.createPublicKey(pem), Buffer.from(fs.readFileSync("kimia-release.json.sig", "utf8").trim(), "base64"));
console.log(ok ? "Manifest Ed25519 signature: VALID" : "Manifest Ed25519 signature: INVALID");
process.exit(ok ? 0 : 1);
'
```

<div dir="rtl" lang="fa">

۴. فایل DMG را باز کنید و **`Kimia.app`** را به پوشهٔ **`/Applications`** (یا `~/Applications`) بکشید. عنوان دیسک نصب `Kimia <version>` است و لینک میانبر Applications داخل آن قرار دارد.
۵. برنامه را از Finder یا Launchpad اجرا کنید. بسته‌های انتشار با امضای **Ad-hoc** (بدون گواهی پولی Apple Developer ID) ساخته می‌شوند؛ بنابراین macOS ممکن است در اولین اجرای بستهٔ دانلودشده آن را مسدود کند:
   - مسیر استاندارد و امن اپل (**Gatekeeper به‌طور سراسری روشن باقی می‌ماند**):
     ۱. یک بار برنامه را باز کنید تا پنجرهٔ مسدود بودن با دکمه‌های **Done / Move to Trash** ظاهر شود (روی Done بزنید، **Move to Trash را نزنید**).
     ۲. به **System Settings → Privacy & Security** بروید و در پایین صفحه وارد بخش **Security** شوید.
     ۳. کنار پیام مربوط به `Kimia.app` روی دکمهٔ **Open Anyway** کلیک کنید، با Touch ID یا رمز مک تأیید کنید و سپس **Open** را بزنید.
   - **هرگز** Gatekeeper را سراسری خاموش نکنید (`sudo spctl --master-disable`) و روی بستهٔ دانلودشده `xattr -dr com.apple.quarantine` یا `xattr -cr` اجرا نکنید. خود Kimia هم هیچ‌کدام از این کارها را انجام نمی‌دهد. Open Anyway را فقط برای بسته‌ای بزنید که از صفحهٔ رسمی Releases دانلود کرده‌اید و هش SHA-256 (و مانیفست امضاشده) آن را تطبیق داده‌اید.
۶. وارد **Settings → Providers** شوید و ببینید وضعیت `authenticated` و نسخهٔ CLI نمایش داده شده است. در غیر این صورت دکمهٔ **Sign in with official Kimi** را بزنید؛ این دکمه یک پنجرهٔ ترمینال برای اجرای رسمی `kimi login` باز می‌کند و بعد از ورود، وضعیت را دوباره بررسی می‌کند.

## ۳. نصب از طریق Homebrew (آماده‌سازی‌شده — دستور راه دور هنوز فعال نیست)

ساختار Tap و Cask در پوشهٔ `packaging/homebrew-tap/` آماده شده و نصب و ارتقای واقعی Homebrew (`brew install --cask` و `brew upgrade --cask`) با یک تاپ محلی موقت، لینک‌های واقعی Caskroom و تست شروع نشدن تداخل با آپدیت داخلی اجرا و تأیید شده است (`docs/validation/homebrew-local-evidence.json`).

**تا زمانی که مالک مخزن عمومی `Mohammad-Alipour/homebrew-tap` و یک Release عمومی در GitHub بسازد و منتشر کند، دستور زیر قابل استفاده نیست و نباید به‌عنوان دستور فعال معرفی شود:**

</div>

```bash
# هنوز فعال نیست (نیازمند ساخت Tap عمومی و انتشار عمومی توسط مالک):
brew install --cask mohammad-alipour/tap/kimia
```

<div dir="rtl" lang="fa">

نسخه‌های نصب‌شده با Homebrew توسط Kimia شناسایی می‌شوند (حتی در حالت `--appdir` سفارشی) و بروزرسانی آن‌ها به جای جایگزینی داخلی برنامه، از طریق `brew upgrade --cask mohammad-alipour/tap/kimia` انجام می‌شود تا با هم تداخل نکنند. همچنین Homebrew روی بسته‌های Cask ویژگی Quarantine را قرار می‌دهد؛ پس برای اولین اجرای نسخهٔ Homebrew هم ممکن است مسیر استاندارد **Open Anyway** بالا لازم باشد.

## ۴. ساخت و اجرا از سورس (توسعه یا استفادهٔ شخصی محلی)

پیش‌نیازها: **Node.js `>= 24.15`**، **npm 11** و **Xcode Command Line Tools** (با `xcode-select --install` برای `swiftc`، `sips`، `iconutil` و `codesign`).

</div>

```bash
git clone https://github.com/Mohammad-Alipour/kimia.git
cd kimi-bot
npm ci --no-audit --no-fund

# npm 11 به‌صورت پیش‌فرض اسکریپت‌های postinstall را اجرا نمی‌کند:
(cd node_modules/electron && node install.js)
node node_modules/esbuild/install.js

npm run build
npm start
```

<div dir="rtl" lang="fa">

برای ساخت بسته‌های محلی با امضای **Ad-hoc** و نصب و بررسی خودکار در `~/Applications/Kimia.app`:

</div>

```bash
npm run dist            # بسته‌های arm64 (DMG + ZIP) با امضای Ad-hoc از طریق after-pack.cjs
npm run dist:x64        # بسته‌های x64 اینتل (DMG + ZIP)
npm run dist:both       # بسته‌های هر دو معماری
npm run verify:dist     # بررسی معماری، bundle id، امضا و نصب و اجرای arm64
npm run verify:dist:x64 # بررسی فقط‌خواندنی ساختار و معماری x86_64 بستهٔ x64
```

<div dir="rtl" lang="fa">

اسکریپت‌های `dist` با `identity: null` در `electron-builder.yml` و سپس امضای Ad-hoc رایگان در `scripts/after-pack.cjs` (`codesign --force --deep --sign - --identifier ai.kimibot.desktop`) اجرا می‌شوند و پیش از ساخت DMG/ZIP صحت امضا با `codesign --verify --deep --strict` بررسی می‌شود. هیچ فایلی آپلود نمی‌شود و گواهی اپل لازم نیست. بستهٔ ساخته‌شده در همان مک توسط خود شما توسط مرورگر Quarantine نمی‌گیرد و اجرا می‌شود.

## ۵. محل ذخیره‌سازی داده‌ها

- مسیر پیش‌فرض داده‌ها: **`~/Library/Application Support/KimiBot`** (عمداً نسبت به نسخه‌های `0.1.x` تغییر نکرده است؛ سطح دسترسی `0700`).
- فایل دیتابیس اصلی: `~/Library/Application Support/KimiBot/kimi-bot.sqlite` (حالت WAL).
- بکاپ‌های پیش از مهاجرت و پیش از نصب آپدیت: در پوشهٔ `backups` درون همان مسیر داده‌ها (سطح دسترسی `0600` برای فایل‌ها و نگهداری ۵ نسخهٔ اخیر).
- فایل‌های دانلودی آپدیت: در پوشهٔ `updates/downloads` درون مسیر داده‌ها ذخیره می‌شوند.
- متغیر محیطی `KIMI_BOT_DATA_DIR` یا آرگومان `--kimia-data-dir=` مسیر داده‌ها را تغییر می‌دهد و هنگام نصب هدایت‌شده هم هنگام باز شدن مجدد حفظ می‌شود.

## ۶. ارتقا از `Kimi Bot.app` (`0.1.x`) یا نسخه‌های قبلی Kimia (`0.2.x`)

- برنامهٔ قبلی را به‌طور کامل ببندید (از جمله حالت نوار منو / Tray).
- `Kimia.app` جدید را به `Applications` یا `~/Applications` منتقل کنید و بستهٔ قدیمی `Kimi Bot.app` را حذف یا جای دیگر بگذارید تا دو نسخه هم‌زمان روی یک دیتابیس اجرا نشوند.
- `bundle id` (`ai.kimibot.desktop`)، مسیر داده‌ها، فایل SQLite و سرویس Keychain (`Kimi Bot Safe Storage`) ثابت می‌مانند؛ پس پروژه‌ها، ایجنت‌ها، گفتگوها، پیش‌نویس‌ها، تسک‌ها، تنظیمات و رازهای MCP رمزنگاری‌شده از دایرکتوری فعلی `KimiBot` خوانده می‌شوند.

## ۷. حذف برنامه

۱. از Kimia خارج شوید و در صورت فعال بودن Launch at login آن را خاموش کنید.
۲. `Kimia.app` را به سطل زباله بکشید (برای نسخهٔ Homebrew، پس از عمومی شدن Tap با `brew uninstall --cask mohammad-alipour/tap/kimia`).
۳. اختیاری (همراه با پاک شدن چت‌ها و تنظیمات محلی — در صورت نیاز اول بکاپ بگیرید): حذف `~/Library/Application Support/KimiBot`.
۴. حذف خود `kimi` یا پوشهٔ `~/.kimi-code` جداگانه و توسط Kimi Code CLI رسمی انجام می‌شود و به Kimia ربطی ندارد.
</div>
