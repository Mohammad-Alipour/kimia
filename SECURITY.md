# Security Policy

**Kimia** is an independent, unofficial desktop application that launches and supervises local `kimi acp` (Kimi Code CLI) processes. It is a **trusted-local** application: agents run tools under your own macOS user account. Kimia's approval gates and scoped MCP gateway are application-layer controls, **not** an OS sandbox, VM, or kernel boundary.

## Supported versions

Only the latest release line receives security fixes. Older preview builds (`0.1.x` / `Kimi Bot` builds) should be upgraded to the latest Kimia release.

| Version | Supported |
|---|---|
| `0.4.x` (0.4.0 release line — prepared, owner-approved release pending) | Yes |
| `0.3.x` (`v0.3.1`, current public release until `0.4.0` ships) | Yes |
| `< 0.3.0` (including `0.2.x` and `0.1.x` previews) | No — please upgrade |

## Reporting a vulnerability

**Do not open a public GitHub issue for a security vulnerability.**

Use one of these private channels:

1. **GitHub Private Vulnerability Reporting (enabled and preferred):**
   - Open [Report a vulnerability](https://github.com/Mohammad-Alipour/kimia/security/advisories/new) or the repository's **Security** tab → **Advisories** → **Report a vulnerability**. Reports and discussions stay private until a fix is coordinated.
2. **Fallback if GitHub Advisories is unreachable:**
   - Open a minimal GitHub issue containing **no exploit details or secrets** titled `Security contact request` so the owner can contact you through a private channel.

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
- Malicious auto-update metadata handling (executing release notes HTML/scripts, accepting arbitrary feed URLs or installer paths from renderer, downgrade, unsigned-manifest install, invalid Ed25519 signature acceptance, SHA-256 mismatch, wrong-architecture package acceptance, ZIP path traversal/symlink escape, or update install racing with active agent tasks).

## Security hardening already implemented

- Only `default` and `plan` ACP permission modes are allowed; YOLO/auto modes are rejected.
- Approvals use SHA-256 digests bound to exact action parameters and active turn, with atomic once-only consumption and expiry sweep.
- `browser_type` always requires approval (even `submit: false`) because `input`/`change` events can have network side effects.
- IPC handlers verify sender WebContents ID and `mainFrame` origin and validate payloads with Zod via `IPC_CONTRACT`.
- Preload runs in a sandboxed context with `contextIsolation: true`, `nodeIntegration: false`, and `setWindowOpenHandler` denying new windows in the main UI.
- MCP sensitive fields are encrypted via Electron `safeStorage` (macOS Keychain) with `secret-ref:` references in SQLite; idempotent startup migration encrypts legacy plaintext values and preserves existing refs. MCP rotation/deletion resets trust and closes live sessions.
- Child process environments strip `*_KEY` and `*_TOKEN` variables (`minimalChildEnv`) for engine/tool subprocesses; Kimi OAuth credentials remain managed by the official CLI itself.
- Release notes are displayed as plain text (never injected as HTML); update feed URLs and install paths cannot be set by renderer IPC. Updates require a GitHub-signed release manifest with a valid **Ed25519** signature under Kimia's pinned public key plus matching **SHA-256** and architecture. Guided install refuses during active agent work, enters maintenance mode blocking new tasks, backs up SQLite, re-checks state after async work and rolls back automatically on post-swap verification failure.

## Known security limitations (by design / deployment state)

- **Trusted-local, not OS-sandboxed.** An agent that receives user approval to run a command executes with the permissions of your macOS user account. Review approval commands carefully.
- **SQLite at rest is unencrypted.** Chats, prompts, project paths, and settings are stored in plaintext SQLite in `~/Library/Application Support/KimiBot` (directory `0700`). Enable FileVault for full-disk encryption. Only MCP secret values are encrypted via Keychain `safeStorage`.
- **Keychain ACL on unsigned local rebuilds:** macOS Keychain items created via `safeStorage` are bound to the app's signing identity. Because local unsigned dev rebuilds change code directory hashes, macOS may prompt for Keychain access approval. Use stable Developer ID signed builds for production to avoid repeated prompts.
- **Backups and pre-migration snapshots:** pre-migration SQLite snapshots in `backups/` and backups taken before encrypted-secret migration may contain plaintext secrets from before migration. Remove old backups once you confirm migration succeeded; store backups on encrypted disks.
- **Computer Use TCC consent:** macOS Accessibility and Screen Recording must be granted manually in System Settings. Unrevoked macOS-level permissions outside the app cannot be revoked by Kimia alone; revoking inside Kimia ends Kimia's lease and kills its helper child processes.
- **Auto-update and Ad-hoc signing:** official release bundles are **Ad-hoc signed** (`codesign --verify --deep --strict`) without an Apple Developer ID certificate or Apple notarization. Instead of Apple's signed-app auto-update chain, Kimia's custom updater downloads a release manifest (`kimia-release.json`) and detached **Ed25519 signature** (`.sig`) and verifies that signature against a **public key pinned inside the application** before parsing notes or downloading packages; the downloaded architecture-specific ZIP is then verified for exact **SHA-256 and byte size**, and the staged `.app` bundle's own ad-hoc codesign integrity and version are verified before atomic swap. A pre-update SQLite backup is taken and healthy-launch verification gates backup deletion, with automatic rollback on failure. First-launch Gatekeeper prompts on a fresh DMG download are resolved by the user through standard macOS **System Settings → Privacy & Security → Open Anyway** — Kimia never disables Gatekeeper, removes quarantine attributes (`xattr -cr`) or runs `spctl --master-disable`.

## Documented Follow-Up Plan — Remaining Moderate Dev-Only Advisories (as of 2026-12-27)

After merging PR #13 (`fix(deps): remediate critical and runtime dependency advisories`), GitHub Dependabot's API on default branch reports **0 critical, 0 high, 0 runtime-scope open alerts** and exactly **5 open moderate alerts**, all in `development` scope. Verified via `npm ls minimatch vitest @vitest/mocker --omit=dev` that **none** of these packages ship in the packaged desktop application's runtime dependency tree.

| GHSA | Package (manifest `package-lock.json`) | Vulnerable range | First patched version | Summary | Real exploitability in Kimia workflow |
|---|---|---|---|---|---|
| `GHSA-c859-jr93-m5j4` | `minimatch` (transitive via `electron-builder` → `app-builder-lib` `^10.2.5` and `@electron/universal` `^9.0.3`) | `>= 7.4.0, <= 11.0.7` | `11.0.8` | `minimatch.escape()` output matches more/less than literal input | Build-time glob escaping correctness issue only; Kimia's build paths do not rely on `minimatch.escape()` for security boundaries, and `tar`/ZIP safety in the custom updater uses `yauzl` + Node path resolution, not `minimatch`. |
| `GHSA-g3hv-75wg-m249` | `minimatch` (same build-only parents) | `>= 7.0.0, < 11.0.1` | `11.0.1` | DoS via globparts amplification | Amplification requires attacker-supplied glob pattern with **non-default `optimizationLevel >= 2`**. Our packaging uses local fixed source globs; no untrusted user input reaches build globs. |
| `GHSA-qxg6-89mg-rqv8` | `@vitest/mocker` (via `vitest@3.2.7`) | `>= 2.1.0-beta.7, < 4.1.12` | `4.1.12` | Code injection via unauthenticated manual mock registration on Vite dev-server WebSocket | Requires a network client able to reach the **loopback-only Vite test dev server WebSocket while tests are running**. Tests run via `vitest run` (ephemeral local server), never in the production app or shipped DMG. |
| `GHSA-82fw-gwwq-j7x9` (2 alerts: `vitest` and `@vitest/mocker`) | `vitest` and `@vitest/mocker` (via `vitest@3.2.7`) | `>= 2.1.0, < 4.1.11` | `4.1.11` | Path traversal / file read via `@vitest/mocker` redirect mock | Same local Vite test dev-server WebSocket exposure during active test runs only; requires local/dev-network WebSocket reachability and runs only on developer/CI machine, never on end-user systems. |

### Why fixed by avoiding unnecessary major upgrades
- Fixing `minimatch` requires forcing transitive major version overrides (`9`/`10` → `11`) outside `app-builder-lib` (`^10.2.5`) and `@electron/universal` (`^9.0.3`) declared ranges — risking packaging glob breakage for zero runtime-user benefit.
- Fixing the three Vitest WebSocket advisories requires a **Vitest 3 → 4 major upgrade** (patches only in `4.1.11`/`4.1.12`). Major test-runner upgrades must be deliberate standalone tasks with full unit, integration, Electron E2E and packaged verification, not blind Dependabot merges or overrides just before release.

### Follow-up triggers, cadence and owner
- **Cadence:** reviewed weekly (Dependabot is configured weekly in `.github/dependabot.yml` for grouped minor/patch updates; this plan is reviewed at least monthly until closed and before any future public release gate).
- **Owner:** `@Mohammad-Alipour` (repository owner).
- **Trigger 1 — Upstream `electron-builder` / `@electron/universal` releases:** adopt a normal `electron-builder` upgrade (within compatible range) when it natively declares `minimatch >= 11.0.8` — closes the two `minimatch` advisories without forcing manual major overrides. Re-test `npm run dist:both` and `verify-package-arch.mjs` on any such change.
- **Trigger 2 — Deliberate Vitest 4 evaluation task (not before first release unless exposure changes):** evaluate `vitest` `4.1.12+` (or current patched major) in its own branch with `npm ci`, lint, strict typecheck, full `npm test`, 31-step Electron E2E, packaged updater suite and rebuild before considering merge — only if the owner approves a test-stack major upgrade. Never expose Vitest UI / Vite dev servers on non-loopback interfaces (`--host` external) as a standing mitigation rule.
- **Trigger 3 — Re-open / priority escalation:** immediately re-triage if any advisory in this list changes to **runtime scope**, ships in the desktop bundle, or becomes exploitable without local test-server network reachability.

**Rule on Dependabot PRs:** no blind merges of major version Dependabot PRs; superseded security PRs are closed with an explanatory comment once the targeted fix lands on `main`.
