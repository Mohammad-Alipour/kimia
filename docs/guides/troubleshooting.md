# Troubleshooting and Known Limitations

Language: **English** · [فارسی](fa/troubleshooting.md) · Back to [README](../../README.md)

## Kimi Code CLI not detected (`engineMissing` or red status)

1. Check official CLI is installed and works in Terminal:
   ```bash
   ls -la ~/.kimi-code/bin/kimi
   ~/.kimi-code/bin/kimi --version
   ```
2. If missing, install via official command:
   ```bash
   curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
   ```
3. In Kimia open **Settings → Providers** → click **Re-probe engine**. If you installed to a custom location, click **Choose binary…** or type the path and **Apply path**, or click **Auto-detect** to clear an old override.
4. Make sure you are running on an Apple Silicon Mac (`uname -m` → `arm64`). Kimia's packaged helpers are built only for arm64.

## Kimi authentication required (`authRequired`) or login does not complete

- Click **Sign in with official Kimi** in Settings → Providers (or run `kimi login` in Terminal). Complete device-code authorization in your browser with your own Kimi account.
- Kimia never copies cookies or API keys from other Kimi desktop apps; it relies on Kimi Code CLI's official OAuth store. Do not share or paste OAuth token files into chat or issues.
- Check that `~/.kimi-code` is readable/writable by your user and has not been moved by another tool.

## Gatekeeper / macOS blocks opening the app

- Official releases (`0.3.0` and later) are **Ad-hoc signed without an Apple Developer ID** and are not notarized. Gatekeeper therefore asks for a one-time user confirmation, especially when the file carries `com.apple.quarantine` (which Homebrew and browsers add).
- Standard flow: try launching `Kimia.app` once → click **Done** (never **Move to Trash**) → open **System Settings → Privacy & Security → Security** → click **Open Anyway** for Kimia → authenticate → click **Open**. On macOS Sequoia (15) and later Apple routes approval through System Settings.
- Local builds from `npm run dist` are also Ad-hoc signed by `scripts/after-pack.cjs` and follow the same Open Anyway flow on first launch.
- **Do not** disable Gatekeeper system-wide (`spctl --master-disable`) and never strip quarantine with `xattr -cr` / `xattr -dr`. `spctl --assess` may still report `rejected` for an Ad-hoc bundle even after you approved it with Open Anyway — that is expected because user overrides live in Gatekeeper's own policy database.

## Update check says release feed not available / offline / 404

- **404 / "No published release feed is available":**
  - Confirm the repository and latest stable release are reachable anonymously at `https://api.github.com/repos/Mohammad-Alipour/kimia/releases/latest`. No GitHub token is embedded in the app; HTTP 403 rate limits or proxy filtering of GitHub can also block checks.
- **Offline error ("Check your internet connection"):** check VPN/firewall/proxy rules for `github.com` and `objects.githubusercontent.com` (GitHub release downloads redirect to `objects.githubusercontent.com` or `release-assets.githubusercontent.com`), then click **Retry**.
- **"Checksum verification failed":** download was truncated or modified. Never install that package; press **Retry** and verify `SHA256SUMS.txt` if downloading manually.
- **"macOS rejected the update package signature" / signature or codesign error in Settings → Updates:** Kimia's custom updater verifies the Ed25519 release manifest before parsing, verifies the ZIP's streaming SHA-256 and checks `codesign --verify --deep --strict` plus bundle id/version/arch on the staged `.app` before install. Never bypass a failed check. Installation is also gated on zero active turns/jobs/approvals/CU leases and, on Ad-hoc bundles, macOS may hold the relaunched version at Gatekeeper approval (backup is kept until launch health is confirmed).

## App Icon did not change in Finder or Launchpad

- The in-app **Dock icon** changes immediately via `app.dock.setIcon` and persists across restart, and **System** mode follows macOS dark/light appearance live.
- **Finder / Launchpad** show the bundle's compiled icon (`Contents/Resources/icon.icns`, which is the Dark design). macOS aggressively caches bundle icons (`iconutil`/`icon-services`) and ignores runtime Dock icon changes in Finder views. Kimia deliberately does not modify `Info.plist` or bundle files at runtime because that would break code signatures and Gatekeeper.
- To refresh a stale cached Finder icon on your own Mac (optional): log out/in, or restart Dock/Finder (`killall Dock`, `killall Finder` — only closes Finder windows/Dock tiles briefly). Usually Finder updates the icon on next install or reboot.

## Keychain prompt or `SECRET_STORE_UNAVAILABLE` / secret decrypt error

- Electron `safeStorage` uses a Keychain item named `Kimi Bot Safe Storage`. macOS Keychain ACLs are tied to app code-signing identity: **unsigned local rebuilds have new CDHASHes**, so macOS may ask `"Kimia" wants to use your confidential information...` when decrypting existing MCP secrets. Choose **Always Allow** only if you built and trust the binary; otherwise macOS denies decryption.
- Never delete the `Kimi Bot Safe Storage` keychain item while you still have MCP secrets saved, because deleting the Keychain key makes previously encrypted `secret-ref:` blobs permanently undecryptable (you would need to re-enter API keys in Skills & MCP manager).
- If `safeStorage.isEncryptionAvailable()` returns false (rare on macOS headless/locked sessions), Kimia **refuses** to store secrets in plaintext and raises `SECRET_STORE_UNAVAILABLE` by design.

## Computer Use buttons fail with permission errors (CU_ACCESSIBILITY_DENIED / CU_SCREEN_DENIED)

- Grant Kimia manually in **System Settings → Privacy & Security → Accessibility** and **Screen Recording** (add `Kimia.app` or toggle it on). macOS only lists an app there after it has requested access once or you clicked `+` and selected it.
- Toggling TCC off/on or moving/resizing the target window invalidates or revokes the lease. Take a **fresh screenshot** in Computer Use after moving/resizing the target window before sending clicks or typing.
- Kimia never automates macOS consent prompts itself. If permissions are not granted, features are reported blocked — not simulated.

## Tasks stuck / stopped / cancelled during handshake

- Cancel and Emergency Stop cover queued, opening (mid-handshake) and running jobs. If a task is left in an intermediate state after a forced OS kill of the whole app, reopen the Tasks view and use **Retry** (creates a new attempt after confirmation; Kimia does not silently auto-retry uncertain side effects).
- Concurrency limit (`Settings → Providers → Global concurrency limit`) bounds parallel root turns. If an agent is running heavy child delegations, raise limit from 1 to 2 if appropriate (child lane is separate so parent waiting on child never deadlocks at limit 1).

## Data directory confusion (where did my chats go?)

- Default path is `~/Library/Application Support/KimiBot` — **not** `~/Library/Application Support/Kimia` and **not** `.../Kimi Bot`. Check Settings → Data & Backup → Local data location.
- If launching from Terminal with `KIMI_BOT_DATA_DIR` exported (used by test scripts), a separate test database is opened. Run `unset KIMI_BOT_DATA_DIR` before launching normally so your real data opens.

## SQLite database locked or migration backup error

- Only run one `Kimia.app` (or `Kimi Bot.app`) instance against a given data directory at a time. Old `Kimi Bot.app` and new `Kimia.app` should not run simultaneously on the same DB (single-instance lock only deduplicates the same running bundle path).
- If you see a pre-migration backup failure error (`MIGRATION_BACKUP_FAILED` / `VACUUM` error), Kimia intentionally stopped before migrating. Check free disk space on `~/Library` and that `<dataDir>/backups` is writable, then relaunch.

## Known limitations summary (truthful scope)

- macOS **Apple Silicon (`arm64`)** is fully verified; **Intel (`x64`)** DMG/ZIP builds exist and are structurally verified (`lipo`, codesign, arch checks) but native Intel execution has not been tested on Intel hardware yet. Windows and Linux builds are future roadmap items only.
- Trusted-local execution (not an OS sandbox).
- SQLite chat/settings data unencrypted at rest (MCP secrets encrypted via Keychain `safeStorage`); enable FileVault.
- Background execution only while Mac is awake; sleep pauses engine processes and missed routines follow missed-run policy.
- Guided in-app update works with **Ad-hoc signed** builds via `Open Anyway` (with launch-health check and backup retention); it requires a public GitHub Release feed and never disables Gatekeeper. Homebrew-managed installs update via `brew upgrade --cask mohammad-alipour/tap/kimia`.
- Computer Use physical input requires manual TCC grants; browser content is untrusted and browser actions remain approval-gated.
- Context usage header metric (`ENG-06`) and full screen-action teaching UX (`AUT-04`) are partial per `IMPLEMENTATION_STATUS.md`; OS sandbox (`SEC-03`) and remote runner (`REM-01..03`) are not implemented.
