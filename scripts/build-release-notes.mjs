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

## Installation on macOS (without an Apple Developer ID)

Official builds are **Ad-hoc** signed and are **not** notarized with a paid Apple Developer ID. Gatekeeper and all macOS security features stay enabled.

1. Download the DMG for your Mac (\`arm64\` for Apple Silicon, \`x64\` for Intel) and \`SHA256SUMS.txt\`, then verify checksums with the command below.
2. Open the DMG and drag **\`Kimia.app\`** into **Applications**.
3. On first launch, if macOS shows *"Apple could not verify Kimia is free of malware"*, click **Done** (never **Move to Trash**), open **System Settings → Privacy & Security → Security**, click **Open Anyway** for Kimia, authenticate and click **Open**. Never disable Gatekeeper globally and never strip quarantine attributes.

To install with Homebrew (managed by Homebrew for upgrades, never conflicting with in-app updates):

\`\`\`bash
brew install --cask mohammad-alipour/tap/kimia
\`\`\`

## خلاصه فارسی (نسخهٔ ${version})

- بسته‌ها برای هر دو معماری **Apple Silicon (arm64)** و **Intel (x64)** با امضای رایگان Ad-hoc ساخته شده‌اند و برای انتشار به خرید حساب Apple Developer نیاز نیست. مجوز پروژه Apache-2.0 است.
- پس از تطبیق هش SHA-256، اگر هنگام اولین اجرای بستهٔ دانلودشده macOS آن را مسدود کرد، روی **Done** بزنید و از مسیر استاندارد **System Settings → Privacy & Security → Open Anyway** اجازهٔ اجرا بدهید. هرگز Gatekeeper را غیرفعال نکنید و ویژگی Quarantine را حذف نکنید.
- آپدیت درون‌برنامه توسط سیستم اختصاصی Kimia با امضای Ed25519 مانیفست انتشار و SHA-256 فایل‌ها تأیید می‌شود. نسخهٔ نصب‌شده با Homebrew به‌صورت خودکار شناسایی می‌شود و به‌روزرسانی آن با دستور \`brew upgrade --cask mohammad-alipour/tap/kimia\` انجام می‌شود تا تداخلی با Homebrew پیش نیاید.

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
