# Kimi Bot user guide (macOS Apple Silicon)

## 1. Installation and first launch

1. Open `KimiBot-arm64.dmg` and drag **Kimi Bot.app** onto the **Applications** symlink (or run `npm run verify:dist` to install into `~/Applications`).
2. Launch from Finder, Dock, Spotlight or Launchpad (`open -a "Kimi Bot"`). Normal use does not require opening Terminal.
3. **Signing status:** without an authorized Apple Developer ID certificate, distributed builds are unsigned/unnotarized development artifacts. Public notarized distribution requires Apple Developer signing credentials. No Gatekeeper bypass is provided.
4. On first launch Kimi Bot automatically probes standard Kimi CLI locations (`~/.kimi-code/bin/kimi`, `~/.local/bin/kimi`, `/opt/homebrew/bin/kimi`, `/usr/local/bin/kimi`). Even from Finder, shell `PATH` is not required because discovery checks these absolute locations first.
   - If CLI is missing: open **Settings → Engine** or click **Official install guide**, or choose the binary path with **Choose kimi binary…**.
   - If sign-in is needed: click **Sign in with Kimi**. The app runs the official `kimi login` device-code flow in a visible terminal inside the app, prints the verification URL and user code, and opens the verification page when you click the link. Kimi CLI writes its own credentials; Kimi Bot never reads or copies tokens.

## 2. Core workflow: workspace → teammate → chat → approvals

1. **Add workspace:** click the folder-plus icon at the top of the sidebar or **Choose workspace folder…**. Pick a local folder or git repository (non-git folders and freshly initialized repos with no commits also work).
2. **Create teammate:**
   - Click **New Agent** → choose a template (Tech Lead, Backend, Frontend, QA, DevOps, General), describe the role with AI (generates a real editable JSON profile draft via your Kimi model in read-only Plan mode), or fill the manual profile.
   - Set explicit scope: allow delegation, allow browser, allow memory proposals, allowed repositories, allowed enabled MCP servers. Only you change scope — never delegated prompts.
3. **Chat:** open an agent in the sidebar for a direct message, or start **Group** with 2+ agents.
   - Group agents are **silent by default**: they only respond when @mentioned (`@Name`) or given a task via **Delegate**.
   - Model and thinking pickers are populated live from the engine's negotiated `configOptions`, never hardcoded. Mode selector offers only **Default (Always Ask)** and **Plan (read-only)**; Auto and YOLO options are visibly disabled by policy.
   - **Stop** sends `session/cancel` and waits for the engine's actual stop reason. Cancel acknowledgement timeout is reported truthfully. Steering uses `_session/steering` only when negotiated (`_meta.steering.supported`), otherwise queues as the next message.
4. **Approvals:** write/bash/git/network tools in Always Ask trigger permission cards above the composer and in the global **Approvals** inbox.
   - Buttons come strictly from the options offered by Kimi (e.g. *Allow once*, *Reject*). No `allow_always` session cache is fabricated by Kimi Bot; decisions are consumed atomically with digest and expiry checks.
   - Questions via `elicitation/create` show a structured form. Unanswered requests expire safely and never auto-approve.

## 3. Teams, tasks, worktrees and Git

- **Delegation:** Tech Lead (or an agent with *Allow task delegation*) gets scoped team MCP tools via a per-session authenticated Unix socket. `delegate_task` creates real durable child tasks, tracks parent/root/depth, enforces fan-out budget and depth caps, and can return results after bounded waiting. Self-delegation, cross-project targets and cyclic dependencies are rejected.
- **Task Center:** filter by status (`Needs You`, running/queued, completed, failed/interrupted). Open a task to inspect its attempt runs, parent/child handoffs, dependencies, worktree, result summary and task transcript.
  - Completed turns go to **Needs Review** with the agent's summary; click **Accept result** to mark `COMPLETED` (which also unblocks dependent tasks).
  - Rate limits produce **Rate Limited** status with backoff reason and **never auto-retry**; click **Retry (new attempt)** only after reviewing side effects.
  - Crash recovery on app startup marks in-flight tasks from the previous process **Interrupted** instead of blindly re-running them.
- **Inspector → Changes:** inspect repository diff (including untracked file names), create isolated git worktrees under app-owned storage (never polluting your working tree), create local commits (explicit confirmation, no push), or push a feature branch and create a **draft** GitHub PR via `gh` (explicit confirmation, refuses direct pushes to `main`/`master`, never merges). Dirty worktree removal warns before discarding.

## 4. Memory, background execution and routines

- **Memory:** agent, project-shared and user-scoped memories with FTS5 full-text search. Agents can only *propose candidates* via MCP; you confirm/reject/edit/delete them. Only confirmed, scope-visible memories are injected into context (private agent memories never leak to other agents or projects). Deletion also removes FTS index entries.
- **Background mode:** enable in **Settings → General → Keep running in menu bar when window closes**. A macOS Tray icon shows active run and approval counts and offers Emergency Stop. Quit menu offers *Keep Running in Background* / *Quit and Stop Tasks* when jobs are active. Enable **Launch at login** explicitly if desired (reversible macOS Login Item).
  - Limit: your Mac must stay awake. Sleep or power-off stops local execution.
- **Routines:** create from cron + IANA timezone, see real next-5 occurrences with DST rules, choose missed-run policy (`skip` or `catch_up_once`) and cooldown. New routines default to paused unless explicitly enabled. Unique `(routine_id, scheduled_at)` keys prevent duplicate firings after sleep or restart.

## 5. Browser workspace, terminal, skills/MCP and Computer Use

- **Browser:** open sandboxed tabs per profile (`persist:kb-*` partitions). Remote pages have no Node integration, no app preload, no `window.kimiBot` bridge, and camera/mic/geolocation permission requests are denied by default. Downloads are saved to app-owned download storage as artifacts and never auto-opened.
  - Users control tabs by default. Click **Release to agent** to hand a tab lease to agents (an agent with Browser scope must still have a tab under `controller: 'agent'`); click **Take over** to immediately revoke agent control.
  - Agents can read DOM snapshots and screenshots, navigate and click/type. Password fields cannot be filled by agents. External form submissions/clicks (pay/submit/delete/confirm) prompt for your approval.
  - **Record** captures user-approved clicks and non-password field edits (skips password/hidden/file inputs) into a draft skill. Approve it in **Skills & MCP** before replaying.
- **Terminal:** integrated zsh PTY via native Swift `kb-pty` (`forkpty`) with xterm.js rendering inside workspace scope. Commands you type run directly as your macOS user; this is separate from Kimi's internal Bash tool permission prompts.
- **Skills:** view installed user/project skills with file hashes and contents, import `.md` files or `SKILL.md` folders into **staging**, review and **Approve**, then enable into project scope (`.kimi-code/skills/<name>` symlink) or user scope (`~/.agents/skills/<name>`). Kimi Bot never overwrites existing non-owned files and removes only symlinks it owns on disable. Note that skills enabled after a session started may need a fresh session (`New engine session` in chat menu) to be picked up by Kimi's catalog.
- **MCP:** define stdio or HTTP MCP servers per project or global scope. **Test connection** connects via official MCP SDK and lists actual tool schemas. Enable requires both a successful test and explicit trust confirmation. Editing transport resets trust. Enabled servers are forwarded to Kimi via ACP `session/new` / `session/resume` `mcpServers` without modifying `~/.kimi-code/mcp.json`.
- **Computer Use:** off by default. Request Accessibility/Screen Recording permissions knowingly in System Settings, start a time-bounded exclusive lease and watch the visible action log. Use **Release lease** or **Emergency Stop** at any time.

## 6. Data location, backup, diagnostics and uninstall

- App data: `~/Library/Application Support/KimiBot/` (`kimi-bot.sqlite` in WAL mode, attachments, app skills library, staged skills, worktrees, browser downloads/screenshots, backups). Directories are created `0700`, backups `0600`. SQLite is unencrypted on disk; use macOS FileVault for at-rest encryption.
- **Settings → Data & Backup:**
  - **Create SQLite backup** uses SQLite's online `backup()` API to write a consistent `.sqlite` snapshot.
  - **Dry-run & restore** runs `integrity_check`, schema version compatibility checks and row counts before touching live data, saves a pre-restore safety backup, then restores and relaunches the app cleanly.
  - **Export sanitized diagnostics** writes a `.tar.gz` with environment, schema, counts, and metadata-only audit summary — no prompt bodies, tokens or cookies. Additive: opening raw chats is never part of diagnostics export.
- **Uninstall:** quit Kimi Bot from the menu bar menu, move `Kimi Bot.app` to Trash, and optionally remove `~/Library/Application Support/KimiBot`. Your Kimi CLI login (`~/.kimi-code`) and repositories/worktrees on disk are managed separately — remove any leftover Kimi worktrees with `git worktree remove` before deleting app storage if you created task worktrees there.


## Advanced developer tracing

Set environment variable `KIMI_BOT_ACP_TRACE=/absolute/path/trace.jsonl` before launching in development to record metadata-only ACP lifecycle records (spawn/init, update kinds, permission request titles, redacted stderr tail lines). Off by default; never logs prompt bodies. Optional ACP metadata trace is disabled when unset.
