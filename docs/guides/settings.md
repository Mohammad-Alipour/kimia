# Settings Reference

Language: **English** · [فارسی](fa/settings.md) · Back to [README](../../README.md)

Open **Settings** via `⌘,`, the account menu → **Settings**, or native menu **Kimia → Settings…**. All settings are stored app-locally in the SQLite `app_settings` table and validated by Zod (`AppSettingsSchema`) at the IPC boundary. Global Kimi CLI configuration (`~/.kimi-code/config.toml`) is never modified.

## Providers section (sidebar)

- **Kimi Code CLI Engine** card:
  - Shows detected binary path, version, architecture, protocol version, auth state and detail, and negotiated available models.
  - **Sign in with official Kimi** opens the official `kimi login` device-code flow inside a PTY view and refreshes auth state.
  - **Re-probe engine** re-runs discovery and handshake checks; **Choose binary…** picks an explicit `kimi` executable via a native file dialog; **Apply path** applies a typed path override; **Auto-detect** clears `enginePathOverride` (`null`).
  - **Official install guide** opens `https://moonshotai.github.io/kimi-code/en/guides/getting-started` in your browser.
- **Official installation** card: displays the official install command (`curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash`) for manual copy; Kimia never runs it silently.
- Execution defaults moved to the **Agents** sidebar section (`defaultModel` / `defaultThinking` / `concurrencyLimit`), alongside the workspace agent list and create/edit actions. `defaultPermissionMode` is in **Permissions**:
  - `defaultModel` / `defaultThinking` — optional session defaults from the models/thinking options negotiated with the CLI (empty = CLI session default).
  - `concurrencyLimit` — parallel root agent runs (UI offers 1–4; default `2`).
  - `defaultPermissionMode` — `Default (Always Ask)` (`default`) or `Plan (read-only)` (`plan`). No auto/YOLO option exists.

## General section (sidebar)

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

## Interface language

- Interface language can be **English** (default) or **Persian** via **Settings → Language** (`settings-nav-language`, `ui-language-select`). Changes apply immediately without restart, persist in app settings across reload, and normalize to English by default on fresh installs. Native macOS application menus remain in English.
- **Persian content direction is preserved:** message paragraphs, user bubbles, Persian labels and typed composer text use `dir="auto"` / bidirectional isolation so Persian text renders right-aligned RTL (with Vazirmatn fallback glyphs) while English text stays LTR left-aligned. Code blocks, paths and commands always remain LTR left-aligned (`dir="ltr"`), with Copy inside the code header bar.
- Settings sections appear inside the main left sidebar (General, Appearance, Language, Providers, Agents, Permissions, Memory, Plugins, Updates, About — 10 sections) with a settings search field and **Back to chat**. In Persian UI the sidebar stays on the left (`dir="ltr"` shell) and Persian labels align right in RTL.

## About tab (and Settings → About / Updates)

- **Brand card:** Kimia logo, name and version (`Kimia 0.3.0`), tagline `Your personal AI workspace · Powered by Kimi Code`, non-affiliation notice, database schema version and third-party notices (Electron, ACP SDK Apache-2.0, semver, yauzl — `electron-updater` removed).
- **Updates card (`data-testid="updates-card"`):**
  - Badges: CPU architecture (`arm64` or `x64`) and install mode (`Guided in-app install` / `Homebrew-managed` / manual DMG).
  - **Current Version**, **Last checked** timestamp, and **Update Channel** selector (`Stable` / `Beta` — `betaUpdates`).
  - Toggles:
    - `Automatically Check for Updates (after launch and every 4 hours)` (`autoCheckUpdates`, default `true`)
    - `Automatically Download Updates` (`autoDownloadUpdates`, default `false`; install and restart always still require user confirmation)
  - Status banner with real state (`idle`, `checking`, `available`, `downloading` with real percentage and transferred bytes, `preparing` for ZIP extraction/validation, `downloaded`, `installing`, `not-available`, or `error` with a friendly non-leaky reason) and transient retry counter during automatic socket retries.
  - When a version is available: new version, publish date, download size and plain-text Release Notes (scripts/HTML stripped and React-escaped).
  - Postpone notice banner (`postInstallNotice`) after guided install or rollback with a working **Dismiss** button (`updatesDismissNotice`).
  - Real action buttons (shown only when applicable — never decorative):
    - **Check for Updates** (`updates-check-btn`) and **Download from GitHub Releases** (opens official Releases page in browser).
    - **Download Update** (`updates-download-btn`) when a newer signed version is found (disabled/replaced while downloading).
    - **Cancel** (`updates-cancel-btn`) during active download and **Retry** (`updates-retry-btn`) after error/cancel.
    - **Later** (`updates-later-btn` / `updatesSnooze`) to snooze the offered version (also hides sidebar update pill for that version).
    - **Install Update** (`updates-install-btn`) **only when `canGuidedInstall === true`** (packaged macOS non-Homebrew install with a verified staged bundle). Refuses with visible feedback if turns/jobs/approvals/CU leases are active.
    - **Homebrew-managed panel** (`homebrew-update-panel`) on Homebrew installs: explains internal replacement is disabled and provides **Copy brew upgrade command** (`updates-copy-brew-btn`) writing `brew upgrade --cask mohammad-alipour/tap/kimia` to the real system clipboard plus a confirmation toast.
- Also accessible from native menu **Kimia → Check for Updates…**, account menu **Check for Updates** and the sidebar update pill (with **Later** dismissal and **Cancel** where applicable). Full security and install details: [Release & Update guide](release-update.md).
