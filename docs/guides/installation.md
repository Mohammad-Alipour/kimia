# Installation and Setup (macOS Apple Silicon)

Language: **English** · [فارسی](fa/installation.md) · Back to [README](../../README.md)

## Supported system

- **Hardware/OS:** Mac with Apple Silicon (`arm64`). Verified on macOS 27.2 (Apple M4 Pro) and GitHub-hosted `macos-26` arm64 runners.
- **Not supported today:** Intel Macs, Windows, Linux. No builds or tests are run for those platforms and they are not claimed as supported.
- **Engine:** Official Kimi Code CLI **2.x** (verified with `2.11.0`, ACP SDK `1.9.0`). Kimia does not bundle, download silently, or modify the CLI.

## 1. Install and authenticate Kimi Code CLI

Run the official installer (or read the same command inside Kimia under Settings → Engine):

```bash
curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
kimi login
```

`kimi login` uses the official device-code OAuth flow and writes credentials under `~/.kimi-code`. Kimia never opens, copies, or stores those token files; it starts `kimi acp` processes that reuse the official CLI login.

Kimia checks standard binary locations automatically (`~/.kimi-code/bin/kimi`, `~/.local/bin/kimi`, `/opt/homebrew/bin/kimi`, `/usr/local/bin/kimi`) and also supports a custom binary path in **Settings → Engine** (without changing global shell config).

## 2. Install Kimia from a GitHub Release DMG (once a release is published)

1. Open the repository's [latest release page](https://github.com/Mohammad-Alipour/kimi-bot/releases/latest). Note: until the repository and a signed release are made public by the owner, this URL only works for authorized collaborators and no public stable release exists yet.
2. Download `Kimia-<version>-arm64.dmg` and `SHA256SUMS.txt`.
3. Verify checksum and architecture:

   ```bash
   shasum -a 256 Kimia-0.2.0-arm64.dmg
   grep "Kimia-0.2.0-arm64.dmg" SHA256SUMS.txt
   ```

4. Open the DMG and drag **`Kimia.app`** into **`/Applications`** (or `~/Applications`). The DMG volume title is `Kimia <version>` and shows a drag-to-Applications shortcut.
5. Launch **Kimia** from Finder/Launchpad. On a signed, notarized release Gatekeeper verifies the Developer ID signature and notarization ticket normally.
   - **Never** disable Gatekeeper globally or strip quarantine via `xattr` to force-run an unsigned third-party build.
   - An unsigned development build is only intended when *you* built it locally from source (below).
6. Open **Settings → Engine** in Kimia: confirm `Kimi Code CLI Engine` shows `authenticated` and a version, or click **Sign in with official Kimi** (opens a terminal view running `kimi login` and re-checks auth automatically).

## 3. Build from source (development / personal local use)

Prerequisites: Node.js `>= 24.15`, npm 11, Xcode Command Line Tools (`xcode-select --install`).

```bash
git clone https://github.com/Mohammad-Alipour/kimi-bot.git
cd kimi-bot
npm ci --no-audit --no-fund

# npm 11 disables postinstall scripts unless allowScripts permits them:
(cd node_modules/electron && node install.js)
node node_modules/esbuild/install.js

npm run build
npm start
```

To build and install a local **unsigned development** bundle into `~/Applications/Kimia.app`:

```bash
npm run dist          # builds DMG + updater ZIP into release/ (unsigned, --publish never)
npm run verify:dist   # checks arm64, bundle id, icons, app-update.yml and launches via LaunchServices
```

Because local `npm run dist` builds are unsigned, macOS will show a Gatekeeper prompt if they were quarantined on download — for a locally built bundle you created yourself, open it via Finder **right-click → Open** the first time if macOS asks. Never apply this advice to builds downloaded from unverified sources.

## 4. Where Kimia stores data

- Default data directory: `~/Library/Application Support/KimiBot` (deliberately **unchanged** from Kimi Bot `0.1.x`; directory permissions `0700`).
- Main database: `~/Library/Application Support/KimiBot/kimi-bot.sqlite` (WAL mode).
- Pre-migration backups: `~/Library/Application Support/KimiBot/backups/pre-migrate-*.sqlite` (only written when an existing DB needs schema migration; mode `0600`; latest 5 kept).
- In-app backups: created via Settings → Data & Backup → **Create SQLite backup** (also in default backups folder).
- Browser session partitions: inside the Electron `userData` directory above.
- `KIMI_BOT_DATA_DIR=/custom/path` environment variable overrides the data directory (used by automated tests; leave unset for normal use).

## 5. Upgrading from `Kimi Bot.app` to `Kimia.app`

- Close the old `Kimi Bot` app completely (including background tray mode).
- Install `Kimia.app` into `/Applications` (or `~/Applications`).
- Remove or archive the old `Kimi Bot.app` so two bundles do not both register with LaunchServices or run concurrently against the same SQLite database.
- Launch `Kimia.app`: projects, agents, conversations, drafts, tasks, settings and encrypted MCP secrets load from the existing `KimiBot` directory.

## 6. Uninstalling

1. Quit Kimia and disable Launch at login if enabled (Settings → General).
2. Drag `Kimia.app` to Trash.
3. Optional (removes your local chats/settings — back up first if you want them): remove `~/Library/Application Support/KimiBot`.
4. Removing `kimi` itself or `~/.kimi-code` is separate and managed by the official Kimi Code CLI, not Kimia.
