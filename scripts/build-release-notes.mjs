import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractChangelogSection } from './verify-release-tag.mjs';

export function buildReleaseNotes(version, changelogMarkdown) {
  const section = extractChangelogSection(changelogMarkdown, version).replace(/^##[^\n]*\n/, '').trim();
  return `# Kimia ${version}

Your personal AI workspace — independent macOS (Apple Silicon, arm64) desktop agent workspace. Powered by Kimi Code.

## English Release Notes

${section || `Release ${version} of Kimia. See CHANGELOG.md for full history.`}

## خلاصه فارسی (ریلیز ${version})

- نام تجاری محصول به **Kimia** تغییر کرده است (پروژهٔ مستقل و غیررسمی که با موتور رسمی Kimi Code از طریق ACP کار می‌کند و هیچ وابستگی یا تأییدی از Moonshot AI ندارد).
- آیکون اختصاصی طراحی ۰۳ (Dark / Light / System از Settings → General → Appearance) با حفظ اطلاعات، تنظیمات و رمزهای Keychain نسخه‌های قبلی.
- انتشار روی macOS فقط برای معماری **Apple Silicon (arm64)** ارائه می‌شود.

## نصب روی macOS Apple Silicon

1. فایل \`Kimia-${version}-arm64.dmg\` را دانلود و باز کنید و \`Kimia.app\` را به پوشه \`Applications\` بکشید.
2. رمزنگاری و امضای معتبر Apple Developer ID در صورت انتشار رسمی لازم است. هیچ دستور دور زدن Gatekeeper استفاده نکنید؛ اگر macOS نسخهٔ امضانشده را مسدود کرد، از ساخت signed/notarized رسمی منتظر بمانید.
3. پیش‌نیاز: نصب و ورود به **Kimi Code CLI 2.x** (\`kimi login\`).

## Artifacts (macOS arm64 only)

- \`Kimia-${version}-arm64.dmg\` — installer for first-time manual installation
- \`Kimia-${version}-arm64.zip\` + \`latest-mac.yml\` (+ blockmaps) — Squirrel.Mac auto-update payload and metadata (signed releases only)
- \`SHA256SUMS.txt\` — SHA-256 checksums of published files

To verify checksums after downloading:

\`\`\`bash
shasum -a 256 -c SHA256SUMS.txt
\`\`\`
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  const outDir = path.join(root, 'release');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'release-notes.md');
  fs.writeFileSync(out, buildReleaseNotes(pkg.version, changelog));
  console.log(`Wrote ${out}`);
}
