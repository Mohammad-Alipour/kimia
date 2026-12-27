# Changelog

All notable changes to this project are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning (`MAJOR.MINOR.PATCH`).
Historical entries refer to the previous product name **Kimi Bot**; starting in `0.2.0` the display brand is **Kimia**.

## [Unreleased]

### Fixed
- Custom updater architecture check now maps `x64` to Mach-O `lipo` architecture `x86_64` in both bundle validation and install helper pre/post-swap checks.
- Guided install reports success only after the new version passes a launch-health handshake after window load; launch failures restore and relaunch the previous version automatically. Standard Gatekeeper quarantine hold is handled as `Open Anyway` pending (`INSTALLED_GATEKEEPER_PENDING`), not treated as a broken install, and Gatekeeper is never bypassed.
- `release.yml` and `verify-release-tag.mjs` now enforce that the built commit (`HEAD` and `github.sha`) equals the release tag commit (local and origin tag refs, annotated-tag peeled commit supported); Draft-only dispatch without an existing tag is supported and targets the exact built commit while non-draft without matching tag fails closed.

### Changed
- CI and Release workflows run exclusively on GitHub-hosted `macos-15` runners; the temporary Kimia self-hosted runner `mac-alip-kimia` was detached from the repository and uninstalled (Teamche runner untouched).

## [0.3.0] - 2026-12-27

### Changed
- **Distribution no longer requires a paid Apple Developer account.** Release packages are signed locally with free **Ad-hoc** signatures (`scripts/after-pack.cjs`, `codesign --verify --deep --strict` checked before DMG/ZIP creation). Standard Gatekeeper handling on first launch is **System Settings → Privacy & Security → Open Anyway** — Kimia never disables Gatekeeper, never strips quarantine attributes and never uses `sudo`.
- **Separate Apple Silicon (`arm64`) and Intel (`x64`) release artifacts:** `Kimia-0.3.0-arm64.{dmg,zip}` and `Kimia-0.3.0-x64.{dmg,zip}`. Native Swift helpers (`kb-pty`, `kb-cu-helper`) are now universal (`arm64` + `x86_64`) so each app bundle carries matching helpers. `npm run dist` (arm64), `npm run dist:x64` and `npm run dist:both` build them.
- **Custom GitHub Releases updater replaces `electron-updater` / Squirrel.Mac** (which refuses non-Developer-ID bundles on macOS). `electron-updater` dependency, `publish` feed config and `app-update.yml` / `latest-mac.yml` reliance were removed.

### Added
- **Cryptographically verified custom updater (`apps/desktop/src/main/updater.ts`):**
  - Checks GitHub Releases on launch and every 4 hours (toggleable), manual **Check for Updates**, and opt-in automatic download (off by default). Stable channel uses `/releases/latest`; opt-in Beta channel (`betaUpdates`) lists releases and selects SemVer pre-releases. Strict SemVer comparison blocks downgrade and equal versions, with `minCurrentVersion` support and no GitHub token in client bundles.
  - Verifies **Ed25519 signature (`kimia-release.json.sig`) over raw bytes of signed manifest `kimia-release.json`** using a public key pinned inside the app (`TRUSTED_RELEASE_PUBLIC_KEY_PEM` and `resources/keys/release-ed25519-public.pem`) *before* JSON parsing or trusting any asset URL/hash. Also cross-checks GitHub API asset size and SHA-256 `digest` when present.
  - Downloads the platform/arch-matched ZIP into `<dataDir>/updates/downloads/` with real byte/percentage progress, SHA-256 verification on stream, 30-second stall timeout, up to 2 automatic retries on transient socket interruptions, cancel/retry, and pre-download disk-space check (`2 × download size + 64 MiB` free space). Partial `.part` files are deleted on failure or cancel; cached archives are reused only after full hash verification.
  - Only HTTPS requests to approved GitHub hosts (`api.github.com`, `github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`) with validated redirects are allowed; loopback HTTP feed override exists only in explicit test mode.
- **Safe ZIP extraction and bundle validation (`update-zip.ts`):** full entry pre-scan with `yauzl` rejecting path traversal (`..`), absolute/drive-letter/backslash paths, NUL bytes, oversized entry counts/total uncompressed bytes, escaping symlinks and special files; files extracted before symlinks via `original-fs` to avoid Electron's asar write interception. Extracted `Kimia.app` is verified for bundle identifier, exact version, `lipo` architecture of executable and helpers, and `codesign --verify --deep --strict` before becoming install-ready.
- **Guided install with race-free work gate, backup and automatic rollback (`update-installer.ts`):** blocks installation during active AI turns, opening/queued jobs, pending approvals or Computer Use leases; enables a maintenance mode that blocks new tasks/messages from starting (`UPDATE_INSTALL_IN_PROGRESS`) while still allowing cancels; creates an online SQLite safety backup; re-checks staged bundle integrity and active work *after* async work right before quitting; quits gracefully (waits up to 120 s in helper, never kills the app); swaps bundles keeping a sibling backup `.app`, verifies post-swap signature/version/arch and **automatically rolls back and relaunches the previous version on failure**; records a one-time `postInstallNotice` and audit event after restart and reopens with the same `--kimia-data-dir` when a custom data directory was in use.
- **Updates UI and bilingual EN / FA (RTL) support:** Settings → About → Updates (and sidebar pill) now shows Current Version, architecture, release version/date/download size/plain-text Release Notes, real progress, Cancel, Retry, Later (snooze per version), Download Update, channel selector (`stable`/`beta`), and **Install Update** only when guided install is truly available. Interface language selector (English default, فارسی RTL) added under Settings → General → Appearance. Dark theme remains pure black (`#000`), light theme supported.
- **Homebrew tap structure and non-conflicting behavior:** `packaging/homebrew-tap/Casks/kimia.rb` (generated from real DMG SHA-256 hashes per architecture by `scripts/update-homebrew-cask.mjs`) and `scripts/verify-homebrew-local.mjs`. Homebrew-managed installations are detected (both standard Caskroom paths and custom `--appdir` Caskroom symlinks), skip internal download/in-place replacement, and offer a working **Copy brew upgrade command** button. Remote `brew install --cask mohammad-alipour/tap/kimia` is **not** claimed operational until a public `homebrew-tap` repository and public release are published by the owner.
- **Release CI and security:** `.github/workflows/release.yml` runs secret/history scans, lint, typecheck, unit/integration tests and Electron E2E, builds arm64 + x64 DMG/ZIP, verifies each architecture separately (`scripts/verify-package-arch.mjs`), generates EN/FA release notes, signs `kimia-release.json` with Ed25519 key from GitHub Secret `KIMIA_RELEASE_SIGNING_KEY`, builds `SHA256SUMS.txt` and `homebrew-kimia.rb`, runs preflight signature/hash verification (`scripts/verify-release-artifacts.mjs`) and creates a **Draft Release by default** (public publish only with explicit `publish_public=true` manual input). Optional future Developer ID signing via `electron-builder.developer-id.yml` and `use_developer_id` input (`KIMIA_ENABLE_DEVELOPER_ID=1`).
- **Self-hosted runner safety:** `ci.yml` and `release.yml` use self-hosted runners only while the repository is private and (for PRs) the branch belongs to the repository itself; public repositories and fork pull requests automatically use GitHub-hosted `macos-15` runners so untrusted public PR code can never execute on the owner's Mac.
- License recommendation and dependency license audit in `docs/guides/license-recommendation.md` (recommendation only — project remains `UNLICENSED` until owner chooses).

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
