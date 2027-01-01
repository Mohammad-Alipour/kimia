> Note: As of `0.2.0`, the product's display name is **Kimia (formerly Kimi Bot)**. Internal paths (`~/Library/Application Support/KimiBot`), bundle id (`ai.kimibot.desktop`) and the repository name remain unchanged for upgrade continuity. For current instructions see [README.md](../README.md) and [docs/guides/](guides/).

# Kimi Bot user guide (macOS Apple Silicon)

## 1. Installation and first launch

1. Open `KimiBot-arm64.dmg` and drag **Kimi Bot.app** onto the **Applications** symlink (or run `npm run verify:dist` to install into `~/Applications`).
2. Launch from Finder, Dock, Spotlight or Launchpad (`open -a "Kimi Bot"`). Normal use does not require opening Terminal.
3. **Signing status:** without an authorized Apple Developer ID certificate, distributed builds are unsigned/unnotarized development artifacts. A locally built copy on your own Mac opens normally; a DMG transferred from elsewhere carries macOS quarantine and macOS will ask for explicit owner review in System Settings. Public notarized distribution requires Apple Developer credentials; no Gatekeeper bypass instructions are provided.
4. On first launch Kimi Bot probes standard Kimi CLI locations (`~/.kimi-code/bin/kimi`, `~/.local/bin/kimi`, `/opt/homebrew/bin/kimi`, `/usr/local/bin/kimi`). Finder's minimal `PATH` does not matter because absolute locations are checked first.
   - If CLI is missing: the top banner offers **Locate CLI**, **Install guide** and **Retry**.
   - If sign-in is needed: click **Sign in with Kimi**. The app runs official `kimi login` (device-code OAuth) in a visible app terminal. Kimi CLI writes its own credentials; Kimi Bot never reads or copies tokens.

## 2. Interface and daily workflow (reference-aligned messenger layout)

Dark mode is pure black by default (`#000` chat canvas, `#121212` sidebar, `#242424` bot bubbles, `#575757` user bubbles). Switch to Light via the account menu → **Appearance**.

- **Bot roster (left sidebar):**
  - Click a bot's geometric avatar row to open its direct chat. Each bot keeps its own independent conversation and Kimi session context.
  - Click **`+`** at the top right of the sidebar (`Cmd+N` or the menu) → **New bot** (templates, AI-generated editable profile draft in read-only Plan mode, or Manual profile with **shape & color** picker and explicit scope) or **New group chat**.
  - **Right-click** a bot or group (or double-click its name to rename) for: Open chat, **Pin/Unpin**, Rename, Move up/down, **Hide from sidebar**, New group with this bot, and **Delete bot…** (bot profiles/memories removed, direct chat archived locally). Hidden bots can be restored from **Hidden from sidebar** at the bottom of the roster.
  - Presence dot on avatars: green = idle/working (working avatars gently wiggle), amber = needs your approval/input, grey = unavailable. Hover status and the dot reflect real scheduler/approval state.
  - **Search** filters bots and groups. Blue dot = unread messages in that conversation.
- **Switching workspace/projects:** click your workspace account row at the bottom of the sidebar → **Switch workspace** (or `+ New workspace folder…` which opens the native folder dialog and creates a project).
- **Chat header and composer:**
  - Click the small bot avatar/name at the top to open the **Bot profile** panel.
  - Header icons on the right: model/thinking/mode popover (negotiated from Kimi `configOptions`; only **Default (Always Ask)** and **Plan** modes allowed), **Computer** monitor icon, and **⋯** menu (Pin, Rename, group delegation, Git & worktrees, Browser workspace, **Export chat as Markdown**, Archive, Delete group conversation).
  - Composer: **Enter** sends, **Shift+Enter** inserts a newline, Persian/Arabic and English text direction follow `dir="auto"`, and IME composition (e.g. Persian/Japanese input) never sends mid-composition. Per-conversation **drafts** and scroll positions survive switching bots, page reload and full app restart. The `+` circle offers **Attach file**, **Mention a bot**, and **Send as tracked task**; files can also be dragged into the composer. There is intentionally no microphone button because voice capture is not implemented.
- **Groups:** group bots stay silent on untagged messages. Address one or more members via the mention picker or `@Name`. Group messages show the sender name and small avatar. Internal bot-to-bot delegations are collapsed into a single **"N messages with K Bots"** line — click it to inspect handoffs and open the child task's internal agent exchange.

## 3. Approvals and security (Always Ask)

- Kimi Bot enforces Always Ask at two layers:
  - ACP `session/request_permission` cards for non-read-only Bash commands and other Kimi permission requests.
  - Client filesystem boundary (`fs.readTextFile`/`fs.writeTextFile`) for `Read`/`Write`/`Edit` — this is required because Kimi CLI 2.11.0's internal `git-cwd-write-approve` policy otherwise auto-approves writes inside git repositories without prompting. Reads are restricted to granted workspace roots and project attachment storage.
- Approvals appear inline in the conversation (and in **Approvals** from the account menu) with command/content preview, scope and countdown to expiry.
  - Pre-approved writes after an ACP permission grant are bound to the exact **path + content hash + single use + current turn**, not reusable by later turns.
  - `app_action` approvals (file writes, browser actions) are bound to session/turn/scope/digest and re-verify that the turn is still active and not cancelled after you click Allow. **Stop** or **Emergency Stop** immediately cancels pending approval cards so no write executes after cancellation.
  - Read-only shell commands and reads inside the workspace may execute without a prompt under Kimi's own classification.

## 4. Bot profile, Computer panel and plugins

- **Bot profile panel** (click bot name/avatar or `⋯` → Bot profile):
  - **Overview:** role instructions, Approval policy (Always Ask vs Plan mode), connected tools/plugins, scope & permissions (editing scope immediately revokes existing session gateway tokens and reloads live sessions so old permissions/MCP tools cannot keep running), and Git & worktrees.
  - **Memory:** bot and project memories, candidate confirmation/rejection, and manual memory add/delete.
  - **Routines:** real routines with enable/pause switches and **Create Routine** (cron + IANA timezone with live next-run preview, missed policy `skip`/`catch_up_once`, cooldown and enforced `maxRunMinutes`; created paused by default).
  - **Files:** workspace files and artifacts with real preview and export.
- **Computer panel** (monitor icon in header, 1:1 chats):
  - Shows the bot's browser workspace screen as a real **Snapshot** (captured via CDP `Page.captureScreenshot` from the actual sandboxed `WebContentsView`) or **Live view** (native view embedded in the panel for direct interaction).
  - **Take control** sets the browser tab lease to `controller=user` so only you drive it; **Hand back to <Bot>** releases it specifically to that bot (`agentId` bound). Bot Routines and switches appear below, plus a link to native Computer Use status.
- **Plugins panel** (Plugins button above account row): shows real MCP servers and Skills for the project with switches, and opens the **full Skills & MCP manager** (`Skills & MCP manager` in the account menu or `Add / test / review` in Plugins) for adding servers, testing connections, approving trust, staging/reviewing/enabling skills and recording/replaying workflows.
- **Workspace overlays:** Tasks, Approvals, Memory, All Routines, Browser workspace, Terminal, Skills & MCP, native Computer Use and Settings open from the **account menu** as full-featured sheets over the chat; the chat stays mounted behind them. `⌘K` opens Quick Switch (`Esc` or **Back to chat** closes the overlay).

## 5. Tasks, delegation, worktrees and Git

- **Gateway tools and limits:** `delegate_task`, `send_message` and `request_review` all enforce the same project membership, non-archived target, anti-self-delegation, `maxDelegationDepth`, per-turn `maxFanOut`, and active-child cap. Token permissions are intersected with the live DB scope on every call; cross-project `taskId` lookups in review are refused.
- **No delegation deadlock at low concurrency:** root jobs respect `concurrencyLimit` while delegated child/review tasks run on a bounded child lane, so a parent holding the only root slot at `concurrencyLimit: 1` can delegate to a child and receive its result.
- **Tasks:** completed agent turns move to **Needs Review** (accepted to `COMPLETED` from the Tasks view); rate limits move to **RATE_LIMITED** and never auto-retry. Interrupted processes on restart reconcile to `INTERRUPTED` instead of silently re-running side effects.
- **Git & worktrees:** open **Git & worktrees** from the `⋯` menu or Bot profile. Selecting a worktree applies that exact `worktreeId` to diff, commit and draft PR alike; the target path, branch and remote are shown before confirmation. Backend verifies the worktree belongs to the repo and is registered in `git worktree list` — if it is missing or mismatched, operations fail explicitly rather than falling back to the main checkout. Local commits require explicit confirmation; draft PR uses `gh pr create --draft` after explicit confirmation and refuses `main`/`master`/default branches. Kimi Bot never merges PRs automatically.

## 6. Browser, terminal, skills, MCP secrets and native Computer Use

- **Browser:** per-profile sandboxed `WebContentsView` partitions; remote pages have no Node integration and no `window.kimiBot` bridge; permissions denied by default. Downloads resolve the initiating tab's real `projectId` and are saved under `appDataDir/downloads/<projectId>/` and recorded as project artifacts (downloads from unknown tabs are cancelled; failed/cancelled downloads clean partial files without crashing).
  - Browser tool policy: agents can only use tabs leased to `controller=agent` and owned by their own `agentId` (or unclaimed released tabs they claim atomically). Password fields are refused. Typing via `browser_type` **always requires approval** (even without `submit`) because typing fires `input`/`change` events that pages can use to autosave or send network requests. Click approvals use a conservative DOM/form policy (any form control, submit/formaction control, checkbox/radio, script link or unclassified button requires approval; plain `http(s)` navigation links and disclosure/tab toggles do not). After any approval, the app re-checks lease ownership, origin, target element identity and emergency-stop state before clicking/submitting.
- **Terminal:** real zsh PTY via Swift `kb-pty` with xterm.js. Commands run directly as your macOS user in that terminal.
- **Skills:** stage untrusted `SKILL.md` files/folders, inspect hashes, approve, then enable into project or user scope via owned symlinks; disable removes only owned symlinks.
- **Editing MCP keys:** click **Edit** on any MCP card to change its API key or settings in place. Existing secrets appear as `••••••••`; keep that value to leave unchanged, type a new value to rotate (resets trust and reloads sessions), or set `KEY=` / delete the line to remove the secret and its encrypted blob. Rotating to the identical value preserves trust. **Delete** asks for confirmation and removes the server and its encrypted secrets together. On startup, any plaintext secrets left in `mcp_servers` by older versions are automatically encrypted and `VACUUM`ed out of the SQLite file (create a fresh backup after upgrade; old pre-upgrade backup files on disk are never deleted automatically).
- **MCP secrets:** values in `env` or `headers` with sensitive key names (`TOKEN`, `SECRET`, `PASSWORD`, `KEY`, `Authorization`, etc.) are encrypted with macOS Keychain via Electron `safeStorage` and stored as ciphertext in `secret_blobs`; `mcp_servers.transport_json` holds only non-sensitive values and `secret-ref:<uuid>` pointers. The IPC/UI receives `__KB_SECRET_SET__` placeholders (keep it on save to preserve the secret; enter a new value to rotate). Backups therefore contain ciphertext, never plaintext secrets. Without an available cipher the app refuses to store secrets in plaintext. Editing transport or secrets resets trust and closes live sessions that had them loaded.
- **Native Computer Use (off by default):** requires macOS Accessibility and Screen Recording (TCC) granted by you in System Settings. A lease can only start for a concrete running application with a visible on-screen window (resolved by the native helper into `pid` + `windowId`). Input actions and screenshots are restricted to that window: before acting, the helper activates the leased target window and verifies its app is frontmost, verifies the window's position/size still matches the last screenshot's anchor bounds (moved or resized windows are refused with an error until you click **Screenshot** again to re-anchor) and verifies click coordinates fall inside it. It captures only that window (`screencapture -l`) and shows it in an in-app preview where clicking sets exact window-mapped `x, y`. If TCC Accessibility/Screen Recording permissions are revoked or the window closes / changes owning process, the lease is automatically revoked and actions stop. Non-zero helper exit codes are always surfaced as errors, never reported as success.

## 7. Background execution, backup and data location

- **Background mode:** enable in Settings → General so closing the window keeps the app alive in the macOS menu bar (Tray) while this Mac is awake. This is local-awake background mode, **not** cloud 24/7 execution. Launch at login is an explicit reversible setting.
- **App data:** `~/Library/Application Support/KimiBot/` (SQLite WAL DB, encrypted `secret_blobs`, attachments, skills library, worktrees, downloads/screenshots, backups). Use macOS FileVault for full-disk encryption at rest.
- **Backup & diagnostics:** available from account menu → **Backup & diagnostics** or **Settings → Data**. Backups use SQLite's online `backup()`; restore supports dry-run integrity/schema checks and makes a pre-restore safety backup. Diagnostics export excludes prompt bodies and secrets.

## 8. Connecting AI accounts and choosing per-agent models (v0.5.0)

- Open **Settings → Providers** from the left sidebar (Providers is one of the 9 settings sections; the sidebar button collapses it to the 88px icon rail rather than hiding it).
- **Connected** lists your accounts with logo, provider, account label and status. Click a row to open **Manage** where you can Test Connection, run a cost-confirmed Live test, Refresh Models, set Default Model, Reconnect, Add another account, rotate/clear an API key in Advanced settings, or Disconnect (if agents use it, you pick a replacement connection).
- **Detected on your Mac** shows only apps, CLIs and local servers actually detected by a read-only scan. Click **Scan again** to refresh. Detection never launches an app or logs in for you.
- **Explore providers** and **Add provider** open the connection sheet. Choose an account sign-in (e.g. Continue with ChatGPT via official Codex OAuth), local session, local server address, or an API key. API keys are stored encrypted in macOS Keychain and never displayed again. Direct API-key and local-server connections do not require any CLI.
- **Custom provider** lets you connect any OpenAI-compatible server with a Base URL, optional API key, model ID and Test Connection.
- In **Bot profile → Model & workspace**, click the Provider row to pick a connected account, then the Model row to pick one of that connection's real models (or custom ID when supported). Switching to a different provider always asks you to confirm: **Start fresh** (recommended — prior chat and memory are not sent) or **Include conversation history** (sends prior messages and relevant memory to the new provider). Session IDs from the old provider are never reused.
