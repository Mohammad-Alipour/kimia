# Kimia Roadmap

This roadmap reflects real remaining gaps from `IMPLEMENTATION_STATUS.md` and the release-readiness review. Nothing listed under "Planned" is claimed as implemented today, and roadmap items are not release commitments.

## Shipped / verified in current `0.2.0` line (local verification; public release still gated)

- Real Kimi Code CLI `2.x` ACP integration (`2.11.0` verified): handshake, official login flow, streaming, permission allow/reject, cancel, resume/recovery.
- Persistent bots, direct/group chats, `@mention` delegation, Tech Lead group coordination, tasks/DAG/worktrees and draft PR confirmation.
- Always Ask policy enforcement (`default` and `plan` only), exact-content and active-turn approval binding, once-only digest consumption, audit log.
- Scoped team MCP gateway with per-session bearer tokens, immediate revocation on scope disable/MCP disable, encrypted MCP secrets in Keychain via `safeStorage`, rotation/deletion, legacy and mixed plaintext+ref migration.
- Browser workspace with agent tab leases and approval gating on `browser_click` and `browser_type` (including non-submit typing).
- Skills staging/approval, memory FTS with confirmation states, cron routines with bounded retry/cooldown/run duration, PTY terminal.
- Opt-in target-locked Computer Use lease and helper lifecycle (abort on Stop/Emergency Stop/expiry/replacement/permission loss). Physical native click/type still requires user TCC grants.
- Display rebrand to **Kimia**, approved logo #03 with standard ICNS bundles, independent **App Icon Dark/Light/System** picker, `electron-updater` integration with safe-work guard, pre-migration SQLite backups, and separate release CI workflow.

## Near term — owner decisions and release prerequisites (not blockers inside code, require external authorization)

1. **License choice** — owner selects an open-source license (e.g., MIT, Apache-2.0, or AGPL-3.0) or keeps proprietary status, and a matching `LICENSE` file is added only then.
2. **Repository visibility and branch protection** — making the repository public (or upgrading GitHub plan) enables branch protection rules, required CI checks, GitHub secret scanning / push protection, and publicly renderable badges. Enabling required reviewers on the `release` environment also depends on plan/visibility.
3. **Apple Developer ID certificate and CI secrets** — adding `CSC_LINK`, `CSC_KEY_PASSWORD`, and App Store Connect API notarization credentials (or Apple ID app-specific password) into GitHub Actions secrets via GitHub Settings UI, so tag builds are signed, hardened-runtime enabled, notarized, stapled and truly auto-updatable on macOS. Testing signature rejection and a real signed `0.2.0` → `0.2.1` Squirrel auto-install in that environment.
4. **Owner review, merge and first release** — explicit owner approval to merge PRs (`#2` and the dependent Kimia release PR), publish tag `v0.2.0`, and publish the first GitHub Release.

## Medium term — real functional gaps tracked in `IMPLEMENTATION_STATUS.md`

- **Computer Use physical validation with TCC:** run live native click/type/scroll tests on an owner-authorized test Mac with Accessibility and Screen Recording granted to Kimia (currently blocked on TCC in CI/local verification).
- **`ENG-06` (context-usage header widget):** persist a clean context usage indicator in the main chat header if supported by negotiated ACP capabilities, without fabricating token counts.
- **`AUT-04` (screen-action teaching):** expand browser workflow recording from click/input workflow replay to a more complete teaching/redaction UX.
- **Pre-public release brand review:** confirm name clearance for `Kimia` (existing third-party AI software uses of the name are documented in `docs/guides/public-release-checklist.md`) and decide whether to rename the repository (currently intentionally kept `Mohammad-Alipour/kimi-bot` for link and update-feed stability).
- **Updaters on other OS/architectures:** Windows (NSIS) or Linux (AppImage/deb) or Intel macOS builds only after real build pipelines, code signing and CI/E2E tests exist for those platforms. Never claim them as supported beforehand.

## Longer term / optional (explicitly not started)

- **`SEC-03` — OS-level sandboxing:** real process sandbox profiles (`sandbox-exec` or stronger container/VM isolation) to harden trusted-local execution. Currently not implemented and not claimed.
- **`REM-01`–`REM-03` — remote execution and collaboration:** optional remote runner, additional ACP-compatible model providers (with their own official auth, never cookie scraping), and team/collaboration features. Requires separate design and owner scope approval.
