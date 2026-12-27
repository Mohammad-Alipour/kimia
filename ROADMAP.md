# Kimia Roadmap

This roadmap reflects real remaining gaps from `IMPLEMENTATION_STATUS.md` and the release-readiness review. Nothing listed under "Planned" is claimed as implemented today, and roadmap items are not release commitments.

## Shipped / verified in current `0.3.0` line (local verification; public release still gated)

- Real Kimi Code CLI `2.x` ACP integration (`2.11.0` verified): handshake, official login flow, streaming, permission allow/reject, cancel, resume/recovery.
- Persistent bots, direct/group chats, `@mention` delegation, Tech Lead group coordination, tasks/DAG/worktrees and draft PR confirmation.
- Always Ask policy enforcement (`default` and `plan` only), exact-content and active-turn approval binding, once-only digest consumption, audit log.
- Scoped team MCP gateway with per-session bearer tokens, immediate revocation on scope disable/MCP disable, encrypted MCP secrets in Keychain via `safeStorage`, rotation/deletion, legacy and mixed plaintext+ref migration.
- Browser workspace with agent tab leases and approval gating on `browser_click` and `browser_type` (including non-submit typing).
- Skills staging/approval, memory FTS with confirmation states, cron routines with bounded retry/cooldown/run duration, PTY terminal.
- Opt-in target-locked Computer Use lease and helper lifecycle (abort on Stop/Emergency Stop/expiry/replacement/permission loss). Physical native click/type still requires user TCC grants.
- Display rebrand to **Kimia**, approved logo #03 with standard ICNS bundles, independent **App Icon Dark/Light/System** picker, custom Ed25519 + SHA-256 GitHub Releases updater with race-free maintenance gate, pre-update SQLite backup and guided install/rollback, Ad-hoc signing (no Apple Developer ID required) with separate `arm64` and `x64` DMG/ZIP packages and universal Swift helpers, English + Persian (RTL) UI language support, Homebrew Cask/tap structure with non-conflicting Homebrew-managed detection, Draft-first release CI with safe self-hosted-to-GitHub-hosted runner isolation, and pre-migration SQLite backups.

## Near term — owner decisions and release prerequisites (not blockers inside code, require external authorization)

1. ~~License choice~~ *(completed 2026-12-27: Apache License 2.0 applied by owner decision with `LICENSE` and `NOTICE`; Kimia brand/trademark rights retained).*
2. **Repository visibility, branch protection and release environment protection** — after owner approval to make the repository public, apply the prepared branch protection rules, required CI checks, `release` environment required reviewers and branch restrictions and enable GitHub secret scanning / push protection per `docs/guides/public-release-runbook.md`.
3. **Public release and Homebrew tap publication (owner authorization)** — explicitly approve merging PRs (`#2` and `#3`), making `Mohammad-Alipour/kimia` public (CI/release automatically switch to GitHub-hosted `macos-15` runners), publishing tag `v0.3.0` and its reviewed Release. Only after a public Release and a separately published public `Mohammad-Alipour/homebrew-tap` repository exist does `brew install --cask mohammad-alipour/tap/kimia` become operational.
4. **Optional Apple Developer ID certificate (not required for release)** — only if smoother Gatekeeper first-launch and stable Team ID Keychain ACLs are desired later: add `CSC_LINK`, `CSC_KEY_PASSWORD` and App Store Connect credentials to GitHub Secrets and run Release with `use_developer_id: true` (`electron-builder.developer-id.yml` is already wired).

## Medium term — real functional gaps tracked in `IMPLEMENTATION_STATUS.md`

- **Computer Use physical validation with TCC:** run live native click/type/scroll tests on an owner-authorized test Mac with Accessibility and Screen Recording granted to Kimia (currently blocked on TCC in CI/local verification).
- **`ENG-06` (context-usage header widget):** persist a clean context usage indicator in the main chat header if supported by negotiated ACP capabilities, without fabricating token counts.
- **`AUT-04` (screen-action teaching):** expand browser workflow recording from click/input workflow replay to a more complete teaching/redaction UX.
- **Pre-public release brand review:** confirm name clearance for `Kimia` (existing third-party AI software uses of the name are documented in `docs/guides/public-release-checklist.md`) and decide whether to rename the repository (currently intentionally kept `Mohammad-Alipour/kimia` for link and update-feed stability).
- **Native Intel (`x64`) runtime verification on Intel hardware:** `x64` DMG/ZIP builds are built and verified structurally per architecture (`lipo`, bundle id, Ad-hoc `codesign`), and universal Swift helpers include `x86_64`. Running the `x64` app natively on an Intel Mac (or Rosetta on a test machine) is still pending real execution evidence. Windows (NSIS) and Linux packages are also future work only after real pipelines and tests exist.

## Longer term / optional (explicitly not started)

- **`SEC-03` — OS-level sandboxing:** real process sandbox profiles (`sandbox-exec` or stronger container/VM isolation) to harden trusted-local execution. Currently not implemented and not claimed.
- **`REM-01`–`REM-03` — remote execution and collaboration:** optional remote runner, additional ACP-compatible model providers (with their own official auth, never cookie scraping), and team/collaboration features. Requires separate design and owner scope approval.
