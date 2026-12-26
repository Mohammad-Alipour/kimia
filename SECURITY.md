# Security Policy

**Kimia** is an independent, unofficial desktop application that launches and supervises local `kimi acp` (Kimi Code CLI) processes. It is a **trusted-local** application: agents run tools under your own macOS user account. Kimia's approval gates and scoped MCP gateway are application-layer controls, **not** an OS sandbox, VM, or kernel boundary.

## Supported versions

Only the latest release line receives security fixes. Older preview builds (`0.1.x` / `Kimi Bot` builds) should be upgraded to the latest Kimia release.

| Version | Supported |
|---|---|
| `0.2.x` (latest) | Yes |
| `< 0.2.0` (legacy Kimi Bot preview) | No — please upgrade |

## Reporting a vulnerability

**Do not open a public GitHub issue for a security vulnerability.**

Use one of these private channels:

1. **GitHub Private Vulnerability Reporting (preferred once available):**
   - Open the repository's **Security** tab → **Advisories** → **Report a vulnerability**.
   - Note: on private repositories, the "Report a vulnerability" button availability depends on the repo owner enabling private vulnerability reporting; if the button is not visible, use channel 2 below.
2. **Direct private contact with the repository owner:**
   - Open a minimal GitHub issue containing **no exploit details or secrets** titled `Security contact request` and ask the owner to enable private vulnerability reporting or provide a private contact channel. Details and proof-of-concept are then shared privately.

Please include:
- Affected version (`appGetState().version` or DMG version) and commit SHA if built from source.
- macOS version and chip architecture (`arm64`).
- Step-by-step reproduction, expected vs observed behavior, and affected security boundary (e.g., approval bypass, IPC sender check bypass, MCP scope escape, secret plaintext exposure).
- Impact assessment and suggested fix if known.

We aim to acknowledge reports within 72 hours and provide a remediation plan or status update within 7 days. Please allow coordinated disclosure time before publishing exploit details.

## What is in scope

- Bypassing Always Ask approval cards (executing file writes, non-read-only shell commands, `browser_click` or `browser_type` without matching approved digest/turn).
- Renderer-to-main IPC abuse (calling IPC from untrusted browser `WebContentsView` tabs, passing arbitrary icon paths, feed URLs or external protocol URLs).
- Escaping agent scope in the team MCP gateway (cross-project access, stale tokens after permission disable, self-delegation or scope escalation).
- Exposure of MCP secrets or Kimi credentials (plaintext in SQLite rows after migration, secrets in audit/diagnostics bundles, or tokens passed to child processes beyond the intended mechanism).
- Computer Use lease confusion (acting on an unleased window/pid after window change, permission revocation, Stop or Emergency Stop).
- Malicious auto-update metadata handling (executing release notes HTML/scripts, accepting arbitrary feed URLs or path inputs from renderer, downgrade or unsigned install bypass).

## Security hardening already implemented

- Only `default` and `plan` ACP permission modes are allowed; YOLO/auto modes are rejected.
- Approvals use SHA-256 digests bound to exact action parameters and active turn, with atomic once-only consumption and expiry sweep.
- `browser_type` always requires approval (even `submit: false`) because `input`/`change` events can have network side effects.
- IPC handlers verify sender WebContents ID and `mainFrame` origin and validate payloads with Zod via `IPC_CONTRACT`.
- Preload runs in a sandboxed context with `contextIsolation: true`, `nodeIntegration: false`, and `setWindowOpenHandler` denying new windows in the main UI.
- MCP sensitive fields are encrypted via Electron `safeStorage` (macOS Keychain) with `secret-ref:` references in SQLite; idempotent startup migration encrypts legacy plaintext values and preserves existing refs. MCP rotation/deletion resets trust and closes live sessions.
- Child process environments strip `*_KEY` and `*_TOKEN` variables (`minimalChildEnv`) for engine/tool subprocesses; Kimi OAuth credentials remain managed by the official CLI itself.
- Release notes are displayed as plain text (never injected as HTML); auto-update feed URLs cannot be set by renderer IPC; install requires no active work and (on macOS) a Developer ID signed build verified by Squirrel.

## Known security limitations (by design / deployment state)

- **Trusted-local, not OS-sandboxed.** An agent that receives user approval to run a command executes with the permissions of your macOS user account. Review approval commands carefully.
- **SQLite at rest is unencrypted.** Chats, prompts, project paths, and settings are stored in plaintext SQLite in `~/Library/Application Support/KimiBot` (directory `0700`). Enable FileVault for full-disk encryption. Only MCP secret values are encrypted via Keychain `safeStorage`.
- **Keychain ACL on unsigned local rebuilds:** macOS Keychain items created via `safeStorage` are bound to the app's signing identity. Because local unsigned dev rebuilds change code directory hashes, macOS may prompt for Keychain access approval. Use stable Developer ID signed builds for production to avoid repeated prompts.
- **Backups and pre-migration snapshots:** pre-migration SQLite snapshots in `backups/` and backups taken before encrypted-secret migration may contain plaintext secrets from before migration. Remove old backups once you confirm migration succeeded; store backups on encrypted disks.
- **Computer Use TCC consent:** macOS Accessibility and Screen Recording must be granted manually in System Settings. Unrevoked macOS-level permissions outside the app cannot be revoked by Kimia alone; revoking inside Kimia ends Kimia's lease and kills its helper child processes.
- **Auto-update and unsigned builds:** macOS auto-update requires Developer ID signing and notarization. Unsigned builds are for local development only and refuse automatic installation of updates.
