<div dir="rtl" lang="fa">

# راهنمای نصب و راه‌اندازی (macOS Apple Silicon)

[English](../installation.md) · بازگشت به [README.fa.md](../../../README.fa.md)

## سیستم پشتیبانی‌شده

- **سخت‌افزار و سیستم‌عامل:** مک با پردازندهٔ **Apple Silicon (`arm64`)**. نسخهٔ فعلی روی macOS 27.2 (Apple M4 Pro) و روی runnerهای `macos-26` در GitHub Actions تأیید شده است.
- **پشتیبانی نشده در حال حاضر:** مک‌های Intel، ویندوز و لینوکس. هیچ بسته‌ای برای این پلتفرم‌ها ساخته یا تست نشده و به‌عنوان پشتیبانی‌شده معرفی نمی‌شوند.
- **موتور اجرا:** **Kimi Code CLI رسمی نسخهٔ 2.x** (تأییدشده روی نسخهٔ `2.11.0` و `@agentclientprotocol/sdk` نسخهٔ `1.9.0`). Kimia خود CLI را داخل بسته نمی‌بندد، بی‌صدا دانلود نمی‌کند و فایل پیکربندی سراسری آن را تغییر نمی‌دهد.

## ۱. نصب و ورود به Kimi Code CLI

دستور رسمی نصب (همان دستوری که در Settings → Engine هم نمایش داده می‌شود):

</div>

```bash
curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
kimi login
```

<div dir="rtl" lang="fa">

دستور `kimi login` از جریان رسمی OAuth (device-code) استفاده می‌کند و اطلاعات ورود را در `~/.kimi-code` ذخیره می‌کند. Kimia هرگز فایل‌های توکن را نمی‌خواند، کپی نمی‌کند یا ذخیره نمی‌کند؛ فقط فرآیندهای `kimi acp` را با همان ورود رسمی اجرا می‌کند.

برنامه به‌صورت خودکار مسیرهای رایج (`~/.kimi-code/bin/kimi`، `~/.local/bin/kimi`، `/opt/homebrew/bin/kimi`، `/usr/local/bin/kimi`) را بررسی می‌کند. اگر `kimi` در مسیر دیگری نصب است، می‌توانید از **Settings → Engine → Choose binary…** یا فیلد مسیر انتخابی استفاده کنید.

## ۲. نصب از فایل DMG (پس از انتشار Release رسمی)

1. وارد صفحهٔ **[GitHub Releases (latest)](https://github.com/Mohammad-Alipour/kimi-bot/releases/latest)** شوید. توجه: تا وقتی مخزن `Private` باشد یا هنوز Release عمومی امضاشده منتشر نشده باشد، این صفحه فقط برای همکاران دارای دسترسی باز است و Release عمومی پایداری هنوز وجود ندارد.
2. فایل‌های `Kimia-<version>-arm64.dmg` و `SHA256SUMS.txt` را دانلود کنید.
3. صحت هش SHA-256 را بررسی کنید:
</div>

```bash
shasum -a 256 Kimia-0.2.0-arm64.dmg
grep "Kimia-0.2.0-arm64.dmg" SHA256SUMS.txt
```

<div dir="rtl" lang="fa">

4. فایل DMG را باز کنید و **`Kimia.app`** را به پوشهٔ **`/Applications`** (یا `~/Applications`) بکشید. عنوان دیسک نصب `Kimia <version>` است و لینک میانبر Applications داخل آن قرار دارد.
5. برنامه را از Finder یا Launchpad اجرا کنید. در نسخهٔ امضاشده و Notarizeشده، Gatekeeper امضای Developer ID و برچسب Notarization را به‌طور طبیعی تأیید می‌کند.
   - هرگز Gatekeeper را به‌صورت سراسری غیرفعال نکنید و روی بسته‌های ناشناس دستور `xattr -cr` اجرا نکنید.
   - بیلد unsigned فقط زمانی مناسب است که **خودتان از سورس** آن را ساخته باشید.
6. وارد **Settings → Engine** شوید و ببینید وضعیت `authenticated` و نسخهٔ CLI نمایش داده شده است. در غیر این صورت دکمهٔ **Sign in with official Kimi** را بزنید؛ این دکمه یک پنجرهٔ ترمینال برای اجرای رسمی `kimi login` باز می‌کند و بعد از ورود، وضعیت را دوباره بررسی می‌کند.

## ۳. ساخت و اجرا از سورس (توسعه یا استفادهٔ شخصی محلی)

پیش‌نیازها: **Node.js `>= 24.15`**، **npm 11** و **Xcode Command Line Tools** (با `xcode-select --install`).

</div>

```bash
git clone https://github.com/Mohammad-Alipour/kimi-bot.git
cd kimi-bot
npm ci --no-audit --no-fund

# npm 11 به‌صورت پیش‌فرض اسکریپت‌های postinstall را اجرا نمی‌کند:
(cd node_modules/electron && node install.js)
node node_modules/esbuild/install.js

npm run build
npm start
```

<div dir="rtl" lang="fa">

برای ساخت نسخهٔ توسعهٔ **unsigned** و نصب آن در `~/Applications/Kimia.app`:
</div>

```bash
npm run dist
npm run verify:dist
```

<div dir="rtl" lang="fa">

## ۴. محل ذخیرهٔ اطلاعات

- مسیر داده‌ها: **`~/Library/Application Support/KimiBot`** — عمداً از نسخهٔ `Kimi Bot 0.1.x` حفظ شده تا دیتابیس جدید ساخته نشود (سطح دسترسی پوشه `0700`).
- دیتابیس اصلی: `~/Library/Application Support/KimiBot/kimi-bot.sqlite` (در حالت WAL).
- بکاپ‌های پیش از مهاجرت schema: پوشهٔ `backups/pre-migrate-*.sqlite` (فقط وقتی یک دیتابیس موجود نیاز به migration داشته باشد ساخته می‌شوند، سطح دسترسی `0600`، نگه‌داشتن ۵ بکاپ آخر).
- متغیر محیطی `KIMI_BOT_DATA_DIR` فقط برای تست‌ها مسیر داده را عوض می‌کند؛ در استفادهٔ عادی آن را تنظیم نکنید.

## ۵. ارتقا از `Kimi Bot.app` به `Kimia.app`

1. برنامهٔ قدیمی `Kimi Bot` را کاملاً ببندید (از جمله اگر در حالت نوار منو / پس‌زمینه فعال است).
2. `Kimia.app` را در `Applications` نصب کنید.
3. `Kimi Bot.app` قدیمی را حذف کنید (یا از جایی غیر از پوشهٔ برنامه‌ها نگه دارید) تا دو بسته هم‌زمان به یک دیتابیس متصل نشوند و LaunchServices دچار ابهام نشود.
4. `Kimia.app` را باز کنید؛ پروژه‌ها، Botها، چت‌ها، draftها، تسک‌ها، تنظیمات و رمزهای رمزنگاری‌شدهٔ MCP از همان مسیر قبلی خوانده می‌شوند.

## ۶. حذف برنامه

1. برنامه را Quit کنید و در صورت فعال بودن، گزینهٔ `Launch at login` را از تنظیمات خاموش کنید.
2. `Kimia.app` را به سطل زباله بکشید.
3. اختیاری (حذف چت‌ها و تنظیمات محلی شما — در صورت نیاز اول بکاپ بگیرید): پوشهٔ `~/Library/Application Support/KimiBot` را حذف کنید. حذف خود `kimi` یا `~/.kimi-code` جداست و به Kimi Code CLI مربوط می‌شود.

</div>
