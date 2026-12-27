# Security and Privacy Guide

Language: **English** · [فارسی](fa/security-privacy.md) · Back to [README](../../README.md)

## Threat model in one paragraph

Kimia is a **trusted-local** desktop supervisor: it starts official `kimi acp` subprocesses under **your macOS user account** and manages their sessions, permissions, MCP gateway and browser tabs. Kimia's controls are **application-layer policy gates**, not an operating-system sandbox or container. If an agent executes a command that you approved, that command has your user's filesystem and network privileges. Use Always Ask carefully and read commands before approving.

## Permission and approval enforcement

- **Only `default` and `plan` modes allowed:** Kimia rejects unsafe ACP permission modes (`UNSAFE_MODE_BLOCKED`) both when setting mode and when starting prompts.
- **Digest-bound once-only approvals:** each approval request computes a SHA-256 digest over canonicalized action details (command/args or file path+content, browser selector/URL/text hash, scope, turn/task binding). `approvalDecide` validates digest, expiry, status `pending` and active-turn context, consumes the approval atomically (`UPDATE ... WHERE status='pending'`) and records `decided_at`.
- **Client filesystem & browser gates:** ACP client filesystem writes outside authorized scope or in git repos require a matching unconsumed approval; `browser_click` and `browser_type` (even `submit: false`) always require approval cards, bound to exact selector/text/DOM node and active turn so neither TOCTOU DOM swaps nor empty-text hash mismatches can bypass or break them.

## IPC and renderer isolation

- Main window: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`. Strict CSP in `index.html` blocks inline scripts, external object/frame loads and remote form posts (`script-src 'self'`, `object-src 'none'`, `frame-src 'none'`, `form-action 'none'`).
- Renderer gets a narrow preload bridge (`window.kimiBot`) with `invoke`, event subscriptions (`onStream`, `onMenu`, `onUpdates`, `onIconState`), `getPathForFile` and `platform` — no raw `ipcRenderer`, Node `fs` or shell execution exposed.
- Every `kb:invoke` handler checks `event.sender.id === win.webContents.id`, `event.senderFrame === win.webContents.mainFrame` and origin (`file://` or localhost dev URL), rejects unknown channel names, and runs Zod validation via `IPC_CONTRACT`.
- Renderer never supplies: Dock icon file paths (enum only), release feed URLs (never accepted from renderer; test loopback feed only via explicit main-process env flags in test mode and loopback host checked), or update installer file paths. `updatesOpenManualRelease` opens a hardcoded official GitHub Releases URL.
- Browser tabs (`WebContentsView`) have no Kimi IPC preload, `setWindowOpenHandler` denies popups on main window, and navigation away from local renderer files is blocked.

## Secrets, Keychain and migration

- **Kimi OAuth credentials:** stored and refreshed solely by the official Kimi Code CLI in `~/.kimi-code`. Kimia never reads or copies them.
- **Minimal child environment:** Kimi/PTY helper spawns filter out environment variables ending in `_KEY` or `_TOKEN` (`minimalChildEnv`) so unrelated host API keys are not handed to agents by accident. If you explicitly configure an MCP server `env` with a key, that value is supplied only to that MCP server transport.
- **MCP secrets at rest:** sensitive env/header values are encrypted with Electron `safeStorage` (`encryptString`, macOS Keychain AES key protected by Keychain ACL) and stored as `secret-ref:` IDs in a `secret_blobs` table; server config rows in SQLite hold only references, never plaintext secrets. Masked values (`MCP_SECRET_MASK`) are returned to renderer.
- **Keychain service continuity:** Electron's `safeStorage` on macOS keys its Keychain entry by `<appName> Safe Storage` (`Kimi Bot Safe Storage`, account `Kimi Bot Key`). Because Electron caches the OSCrypt key in the process after first use, Kimia runs a synchronous `safeStorage.encryptString` warm-up under the legacy `app.setName('Kimi Bot')` before setting `app.setName('Kimia')`. This preserves decryptability of pre-rebrand ciphertexts with zero data migration and no re-key prompts caused by a renamed service.
- **Idempotent migration:** startup migration scans MCP transports for plaintext sensitive fields, encrypts them into blobs, and updates rows inside per-row SQLite transactions (`store.db.tx`). Mixed rows containing both plaintext and existing `secret-ref:` values keep their existing refs untouched and only encrypt the remaining plaintext fields; a failing row rolls back alone and logs redacted metadata.
- **Uninstall/rotation:** replacing or deleting an API key reuses/creates proper encrypted refs without duplicating servers, deletes unreferenced blobs and resets server trust.

## Data privacy on disk and in exports

- Data folder `~/Library/Application Support/KimiBot` is mode `0700`; SQLite WAL files and backups are mode `0600`.
- **Chats, messages, prompts, memory bodies, project names and file paths are stored unencrypted in SQLite** (macOS FileVault recommended).
- **Audit log** stores action metadata (action class, target summary, outcome, timestamps) — never full prompt bodies or secret values.
- **Diagnostics export** (`appExportDiagnostics`) excludes secrets and Kimi OAuth tokens and excludes conversation titles by default (`includeConversationTitles: false`).
- **Pre-migration backups** (`backups/pre-migrate-*.sqlite`) are created *before* schema migrations run, and pre-encryption backups from older versions can contain plaintext secrets — store backups on encrypted volumes and delete stale ones.

## Browser, skills and untrusted content

- Browser pages are treated as untrusted input: DOM text/snapshots returned to models are labeled untrusted; agent browser operations require agent Browser scope, a tab lease and approval per click/type.
- Skills imported from disk or recordings are staged first and only become active after explicit user approval, with scope-limited symlink enable/disable.
- Repository files and MCP tool results can contain prompt-injection instructions. App policy still enforces approvals on gated tools regardless of text instructions from tools.

## Computer Use safety and TCC

- Requires explicit lease creation with `confirmed: true`, bounded `maxMinutes` and target resolution to a concrete on-screen window `pid` + `windowId` + bounds.
- Lease generation counter and `AbortController` registry kill helper processes via `SIGKILL` on Stop, Emergency Stop, lease expiry, replacement or permission loss. State is re-checked after every `await` and immediately before reporting `ok: true`.
- Native helper verifies Accessibility trust, window existence/owner pid, expected frame bounds and frontmost owner before actions and every 15 characters during typing.
- Kimia never auto-clicks System Settings to grant itself TCC permissions.

## Supply chain and release integrity

- Dependencies are lockfile-pinned (`package-lock.json`); GitHub Actions third-party actions are pinned by full commit SHA with version comments.
- Release builds enforce tag `== package.json.version`, merged-to-`main` ancestry, concurrency serialization, non-draft duplicate release refusal, and fail-closed Apple signing/notarization checks for public releases.
- **Custom updater supply-chain security (`updater.ts`, `release-crypto.ts`, `update-zip.ts`, `update-installer.ts`):** replaces `electron-updater`/Squirrel.Mac. Only stable (`releases/latest`) or opt-in beta GitHub Releases on `Mohammad-Alipour/kimia` over HTTPS to allowlisted hosts are queried. The release manifest `kimia-release.json` must carry a valid **Ed25519** signature (`kimia-release.json.sig`) verified with the embedded public key (`TRUSTED_RELEASE_PUBLIC_KEY_PEM`) **over raw bytes before JSON parsing**; the matching private key is never shipped in client code and lives only in GitHub Secret `KIMIA_RELEASE_SIGNING_KEY` and an offline owner backup. Downloaded ZIPs must match manifest `sizeBytes` and `sha256` (checked during streaming into `.part`, deleted on mismatch/cancel) plus GitHub asset `size`/`digest` when present. Strict SemVer blocks downgrade and equal versions; asset must match `process.arch` (`arm64` or `x64`) and staged `.app` must pass bundle id, version, `lipo` arch and `codesign --verify --deep --strict` checks.
- **Safe extraction and install gate:** ZIP extraction pre-rejects `..`, absolute/drive/backslash paths, escaping symlinks and special files. Install never runs during active turns, queued/opening jobs, pending approvals or CU leases; maintenance mode blocks new jobs/messages/tasks from starting during install (`taskCancel` still allowed), an online SQLite backup is taken, staged bundle and work state are re-checked after async work, helper waits for graceful exit (never kills app), and post-swap failure restores the previous `.app` automatically. Installer and app never use `sudo`, never run `spctl --master-disable` or `xattr` quarantine removal — Ad-hoc bundles distributed via download use Apple's standard **Open Anyway** flow.

See [SECURITY.md](../../SECURITY.md) to report vulnerabilities privately.
