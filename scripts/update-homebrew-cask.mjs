import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256FileHex } from './release-signing.mjs';

export function renderCask({ version, arm64Sha, x64Sha, urlTemplate }) {
  const cleanVer = version.replace(/^v/, '');
  const url = urlTemplate || `https://github.com/Mohammad-Alipour/kimia/releases/download/v#{version}/Kimia-#{version}-#{arch}.dmg`;
  return `cask "kimia" do
  arch arm: "arm64", intel: "x64"

  version "${cleanVer}"
  sha256 arm:   "${arm64Sha}",
         intel: "${x64Sha}"

  url "${url}"
  name "Kimia"
  desc "Personal AI workspace powered by Kimi Code (unofficial)"
  homepage "https://github.com/Mohammad-Alipour/kimia"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on macos: :sonoma

  app "Kimia.app"

  zap trash: [
    "~/Library/Application Support/KimiBot",
    "~/Library/Caches/ai.kimibot.desktop",
    "~/Library/Preferences/ai.kimibot.desktop.plist",
  ]

  caveats <<~EOS
    Kimia is an independent, unofficial application (not endorsed by Moonshot AI).
    Builds are Ad-hoc signed without a paid Apple Developer ID. If macOS blocks first
    launch of a freshly downloaded DMG install, use System Settings -> Privacy & Security -> Open Anyway
    after verifying the release SHA-256 checksum and Kimia's signed release manifest.
    Never disable Gatekeeper. Homebrew manages updates for this installation:
      brew upgrade --cask mohammad-alipour/tap/kimia
  EOS
end
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getFlag = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const version = getFlag('--version', JSON.parse(fs.readFileSync('package.json', 'utf8')).version).replace(/^v/, '');
  const releaseDir = getFlag('--release-dir', 'release');
  const arm64Dmg = path.join(releaseDir, `Kimia-${version}-arm64.dmg`);
  const x64Dmg = path.join(releaseDir, `Kimia-${version}-x64.dmg`);
  if (!fs.existsSync(arm64Dmg) || !fs.existsSync(x64Dmg)) {
    throw new Error(`Both DMG files required for cask: ${arm64Dmg}, ${x64Dmg}`);
  }
  const outPath = path.resolve(getFlag('--out', path.join('packaging', 'homebrew-tap', 'Casks', 'kimia.rb')));
  const urlTemplate = getFlag('--url-template', undefined);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, renderCask({
    version,
    arm64Sha: sha256FileHex(arm64Dmg),
    x64Sha: sha256FileHex(x64Dmg),
    urlTemplate,
  }), { mode: 0o644 });
  console.log(`Wrote Homebrew cask ${outPath} (version ${version}, arch-specific SHA-256)`);
}
