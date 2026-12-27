# Usage Guide

Language: **English** · [فارسی](fa/usage.md) · Back to [README](../../README.md)

## Core concepts

- **Workspace (project):** a folder on your Mac (ideally a git repository) plus rules and policy. Bots, chats, tasks, browser tabs and terminals are organized under a workspace.
- **Bot (agent):** a named persona with a role (`developer`, `reviewer`, `researcher`, etc.), instructions, optional preferred model/thinking mode, permission/scope policy (file read/write, shell, browser, Computer Use, MCP tools) and a geometric blob avatar.
- **Conversation:** a direct 1:1 chat with one bot or a **group chat** containing multiple bots. Use `@Name` to address specific bots in groups; unaddressed bots do not run on a mention message. A coordinator / Tech Lead can also run a bounded delegation fan-out via `groupDelegationRun`.
- **Task:** a durable job (`Task` center) that can be assigned to an agent, depend on other tasks (DAG), optionally use a **git worktree**, and move through execution to `NEEDS_REVIEW` → `COMPLETED` (or cancelled/failed). Kimia never auto-retries tasks with uncertain side effects; retry creates a new attempt only after your confirmation.

## Everyday chat workflow

1. Pick a workspace from the account menu (bottom-left avatar) → **Switch workspace**, or **+ New workspace folder…**.
2. Click **`+`** in the sidebar top-right → **New bot** to create a teammate (pick a role template or write custom instructions) or **New group chat**.
3. Type in the capsule composer at the bottom. Keyboard shortcuts:
   - `Enter` or `⌘Enter` — send (IME composition safe; Persian/CJK input composition is respected)
   - `⌘K` — Quick Switch (search chats, agents, tasks, views)
   - `⌘N` — new bot / thread
   - `⌘⇧N` — new group chat
   - `⌘2` / `⌘3` — Tasks / Approvals views
   - `⌘,` — Settings
   - `Esc` — close overlays/menus
4. **Stop** button cancels the active turn and terminates the underlying Kimi process work. **Steer** adds direction to an in-progress turn when supported by the negotiated ACP capabilities.

## Approvals (Always Ask)

- Only **Default (Always Ask)** and **Plan (read-only)** modes exist in Kimia. Auto/YOLO permission modes are blocked by app policy.
- File writes (including inside git worktrees) and non-read-only shell commands surface an **approval card** inline in chat (and in the Approvals view).
- Approval digests bind to the exact content, URL, DOM target (for browser clicks), and active turn. An approval can be consumed **once** and expires automatically. Approving "Allow once" is scoped to that exact action, not a blanket grant.
- Browser click and browser type (even without form submit) always ask for approval because DOM input/change events can trigger network requests.

## Delegation, tasks and git worktrees

- **Tasks & delegation** view (`account menu → Tasks & delegation` or `⌘2`): create tasks with brief, target bot, priority, optional repo, dependencies and worktree toggle.
- Completed task outputs land in `NEEDS_REVIEW`; review and click **Accept** to mark complete (and unlock dependent tasks).
- Git operations use explicit argument arrays (`GIT_TERMINAL_PROMPT=0`). Commit and Draft PR actions require explicit confirmation and act only inside the selected worktree — never silently falling back to the main checkout. Pushing to default branches and auto-merging PRs are not allowed.

## Browser workspace

Open via account menu → **Browser workspace** (or `⌘⇧B`). Kimia uses native Electron `WebContentsView` tabs isolated from app IPC:

- Create a tab with a URL, or navigate/refresh/back/forward.
- Pages can be screenshotted and snapshotted (text/DOM summary) by agents that have browser scope enabled.
- To let an agent act on a tab, enable Browser scope on that agent and grant a **tab lease**. Releasing the lease ends agent control.
- Use **Take control** / **Hand back** to take over input manually.
- **Workflow recording:** record browser click/type steps into a staged draft skill (full screen-action teaching UX is not complete — see ROADMAP). Replay requires confirmation.

## Skills and MCP servers (Plugins / Skills & MCP manager)

- **Skills:** import a skill folder/file → it enters **staged** state and is not active until you click **Approve** and enable it for project or user scope. Custom skills can be written in the manager.
- **MCP servers:** add custom `stdio` or remote `http` MCP servers with project or global scope.
  - Never modifies your global `~/.kimi-code/mcp.json`.
  - Sensitive env/header values (API keys, tokens) are encrypted via macOS Keychain (`safeStorage`) and shown as a mask in the UI.
  - **Edit** on a server lets you replace or clear individual API keys/headers; saving a rotated key resets server trust and closes/reloads affected live sessions. **Delete** removes the server and cleans up its stored secret blobs.
  - A server only runs with agent access after **trust confirmation** and **enable**. Disabling or deleting revokes live gateway tokens and closes live sessions.

## Memory

Open via account menu → **Memory**. Store preferences, conventions and project facts with visibility scope (`private`, `project`, `user`). New memories can be added as confirmed or `candidate` (pending your confirmation). Full-text search uses SQLite FTS5. Agents only receive memory in scope for their context.

## Routines (scheduled automation)

Open via profile **Routines** or account menu → **All routines**:

- Create a cron schedule (with live next-occurrences preview via `routinePreview`) in an explicit timezone, targeting a bot and a prompt.
- Routines are **paused (`enabled: false`) by default** when created; opt in by toggling `enabled`.
- Configure missed-run policy (`skip` or `catch_up_once`), cooldown minutes and maximum run duration (`maxRunMinutes` cancels over-running turns).
- Routines run **only while this Mac is awake** and Kimia is running (or kept alive in background tray mode). Sleeping/shutting down pauses execution; missed-run policy decides whether a missed slot runs once later.

## Terminal

Integrated xterm terminal (`Terminal` view) spawns real login shells through the native `kb-pty` Swift helper in your chosen repo/project directory. Terminal output is live-streamed to the UI. Running an interactive shell yourself is manual; agents do not get hidden arbitrary shell access outside the Always Ask tool policy.

## Computer Use (native macOS control)

Open via account menu → **Computer Use (native)**:

1. Check macOS **Accessibility** and **Screen Recording** toggles. Grant them in System Settings → Privacy & Security (use the provided open-pane buttons).
2. Pick a target window/app name and start a time-bounded lease (`maxMinutes`, with explicit consent checkbox).
3. Run screenshot, move, click, type or key steps. Every step re-validates lease generation, expiry, Emergency Stop and TCC permission state, and verifies window owner pid, bounds and frontmost app. Move/click bounds anchor to the latest screenshot; moving/resizing the window requires a fresh screenshot before input continues.
4. **Stop** or **Emergency Stop** immediately aborts and SIGKILLs in-flight helper processes and invalidates the lease.

If TCC permissions are missing, Computer Use is reported as **blocked/denied**, never faked as passing.

## Backups, diagnostics and Emergency Stop

- **Account menu → Backup & diagnostics** (or Settings → Data & Backup): create online SQLite backups, export sanitized `.tar.gz` diagnostics (no OAuth tokens, prompt bodies excluded from diagnostics text unless explicitly chosen — `includeConversationTitles` defaults to `false`), dry-run a backup restore before applying, and list backup files.
- **Emergency Stop** (account menu, native app menu Help, or tray menu) revokes all team gateway tokens, stops CU leases, stops browser agent leases, cancels active/opening/queued agent runs and pauses routines. Click **Resume workspace** / **Resume after Emergency Stop** when you are ready to continue.
