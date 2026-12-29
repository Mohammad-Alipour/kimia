# Changelog

All notable changes to this project are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and Semantic Versioning (`MAJOR.MINOR.PATCH`).
Historical entries refer to the previous product name **Kimi Bot**; starting in `0.2.0` the display brand is **Kimia**.

## [Unreleased]

### Owner decision (final UI language & Grok-alignment policy)
- **The Kimia interface is English-only.** The Persian UI language option and `Language` settings section are removed; stored or requested `language: 'fa'` is normalized to `'en'` and native macOS menus always render English. Persian **content** (user and assistant messages, composer text, Persian labels/descriptions) renders right-aligned RTL using `dir="auto"` and bidi isolation with bundled Vazirmatn glyphs, while all code blocks and commands stay LTR left-aligned with a non-overlapping header bar (`Wrap` + `Copy`).
- **Grok-aligned palette & geometry with independent Kimia identity** (explicit owner request, 2026-12-29): color tokens and surface metrics are taken from live computed styles of the owner's installed Grok Bot `1.16.0` (`--sand-*` tokens), while keeping Kimia's own name, logo, geometric avatars and original React/CSS code (no Grok proprietary assets, text, icons or pixels copied, and no Grok imagery bundled in the repo).

### Changed (0.4.0 — UI/UX overhaul, pending owner approval — not released)
- **Grok `sand` color tokens (dark & light):**
  - Dark: main chrome `--base: #121212` (`--sand-bg-chrome`), sidebar `--side: #0e0e0e` (`--sand-bg-sidebar`), elevated cards/composer/header pills `--surface: #1f1f1f` (`--sand-bg-elevated`, radius `16px` on cards), primary text `#f5f5f5`, secondary `rgba(245,245,245,0.68)`, tertiary `rgba(245,245,245,0.56)`, primary CTA fill `#f5f5f5` on `#161616`, accent blue `#1372da` / text accent `#71aeff`, switches `#1372da` (`40×24px`), hover/active surfaces `rgba(245,245,245,0.05–0.08)`.
  - Light: main chrome `--base: #fcfcfc` (`#fcfcfc` measured live), sidebar `#f5f5f5`, elevated surfaces `#ffffff`, primary text `#1c1c1c`, accent `#1680f3`, user bubbles `#1680f3`.
  - `BrowserWindow` initial background updated to `#121212`. No gradients, glow or glassmorphism.
- **Grok-style collapsible sidebar (compact rail, not full hide):** `⌘B`, the header panel button and native `View → Toggle Sidebar` toggle between the full `280px` roster sidebar and an `88px` compact rail (Grok measured `87.5px` inner / `88px` outer) with `54×54px` agent avatar tiles (active tile `rgba(245,245,245,0.08)` radius `12px`) and the bottom vertical stack (`expand`, `New Bot +` menu, `Search` (expands and focuses search), `Plugins`, workspace account avatar/menu). State persists in `localStorage` across reload.
- **Pinned agents & New Agent controls preserved:** the earlier New Agent `+` header button and rectangular rounded sidebar search box (surface fill, magnifier, `10px` radius) are preserved. Added a visible `Pinned` section for pinned agents/groups, a quick pin/unpin hover button with accessible label (`Pin agent` / `Unpin agent`) alongside the `⋯` context-menu button (both on an opaque chip so preview text never bleeds through), and pin/unpin persistence verified against SQLite via `agentsList`.
- **Chat header, bubbles, Markdown & composer:**
  - Chat header uses Grok's `60px` bar with centered elevated bot pill (`#1f1f1f`, radius `9999px`) and no heavy bottom divider.
  - Assistant messages render in Grok's soft neutral bubble (`rgba(245,245,245,0.04)` dark, radius `19px`, `15px` prose); user bubbles use Grok's accent blue (`#1372da`, white text, radius `19px`). Bubbles use `dir="auto"` so Persian text aligns right and English left.
  - Restored the owner-preferred full-width capsule composer (`24px` radius, surface `#1f1f1f` dark / `#ffffff` light, hairline ring shadow, `28px` circular `+` button, `15px` input text and `28px` circular send button; disabled send uses a clean neutral surface rather than a washed-out white). English placeholder stays LTR when empty; typed Persian aligns RTL.
  - Code blocks always LTR left-aligned with separate `Wrap` and `Copy` header actions; Markdown tables, inline code and plan/tool/approval cards use consistent elevated tokens and `16px` radii.
- **Settings in the left sidebar (9 real English sections):** `General`, `Appearance`, `Providers`, `Agents`, `Permissions`, `Memory`, `Plugins`, `Updates`, `About` (no language selector, no extra inner sidebar or horizontal tab bar). Rows/cards/labels match Grok's Settings (`22px` semibold section title, muted `12.5px` group labels, `16px` `#1f1f1f` cards with `14px` row labels and `#1372da` `40×24px` switches, `8px` radius active nav items). All real settings (backups, App Icon, providers, permissions, emergency stop, memory, updates, about) remain functional.
- **Standalone Plugins page (official Kimi server):** `Discover` / `Installed` / `Skills` / `MCP Servers` backed by the official local `kimi web` server API with pinned SHA-256/version preview and `confirmed: true` Zod IPC enforcement for install/remove. Styled to match Grok's `Connect apps` marketplace: pill filter chips (`28px` height, active `#f5f5f5` on dark / `#1c1c1c` on light), `40px` search bar and clean `16px` elevated cards with pill Install buttons.
- **Detail panel, menus, dialogs & palette:** right-hand profile panel uses Grok-style centered pill tabs and borderless soft sections; context menus and popovers use `16px` radius with `0.5px` hairline rings; dialogs use `20px` radius; command palette (`⌘K`) rows use `10px` active rows.

### Added / Tests
- Added `plugin-contract.test.ts` and `kimi-plugins.test.ts` (fixture server + real official `kimi web` server lifecycle in an isolated `KIMI_CODE_HOME`, with resilient cleanup retries).
- Expanded E2E to **38 steps** (`scripts/run-e2e.mjs`) with dedicated regression steps for:
  - English-only UI & left LTR sidebar (step 30),
  - `88px` compact rail, New menu, rail search focus, native `Toggle Sidebar`, reload persistence (step 31),
  - Persian content RTL + code LTR non-overlap + Vazirmatn glyphs inside English UI (step 32),
  - Settings-in-sidebar, New Agent menu and deterministic quick-pin/unpin DB persistence (step 34),
  - Full Plugins lifecycle and IPC confirmation schema (steps 35–36),
  - Exact Grok `1.16.0` measured color tokens and geometry in dark and light (`#121212`/`#0e0e0e` chrome, `88px` rail / `54px` tiles, `19px` bubbles, `#1372da` user bubble, `24px` composer, `28px` plus button, `16px` setting cards, `40×24` switches, `#fcfcfc`/`#f5f5f5` light) (step 37).

## [0.3.1] - 2026-12-28

### Fixed
- **Homebrew Cask generator formatting:** `renderCask` now emits the standard Homebrew Cask stanza order (`arch`, `version`, `sha256`, `url`) and multi-line aligned `sha256` values so generated Casks pass `brew style` with zero offenses directly.
- **Documentation accuracy after the public `0.3.0` launch:** corrected stale "repository is private / no public release yet / Homebrew command not operational" notes in README (English & Persian), corrected outdated Squirrel.Mac and "Developer ID required for auto-update" statements in `docs/guides/troubleshooting.md`, fixed the clone folder command (`cd kimia`) and corrected the Persian Option A first-launch steps to match the real Ad-hoc Open Anyway flow. Corrected an outdated pre-approval license note in the `0.3.0` changelog entry (the project is licensed under Apache-2.0).

### Changed
- **Clearer official Release Notes:** `build-release-notes.mjs` now includes a complete English macOS installation guide for Ad-hoc builds (SHA-256 check + System Settings → Privacy & Security → Open Anyway, with Gatekeeper never disabled) and the active Homebrew install command.
- **Repository completeness and maintenance hygiene:** updated `ROADMAP.md` for post-`0.3.0` maintenance and future ideas (roadmap items only, explicitly not implemented), refreshed the Updates screenshot with a capture from the real packaged `0.3.0` build after a live GitHub update check, synced the checked-in Cask to the published `0.3.0` Cask, and enabled GitHub Private Vulnerability Reporting for security reports.

## [0.3.0] - 2026-12-27

### Changed
- **Apache License 2.0 applied (owner approved):** added verbatim `LICENSE`, `NOTICE` (bundled in app `Resources` alongside `THIRD_PARTY_NOTICES.md`), `package.json` `"license": "Apache-2.0"`, and updated README EN/FA, `CONTRIBUTING.md` and `THIRD_PARTY_NOTICES.md` with brand trademark non-grant notice.
- **Free Ad-hoc signing — no Apple Developer ID dependency:** macOS bundles are signed Ad-hoc (`scripts/after-pack.cjs` with `codesign --force --deep --sign -` and verified with `codesign --verify --deep --strict` before DMG/ZIP creation). Standard first-launch flow for downloaded bundles is Apple’s **System Settings → Privacy & Security → Open Anyway** — Gatekeeper is never disabled, quarantine attributes are never stripped and `sudo` is never used. Optional future Developer ID signing is pre-wired in `electron-builder.developer-id.yml` (`use_developer_id` / `KIMIA_ENABLE_DEVELOPER_ID=1`).
- **Separate Apple Silicon (`arm64`) and Intel (`x64`) packages:** `Kimia-<version>-arm64.{dmg,zip}` and `Kimia-<version>-x64.{dmg,zip}` with universal (`arm64` + `x86_64`) native Swift helpers (`kb-pty`, `kb-cu-helper`). Build commands: `npm run dist`, `npm run dist:x64`, `npm run dist:both`.
- **Custom GitHub Releases updater replaces `electron-updater` / Squirrel.Mac:** `electron-updater` dependency removed and stale `app-update.yml` / `latest-mac.yml` files removed from bundle `Resources` before signing. `semver` and `yauzl` added.

### Added
- **Ed25519 + SHA-256 signed update chain:**
  - Release manifest `kimia-release.json` signed with Ed25519 (`kimia-release.json.sig`) and verified with a public key pinned inside the app (`TRUSTED_RELEASE_PUBLIC_KEY_PEM`) over raw bytes **before** JSON parsing. Signing private key lives only in GitHub Secret `KIMIA_RELEASE_SIGNING_KEY` and offline owner backup outside the repo.
  - Streaming **SHA-256** verification of downloaded ZIP into `.part` (partial file deleted on cancel/failure), cross-check with GitHub asset size/digest, HTTPS host/redirect allowlist, strict SemVer anti-downgrade and `minCurrentVersion` checks, CPU-architecture asset matching (`arm64` or `x64`), disk-space preflight (`2 × size + 64 MiB`), 30 s stall timeout and up to 2 automatic socket retries.
  - Checks after launch and every 4 hours (toggleable), manual Check for Updates, opt-in auto-download (off by default), Stable (`releases/latest`) and opt-in Beta channels, real progress, Cancel, Retry, Later (snooze per version) and plain-text release notes. No GitHub token bundled.
- **Safe ZIP extraction and bundle validation:** full entry pre-scan with `yauzl` (rejects traversal, absolute/backslash/drive-letter paths, escaping symlinks, special files and oversized archives), file-first symlink-last extraction via `original-fs`, and staged `.app` verification of bundle id, exact version, `lipo` architecture (`x64` mapped to `x86_64`) and `codesign --verify --deep --strict`.
- **Guided install with launch-health gating, backup retention and safe recovery:**
  - Blocks install during active AI turns, opening/queued jobs, pending approvals or Computer Use leases; maintenance mode blocks new tasks/messages during install while allowing cancel; online SQLite backup before install; re-validates staged bundle and work state after async steps.
  - Success is declared **only after** the new app passes a launch-health handshake written after main window load. Decisions use real execution evidence (boot marker at main entry before DB init + health marker after window load), **never** quarantine xattr presence alone.
  - **Backup retained in Gatekeeper-pending state:** pre-execution holds report distinct `status: "gatekeeper_pending"` (`AWAITING_GATEKEEPER_APPROVAL`), keeping the previous `.app` backup and `pending-install.json` intact. Once the user approves Open Anyway and the new version reaches main window load, `finalizeHealthyInstall` cleans the backup and temp markers and shows confirmation in the same session.
  - **Safe rollback:** if app code executed (boot marker present — even with quarantine present) but failed to reach healthy UI, helper first ensures no new instance is still running (wide `ps` scan, graceful `SIGTERM` only — never `SIGKILL` — and up to 15 s wait; refuses concurrent rollback with `rollback_blocked` / `NEW_VERSION_STILL_RUNNING` if process won't exit) and checks DB schema compatibility via `sqlite3 -readonly` (`schema_migrations` version must not exceed backup-supported schema, otherwise `rollback_blocked` / `SCHEMA_NEWER_THAN_BACKUP` preserving files and data). Restored backup is verified by `codesign` and reopened; one-time `postInstallNotice` and audit event recorded.
- **Updates UI and English / Persian (RTL) localization:** Settings → About → Updates (and sidebar pill) with real conditional buttons only, Homebrew-managed non-conflict panel with working **Copy brew upgrade command** button, and Language selector (English default, فارسی RTL) in General → Appearance. Pure-black dark theme (`#000`) and light theme preserved.
- **Homebrew tap structure:** `packaging/homebrew-tap/Casks/kimia.rb` template and `scripts/update-homebrew-cask.mjs` (`renderCask` / CLI); authoritative per-release `homebrew-kimia.rb` generated from exact release DMG SHA-256 hashes per architecture. Remote `brew install --cask mohammad-alipour/tap/kimia` is **not operational** until public tap repo and public release exist.
- **GitHub-hosted CI/CD and tag-commit binding:** `ci.yml` and `release.yml` run only on GitHub-hosted `macos-15` runners. `release.yml` verifies built commit equals tag commit (local and origin tag refs, annotated tag peeled) and `origin/main` ancestry for non-draft, supports Draft-only dispatch without existing tag targeting the exact commit SHA, signs manifest via `KIMIA_RELEASE_SIGNING_KEY`, builds cask, runs preflight and creates **Draft Releases by default** (public publish only with explicit `publish_public=true`). License audit and Apache-2.0 review in `docs/guides/license-final-review.md` (project licensed under Apache-2.0; owner approval completed before first public release).

### Fixed
- Dependency security updates after owner review of Dependabot advisories: upgraded runtime `zod` to `4.6.6` (first non-vulnerable release; ACP SDK, MCP SDK and `zod-to-json-schema` all declare zod 4 peer support; two-argument `z.record(key, value)` migration preserves exact map schemas) and dev `vitest` to non-major `3.2.7` (patches critical Vitest advisory `<3.2.6`), with targeted npm `overrides` for `tinypool` `2.1.2` (fixes both critical prototype-pollution advisories), build-only `tar` `8.0.2` under `app-builder-lib`/`node-gyp` and `semver` `7.8.6` under `app-builder-lib`. Left remaining loopback-only dev-server moderate advisories documented rather than applying unnecessary Vitest 4 major upgrade; Dependabot PRs not blindly merged.
- Guided install `lipo` arch check no longer rejects `x64` bundles due to comparing `x64` against `x86_64`.
- `THIRD_PARTY_NOTICES.md` corrected to ACP SDK's actual `LICENSE` file and Electron/Chromium license file locations; `bug_report.yml` adds `0.3.x` option.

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
