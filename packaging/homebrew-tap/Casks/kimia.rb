cask "kimia" do
  version "0.3.0"
  arch arm: "arm64", intel: "x64"

  sha256 arm: "729b8f57bfc0cb8b16279c5758ee43ecae3896bf1a9bf1bf43ecc4cb839ba295", intel: "66e1a78264bdb01d34ec5707f0415d96d36c3058ecae4132bec46fee3f8496b1"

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
