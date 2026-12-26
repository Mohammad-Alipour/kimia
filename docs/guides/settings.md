# Settings Reference

Language: **English** · [فارسی](fa/settings.md) · Back to [README](../../README.md)

Open **Settings** via `⌘,`, the account menu → **Settings**, or native menu **Kimia → Settings…**. All settings are stored app-locally in the SQLite `app_settings` table and validated by Zod (`AppSettingsSchema`) at the IPC boundary. Global Kimi CLI configuration (`~/.kimi-code/config.toml`) is never modified.

## Engine tab

- **Kimi Code CLI Engine** card:
  - Shows detected binary path, version, architecture, protocol version, auth state and detail, and negotiated available models.
  - **Sign in with official Kimi** opens the official `kimi login` device-code flow inside a PTY view and refreshes auth state.
  - **Re-probe engine** re-runs discovery and handshake checks; **Choose binary…** picks an explicit `kimi` executable via a native file dialog; **Apply path** applies a typed path override; **Auto-detect** clears `enginePathOverride` (`null`).
  - **Official install guide** opens `https://moonshotai.github.io/kimi-code/en/guides/getting-started` in your browser.
- **Official installation** card: displays the official install command (`curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash`) for manual copy; Kimia never runs it silently.
- **Execution defaults (app-local):**
  - `defaultModel` / `defaultThinking` — optional session defaults from the models/thinking options negotiated with the CLI (empty = CLI session default).
  - `concurrencyLimit` — parallel root agent runs (UI offers 1–4; default `2`).
  - `defaultPermissionMode` — `Default (Always Ask)` (`default`) or `Plan (read-only)` (`plan`). No auto/YOLO option exists.

## General tab

### Appearance → Interface theme
- `Interface theme`: `System` (follows macOS light/dark), `Dark` (pure-black dark theme) or `Light`. Persisted in `theme` (`dark` by default).
- `Reduced motion`: toggles CSS reduced-motion behavior (`reducedMotion`).

### Appearance → App Icon
Located inside the **Appearance** card, below Interface theme:

- **Dark** (default): uses the black rounded-square robot icon (`kimia-icon-dark` design).
- **Light**: uses the white rounded-square robot icon (`kimia-icon-light` design).
- **System**: uses Dark icon when macOS appearance is dark and Light icon when macOS appearance is light; updates live when macOS appearance changes.

Behavior and guarantees:
- Stored in local setting `appIcon` (`dark` | `light` | `system`, default `dark`). Restored automatically on next app launch before/while main UI loads.
- **Independent of UI theme:** choosing Light Dock icon while keeping Dark UI (or vice versa) works and is tested.
- Applies to the running app's **Dock icon immediately** via Electron `app.dock.setIcon` with bundled PNG resources — it never modifies `Info.plist`, `.icns` files or any file inside the app bundle.
- Input validation: renderer can only send the enum values `dark`, `light` or `system`. Paths like `/tmp/x.icns` are rejected by Zod schema (`INVALID_PAYLOAD`) and main-process enum guard (`INVALID_APP_ICON`).
- **macOS Finder / Launchpad limitation:** macOS caches bundle icons for `.app` packages and Dock tiles for pinned launchers. The in-app Dock icon changes immediately while running; Finder's icon for `Kimia.app` or Launchpad may continue showing the default **Dark** bundle icon until macOS refreshes its icon cache (or reinstall/restart Finder/Dock). Kimia intentionally does not fight this OS behavior by rewriting the bundle.

### Background execution & lifecycle
- `Keep running in menu bar when window closes` (`backgroundModeEnabled`): closing the window hides it and keeps Kimia in the macOS menu bar tray. Agent work continues **only while your Mac is awake**. Quitting from tray asks before stopping active runs.
- `Launch at login` (`launchAtLogin`): toggles macOS Login Items (`app.setLoginItemSettings({ openAtLogin })`), reversible from System Settings too.

### Notifications
- `Notify on permission / approval needed` (`notifyOnApproval`): native macOS notification when a user decision is needed (click brings you to Approvals).
- `Notify when delegated task is ready for review` (`notifyOnTaskComplete`): native notification on task completion.

## Security tab

- Shows `Execution mode: Trusted local (not an OS sandbox)` disclosure and permission policy badges (`Always Ask (mode default)`, `Plan mode allowed`, `Auto / YOLO blocked by app policy`).
- Shows current **Emergency stop** status and active run count, plus **Resume workspace** button when Emergency Stop is active.
- **Audit log:** last 100 action metadata rows (`actionClass`, target, outcome, time). Prompt bodies and secret values are not written into audit entries.

## Data & Backup tab

- Displays local data directory path (`appState.appDataDir`) with **Reveal in Finder**.
- **Create SQLite backup** runs an online SQLite backup (`backup()` API) to a `.sqlite` file and refreshes the backups list.
- **Export sanitized diagnostics** creates a `.tar.gz` bundle in the data folder with logs/config metadata stripped of secrets and opens its containing folder.
- **Backups & restore:** each listed backup offers **Dry-run & restore…** which runs `appDryRunRestore` integrity/schema checks and shows a report modal before enabling **Restore & restart app** (which restores the database file and relaunches Electron after ~800 ms).

## About tab (and Settings → About / Updates)

- **Brand card:** Kimia logo, name and version (`Kimia 0.2.0`), tagline `Your personal AI workspace · Powered by Kimi Code`, non-affiliation notice, database schema version and third-party notices.
- **Updates card:**
  - Signing status badge: `Developer ID signed` (green) vs `Unsigned dev build` (amber) vs `Signature: dev/unpacked`.
  - Installed version and **Last checked** timestamp.
  - Toggles:
    - `Check automatically after launch and every 4 hours` (`autoCheckUpdates`, default `true`)
    - `Automatically download available updates` (`autoDownloadUpdates`, default `false`; install still requires user click + confirmation)
    - `Beta channel` (`betaUpdates`, default `false`; opt-in pre-releases, downgrade disabled)
  - Status banner with real state: `idle`, `checking`, `available`, `not-available`, `downloading` (real `electron-updater` progress bar & percentage), `downloaded`, or `error` with human-readable message.
  - Release notes rendered strictly as plain text (HTML/scripts stripped and React-escaped).
  - Buttons: **Check for Updates**, **Download & Install**, **Cancel** (during download), **Retry** (after error), **Restart & Install** (when ready; refuses while agent turns, opening/queued jobs, pending approvals or CU leases exist and creates a safety DB backup before restart on signed builds), and **Download from GitHub Releases** (opens hardcoded `https://github.com/Mohammad-Alipour/kimi-bot/releases/latest` in your default browser).
- Also accessible from native menu **Kimia → Check for Updates…** and the sidebar update pill (with **Later** dismissal for the current version). **About Kimia** in the account menu opens the brand About modal.
