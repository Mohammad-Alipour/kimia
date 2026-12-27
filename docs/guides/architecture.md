# Architecture Overview

Language: **English** · Back to [README](../../README.md) · Deep specs: [docs/03-architecture.md](../03-architecture.md), [docs/04-kimi-acp.md](../04-kimi-acp.md)

## High-level shape

```
┌──────────────────────────────── Electron Main Process ────────────────────────────────┐
│  index.ts (lifecycle, menus, tray, Dock icon, safeStorage key pin)                    │
│  ipc.ts ('kb:invoke' → sender/frame/origin check → Zod IPC_CONTRACT → dispatch)       │
│  browser.ts (sandboxed WebContentsView tabs, leases, browser policy + approval gates) │
│  updater.ts (custom GitHub updater: Ed25519 manifest, SHA-256, maintenance guard)     │
│  update-zip.ts (safe ZIP pre-check)   update-installer.ts (guided swap + rollback)    │
│  app-icon.ts (DockIconController on nativeTheme)   secrets.ts (safeStorage cipher)    │
└───────────────┬───────────────────────────────────────────────┬──────────────────────┘
                │ Orchestrator (in-process, single business owner)│ contextBridge
                ▼                                               ▼
┌─────────────────────────── packages/core ───────────────────┐   ┌── Renderer (React+Vite)
│ TurnEngine (ACP client, scheduler, approvals, fs/terminal) │   │ preload/index.ts bridge
│ RepositoryStore / AppDatabase (packages/storage)           │   │ store.tsx, views/, components/
│ Gateway (Unix socket + stdio MCP, scoped tokens)           │   │ pure-black dark / ivory light UI
│ Routines, Skills, MCP secrets/migration, Browser/CU policy │   │ window.kimiBot.invoke(...)
└───────┬─────────────────────────────┬───────────────────────┘   └── sandboxed browser views
        │ stdio ACP (@agentclientprotocol/sdk) │ Unix socket
        ▼                                     ▼
kimi acp subprocesses (Kimi Code CLI 2.x)   gateway.mjs (stdio MCP exposed to agent sessions)
Native Swift helpers: resources/native/kb-pty (PTY), kb-cu-helper (target-locked CU)
```

## Packages and boundaries

### `packages/protocol`
- Pure TypeScript + `zod` only (no Electron, no Node `fs`).
- Domain schemas (`Agent`, `Project`, `Conversation`, `Task`, `Approval`, `McpServerDef`, `AppSettings` etc.) in `schemas.ts`.
- `IPC_CONTRACT` map in `ipc.ts`: every renderer-invokable method has a `req` Zod schema. Adding an IPC method requires adding it to `IPC_CONTRACT`, handling it in `apps/desktop/src/main/ipc.ts` `switch (channel)` and calling `api('<name>', payload)` from renderer.
- Pure update/icon policy helpers in `update-policy.ts` (`resolveEffectiveIconMode`, `sanitizeReleaseNotes`, `evaluateInstallGuard`, `isAllowedLoopbackFeedUrl`, `isTrustedReleasePageUrl`, `friendlyUpdateError`, `isHomebrewCaskroomPath`, `isHomebrewManagedBundlePath`, `evaluateDiskSpace`) and `release-manifest.ts` (`ReleaseManifestSchema` and embedded `TRUSTED_RELEASE_PUBLIC_KEY_PEM` — browser-safe, no `node:crypto`) so main, renderer and unit tests share exact policy logic.

### `packages/storage`
- `node:sqlite` `DatabaseSync` (`packages/storage/src/db.ts`) — chosen over native `better-sqlite3` to avoid Electron/Node ABI rebuilds (documented in `docs/decisions/0001-toolchain-and-sqlite.md`).
- WAL journal mode, `foreign_keys = ON`, `busy_timeout = 5000`, transactions with savepoints for nesting.
- Versioned `MIGRATIONS` in `migrations.ts` (4 migrations as of `0.2.0`). Before applying pending migrations on an existing non-memory DB, a pre-migration snapshot is written via `VACUUM INTO` to `backups/pre-migrate-*.sqlite` (`0600`, latest 5 kept).
- `RepositoryStore` maps rows to typed domain objects and merges settings JSON with `AppSettingsSchema.parse` defaults.

### `packages/kimi-adapter`
- Binary discovery across standard install paths (`discovery.ts`), verifying `kimi` architecture/executability and probing version/help capabilities rather than hardcoding model IDs.
- `minimalChildEnv()` strips `*_KEY`/`*_TOKEN` variables from subprocess environments so unrelated credentials are not inherited.
- `KimiRuntime` pool (`runtime.ts`, `process.ts`): spawns `kimi acp` per live engine session over stdio using `@agentclientprotocol/sdk` `ClientSideConnection` + `ndJsonStream`. Per-session prompt serialization; idle eviction above pool cap; capability-negotiated `session/new`, `session/resume` / `session/load`, `session/prompt`, `session/cancel`, `_session/steering` when supported, and `configOptions` (model, thinking, mode).
- Never changes global `~/.kimi-code` config or switches authentication modes silently.

### `packages/core`
- `Orchestrator` (`orchestrator.ts`): single owner of storage, engine probing/login, agents, projects, conversations, tasks/worktrees/git, memory, routines, skills, MCP configs & encrypted secret migration, backups/diagnostics and CU lease bridge.
- `TurnEngine` (`turn-engine.ts`):
  - Scheduler reserves concurrency slots and session claims **before any `await`** to avoid oversubscription races. Separate bounded lane for delegated child runs prevents deadlock when a parent waits on children at `concurrencyLimit: 1`.
  - Tracks `activeBySession`, `openingBySession` (mid-handshake jobs) and `jobQueue` so `hasActiveWork()` and cancellation/Emergency Stop cover every phase.
  - Implements ACP client handlers for permission requests (mapped to approval cards with digests and real ACP option IDs), `fs/read_text_file` & `fs/write_text_file` (canonical path scope + digest-bound write approvals) and terminal bridging.
- Team MCP gateway (`gateway.ts`, `gateway-tools.ts`, `gateway-stdio.ts`): listens on a Unix domain socket (`0700` directory, `0600` socket file) with random bearer tokens issued per session, exposed to agent sessions via a tiny stdio MCP proxy `dist/gateway/gateway.mjs`. Every tool call re-validates live token grant ∩ DB agent scope ∩ enabled MCP tools ∩ active turn task/depth. Scope changes or MCP disable immediately revoke tokens and close sessions.
- `mcp-secrets.ts`: sensitive-key detection (`isSensitiveMcpKey`), `safeStorage` cipher envelope (`ss:` prefix + base64) stored in `secret_blobs`, `secret-ref:` references in server config, rotation/delete ref cleanup, and idempotent transactional startup migration.
- `browser-policy.ts`: pure browser tool policy classification (read vs modifying vs approval-required) shared by gateway and desktop browser bridge.

### `apps/desktop/src/main`
- `index.ts`: explicit `userData` path (`~/Library/Application Support/KimiBot`), `prepareSecretStorageKey()` warm-up before `app.setName('Kimia')`, native application menu, tray background mode, quit confirmation when active work exists, `DockIconController` and `AppUpdateManager` wiring, strict `BrowserWindow` webPreferences, single-instance lock (`KIMI_BOT_DISABLE_SINGLE_INSTANCE` for parallel tests).
- `ipc.ts`: single `kb:invoke` dispatcher with sender/origin verification and Zod validation. Side effects such as `shell.openExternal`, native dialogs and `app.relaunch()` live here (never in renderer).
- `browser.ts`: `WebContentsView` tab lifecycle with persistent partition per browser profile, bounds sync with renderer placeholder, tab leases, workflow recording, and gateway bridge for agent browser tools enforcing exact approval digests.
- `updater.ts`: `AppUpdateManager` — custom GitHub Releases updater (replaces `electron-updater`). Fetches stable (`/releases/latest`) or beta (`/releases?per_page=30`) metadata, downloads `kimia-release.json` + `.sig`, verifies Ed25519 signature on raw bytes via `packages/core/src/release-crypto.ts` before Zod parsing, enforces HTTPS host/redirect allowlist, strict SemVer (`semver.gt` — bundled pure-JS dependency) and `process.arch` asset matching, streams ZIP to `<dataDir>/updates/downloads/` with streaming SHA-256, disk-space preflight (`evaluateDiskSpace`), 30s stall timeout, up to 2 transient socket retries and `AbortController` cancel. After `update-zip.ts` safe extraction and `validateMacAppBundle` (bundle id, version, `lipo` arch, `codesign --verify --deep --strict`), enters `downloaded`. Install path activates orchestrator maintenance gate (blocking new jobs/messages/tasks before side effects), runs online SQLite backup, re-validates bundle and active work after async steps, spawns `update-installer.ts` helper and triggers graceful `prepareQuitForInstall` after returning IPC response.
- `update-zip.ts`: `yauzl` entry pre-validation (no `..`/absolute/drive/backslash/NUL paths, entry count/size caps, symlink target containment, no special files), file-first then symlink extraction via `original-fs` (avoids Electron's `fs` asar write hook on `app.asar`), and `validateMacAppBundle` using `PlistBuddy`, `lipo` and `codesign`.
- `update-installer.ts`: builds the fixed shell helper script (validated fixed args only, never appends user-supplied flags) and `readAndConsumeInstallResult` one-time post-restart result reader. Helper waits up to 120 s for old PID without killing, keeps sibling `.Kimia-backup-<pid>.app` and restores it on post-swap `codesign`/version failure.
- `app-icon.ts`: resolves `dark`/`light`/`system` against `nativeTheme.shouldUseDarkColors`, loads `resources/icons/icon-<effective>.png` via `nativeImage`, calls `app.dock.setIcon`, listens to `nativeTheme` `'updated'`, and pushes `kb:icon-state` to renderer so UI labels/previews stay in sync.
- `secrets.ts`: Electron `safeStorage` `SecretCipher` implementation and Keychain warm-up pin.

### `apps/desktop/src/preload` and `renderer`
- Preload compiles to CommonJS (`dist/preload/index.cjs`) with sandboxed `contextBridge` API (`invoke` returning parsed `data` or throwing `Error(message)` on `{ok:false}` envelopes — note Electron contextBridge serializes thrown errors by message, so callers rely on message text and state, not custom error props).
- Renderer: React 19 + Vite, CSS variables for dark (`#000` base) and light themes, `store.tsx` state reducer/stream batching (35 ms event batching, cursor-based reload fallback), overlay views for Settings/Tasks/Approvals/Routines/Memory/Browser/Terminal/Skills & MCP/CU, chat-first messenger layout.

### Native Swift helpers (`native/`, built by `scripts/build-cu-helper.sh`)
- `kb-pty`: PTY fork/exec helper for terminal sessions and interactive login flow.
- `kb-cu-helper`: target-locked window resolver, screenshot (`screencapture`/CGWindow APIs), click/move/type/key with `--window-id`, `--pid`, `--expected-bounds` verification and non-zero exit codes on permission/window mismatch. Copied into `Contents/Resources/native/` via `extraResources`.

## Data consistency and lifecycle invariants

- SQLite is the durable source of truth; UI streams (`kb:stream`, `kb:updates`, `kb:icon-state`) are notifications, with `events` cursor table (`seq`) supporting replay and buffer-overflow recovery via full reload.
- Multiple app instances on the same data dir are prevented in normal use by single-instance lock (and should also be avoided across differently-named app bundles — remove old `Kimi Bot.app` on upgrade).
- External side effects completed before cancellation (sent network requests, clicked buttons) cannot be undone by Stop; Stop prevents further steps and kills child processes.
