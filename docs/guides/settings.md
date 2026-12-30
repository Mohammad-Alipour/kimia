Language: **English** · [فارسی](fa/settings.md) · Back to [README](../../README.md)

# Kimia Settings Reference (0.4.0)

Open Settings with `⌘,` (`Cmd+,`), **Account menu (bottom-left avatar) → Settings…**, or native macOS menu **Kimia → Settings…**. Settings navigation appears **inside the main left sidebar** (no second sidebar and no modal) with a search box and **Back to chat**. All settings are stored locally in SQLite (`app_settings`) and validated by Zod on IPC. Kimia never modifies your global `~/.kimi-code/config.toml`.

**UI language policy:** Kimia's interface is **English-only**. There is no `Language` section and no language dropdown. Earlier preview builds that saved `settings.language: 'fa'` are migrated to `'en'` automatically on read/update, and your macOS system language never changes the UI language. Multilingual **content** (Persian, Arabic, English, mixed scripts) is fully supported in chats, Markdown and memory.

## 1. General

- **Appearance & theme quick controls:** interface theme (`System`, `Dark` — pure `#000000` canvas, or `Light`) and reduced motion.
- **Background execution & lifecycle:**
  - **Show Kimia in menu bar (`trayEnabled`):** toggles the independent Electron `Tray` status icon in the macOS menu bar.
  - **Keep running in menu bar when window closes / background mode (`backgroundModeEnabled`):** closing the window (`×` or `⌘W`) hides it without stopping running agent turns while the Mac is awake; Dock click or Tray **Open Kimia** restores the same window. When both Tray and background mode are off, closing all windows follows the quit confirmation flow.
  - **Launch at login (`launchAtLogin`):** uses macOS Login Items (`app.setLoginItemSettings`); reversible from the switch or macOS System Settings.
  - **Notifications:** `Notify on permission / approval needed` and `Notify when delegated task is ready for review` control native macOS notifications (system notifications always use English titles; your prompt and task text are shown unchanged in the body).
- **Composer:** `Send with ⌘+Enter` preference (when on, `⌘+Enter` sends and `Enter` inserts a newline; otherwise `Enter` sends and `Shift+Enter` inserts a newline).
- **Local data & backups:** displays your local SQLite data directory and creates/restores **SQLite backups** with dry-run restore verification before restart. Diagnostic exports exclude prompt bodies and secrets.

## 2. Appearance

- **Interface theme:** `System` (follows macOS appearance dynamically), `Dark` (pure `#000000` background) or `Light` (`#ffffff` background with accessible dark text).
- **App Icon (Dock icon):** independent **Dark / Light / System** icon selection for the macOS Dock (`app.dock.setIcon`), separate from interface theme and restored on launch. Note that Finder and Launchpad can cache the bundle's default icon until macOS refreshes icon caches.
- **Reduced motion:** disables menu, panel and sidebar transitions/animations in addition to macOS Reduce Motion preference.
- **Sidebar width:** persisted from sidebar drag-resize; full collapse (header button or `⌘B`) always restores this previous width.

## 3. Providers

- **Kimi Code CLI Engine status:** binary path, detected version, CPU architecture, negotiated ACP capabilities, authentication state and negotiated models/thinking levels. Uses official `kimi --version` / ACP negotiation (no hardcoded model IDs).
- **Engine controls:** `Sign in with official Kimi` (official `kimi login` flow inside an embedded terminal), `Re-probe engine`, `Choose binary…` (native file picker), manual path input, and `Auto-detect` (clears manual override).
- **Official installation guide:** if `kimi` is not installed, shows the official Kimi CLI installer command for you to run or copy yourself — Kimia never silently downloads a CLI or copies credentials.
- **Execution defaults (app-local):** default model / default thinking (or CLI session default), global concurrency limit (`1–4`), and default permission mode (only `Default (Always Ask)` and `Plan (read-only)`; `Auto`/`YOLO` are blocked by app policy).

## 4. Agents

- Overview of your agents/teams and scope defaults (delegation, browser scope, fan-out and depth limits) with links to per-agent management. Per-agent instructions, model preference, permission mode and tool allow-lists are edited from the agent's **Edit profile** modal and **Agent Profile → Overview** panel so global settings stay separate from agent-specific settings.

## 5. Permissions

- **Always Ask enforcement & mode policy:** explains that non-read-only shell commands and file writes go through client/ACP permission gates; `Auto` and `YOLO` are blocked by app policy. Current per-conversation mode (`default` vs `plan`) is shown.
- **Browser and Computer Use scopes:** per-agent capability switches (`allowBrowser`, `allowTerminal`, `allowComputerUse`) are off by default and managed on each agent; Computer Use additionally requires macOS Accessibility / Screen Recording permission via System Settings (never bypasses macOS TCC).
- **Emergency Stop & Resume:** stops in-flight turns, queued/opening jobs, scoped MCP gateway tool calls and active Computer Use leases immediately, blocks new work until you explicitly click **Resume workspace**, and records an audit entry.
- **Audit log:** records action metadata (action class, target, outcome, timestamps) — prompts and secrets are excluded.

## 6. Memory

- Embedded project memory browser (also available as a standalone page via the account menu) showing scoped project/agent/user memory, FTS search and candidate confirmations. The dedicated **Memory** page and an agent's **Agent Profile → Memory** tab remain separate from app-wide settings.

## 7. Plugins

- Plugin and tool overview (counts of enabled/visible plugins, skills and MCP servers) and a shortcut to the full **Plugins** page (`Discover`, `Installed`, `Skills`, `MCP Servers`). Plugin install/remove/enable/disable itself is performed in the dedicated Plugins page; see [Plugins, Skills & MCP](plugins-skills-mcp.md).

## 8. Updates

- Shows current version, CPU architecture (`arm64` / `x64`), install mode badge (**Guided install**, **Homebrew-managed**, or **Manual DMG install**), and last checked time.
- Preferences: **Automatically Check for Updates** (12s after launch, then every 4 hours), **Automatically Download Updates** (enabled and operational only for packaged non-Homebrew builds where guided install can actually run — disabled with explanation otherwise; install/restart always require explicit confirmation), and **Update Channel** (`Stable` / `Beta` — beta channel includes pre-releases).
- Actions and states: **Check for Updates**, **Download Update** (packaged guided builds only), **Later** (snoozes sidebar banner for that version while keeping Settings info), **Cancel** during download, **Retry** after failure, **Install Update** when verified & staged, and **Download from GitHub Releases** (opens the official GitHub Releases page). See [Release & Update guide](release-update.md).

## 9. About

- Kimia logo, version and schema version, tagline, unofficial/independence notice (not affiliated with Moonshot AI, xAI, Cursor or OpenBot), third-party license notices and a **Keyboard shortcuts** reference table (with working shortcuts).
