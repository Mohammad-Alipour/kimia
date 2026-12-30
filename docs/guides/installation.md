# Installation and Setup (macOS — Apple Silicon and Intel)

Language: **English** · [فارسی](fa/installation.md) · Back to [README](../../README.md)

## Supported system

- **Hardware/OS:** macOS with **Apple Silicon (`arm64`)** or **Intel (`x86_64` / `x64`)**. Separate DMG and ZIP builds are produced for both architectures. Verified natively on macOS 27.2.1 (Apple M4 Pro, `arm64`).
- **Intel (`x64`) test status (honest):** `x64` DMG/ZIP packages are built, separately verified for exact `x86_64` binary slice (`lipo`) in executable and universal helpers, bundle id, Ad-hoc signature and icons. **Running the `x64` binary on physical Intel hardware was not tested here**, and Rosetta 2 is not installed on the verification Mac (it was not installed via `sudo` to keep the system untouched). Intel users should report any issue via GitHub Issues once public.
- **Not supported today:** Windows and Linux.
- **Engine:** Official Kimi Code CLI **2.x** (verified with `2.11.0`, ACP SDK `1.9.0`). Kimia does not bundle, download silently, or modify the CLI.

## 1. Install and authenticate Kimi Code CLI

Run the official installer (or read the same command inside Kimia under Settings → Providers):

```bash
curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
kimi login
```

`kimi login` uses the official device-code OAuth flow and writes credentials under `~/.kimi-code`. Kimia never opens, copies, or stores those token files; it starts `kimi acp` processes that reuse the official CLI login.

Kimia checks standard binary locations automatically (`~/.kimi-code/bin/kimi`, `~/.local/bin/kimi`, `/opt/homebrew/bin/kimi`, `/usr/local/bin/kimi`) and also supports a custom binary path in **Settings → Providers** (without changing global shell config).

## 2. Install Kimia from a GitHub Release DMG (once a release is published)

1. Open the repository's [latest release page](https://github.com/Mohammad-Alipour/kimia/releases/latest). Note: until the repository and a release are made public by the owner, this URL only works for authorized collaborators and no public stable release exists yet.
2. Download the DMG matching your Mac chip and `SHA256SUMS.txt` (plus `kimia-release.json` and `kimia-release.json.sig` if you want to verify the signed manifest):
   - Apple Silicon (`uname -m` → `arm64`): `Kimia-<version>-arm64.dmg`
   - Intel (`uname -m` → `x86_64`): `Kimia-<version>-x64.dmg`
3. Verify checksum and architecture:

   ```bash
   uname -m
   shasum -a 256 -c SHA256SUMS.txt --ignore-missing
   ```

   Optional verification of the Ed25519-signed release manifest using built-in Node `crypto` (reads `resources/keys/release-ed25519-public.pem` from a source checkout or falls back to the embedded public key — works on stock macOS Node because Apple's stock LibreSSL `openssl` lacks Ed25519):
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

4. Open the DMG and drag **`Kimia.app`** into **`/Applications`** (or `~/Applications`). The DMG volume title is `Kimia <version>` and shows a drag-to-Applications shortcut.
5. Launch **Kimia** from Finder/Launchpad. Release builds are **Ad-hoc signed without a paid Apple Developer ID** so macOS may not open them on the first try after download:
   - Standard macOS flow (**Gatekeeper stays enabled globally**):
     1. Try to open Kimia once (Gatekeeper shows a *"Not Opened"* notice with **Done**).
     2. Open **System Settings → Privacy & Security** and scroll down to the **Security** section.
     3. Click **Open Anyway** next to the Kimia entry, confirm with Touch ID or your Mac password, then click **Open**.
   - **Never** disable Gatekeeper globally (`sudo spctl --master-disable`), never run `xattr -dr com.apple.quarantine` / `xattr -cr` on downloaded bundles, and never disable SIP. Kimia never performs any of those actions. Only use Open Anyway on a release you have verified via SHA-256 (and the signed manifest) and downloaded from the official repository Releases page.
6. Open **Settings → Providers** in Kimia: confirm `Kimi Code CLI Engine` shows `authenticated` and a version, or click **Sign in with official Kimi** (opens a terminal view running `kimi login` and re-checks auth automatically).

## 3. Homebrew installation (prepared — NOT yet operational remotely)

The tap and Cask are prepared in `packaging/homebrew-tap/`, and real local `brew install --cask` / `brew upgrade --cask` were verified with a temporary local tap and real Caskroom links (see `docs/validation/homebrew-local-evidence.json`).

**Until the owner publishes a public `Mohammad-Alipour/homebrew-tap` repository and a public GitHub Release, the following command is NOT operational and should not be used yet:**

```bash
# NOT YET OPERATIONAL (pending public tap repo and public release by owner):
brew install --cask mohammad-alipour/tap/kimia
```

Homebrew-managed installs are detected by Kimia (including custom `--appdir` Caskroom symlinks) and update via Homebrew (`brew upgrade --cask mohammad-alipour/tap/kimia`) rather than Kimia's internal in-place replacement — avoiding conflicts. Because Homebrew applies `com.apple.quarantine` to casks, first launch of a Homebrew-installed Ad-hoc app may also require the standard **Open Anyway** step above. See [Homebrew tap README](../../packaging/homebrew-tap/README.md).

## 4. Build from source (development / personal local use)

Prerequisites: Node.js `>= 24.15`, npm 11, Xcode Command Line Tools (`xcode-select --install` — provides `swiftc`, `sips`, `iconutil`, `codesign`).

```bash
git clone https://github.com/Mohammad-Alipour/kimia.git
cd kimi-bot
npm ci --no-audit --no-fund

# npm 11 disables postinstall scripts unless allowScripts permits them:
(cd node_modules/electron && node install.js)
node node_modules/esbuild/install.js

npm run build
npm start
```

Build Ad-hoc signed release packages locally and verify/install into `~/Applications/Kimia.app`:

```bash
npm run dist            # arm64 DMG + ZIP (Ad-hoc signed via scripts/after-pack.cjs)
npm run dist:x64        # x64 (Intel) DMG + ZIP (Ad-hoc signed)
npm run dist:both       # both architectures DMG + ZIP
npm run verify:dist     # verifies arm64 arch, bundle id, codesign, icons, installs & launches
npm run verify:dist:x64 # read-only verification of x64 DMG/ZIP and exact x86_64 arch
```

`npm run dist` uses `identity: null` in `electron-builder.yml`, then `scripts/after-pack.cjs` applies free local **Ad-hoc** signing (`codesign --force --deep --sign - --identifier ai.kimibot.desktop`) and verifies `codesign --verify --deep --strict` before DMG/ZIP creation. Nothing is uploaded (`--publish never`) and no Apple certificate is needed. Locally built bundles you create yourself are not browser-quarantined and run normally; do not apply self-signed/Ad-hoc trust blindly to bundles from strangers.

## 5. Where Kimia stores data

- Default data directory: `~/Library/Application Support/KimiBot` (deliberately **unchanged** from Kimi Bot `0.1.x`; directory permissions `0700`).
- Main database: `~/Library/Application Support/KimiBot/kimi-bot.sqlite` (WAL mode).
- Pre-migration backups: `~/Library/Application Support/KimiBot/backups/pre-migrate-*.sqlite` (mode `0600`; latest 5 kept).
- Pre-update safety backups and updater downloads: `~/Library/Application Support/KimiBot/backups/` and `.../updates/downloads/` (inside the data dir, mode `0700`).
- Browser session partitions: inside the Electron `userData` directory above.
- `KIMI_BOT_DATA_DIR=/custom/path` (or `--kimia-data-dir=/custom/path`) overrides the data directory; guided install preserves this custom path when relaunching.

## 6. Upgrading from `Kimi Bot.app` (`0.1.x`) or older `Kimia` (`0.2.x`)

- Close the old app completely (including background tray mode).
- Install new `Kimia.app` into `/Applications` (or `~/Applications`), replacing the old `Kimi Bot.app` (remove or archive the old `Kimi Bot.app` so two bundles do not run concurrently against the same SQLite database).
- `bundle id` (`ai.kimibot.desktop`), data directory (`~/Library/Application Support/KimiBot`), SQLite file and Keychain service (`Kimi Bot Safe Storage`) stay unchanged — projects, agents, conversations, drafts, tasks, settings and encrypted MCP secrets load from the existing `KimiBot` directory.
- In-app updater users on `0.3.0+` can use Settings → About → Updates; see [Release & Update guide](release-update.md) for security verification, backups and automatic rollback.

## 7. Uninstalling

1. Quit Kimia and disable Launch at login if enabled (Settings → General).
2. Drag `Kimia.app` to Trash (or for a Homebrew-installed cask, run `brew uninstall --cask mohammad-alipour/tap/kimia` once tap is public).
3. Optional (removes your local chats/settings — back up first if you want them): remove `~/Library/Application Support/KimiBot`.
4. Removing `kimi` itself or `~/.kimi-code` is separate and managed by the official Kimi Code CLI, not Kimia.
