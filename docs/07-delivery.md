# 07 — Delivery plan and verification

## Method
Seven coherent, large vertical slices (0–6); each is a releasable/checkable increment, not a collection of tiny PRs or endless planning. Independent blocked tasks may proceed, but no later claim of provider, isolation, OS or production readiness without corresponding real checks. Keep the product functional at each merge and keep requirement IDs/actual progress in IMPLEMENTATION_STATUS.md. User can approve larger PRs and continue without re-prompting. No blanket completion claim for R3 when only local R2 exists.

## Slice 0 — Capability proof + repo bootstrap (mandatory gate)
**Scope:** ENG-01/02/04/05 proof, DEV-03 environment.
- Confirm separate repo root, GitHub login/owner and private visibility; inspect local tools/macOS/arm64; obtain actual pinned CLI/SDK/protocol/doc revision/license evidence.
- Implement executable ACP smoke probe as outlined in docs/04 against disposable fixture repo. Test real sign-in if needed, prompt/stream, permission reject/allow on harmless file, cancel, resume/replay, config options, safe concurrency trial if approved. Capture redacted evidence.
- Decide SDK and Electron packaging tools with minimal install spike; lock versions, verify native SQLite dependency builds on arm64. Document ADR and missing prerequisites. Initialize README/spec and GitHub only after identity confirmation.
**Exit:** real provider smoke matrix PASS/FAIL/BLOCKED (live prompt, permission and cancel/reload required for actual R0), verified local repo identity, no secret pushes. If blocked, continue scaffold without mislabeling.

## Slice 1 — Working Kimi desktop chat (R0)
**Scope:** ENG-01–05, PRJ-01 basic, AGT-01/03 basics, SEC-01, DEV-01/03 first .app.
- Real Electron application shell, safe preload/IPC, local SQLite/migrations, engine detection/sign-in/reconnect, project folder picker, persistent agent/profile and conversation.
- Real Kimi session mapping and streaming, markdown/chat/tool/plan/diff/approval UI, cancellation, supported model/thinking options, history reopen/replay, attachments if capability. Clear first-run setup/error states. No UI mock in production.
- Build native dev app and install/run on owner Mac. Packaged Finder PATH issue tested; test real sign-in and fixture chat/allow/deny, stop, quit/relaunch, DB persistence, invalid path, provider crash. Fix loading/layout/a11y.
**Suggested PR:** feat/desktop-kimi-chat; includes tests, schema, renderer, actual docs. **Exit:** owner can use app independently of terminal to ask a real Kimi task with approvals and reopen conversation.

## Slice 2 — Persistent team + queue + Git workflow (R1 core)
**Scope:** ENG-06, PRJ-01 full, AGT-01–06, JOB-01–03, GIT-01, SEC-01/02, DEV-01.
- Agent templates/draft creation, independent thread state, project/repo associations and rules, group channels with mentions and default silent agents.
- Durable tasks, DAG, parent-child receipts, queue/concurrency and real event state, retries/cancel and Needs You. Scoped delegation gateway via supported MCP integration; bounded agent calls and handoff. Project-scoped attachments and artifacts.
- Worktree service, diff, test-run evidence; isolated concurrent edits (not security sandbox). Git owner/branch verification and review actions, no external changes without approval.
- Actual demo on two disposable repos: Tech Lead delegates backend + QA (or two independent writers), stores result, review diff and task outcome; correct queue, same-session serialization, crash recovery and peer scope.
**Suggested PR:** feat/agent-teams-tasks-git. **Exit:** delegated actions are real, persistent, scoped and reviewable; restart does not replay side effects.

## Slice 3 — Memory, background execution, routines, diagnostics (R1 complete / R2 foundation)
**Scope:** MEM-01/02, AUT-01–03, JOB-03, SEC-02, DEV-02.
- Confirmed/candidate memory entries with provenance, scoped FTS/search, bounded context import; editable, delete/export (including indexes), selective summaries and feedback.
- Menu bar + background setting, actual process ownership/stop behavior, user opt-in launch at login, durable scheduling/routine occurrence IDs, timezones/DST/sleep/wake policy, history, pause/stop, cooldown/approval, restart reconciliation.
- Proactive work is explicit with budget/cadence and safe handoff follow-up; no unsolicited infinite runs. No job after full power-off; actual 24/7 deferred.
- Native notifications, audit log, diagnostics, backup/restore and privacy settings. End-to-end test routine enabled/disabled, sleep/restart/missed run, no duplicate occurrence, memory cross-project denial, backup restore.
**Suggested PR:** feat/memory-routines-runtime. **Exit:** persistent local teammate environment works while Mac awake and user enables background mode. Clearly describe Quit and sleep limitations.

## Slice 4 — Browser workspace + terminal + skills/MCP (R2 core)
**Scope:** WEB-01/02, DES-01, EXT-01/02/03, GIT-02 selected connector flow.
- Separate sandboxed Chromium browser surface and profile; scoped browser tool gateway, tab lease, user takeover, manual login, real safe-site test, downloads/artifacts; no remote page privileged IPC.
- Real terminal output/cancel/exit handling in app-owned scoped execution; Kimi built-in host execution caveat. Approval integration and safe command handling.
- Skills/MCP inventory, import/inspect/review/revoke, verified runtime integration, stdio/HTTP only if supported, OAuth/official credential path, provider health diagnostics. Optional GitHub/GitLab/Linear/Jira presets without secret copying.
- Draft PR workflow from confirmed repo/branch/diff, explicitly approve authorized network action. Confirm actual PR link, no merge. Test fixtures for provider errors and real non-destructive authorized connector usage as available.
**Suggested PR:** feat/browser-terminal-integrations. **Exit:** app has actual browser and external tools with tested boundaries and no pretend connector buttons.

## Slice 5 — Advanced automation, Computer Use, hardening and distributable macOS (R2 release)
**Scope:** AUT-04, DES-02, SEC-03 (conditional), EXT-03, GIT-02, DEV-03.
- Explicit user-chosen native Computer Use with Screen Recording/Accessibility consent and visible controls, exclusive lease and emergency stop. Prove scoped capabilities on disposable target, disable if not safe. Workflow teaching records redacted approved steps into editable skill; review then replay. No password recording.
- Evaluate real enforced isolation separately (VM or verified OS boundary), prove negative tests before offering restricted mode, no permission bypass. If owner declines VM or OS cannot enforce, keep trusted-local limitations explicit and mark SEC-03 blocked.
- Performance baseline and optimization, accessibility, long-thread rendering, crash/sleep tests, clean-machine package installation, update signature verification, migrations/backups.
- Package `Kimi Bot.app` into `KimiBot-arm64.dmg` with drag-to-Applications installation and an original app icon. Verify arm64 binary/bundle, packaged app launch after install from Finder/Dock/Spotlight, and real CLI detection, session, login and permissions from the installed application without a manually opened Terminal. Public release gate only with provided Developer ID signing and notarization credentials; verify code signing and Gatekeeper acceptance on actual clean Mac. Without credentials label development build not notarized and do not provide bypass instructions. Provide release SHA256, version, changelog, third-party notices, install/uninstall/rollback guide.
**Suggested PR:** feat/desktop-release-hardening. **Exit:** usable daily-driver desktop release with evidence; all incomplete functionality explicitly gated.

## Slice 6 — Optional remote/phone, collaboration and extensibility (R3)
**Scope:** REM-01–03, SEC-03 expansion.
- Separate secure user-approved remote runner on always-available computer, explicit separate provider login; local Mac may sleep. Paired clients via encrypted authenticated transport, revocation, status, remote approvals, access controls and audit. No public unauthenticated route; documented deployment, backup and recovery.
- Phone/web view and task control, project sharing with explicit authorizations, optional additional ACP engines, optional voice input and collaboration. No mandatory second paid provider, no automatic fallback.
- Prove laptop closed/offline with remote host active, disconnect/revoke/failover cases, cross-identity denial, actual remote job/approval. Don't claim 24/7 SLA without supported deployment and operations.
**Suggested PR:** feat/secure-remote-runner (may be split into independent major releases for separate consent). **Exit:** secure opt-in remote capability, no local security regression.

## Required test strategy (examples; add actual tests)
| Layer | Cases | Evidence |
| --- | --- | --- |
| Unit | transition matrix; permission digest/idempotency/expiry; schedule DST/missed runs; delegation loops/depth; canonical path; provider-event mapping | deterministic tests with fixtures |
| Transport | handshake schema; partial UTF-8, fragmented JSONL, request correlation, reverse RPC while prompt pending, malformed/large message, cancel timeout/child exit, unknown update | fake subprocess + known protocol fixtures |
| Storage | migration from old schema, foreign keys, transaction rollback, restart, duplicate event/occurrence, backup restore, deletion/FTS boundary | temporary SQLite DB + fault tests |
| Orchestration | two concurrent tasks, one prompt/session, waiting approvals, dependency failure, rate limit/backoff, uncertain replay, group mention fan-out | integration harness + optional approved two real calls |
| Git | separate worktrees, base SHA, conflicts/dirty worktree, wrong remote, denied push, owner confirmation, cleanup | disposable local repo; approved real PR test separate |
| Desktop | onboarding, folder picker, real chat/permissions, stop, history, app close/background, sleep/wake, accessibility, long names/RTL, native menu, clean install | Playwright/Electron plus actual Apple Silicon run |
| Browser/MCP/OS | untrusted origin/IPC, sandbox flags, profile/leases, deny external submit, unsafe MCP manifest, TCC denied/revoked, verified isolation escape tests | local fixture site/server; actual Mac checks separate |
| Provider | installed path/version, login, prompt/stream, approval, cancellation, resume, config, actual optional features | opt-in real Kimi smoke; sanitized logs |
| Packaging | lockfile install, production build, app launch, SHA-256, signature/notary status, updater verification | macOS arm64 CI plus real supported Mac |
Do not substitute fake engine output for real provider or live app evidence.

## CI and quality gates
After scaffold create scripts `lint`, `typecheck`, `test`, `build`, actual integration and packaging commands, then run in CI. Prefer minimal, documented commands and pinned dependencies. Verify native rebuilds on actual runner arch; if GitHub-hosted architecture unavailable, mark arm64 check blocked and use authorized local/runner check. CI does not require Kimi credentials; live smoke runs locally on authorized owner Mac or opt-in secure environment, separate from default workflow. No tests hitting production work repos, real messages, payments or third-party write APIs without explicit authorization. Record exact test command, exit status, machine/version, result and remaining gaps. A failing test is not optional just because feature looks functional.

## Definition of release readiness
All R2 implemented requirements observable or clearly disabled with owner-approved scope exception; no unresolved critical security or data loss issues; real installed CLI smoke and real user-device DMG install; critical regression and negative tests; clean Git tree, verified CI, dependency/license review, changelog and recovery/user instructions. Security/OS/signing blockers cannot be waived by relabeling them as passed. Use prerelease `v0.x` until verified release. Keep the feature matrix updated with actual acceptance evidence.
