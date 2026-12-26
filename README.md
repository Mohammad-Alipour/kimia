<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/kimia-icon-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/kimia-icon-light.png" />
    <img src="assets/brand/kimia-icon-dark.png" alt="Kimia logo" width="128" height="128" />
  </picture>

  # Kimia

  **Your personal AI workspace** · Powered by Kimi Code

  [![CI](https://github.com/Mohammad-Alipour/kimia/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Mohammad-Alipour/kimia/actions/workflows/ci.yml)
  [![Latest Release](https://img.shields.io/github/v/release/Mohammad-Alipour/kimia)](https://github.com/Mohammad-Alipour/kimia/releases/latest)

  [فارسی (Persian)](README.fa.md) · English
</div>

> **Independent and unofficial:** Kimia is an independent open-source-style local project that runs on top of the separately installed official [Kimi Code CLI](https://moonshotai.github.io/kimi-code/en/) through the official Agent Client Protocol (ACP). Kimia is **not** an official product of, sponsored by, or endorsed by Moonshot AI (Kimi), xAI (Grok Bot), Cursor, or OpenBot. Your execution and model quota come from your own local Kimi Code subscription.

## What is Kimia?

Kimia is a local-first macOS desktop workspace for persistent AI teammates and agent teams. Instead of starting from a blank terminal every time, you organize bots with persistent roles and instructions, group chats, delegable tasks with git worktrees, reviewed memory, scheduled routines, a sandboxed browser workspace, skills and custom MCP servers — all running through your own authenticated `kimi acp` subprocesses.

**Supported platform today:** macOS on **Apple Silicon (arm64)** only. Verified locally on macOS 27.2 (Apple M4 Pro) and in GitHub Actions on a self-hosted Apple Silicon (`arm64`) runner on the maintainer's Mac. Intel Mac, Windows, and Linux builds are **not** built, tested, or claimed as supported.

## Screenshots (demo data)

Screenshots below were captured from the real application UI in an isolated demo workspace with **synthetic demo data and a simulated demo ACP responder** (no real user account, no private paths, no API keys). They illustrate the current interface, not fabricated product metrics.

- Dark workspace, group chat and agent roster: `docs/media/demo-chat-dark.png`
- Light interface theme: `docs/media/demo-chat-light.png`
- Appearance → App Icon (Dark / Light / System): `docs/media/demo-app-icon-settings.png`
- Settings → About / Updates and Security settings: `docs/media/demo-updates-settings.png`, `docs/media/demo-security-settings.png`

![Kimia dark workspace](docs/media/demo-chat-dark.png)

## Current status and release availability

- Version `0.2.0` is packaged as `Kimia.app` inside `Kimia-<version>-arm64.dmg` (and an updater `ZIP` for signed releases).
- **No public stable release has been published yet.** Releases are published from tags (`vX.Y.Z`) only after authorized merge and explicit owner approval, with Apple Developer ID signing and notarization required by the release workflow.
- Badge images render publicly once the repository visibility becomes public (it is currently private).

### Download Latest Release

When a signed release is published, download **`Kimia-<version>-arm64.dmg`** from **[GitHub Releases (latest)](https://github.com/Mohammad-Alipour/kimia/releases/latest)**. Compare its SHA-256 checksum with the published `SHA256SUMS.txt`:

```bash
shasum -a 256 Kimia-0.2.0-arm64.dmg
grep "Kimia-0.2.0-arm64.dmg" SHA256SUMS.txt
```

Do not use a DMG built by a third party as an "auto-updating" package: unsigned builds cannot auto-install updates on macOS. See [Release & Update guide](docs/guides/release-update.md).

## Prerequisites

1. **Mac with Apple Silicon (arm64).**
2. **Official Kimi Code CLI 2.x**, installed and signed in. Verified against Kimi Code CLI `2.11.0` via `@agentclientprotocol/sdk` `1.9.0`.
   ```bash
   curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
   kimi login
   ```
   Or install and authenticate from inside Kimia: **Settings → Engine → Sign in with official Kimi** runs the official `kimi login` device-code flow inside an app terminal and re-checks authentication. Kimia never reads, copies, or rewrites your Kimi tokens or global `~/.kimi-code/config.toml`.
3. Only to build from source: **Node.js >= 24.15** (`engines` in `package.json`), **npm 11**, and **Xcode Command Line Tools** (`xcode-select --install`, needed for `swiftc`, `sips`, `iconutil`, and `codesign`).

## Installation and quick start

### Option A — From a Release DMG (once published)

1. Download `Kimia-<version>-arm64.dmg`, open it, and drag **`Kimia.app`** to **`Applications`**.
2. Launch `Kimia.app`. On a signed and notarized release, macOS Gatekeeper verifies the app normally. If macOS reports an unsigned app, do **not** disable Gatekeeper — use a signed release or build locally for your own testing.
3. Open **Settings → Engine** and confirm Kimi Code CLI is detected and authenticated (or click **Sign in with official Kimi**).
4. Pick or create a workspace project folder, create a bot, and start chatting.

### Option B — Build and run from source (Apple Silicon)

```bash
git clone https://github.com/Mohammad-Alipour/kimia.git
cd kimi-bot
npm ci --no-audit --no-fund

# npm 11 blocks package postinstall scripts by default; ensure binaries exist:
(cd node_modules/electron && node install.js)
node node_modules/esbuild/install.js

npm run lint
npm run typecheck
npm test
npm run build
npm start
```

Build an unsigned local development DMG + updater ZIP and verify/install into `~/Applications/Kimia.app`:

```bash
npm run dist          # writes release/Kimia-<version>-arm64.dmg and .zip (unsigned)
npm run verify:dist   # verifies arm64, bundle id, icons, updater metadata, installs and launches
```

`npm run dist` uses `identity: null` and `--publish never`, so local builds never upload anything and never touch Apple signing certificates.

## Upgrading from Kimi Bot (`0.1.x`) to Kimia (`0.2.0`)

`Kimi Bot` was renamed to **`Kimia`** for display, while internal compatibility identifiers were deliberately kept stable so an upgrade does **not** create a fresh database:

- Bundle identifier stays **`ai.kimibot.desktop`**.
- Local data directory stays **`~/Library/Application Support/KimiBot`** and the SQLite file stays `kimi-bot.sqlite` (settings, chats, drafts, projects, tasks, sessions, permissions, and `secret-ref:` encrypted MCP fields stay in place).
- Keychain service stays **`Kimi Bot Safe Storage`**. Kimia pins Electron's `safeStorage` key before calling `app.setName('Kimia')`, so previously encrypted MCP secrets keep decrypting after the rebrand.
- The app menu, window title, About panel, Dock icon, and DMG display name use **Kimia**.
- Replace `Kimi Bot.app` with `Kimia.app` rather than keeping two app bundles pointing at the same live data directory. Before schema migrations, Kimia writes an automatic `pre-migrate-*.sqlite` snapshot into `<dataDir>/backups/`, and before any automatic update install it writes a safety SQLite backup.

## Real features today

- **Persistent bots & groups:** role templates, custom instructions, avatar seeds, pinning/archiving, direct and multi-agent group chats with `@mention` fan-out and a Tech Lead coordinator flow.
- **Real Kimi Code sessions over ACP:** model and thinking-level selection negotiated from CLI capabilities, streaming deltas, cancel/Stop with real process cleanup, session resume/recovery and multi-session process pool bounded by concurrency settings.
- **Always Ask permission model:** only Default (`default`) and Plan (`plan`) modes are permitted; auto/YOLO modes are rejected by app policy. File writes and non-read-only shell commands require approval cards; approval digests bind to the exact operation, path/content, and active turn, with once-only atomic consume and expiry.
- **Browser workspace & security:** isolated `WebContentsView` tabs without app IPC access, per-agent tab leases, read snapshots, screenshots, workflow recording to draft skills, and **Always Ask gating for both `browser_click` and `browser_type`** (typing without submit is still gated because `input`/`change` events can trigger network side effects).
- **Skills & MCP managers:** staged skill imports with explicit approval and symlink scope management; custom stdio/HTTP MCP servers with trust confirmation, API key rotation/deletion, and Keychain-backed encryption (`safeStorage`). Live MCP scopes and tokens are revoked when scopes change or servers are disabled.
- **Tasks, delegation, git & worktrees:** durable tasks, dependency DAG, review/accept flow, bounded sub-agent fan-out and depth, worktree-isolated commits and draft PRs via `gh` with explicit confirmation.
- **Memory, routines & terminal:** reviewed/confirmed memory with SQLite FTS5, cron-scheduled routines (`croner`) with concurrency/missed-run policies while the Mac is awake, integrated xterm PTY terminal backed by a native helper.
- **Computer Use (opt-in, target-locked):** macOS Accessibility + Screen Recording consent, explicit lease per target window, per-action window/owner/bounds checks, in-flight helper process abort on Stop / Emergency Stop / lease expiry / window change. Native physical input requires user-granted macOS TCC permissions (not auto-granted; unverified without TCC on this machine).
- **Lifecycle & safety tools:** Emergency Stop revoking gateway tokens, browser leases, CU leases and active turns; sanitized diagnostics export; online SQLite backups with dry-run restore; background tray mode (while Mac is awake).
- **App Icon picker & updater UI:** Dock icon **Dark / Light / System** independent of UI theme, and Settings → About → Updates with real check/download progress via `electron-updater` (see limitations below).

## Auto Update reality on macOS

- Uses `electron-updater` (`6.8.11`) with `electron-builder` GitHub Releases provider (`owner: Mohammad-Alipour`, `repo: kimia`, stable channel `latest-mac.yml`, optional `beta` opt-in with `allowDowngrade: false`).
- Automatic checks can run after launch and every 4 hours; automatic download is **off by default** and opt-in; **install and restart never run silently**.
- `Restart & Install` is refused while any agent turn is active/opening, any job is queued, any approval is pending, or a Computer Use lease exists, and creates a pre-update DB backup before restarting on signed builds.
- **Code signing is required by Squirrel.Mac for macOS auto-install.** Unsigned development builds can check feeds and download/verify checksums, but cannot auto-install updates; the UI states this honestly and offers manual DMG download as a transparent fallback.
- **Private repository limitation:** client apps never contain a GitHub token. In-app update checks against GitHub Releases become available to general users after the repository and releases are public. While private, updater checks report a clear "release feed unavailable" status instead of failing silently or embedding a personal token.

## Permissions and security model (read before use)

- **Trusted local execution — not an OS sandbox.** Kimia runs Kimi Code CLI processes under your macOS user account. Always Ask reduces accidental or unauthorized tool calls inside the app workflow, but it is not a kernel or VM boundary. Do not point an agent at secrets or untrusted repositories expecting OS isolation.
- Kimia sets `0700` permissions on its data directory and `0600` on sensitive files/backups. SQLite databases and ordinary settings are **not** encrypted at rest (rely on macOS FileVault); MCP secret values are encrypted with Electron `safeStorage` (macOS Keychain) and only `secret-ref:` references are stored in SQLite rows.
- Browser pages run in a sandboxed Chromium `WebContentsView` with Node integration disabled and no Kimi Bot IPC bridge. Agent browser actions require explicit agent browser scope and tab lease plus per-action approval for click/type.
- Older plaintext MCP backups created **before** encrypted migration are not auto-deleted; create a fresh backup and remove old backups after verifying migration. Pre-migration snapshots (`backups/pre-migrate-*.sqlite`) likewise contain the pre-migration database contents.
- See [Security & privacy guide](docs/guides/security-privacy.md) and [SECURITY.md](SECURITY.md).

## Brief architecture

- `packages/protocol` — Zod schemas, DTO types, `IPC_CONTRACT` and pure update/icon policy helpers (no Electron dependency).
- `packages/kimi-adapter` — Kimi CLI discovery, minimal child environment (strips `*_KEY`/`*_TOKEN` secrets from tool environments), ACP `ndJsonStream` transport and per-session runtime pool.
- `packages/storage` — `node:sqlite` WAL database, transactional migrations with pre-migration backups, FTS5, repositories.
- `packages/core` — `Orchestrator`, `TurnEngine` scheduler, approvals, scoped team MCP gateway (Unix socket + per-session bearer tokens), tasks/worktrees, memory, routines, browser policy, MCP secret encryption/migration.
- `apps/desktop` — Electron main (`index.ts`, `browser.ts`, `updater.ts`, `app-icon.ts`, `secrets.ts`), typed preload bridge, React + Vite renderer with pure-black dark theme and warm-ivory light theme.
- `native/` — Swift PTY helper (`kb-pty`) and target-locked Computer Use helper (`kb-cu-helper`).

Full details: [Architecture](docs/guides/architecture.md) and [docs/03-architecture.md](docs/03-architecture.md).

## Documentation

| Topic | English | فارسی |
|---|---|---|
| Installation & setup | [docs/guides/installation.md](docs/guides/installation.md) | [فارسی](docs/guides/fa/installation.md) |
| Usage guide | [docs/guides/usage.md](docs/guides/usage.md) | [فارسی](docs/guides/fa/usage.md) |
| Settings & App Icon | [docs/guides/settings.md](docs/guides/settings.md) | [فارسی](docs/guides/fa/settings.md) |
| Security & privacy | [docs/guides/security-privacy.md](docs/guides/security-privacy.md) | [فارسی](docs/guides/fa/security-privacy.md) |
| Architecture | [docs/guides/architecture.md](docs/guides/architecture.md) | — |
| Development | [docs/guides/development.md](docs/guides/development.md) | — |
| Release & Auto Update | [docs/guides/release-update.md](docs/guides/release-update.md) | [فارسی](docs/guides/fa/release-update.md) |
| Troubleshooting & limits | [docs/guides/troubleshooting.md](docs/guides/troubleshooting.md) | [فارسی](docs/guides/fa/troubleshooting.md) |
| Public-release readiness checklist | [docs/guides/public-release-checklist.md](docs/guides/public-release-checklist.md) | — |

## Contributing, issues and roadmap

- [CONTRIBUTING.md](CONTRIBUTING.md) — development workflow, conventions, and PR rules (never merge or release without owner approval).
- [Bug report](https://github.com/Mohammad-Alipour/kimia/issues/new?template=bug_report.yml) / [Feature request](https://github.com/Mohammad-Alipour/kimia/issues/new?template=feature_request.yml) — use GitHub issue forms (once repo is public).
- [SECURITY.md](SECURITY.md) — private vulnerability reporting; never open public issues for vulnerabilities.
- [ROADMAP.md](ROADMAP.md), [CHANGELOG.md](CHANGELOG.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) (live verification ledger).

## License

**No software license has been selected yet (`UNLICENSED` in `package.json`).** All rights are reserved to the project owner until a license is explicitly chosen. Common candidate options for the owner to decide are MIT, Apache-2.0, or AGPL-3.0 — none has been applied automatically. Third-party dependency licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The Kimia name/logo (design #03) is project artwork supplied and approved by the owner; "Kimi" and "Kimi Code" names belong to Moonshot AI.
