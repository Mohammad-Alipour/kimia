import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractChangelogSection } from './verify-release-tag.mjs';

export function buildReleaseNotes(version, changelogMarkdown) {
  const section = extractChangelogSection(changelogMarkdown, version).replace(/^##[^\n]*\n/, '').trim();
  return `# Kimia ${version}

Your personal AI workspace — independent macOS desktop agent workspace powered by Kimi Code (ACP). Unofficial project, not affiliated with or endorsed by Moonshot AI.

## English Release Notes

${section || `Release ${version} of Kimia. See CHANGELOG.md for full history.`}

## خلاصه فارسی (نسخهٔ ${version})

- بسته‌ها برای هر دو معماری **Apple Silicon (arm64)** و **Intel (x64)** با امضای رایگان Ad-hoc ساخته شده‌اند و برای انتشار به خرید حساب Apple Developer نیاز نیست.
- اگر هنگام اولین اجرای بستهٔ دانلودشده macOS آن را مسدود کرد، پس از تطبیق هش SHA-256 از مسیر استاندارد **System Settings → Privacy & Security → Open Anyway** اقدام کنید. هرگز Gatekeeper را غیرفعال نکنید و فایل‌ها را با \`xattr\` دست‌کاری نکنید.
- آپدیت درون‌برنامه توسط سیستم اختصاصی Kimia با امضای Ed25519 مانیفست انتشار و SHA-256 فایل‌ها تأیید می‌شود. برای نسخهٔ نصب‌شده با Homebrew (در صورت فعال بودن Tap عمومی) از \`brew upgrade --cask mohammad-alipour/tap/kimia\` استفاده کنید.

## Downloads & verification (macOS)

- Apple Silicon: \`Kimia-${version}-arm64.dmg\` (or \`.zip\`)
- Intel: \`Kimia-${version}-x64.dmg\` (or \`.zip\`)
- Signed update manifest: \`kimia-release.json\` + \`kimia-release.json.sig\` (Ed25519)
- Checksums: \`SHA256SUMS.txt\`

Verify checksums after downloading (in the folder containing the downloaded files):

\`\`\`bash
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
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
