# Changelog

All notable changes to this project are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning (`MAJOR.MINOR.PATCH`).
Historical entries refer to the previous product name **Kimi Bot**; starting in `0.2.0` the display brand is **Kimia**.

## [Unreleased]

Nothing yet.

## [0.2.0] - 2026-12-26

### Changed
- **Display rebrand from `Kimi Bot` to `Kimia`** (`Your personal AI workspace` · `Powered by Kimi Code`) across menus, window title, About, onboarding/sidebar label, settings and packaging display name.
- Bundle identity remains `ai.kimibot.desktop`, user data directory remains `~/Library/Application Support/KimiBot`, SQLite filename remains `kimi-bot.sqlite`, and Keychain `safeStorage` service remains `Kimi Bot Safe Storage` (pinned via pre-rename warm-up) so existing data, sessions and encrypted MCP secrets survive upgrade.
- Packaging now outputs `Kimia-<version>-arm64.dmg` (display title `Kimia <version>`) and `Kimia-<version>-arm64.zip` plus `latest-mac.yml` for Squirrel.Mac updates. App executable inside bundle is `Kimia`.

### Added
- Approved logo design #03 (`kimia-icon-dark.png` / `kimia-icon-light.png` masters in `assets/brand/`), standard macOS `.icns` bundles (16–512pt and Retina @2x sizes via `iconutil`), and `scripts/build-icons.mjs`.
- **Settings → General → Appearance → App Icon** picker (`dark` default, `light`, `system`) with previews, persisted setting, immediate Dock updates via `app.dock.setIcon`, `System` following `nativeTheme` appearance changes, and no arbitrary file path accepted from renderer.
- **Auto Update** via `electron-updater` (`6.8.11`) and GitHub Releases provider: manual and scheduled checks (after launch + every 4 hours), opt-in auto-download (off by default), `beta` channel opt-in with `allowDowngrade: false`, real download progress with cancel/retry, sanitized plain-text release notes, loopback-only feed override restricted to test mode, and safe install guard blocking restart while turns, jobs, approvals or Computer Use leases are active. Pre-update SQLite backup before restart on signed builds.
- Settings → About → Updates panel and a dismissible sidebar update-available pill (`Download & Install`, `Later`, progress %, `Cancel`, `Retry`, `Restart & Install`, manual Releases fallback).
- Pre-migration SQLite backups (`VACUUM INTO` snapshots kept at mode `0600`, last 5 retained in `<dataDir>/backups/`) before applying pending schema migrations on existing databases.
- Separate `.github/workflows/release.yml` workflow with tag/version match enforcement, merged-to-`main` ancestry check, concurrency control, `release` environment, fail-closed public release when Apple signing/notarization secrets are missing, and explicit opt-in draft-only unsigned dev test mode. `scripts/verify-release-tag.mjs` and `scripts/build-release-notes.mjs`.
- `.github/dependabot.yml` (npm and GitHub Actions weekly updates, minor/patch groups), `README.fa.md` and operational guides in `docs/guides/` with Persian user guides in `docs/guides/fa/`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `ROADMAP.md`, bug/feature issue forms, and `scripts/security-audit-history.mjs`.

### Fixed (pre-merge code-review items carried into 0.2.0 from PR #2)
- Approved `browser_click` no longer rejected by empty-text hash comparison; approved click executes once, rejected click never fires.
- `browser_type` without submit now always requires approval to prevent `input`/`change` network side effects before user consent.
- Computer Use helper child processes are aborted (`SIGKILL` via `AbortSignal` + 40 ms watchdog) and leases re-checked after every `await` on Stop, Emergency Stop, expiry, replacement and permission loss; Swift type loop re-checks permissions/window/bounds/frontmost app periodically.
- Mixed plaintext + `secret-ref` MCP migration preserves existing references, avoids duplicate blobs, and rolls back failing rows independently without aborting startup.
- Pre-merge hardening from earlier `0.1.x` iterations: exact approval binding to active turn/content/URL/DOM node, MCP key rotation/deletion, plaintext secret migration into Keychain-backed blobs, CU permission revocation and window anchoring, Always Ask enforcement, concurrency slot reservation, and worktree commit isolation.

## [0.1.0] - 2025-12-25

### Added (initial local macOS preview as Kimi Bot)
- Phase 0 real ACP capability proof against Kimi Code CLI 2.11.0 (handshake, login, streaming, permission allow/reject, cancel, session resume).
- Electron desktop app with persistent bots, groups, ACP turn engine, SQLite storage, tasks/delegation/worktrees, memory FTS, routines, sandboxed browser workspace, PTY terminal, skills and MCP managers, opt-in Computer Use bridge, unsigned arm64 DMG packaging and CI on macOS arm64 runners.
