cask "kimia" do
  arch arm: "arm64", intel: "x64"

  version "0.3.0"
  sha256 arm:   "36fd0c16f684296476a24dc0e11e3864709630889c0467507e0354fda89d093a",
         intel: "432807239ac7409bdb3fc0a56bf85029cdb8069204b6eaee8859961bf6d1c614"

  url "https://github.com/Mohammad-Alipour/kimia/releases/download/v#{version}/Kimia-#{version}-#{arch}.dmg"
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
