# Implementation status — Kimi Bot

Last updated: 2026-12-25.
Live provider Slice 0 smoke **PASSED** on real Kimi Code CLI 2.11.0. Slices 1–4 are **IMPLEMENTED** for local trusted-host scope and verified through unit/integration tests, fixture E2E and live packaged-app runs. Slice 5 packaging is **IMPLEMENTED** as an unsigned development DMG and verified on this Mac, while signed/notarized distribution and automatic CU execution are blocked on Apple credentials and user TCC consent. Slice 6 (remote runner / extra providers / collaboration) is **NOT STARTED** by design. Remote GitHub creation and push are held pending explicit owner confirmation of **`Mohammad-Alipour` / `kimi-bot` / `Private`**.

- Requested visibility: **PRIVATE** (confirmed in original request).
- Repository name: `kimi-bot`; owner: **PENDING explicit confirmation** — authenticated `gh` account is `Mohammad-Alipour` (`repo` scope present); `Mohammad-Alipour/kimi-bot` confirmed absent.
- Local target: Apple Silicon macOS. Verified on Apple M4 Pro, macOS 27.2.1 (`arm64`), Node `v26.15.1` (build/test), Electron `45.8.2` (bundled Node `v24.24.0`), npm `11.21.3`.
- Kimi engine: official CLI `2.11.0` Mach-O `arm64` at `/Users/example-dev/.kimi-code/bin/kimi` (symlink `~/.local/bin/kimi`), installed via official `https://code.kimi.ai/kimi-code/install.sh` with `KIMI_NO_MODIFY_PATH=1`. `kimi doctor` PASS. Existing official `~/.kimi-code` OAuth login reused; no token read/copied, no global `config.toml` modification.
- ACP: `@agentclientprotocol/sdk@1.9.0`, negotiated `protocolVersion: 1`, `agentInfo: Kimi Code CLI@2.11.0`.

## Slice summary

| Slice | State | Evidence | Owner / next action |
| --- | --- | --- | --- |
| 0 Provider and repo proof | IMPLEMENTED (local proof PASS; GitHub owner confirmation PENDING) | Branch `feat/phase-0-capability-proof` (`c782602`); `docs/validation/phase-0.md`, `docs/validation/smoke-evidence.json` (15 PASS / 0 FAIL / 0 BLOCKED) | Owner confirms `Mohammad-Alipour/kimi-bot` before `gh repo create` / push |
| 1 Real desktop chat | IMPLEMENTED (with documented ENG-06 / AGT-03 UI gaps noted below) | `packages/core/src/turn-engine.ts`, `apps/desktop`; E2E 17 PASS (`docs/validation/e2e-fixture-results.json`); packaged live GUI 9 PASS (`docs/validation/live-gui-evidence.json`) | Optional follow-up: surface context-usage numbers in chat header; expose delete/export buttons in conversation menu |
| 2 Agents/tasks/Git | IMPLEMENTED (PR via `gh` draft approval; Linear/Jira via user MCP connectors) | Live delegation + model draft 2 PASS (`docs/validation/delegation-draft-evidence.json`); E2E steps 2, 6, 7, 8; `packages/core/src/orchestrator.ts`, `packages/tools/src/git.ts` | Linear/Jira OAuth wizard not built in-house (uses approved user-configured MCP route) |
| 3 Memory/background/routines | IMPLEMENTED (local-awake background only) | E2E steps 9, 10; memory FTS5 + candidates, cron routines paused by default, launch-at-login opt-in, tray/lifecycle, proactive inbox monitor in `packages/core` | Cloud 24/7 execution explicitly out of scope for local app |
| 4 Browser/terminal/MCP/skills | IMPLEMENTED | E2E steps 11–14 (real xterm PTY, sandboxed `WebContentsView` with zero Node/bridge, skills staging/symlink lifecycle, real stdio MCP inventory/trust); native render capture `docs/validation/evidence/browser-native-content-capture.png` | Browser agent tool coverage verified via native view + CDP-backed controls |
| 5 Computer Use / DMG / hardening | PARTIAL | `release/KimiBot-arm64.dmg` (arm64, `Kimi Bot.app`, SHA256 `63fb9ac2…9803a`), `npm run verify:dist` PASS, Finder-like minimal env launch PASS; CU Swift helpers built and gated by TCC checks | BLOCKED on Apple Developer ID credentials (sign/notarize) and user TCC consent for live CU click/type; `SEC-03` OS/VM isolation not implemented |
| 6 Optional remote/mobile | NOT STARTED | None (no remote socket exposed) | Separate scope and owner authorization (R3) |

## Live acceptance ledger

States use `PASS` / `FAIL` / `BLOCKED` / `NOT RUN` for checks and `IMPLEMENTED` / `PARTIAL` / `BLOCKED` / `NOT STARTED` for features. Nothing unobserved is marked `PASS`.

| Check | State | Version / environment | Evidence / notes |
| --- | --- | --- | --- |
| CLI path/version architecture | PASS | Kimi CLI 2.11.0, Mach-O arm64, `~/.kimi-code/bin/kimi` | `kimi doctor` OK; auto-discovery also works with Finder-like `PATH=/usr/bin:/bin` |
| ACP negotiation | PASS | `protocolVersion=1`, `@agentclientprotocol/sdk@1.9.0` | Capabilities recorded in `smoke-evidence.json` |
| Official login and real prompt | PASS | Existing official `~/.kimi-code` OAuth reused; in-app terminal supports `kimi login` | Real prompt `end_turn` and codeword recall; auth never bypassed |
| Real stream | PASS | CLI 2.11.0 | `agent_message_chunk`, `tool_call`, `tool_call_update`, plan and mode updates rendered live |
| Permission reject/allow (ACP Bash and file writes) | PASS | CLI 2.11.0, mode `default` + client `fs` boundary | Reject leaves file absent/unchanged; Allow-once writes exact content (`SMOKE_APPROVED_WRITE` in smoke; `PELICAN_OK` in packaged live GUI). See ADR `docs/decisions/0002-always-ask-client-fs-boundary.md` for `git-cwd-write-approve` finding |
| Cancel/cleanup | PASS | CLI 2.11.0 | Cancel `stopReason=cancelled` (11 ms in smoke); post-cancel prompt succeeds; clean process exit on shutdown; pending `app_action` approvals cancelled on Stop |
| Reload/resume | PASS | CLI 2.11.0 | `session/resume` after full app quit and process restart recalled prior context (`pelican-77`) without duplicate history; `session/load` replay verified in smoke |
| Supported model/option configuration | PASS | Negotiated `configOptions` (`model`, `thinking`, `mode`) | Live model switch `k3.2-flash -> kimi-for-coding -> restored` PASS; invalid option rejected (`-32603`); `auto`/`yolo` blocked (`UNSAFE_MODE_BLOCKED`) |
| Two-session concurrency | PASS | 2 independent `kimi acp` processes in separate cwd subdirs | A=11, B=22, `temporalOverlap=true`; parent delegation to child does not deadlock (dedicated child process per session) |
| Live agent draft generation (`AGT-02`) | PASS | Real Kimi 2.11.0 via packaged app | Generated `SQL Performance Reviewer` (role `backend`, 1236-char instructions); `docs/validation/delegation-draft-evidence.json` |
| Live Tech Lead delegation (`AGT-05`) | PASS | Real Kimi 2.11.0, scoped team MCP gateway | Tech Lead called `delegate_task`; specialist wrote exact `PEER_DONE` file; child status `NEEDS_REVIEW` at depth 1; receipt returned to Lead |
| Fixture E2E UI suite | PASS | Real Electron + fixture ACP subprocess + real PTY/MCP/browser view | `node scripts/run-e2e.mjs` → 17 PASS / 0 FAIL, 0 renderer page errors |
| Unit + integration tests | PASS | Vitest | 6 test files, 35 tests passed |
| Actual Mac app / DMG build, install & Finder launch | PASS | `KimiBot-arm64.dmg` (131,155,627 bytes), arm64, `ai.kimibot.desktop` v0.1.0 | `npm run verify:dist` PASS; installed at `~/Applications/Kimi Bot.app`; opened via LaunchServices; SHA256 `63fb9ac2b4eff2228766b810e0d5cc06bf28b7996663ee5a458205d5efb9803a`; summary in `docs/validation/release-summary.json` |
| Packaged GUI end-to-end with real Kimi | PASS | `~/Applications/Kimi Bot.app` with `PATH=/usr/bin:/bin` | `scripts/verify-live-gui.mjs` → 9 PASS / 0 FAIL, `pageErrors: []` (`live-gui-evidence.json`) |
| Computer Use automatic click/type with macOS consent | BLOCKED | macOS TCC Accessibility = false, Screen Recording = false on this Mac | Helper binaries built and consent checks work without prompting; automated CU action execution requires owner granting TCC in System Settings |
| Signed / notarized release | BLOCKED | No Apple Developer ID certificate or notarization credentials provided | DMG is an unsigned/adhoc development artifact; Gatekeeper bypass is neither performed nor documented |
| GitHub remote & GitHub Actions CI | BLOCKED (creation/push) / NOT RUN (CI execution) | `gh` authenticated as `Mohammad-Alipour`; `.github/workflows/ci.yml` pinned to official action SHAs | Awaiting explicit owner confirmation of `Mohammad-Alipour/kimi-bot` (Private). Local branch `feat/desktop-kimi-chat` has not been merged to `main` |

## Requirement matrix summary (from `docs/02-product.md`)

- **IMPLEMENTED (verified locally):** `ENG-01`, `ENG-02`, `ENG-03`, `ENG-04`, `ENG-05`, `PRJ-01`, `AGT-01`, `AGT-02`, `AGT-04`, `AGT-05`, `AGT-06`, `JOB-01`, `JOB-02`, `JOB-03`, `GIT-01`, `MEM-01`, `MEM-02`, `SEC-01`, `SEC-02`, `AUT-01`, `AUT-02`, `AUT-03`, `WEB-01`, `WEB-02`, `DES-01`, `EXT-01`, `EXT-02`, `EXT-03`, `DEV-01`, `DEV-02`.
- **PARTIAL (explicit remaining gaps, no overclaiming):**
  - `ENG-06` — rate-limit/capacity events emitted and surfaced; no hidden auto-retry storm and never switches to API billing. Numeric context-usage indicator is emitted as an event but not rendered as a persistent widget in the main chat header.
  - `AGT-03` — persistent direct chat, pins/archive flags, FTS search, attachments and rename are present; `conversationDelete` exists in IPC/storage. Exposing a conversation delete button and Markdown chat export in the sidebar menu UI are not wired.
  - `GIT-02` — local branch/commit and `gh` draft PR creation behind explicit approval are implemented; GitLab links supported; Linear/Jira work through user-configured approved MCP connectors rather than a built-in OAuth wizard.
  - `AUT-04` — workflow draft skill and scoped replay groundwork exist; full screen-action recording/redaction teaching UX is not complete.
  - `DES-02` — consent checks, visible action log, exclusive per-target lease and takeover/stop controls are implemented; live automatic click/type requires macOS TCC grants from the user on the target Mac.
  - `DEV-03` — versioned arm64 `KimiBot-arm64.dmg` with original icon and drag-to-Applications layout works and is verified; release asset upload, auto-update feed with signature verification and signed/notarized distribution are pending remote creation and Apple credentials.
  - `SEC-03` — trusted-local mode is honestly labelled; OS/VM isolation for untrusted automation is **not implemented** and never implied by worktrees or IPC checks.
- **NOT STARTED:** `REM-01`, `REM-02`, `REM-03` (Slice 6 / R3 optional remote runner, multi-provider and collaboration).

## Important security findings on Kimi CLI 2.11.0 (recorded upstream discrepancy)

1. `session/new` reports `currentModeId: "default"` without recording `permission.set_mode` in `wire.jsonl`. Unless `session/set_mode` is called explicitly, write tools can execute without prompting. `KimiRuntime.openSession` now always sends explicit `session/set_mode` and restricts modes to `default` and `plan`.
2. Kimi's built-in `git-cwd-write-approve` policy auto-approves `Write`/`Edit` inside a git repository even in `manual` mode, emitting no `session/request_permission`. Kimi Bot therefore advertises `fs.readTextFile` and `fs.writeTextFile` client capabilities and enforces approvals at the client filesystem boundary:
   - Reads restricted to granted workspace roots via canonical `realpath` checks; non-workspace reads return `RequestError(-32603)` (never `-32002`, which would trigger local disk fallback).
   - Writes consume a pre-approved path digest after an ACP permission grant (to avoid double prompts); otherwise they raise an `app_action` approval card with content preview, expiry and single-use scope, writing atomically via temp+rename only after Allow.
   - Writes outside workspace show a red `OUTSIDE WORKSPACE` card. Stop/Emergency Stop cancels all pending `app_action` requests immediately.
   - Statically read-only shell commands and workspace reads still run without prompts under Kimi's own policy; this behaviour is disclosed in README and UI.

## How to update

Use `PASS` / `FAIL` / `BLOCKED` / `NOT RUN` per check. For features use `IMPLEMENTED` / `PARTIAL` / `BLOCKED` / `NOT STARTED`, linked to actual tests and requirements. No unobserved claims. Keep sanitized live validation details in `docs/validation/` and never commit secrets or real user logs.

---

## Dated slice updates

### 2026-12-25 — Phase 0 live capability proof (branch `feat/phase-0-capability-proof`, commit `c782602`)

- Commands: `npm run build`, `npm run smoke:acp` (`tsx scripts/smoke-acp.ts`).
- Environment: Apple M4 Pro, macOS 27.2.1 arm64, Kimi Code CLI 2.11.0 arm64, ACP SDK 1.9.0, Node 26.15.1.
- Results: 15 PASS / 0 FAIL / 0 BLOCKED (`docs/validation/smoke-evidence.json`, `docs/validation/phase-0.md`). Verified real prompt, stream, reject/allow permissions, cancel (11 ms), clean shutdown, `session/resume` after full restart, `session/load` replay, negotiated model switching, invalid-option rejection and 2-session temporal overlap.
- Decision: proceed to desktop slices; do not create remote until owner confirms GitHub owner.

### 2026-12-25 — Slices 1–5 desktop implementation, packaging and live verification (branch `feat/desktop-kimi-chat`, commits `3b76721`, `e7eb3f7` plus final release-hardening commit on the same branch)

- Environment: Apple M4 Pro, macOS 27.2.1 arm64, Node v26.15.1, npm 11.21.3, Electron 45.8.2, React 19, Vite, `node:sqlite` (WAL + FTS5 + online `backup()`), `@agentclientprotocol/sdk@1.9.0`, Kimi Code CLI 2.11.0.
- Toolchain decision: npm + `package-lock.json` instead of pnpm because IPv6 on this network blackholes pnpm registry connections; `NODE_OPTIONS=--dns-result-order=ipv4first` used for registry access. `node:sqlite` built into Electron avoids native ABI rebuilds (ADR `docs/decisions/0001-toolchain-and-sqlite.md`).
- Commands run and observed results:
  - `npm run lint`, `npm run typecheck`, `npm test` → PASS (35/35 tests across 6 files).
  - `npm run smoke:acp` → 15 PASS / 0 FAIL.
  - `node scripts/run-e2e.mjs` (after `npm run build`) → 17 PASS / 0 FAIL, 0 renderer page errors (`e2e-fixture-results.json`).
  - `npm run smoke:live-gui` / `node scripts/verify-live-gui.mjs` against installed `~/Applications/Kimi Bot.app` → 9 PASS / 0 FAIL with real Kimi 2.11.0 (`live-gui-evidence.json`).
  - `node scripts/verify-live-delegation.mjs` against installed packaged app → 2 PASS / 0 FAIL (`delegation-draft-evidence.json`).
  - `npm run perf:baseline` → cold start 591 ms (fixture engine), prompt-to-persisted fixture p50 52 ms / p95 121 ms, RSS ~518 MB idle (4 Electron processes) and ~540–544 MB with multiple sessions (`perf-baseline.json`). These are local fixture baselines, not LLM latency guarantees.
  - `npm run dist` (`electron-builder@26.18.0`, `identity: null`, `notarize: false`) and `npm run verify:dist` → PASS; DMG mounted, `Kimi Bot.app` verified arm64, installed to `~/Applications/Kimi Bot.app` and launched via LaunchServices.
  - `node scripts/secret-scan.mjs` and `git diff --check` → clean (see commit status).
- Final DMG:
  - Path: `release/KimiBot-arm64.dmg` (`/Users/example-dev/Downloads/kimi-bot/release/KimiBot-arm64.dmg`)
  - Size: `131155627` bytes
  - SHA256: `63fb9ac2b4eff2228766b810e0d5cc06bf28b7996663ee5a458205d5efb9803a`
  - Summary file: `docs/validation/release-summary.json`
- Local performance/reliability fixes completed during hardening:
  - Dedicated `kimi acp` child process per live session (idle cap 8, LRU eviction) eliminating parent/child `delegate_task` deadlock.
  - Always-explicit `session/set_mode` on open; client `fs` boundary approval enforcement with path-digest pre-approval consumption and Stop cancellation of pending app actions.
  - Live streaming messages keyed by turn ID (`jobId`) rather than non-unique provider `messageId` (`msg_0_2` reuse); storage ordering by SQLite `rowid` to tolerate wall-clock jumps.
  - Engine probe single-flight promise (`activeProbePromise`) and `authState: 'checking'` gating so UI never falsely claims CLI missing during startup probe.
- Known limitations and blockers (unchanged from ledger above):
  1. Remote GitHub repository and CI runs are **BLOCKED / NOT RUN** until owner confirms account `Mohammad-Alipour` and repo `kimi-bot` (Private).
  2. Signed/notarized distribution is **BLOCKED** until owner supplies authorized Apple Developer ID credentials.
  3. Live CU click/type is **BLOCKED** until user grants Accessibility and Screen Recording in macOS System Settings. Trusted-local mode is not an OS sandbox (`SEC-03` not implemented).
  4. Local background mode runs only while the Mac is awake and the app/worker is alive.
  5. Partial items `ENG-06` (header usage widget), `AGT-03` (UI delete/export buttons), `AUT-04` (full recording UX) and Slice 6 `REM-*` remain as listed above.
- Next step: obtain owner's explicit confirmation of `Mohammad-Alipour/kimi-bot` (Private); then create the private repository, push `feat/phase-0-capability-proof` and `feat/desktop-kimi-chat`, open PR(s), and observe GitHub Actions CI without merging to `main` without explicit approval.
