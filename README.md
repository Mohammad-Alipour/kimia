# Kimi Bot — independent local AI teammate workspace for macOS

**Status:** working local macOS desktop application (Apple Silicon) with verified real Kimi Code CLI 2.11.0 over ACP, SQLite persistence, agent teams & delegation, tasks/DAG/worktrees, memory FTS, routines, sandboxed browser workspace, PTY terminal, skills/MCP managers, and optional consent-based Computer Use. Native deliverable: `KimiBot-arm64.dmg` containing `Kimi Bot.app`. See `IMPLEMENTATION_STATUS.md` and `docs/validation/` for exact observed pass/blocked evidence and remaining limitations.

**Independent & unofficial:** Kimi Bot is not affiliated with or endorsed by Moonshot AI, xAI, Cursor or OpenBot. Kimi Code CLI is a separate official engine installed and authenticated by the user. No credentials are copied, no API-key billing is silently used, and no auto-approve / YOLO modes are allowed by app policy.

## Quick start (development on macOS Apple Silicon)

Prerequisites:
- Apple Silicon Mac (arm64), Xcode / Command Line Tools (`swiftc` used to build the tiny PTY and Computer Use helpers), Node.js >= 22.19 (Node 26 used during development), npm 11.
- Official Kimi Code CLI **2.x** installed and signed in. Standard locations checked automatically:
  `~/.kimi-code/bin/kimi`, `~/.local/bin/kimi`, `/opt/homebrew/bin/kimi`, `/usr/local/bin/kimi` (or set an explicit path in Settings → Engine).
  If the CLI is missing, install via the official script (app shows this guide too):
  `curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash`
  If `kimi` needs login, click **Sign in with Kimi** in the app — it runs the official `kimi login` device-code flow inside an app terminal view and re-checks auth automatically. The app never reads or copies your Kimi tokens.

Commands:

```bash
npm ci --no-audit --no-fund
node scripts/make-icon.mjs

npm run lint
npm run typecheck
npm test
npm run build

# Launch app from repo
npm run start

# Run Electron UI E2E (uses deterministic test-only ACP subprocess, never production)
npm run test:e2e

# Run live ACP smoke gate against real installed Kimi CLI (uses quota, small fixture only)
npm run smoke:acp

# Opt-in live tests against real Kimi using the packaged/installed app (not run in CI; use local login, small quota)
npm run smoke:live-gui
node scripts/verify-live-delegation.mjs
node scripts/capture-live-screenshots.mjs  # real-Kimi screenshots of installed packaged app into docs/validation/evidence

# Build unsigned development DMG (release/KimiBot-arm64.dmg)
npm run dist

# Verify DMG structure, arm64 architecture, install into ~/Applications and LaunchServices open
npm run verify:dist
```

Package-lock note: this project uses npm with `package-lock.json` (committed) rather than pnpm because pnpm resolution repeatedly stalled with `ECONNRESET`/`ERR_SOCKET_TIMEOUT` on this machine's network (see ADR-0001 in `docs/decisions/0001-toolchain-and-sqlite.md`). `node:sqlite` (built into Node 24+/26 and Electron 45) is used instead of native `better-sqlite3` so no Node-ABI native rebuild is required.

## Architecture

- `packages/protocol` — domain DTOs, Zod schemas (`schemas.ts`) and versioned `IPC_CONTRACT` validated at the IPC boundary. Zero Electron dependency.
- `packages/kimi-adapter` — safe binary discovery & architecture check, minimal child environment that strips `*_KEY`/`*_TOKEN` secrets, `kimi acp` stdio transport via official `@agentclientprotocol/sdk` 1.9.0 (`ClientSideConnection` + `ndJsonStream`), `KimiRuntime` pool with a dedicated `kimi acp` child process per live session (concurrency-capped, idle sessions above 8 closed oldest-first) so delegated child sessions never block behind a parent process, per-session prompt serialization, capability-gated `session/resume` / `session/load`, `_session/steering` extension support and negotiated `configOptions` (`model`, `thinking`, `mode`).
- `packages/storage` — `node:sqlite` `DatabaseSync` in WAL mode, transactional versioned migrations (`schema_migrations`), FTS5 memory with scope checks, monotonic `events` cursor table, online `backup()`.
- `packages/core` — single business owner (`Orchestrator` + `TurnEngine`):
  - Approvals with SHA-256 digest binding, once-only atomic consume, expiry sweep and real ACP option IDs only; questions via `elicitation/create`.
  - Slot and session reservation **before any `await`** in the scheduler (`concurrencyLimit` default 2 for root jobs + separate bounded child lane for delegated subtasks so a waiting parent never deadlocks its children at `concurrencyLimit: 1`). One active turn per engine session; Cancel and Emergency Stop cover `queued`, `opening` (mid-handshake) and `running` jobs, and Emergency Stop also revokes all gateway tokens, CU leases, browser agent leases and closes live engine processes.
  - Scoped MCP team gateway over a `0700`/`0600` Unix domain socket with per-session random bearer tokens and a stdio MCP gateway (`dist/gateway/gateway.mjs`). **Every tool call re-validates live scope, enabled tools, agent/project status and active turn taskId/depth** against the intersection of token grant and current DB scope. Changing agent scope or disabling/editing/deleting an MCP server immediately revokes tokens and closes live sessions. Delegation and review share depth, per-turn fan-out and project checks (no cross-project task-result leakage).
  - Git & worktree services via `git` argument arrays (`GIT_TERMINAL_PROMPT=0`); explicit `worktreeId` is validated and registered via `git worktree list --porcelain` and used consistently for diff, local commit and draft PR — never silently falling back to main checkout. Target path, branch and remote are displayed before confirmation; pushing default branches is refused.
  - Croner IANA timezone routines with **atomic SQLite occurrence claim before task creation** (`UNIQUE(routine_id, scheduled_at)`), missed-run policies (`skip` / at-most-one `catch_up_once`) preserved across restart and sleep, and enforced `maxRunMinutes` turn timeout.
  - Skills staging/review/SHA-256 and enablement via owned symlinks; MCP inventory/test/trust manager with **Keychain-encrypted secrets** (Electron `safeStorage` -> ciphertext rows in `secret_blobs`, masked `__KB_SECRET_SET__` in IPC/UI and only secret refs in `transport_json` and SQLite backups); sanitized diagnostics and dry-run backup restore.
- `apps/desktop/src/main` — Electron 45 main process: hardened `BrowserWindow` (`contextIsolation`, `sandbox`, `nodeIntegration: false`, strict CSP), sender/frame-checked IPC with Zod validation, native macOS menu with shortcuts, Tray & background mode, native notifications, native file dialogs, and `BrowserWorkspace` using sandboxed `WebContentsView` partitions (no preload, permission handlers deny by default, per-profile storage, visible lease & Take Over/Release controls, external submit approval and password-field block).
- `apps/desktop/src/renderer` — React 19 + Vite messenger-first UI faithful to the approved desktop reference (`docs/validation/evidence/`): **pure-black `#000` dark canvas by default**, `#121212` sidebar, `#242424` bot bubbles and `#575757` user bubbles, `#303030` capsule composer; clean light theme. Bot roster with original geometric face avatars (user-selectable shape & color, wiggle on working, presence dot), pin/reorder/hide/rename/delete via context menu and double-click rename, real multi-bot groups with @mention routing and collapsed teammate handoff events with internal-conversation inspector, inline plan/approval/tool cards, per-bot draft & scroll persistence. Slide-over **Computer** panel (real browser screen via snapshot or live native view, Take control/Hand back lease and bot Routines), **Bot profile** panel (Overview, Memory, Routines, Files) and **Plugins** panel; full Tasks/Memory/Routines/Browser/Terminal/Skills & MCP/Computer Use/Settings workflows open from the account menu or Plugins into workspace overlays. No fake microphone or inert controls; `dir="auto"` bubbles and IME-safe Enter handling.

## Functional scope and honest limits

See `docs/02-product.md` requirement matrix and `IMPLEMENTATION_STATUS.md` live ledger for per-ID states. Important explicit limits:
- **Always Ask enforcement details (verified on Kimi 2.11.0):** Kimi 2.11.0's built-in `git-cwd-write-approve` policy auto-approves `Write`/`Edit` inside git worktrees without `session/request_permission` even in `manual` mode (verified from upstream source and reproduced live). Kimi Bot therefore routes filesystem I/O via client capabilities (`fs.readTextFile`/`fs.writeTextFile`) and enforces its own per-write approval cards (pre-approvals bound to exact path + content SHA-256 + single use + current turn ID, and `app_action` approvals bound to session/turn/digest/expiry and re-verified after approval), plus scoped reads. Non-read-only Bash commands use Kimi's `session/request_permission` (verified live); browser `browser_type` always requires an app approval card (typing fires `input`/`change` events) and approval-gated browser clicks/types run only on the exact approved DOM node and URL; statically read-only shell commands and reads inside workspace run locally without prompts. File writes outside workspace show an explicit `OUTSIDE WORKSPACE` approval card requiring user approval and are aborted if the turn is cancelled while waiting.
- **Trusted local execution, not an OS sandbox.** Kimi tools run on your Mac as your OS user. Git worktrees isolate git edits only. Shell commands run through Kimi's host shell when approved (a shell command can modify files after approval). `SEC-03` (enforced VM/OS isolation) is **not** claimed and the app blocks automatic YOLO/auto modes.
- **Local background mode** runs jobs while this Mac is awake and the app/tray remains alive. It is **not** cloud 24/7 execution. Sleeping or powering off halts work; missed routines follow their `skip` / `catch_up_once` policy.
- **Slice 6 (remote runner / phone / multi-provider)** is an optional R3 scope and is **not** implemented or claimed; no remote socket is exposed. **Updates signing/notarization:** builds without an authorized Apple Developer ID certificate are unsigned/unnotarized development builds; public notarized distribution requires owner-provided Apple credentials. No Gatekeeper bypass instructions are provided.
- **Computer Use** (`DES-02`) is off by default and requires macOS Accessibility and Screen Recording consent via TCC. Password typing via browser agents is refused.

## Document map

| File | Purpose |
| --- | --- |
| AGENTS.md | Engineering contract and safety rules |
| MASTER_PROMPT.md | Original owner implementation prompt |
| docs/01-research.md … docs/08-github.md | Research, requirements, architecture, ACP contract, UX, security, delivery, GitHub contract |
| docs/USER_GUIDE.md | Operator guide: setup, workflows, security, backup, uninstall |
| docs/decisions/0001-toolchain-and-sqlite.md | Toolchain and `node:sqlite` ADR |
| docs/validation/phase-0.md & smoke-evidence.json | Live provider smoke evidence (Kimi 2.11.0 arm64) |
| docs/validation/live-gui-evidence.json & evidence/*.png | Real GUI / provider / packaged app validation evidence |
| IMPLEMENTATION_STATUS.md | Durable slice and live acceptance ledger |
