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

## Universal AI Connectivity (v0.5.0 — released; branch package version may be newer than latest published release)

Released in `v0.5.0`, Kimia supports a multi-provider AI workspace while keeping built-in Kimi Code (ACP) as default: **14 grouped providers** (OpenAI, Anthropic, Moonshot, Google, Cursor, OpenCode, OpenRouter, DeepSeek, Groq, Mistral, Ollama, LM Studio, GapCode and Custom) support direct API keys without needing a CLI, official OAuth/device/CLI session methods where supported, and local models without an account. Different agents can run on different providers and models simultaneously, with real multi-step workspace tool calling + approval cards for API/local models, Keychain-encrypted keys, explicit confirmation before context or history is transferred to a new provider, and a redesigned minimal Providers page (**Connected**, **Detected on your Mac** read-only grouped scan, **Explore providers**, **Custom provider**). `v0.5.0`, `v0.6.0` and `v0.6.1` are published on GitHub Releases (verified via GitHub Releases on 2027-01-01; `main` package version can be ahead of the latest published Release while its release build runs). Full details, official limitations and verification results: [Universal AI Connectivity guide](docs/guides/universal-ai-connectivity.md).

## What is Kimia?

Kimia is a local-first macOS desktop workspace for persistent AI teammates and agent teams. Instead of starting from a blank terminal every time, you organize bots with persistent roles and instructions, group chats, delegable tasks with git worktrees, reviewed memory, scheduled routines, a sandboxed browser workspace, skills and custom MCP servers — all running through your own authenticated `kimi acp` subprocesses.

**Supported platform today:** macOS with separate **Apple Silicon (`arm64`)** and **Intel (`x64`)** DMG/ZIP builds (native Swift helpers are universal `arm64`+`x86_64`). `arm64` is natively installed, launched and tested on macOS 27.2.1 (Apple M4 Pro). `x64` packages are separately verified for exact `x86_64` slices, bundle id and signature; **native execution on Intel hardware was not tested** (Rosetta is not installed on the test Mac and was not installed via `sudo`). Windows and Linux are not built or supported.

## Screenshots

All screenshots below were captured directly from the **real installed packaged `Kimia.app` (`0.4.0` arm64 build)** running with the real Kimi Code CLI engine in an isolated workspace with no personal account, email, API key or username paths. The Kimia UI is **English-only** (no UI language switcher); Persian and Arabic message content still renders right-aligned RTL in Vazirmatn, and code blocks stay LTR with Wrap and Copy controls.

- Dark workspace with real Markdown table, code block and RTL Persian content: `docs/media/chat-dark-rtl-content.png`
- Pure-black dark chat with English assistant reply: `docs/media/chat-dark.png`
- Light interface theme: `docs/media/chat-light.png`
- Compact Icon Rail toggle (header Toggle Sidebar button, `⌘B` or **View → Toggle Sidebar** switches between full sidebar and the `88px` icon rail, always clear of macOS traffic lights): `docs/media/sidebar-rail.png`
- Sidebar with Pinned Bots character tiles (60px avatars + name captions) and clean 54px Bot list rows: `docs/media/sidebar-pinned-tiles.png`
- Agent Profile (clean tabs, Model/workspace/Access): `docs/media/agent-profile.png`
- Plugins Discover and Installed (real marketplace icons and updates): `docs/media/plugins-discover.png` and `docs/media/plugins-installed-updates.png`
- Appearance → App Icon (Dark / Light / System): `docs/media/app-icon-settings.png`
- Settings → Updates (custom Ed25519 + SHA-256 signed GitHub Releases updater): `docs/media/updates-settings.png`

![Kimia dark workspace with Markdown and RTL Persian content](docs/media/chat-dark-rtl-content.png)

![Kimia Plugins Installed with official icons and available updates](docs/media/plugins-installed-updates.png)

![Kimia Agent Profile in Light theme](docs/media/chat-light.png)

## Current status and release availability

- Each release is packaged as `Kimia.app` inside `Kimia-<version>-arm64.dmg` / `Kimia-<version>-x64.dmg` (plus matching updater `.zip` archives), signed locally with **Ad-hoc** signatures — **no paid Apple Developer ID or notarization required**.
- Release integrity for updates is provided by an **Ed25519-signed manifest (`kimia-release.json` + `.sig`)** verified against a public key pinned in the app, plus **SHA-256** checksums (`SHA256SUMS.txt`). See [Release & Update guide](docs/guides/release-update.md).
- **The latest verified published GitHub Release is [`0.6.1`](https://github.com/Mohammad-Alipour/kimia/releases/tag/v0.6.1)** (checked via GitHub Releases on 2027-01-01; always check [GitHub Releases](https://github.com/Mohammad-Alipour/kimia/releases/latest) rather than `package.json` version on `main`) at [GitHub Releases](https://github.com/Mohammad-Alipour/kimia/releases/latest) and anonymous in-app update checks are live. Releases are built by `release.yml` from an exact verified tag commit on `main` and published with owner approval.
- **License:** **Apache License 2.0** ([`LICENSE`](LICENSE), [`NOTICE`](NOTICE)) with explicit trademark non-grant for the Kimia name and logo. Code is open source; the brand mark remains with the owner.

### Download & verify a Release DMG

Download the DMG for your Mac from **[GitHub Releases](https://github.com/Mohammad-Alipour/kimia/releases)**:

```bash
uname -m   # arm64 -> Kimia-<version>-arm64.dmg ; x86_64 -> Kimia-<version>-x64.dmg
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

### Gatekeeper & Open Anyway (standard Apple flow — never bypass Gatekeeper)

Release DMGs are Ad-hoc signed and **not** notarized. After downloading and verifying checksums, open the DMG, drag **`Kimia.app`** to `Applications` and try launching it once. If macOS shows *"Not Opened"*, click **Done** (not Move to Trash), then go to **System Settings → Privacy & Security → Security** and click **Open Anyway** for `Kimia.app` (authenticate and click **Open**). Gatekeeper remains enabled globally.

**Never** run `sudo spctl --master-disable` or `xattr -dr com.apple.quarantine` / `xattr -cr`. Kimia and its updater never run them.

## Prerequisites

1. **Mac with Apple Silicon (arm64) or Intel (`x86_64`)** (Intel build structure verified; native Intel execution untested on our hardware).
2. **Official Kimi Code CLI 2.x**, installed and signed in. Verified against Kimi Code CLI `2.11.0` via `@agentclientprotocol/sdk` `1.9.0`.
   ```bash
   curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash
   kimi login
   ```
   Or install and authenticate from inside Kimia: **Settings → Providers → Sign in with official Kimi** runs the official `kimi login` device-code flow inside an app terminal and re-checks authentication. Kimia never reads, copies, or rewrites your Kimi tokens or global `~/.kimi-code/config.toml`.
3. Only to build from source: **Node.js >= 24.15** (`engines` in `package.json`), **npm 11**, and **Xcode Command Line Tools** (`xcode-select --install`, needed for `swiftc`, `sips`, `iconutil`, and `codesign`).

## Installation and quick start

### Option A — From a Release DMG (official release)

1. Download `Kimia-<version>-arm64.dmg` (Apple Silicon) or `Kimia-<version>-x64.dmg` (Intel), verify `SHA256SUMS.txt`, open the DMG and drag **`Kimia.app`** to **`/Applications`** (or `~/Applications`).
2. Launch `Kimia.app`. If macOS blocks first launch, use **System Settings → Privacy & Security → Open Anyway** as described above — never disable Gatekeeper.
3. Open **Settings → Providers** and confirm Kimi Code CLI is detected and authenticated (or click **Sign in with official Kimi**).
4. Pick or create a workspace project folder, create a bot, and start chatting.

### Homebrew (official tap — operational)

The public tap [`mohammad-alipour/tap`](https://github.com/Mohammad-Alipour/homebrew-tap) is live and its Cask carries per-architecture SHA-256 hashes:

```bash
brew install --cask mohammad-alipour/tap/kimia
# Upgrade an existing Homebrew install:
brew upgrade --cask mohammad-alipour/tap/kimia
```

Homebrew marks Cask downloads with macOS `quarantine`, so on first launch use **System Settings → Privacy & Security → Open Anyway** (Gatekeeper stays enabled). Kimia detects Homebrew-managed bundles automatically (`Homebrew-managed` badge in **Settings → Updates**) and disables internal in-place replacement so Homebrew and the app never conflict.

### Option B — Build and run from source (Apple Silicon)

```bash
git clone https://github.com/Mohammad-Alipour/kimia.git
cd kimia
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

Build Ad-hoc signed DMG + updater ZIP packages locally and verify/install into `~/Applications/Kimia.app`:

```bash
npm run dist          # arm64 DMG + ZIP (Ad-hoc signed in scripts/after-pack.cjs)
npm run dist:x64      # Intel x64 DMG + ZIP
npm run dist:both     # both architectures
npm run verify:dist   # verifies arm64, bundle id, codesign, icons, installs and launches via LaunchServices
```

`npm run dist` uses `identity: null` in `electron-builder.yml`, applies free **Ad-hoc** signing with `codesign --force --deep --sign -` in `scripts/after-pack.cjs`, verifies `codesign --verify --deep --strict`, and runs with `--publish never` — no upload and no Apple Developer certificate needed.

## Upgrading from `0.3.1` to `0.4.0` or from older `Kimi Bot` / Kimia builds

Upgrading from `0.3.1` to `0.4.0` (verified end-to-end with real packaged `0.3.1` and `0.4.0` bundles in an isolated data directory) preserves all conversations, agents, projects/workspaces, memory, skills, custom MCP servers, settings and Keychain-encrypted secrets. Earlier preview builds that had Persian UI enabled are automatically switched to English UI (`settings.language` migrated to `'en'`) while Persian messages themselves remain intact and right-aligned.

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
- **English-only UI with full RTL/multilingual content support:** all pages, menus, tooltips, native macOS menus, Tray menu, dialogs and system notifications are English (no language switcher; legacy Persian UI setting auto-migrates to English). Persian/Arabic user and model messages auto-align RTL in Vazirmatn with `dir="auto"` bidi handling; code blocks, inline code, terminal and file paths stay LTR.
- **Sidebar toggle to Compact Icon Rail:** the chat header Toggle Sidebar button, `⌘B` or **View → Toggle Sidebar** collapses the full sidebar into the compact `88px` Icon Rail and restores your exact previous width with a short animated transition (disabled in Reduced Motion). The sidebar column stays visible, so controls never overlap macOS traffic-light buttons; rail icons sit below the traffic lights and `Hide Sidebar` / `Show Sidebar` tooltips follow the current state.
- **Plugins marketplace, Skills & MCP Servers:** unified **Plugins** page (`Discover`, `Installed`, `Skills`, `MCP Servers`) backed by the official local `kimi web` server. Real marketplace catalog (Cloudflare, Supabase, Superpowers, Chrome DevTools MCP, Kimi plugins and more), official icons with safe SVG sanitization, SHA-256 pinned install confirmation, enable/disable, and **Installed-tab Update buttons** when the marketplace version is newer. Full details: [Plugins, Skills & MCP guide](docs/guides/plugins-skills-mcp.md).
- **Skills & MCP managers (advanced):** staged skill imports with explicit approval and symlink scope management; custom stdio/HTTP MCP servers with trust confirmation, API key rotation/deletion, and Keychain-backed encryption (`safeStorage`). Live MCP scopes and tokens are revoked when scopes change or servers are disabled.
- **Tasks, delegation, git & worktrees:** durable tasks, dependency DAG, review/accept flow, bounded sub-agent fan-out and depth, worktree-isolated commits and draft PRs via `gh` with explicit confirmation.
- **Memory, routines & terminal:** reviewed/confirmed memory with SQLite FTS5, cron-scheduled routines (`croner`) with concurrency/missed-run policies while the Mac is awake, integrated xterm PTY terminal backed by a native helper.
- **Computer Use (opt-in, target-locked):** macOS Accessibility + Screen Recording consent, explicit lease per target window, per-action window/owner/bounds checks, in-flight helper process abort on Stop / Emergency Stop / lease expiry / window change. Native physical input requires user-granted macOS TCC permissions (not auto-granted; unverified without TCC on this machine).
- **Lifecycle & safety tools:** Emergency Stop revoking gateway tokens, browser leases, CU leases and active turns; sanitized diagnostics export; online SQLite backups with dry-run restore; background tray mode (while Mac is awake).
- **App Icon picker & updater UI:** Dock icon **Dark / Light / System** independent of UI theme, and **Settings → Updates** with real check/download progress via Kimia's custom Ed25519-verified updater (see below).

## Update system reality on macOS (custom updater, no Apple Developer ID needed)

- Uses Kimia's own `AppUpdateManager` (not `electron-updater`/Squirrel.Mac) fetching **GitHub Releases** of `Mohammad-Alipour/kimia`. Stable channel uses `releases/latest`; opt-in **Update Channel = Beta** (`betaUpdates`) offers SemVer pre-releases. Downgrade and equal versions are never offered or installed.
- Verifies an **Ed25519 signature** over the signed manifest `kimia-release.json` (public key embedded in app; private key only in GitHub Secret `KIMIA_RELEASE_SIGNING_KEY` and offline owner backup), then checks **SHA-256** of the downloaded ZIP on stream. Only approved HTTPS GitHub hosts and validated redirects are allowed. No GitHub token is ever bundled.
- Shows current version, new version, publish date, download size and plain-text Release Notes; real download progress, **Cancel**, **Retry** (plus up to 2 automatic retries on transient socket drops), **Later** (snooze per version), channel selector, and pre-download disk-space check. Automatic checks run after launch and every 4 hours (toggleable); **automatic download is off by default** and **install/restart never runs without user confirmation**.
- **Guided install with safety gates and rollback:** refuses while any AI turn is active/opening, job is queued, approval is pending or Computer Use lease exists. Enters maintenance mode blocking new tasks/messages during install, writes an online SQLite backup, **re-checks bundle integrity and active work after async steps** (anti-race), quits gracefully (helper waits up to 120 s and never kills the app), swaps bundles with a sibling backup, verifies post-swap signature/version/arch and **automatically rolls back and relaunches the previous version on failure**. Safe ZIP extraction blocks path traversal and escaping symlinks.
- **Data & Keychain:** bundle id (`ai.kimibot.desktop`), data dir (`~/Library/Application Support/KimiBot`) and Keychain service (`Kimi Bot Safe Storage`) stay unchanged, preserving chats, sessions, projects, settings, auth, MCP servers/keys, Skills and agents. Because Ad-hoc CDHASH changes on rebuild, macOS Keychain **may show a one-time prompt** asking to allow the updated binary to use `Kimi Bot Safe Storage` — choose **Always Allow** only if you trust/verified that update. Details in the [Release & Update guide](docs/guides/release-update.md).
- **Homebrew non-conflict:** Homebrew installs (including custom `--appdir` Caskroom symlinks) lock internal replacement (`installMode: 'homebrew-managed'`) and offer a working **Copy brew upgrade command** button.
- **Public release feed:** anonymous update checks read `https://api.github.com/repos/Mohammad-Alipour/kimia/releases/latest` and never embed a GitHub token; network failures or rate limits show a clear error with Retry.

## Permissions and security model (read before use)

- **Trusted local execution — not an OS sandbox.** Kimia runs Kimi Code CLI processes under your macOS user account. Always Ask reduces accidental or unauthorized tool calls inside the app workflow, but it is not a kernel or VM boundary. Do not point an agent at secrets or untrusted repositories expecting OS isolation.
- Kimia sets `0700` permissions on its data directory and `0600` on sensitive files/backups. SQLite databases and ordinary settings are **not** encrypted at rest (rely on macOS FileVault); MCP secret values are encrypted with Electron `safeStorage` (macOS Keychain) and only `secret-ref:` references are stored in SQLite rows.
- Browser pages run in a sandboxed Chromium `WebContentsView` with Node integration disabled and no Kimia IPC bridge. Agent browser actions require explicit agent browser scope and tab lease plus per-action approval for click/type.
- Older plaintext MCP backups created **before** encrypted migration are not auto-deleted; create a fresh backup and remove old backups after verifying migration. Pre-migration snapshots (`backups/pre-migrate-*.sqlite`) likewise contain the pre-migration database contents.
- See [Security & privacy guide](docs/guides/security-privacy.md) and [SECURITY.md](SECURITY.md).

## Brief architecture

- `packages/protocol` — Zod schemas, DTO types, `IPC_CONTRACT` and pure update/icon policy helpers (no Electron dependency).
- `packages/kimi-adapter` — Kimi CLI discovery, minimal child environment (strips `*_KEY`/`*_TOKEN` secrets from tool environments), ACP `ndJsonStream` transport and per-session runtime pool.
- `packages/storage` — `node:sqlite` WAL database, transactional migrations with pre-migration backups, FTS5, repositories.
- `packages/core` — `Orchestrator`, `TurnEngine` scheduler, approvals, scoped team MCP gateway (Unix socket + per-session bearer tokens), tasks/worktrees, memory, routines, browser policy, MCP secret encryption/migration.
- `apps/desktop` — Electron main (`index.ts`, `browser.ts`, `updater.ts`, `kimi-plugins.ts`, `app-icon.ts`, `secrets.ts`), typed preload bridge, React + Vite renderer with pure-black (`#000000`) dark theme, English-only UI chrome and Vazirmatn-backed RTL content.
- `native/` — universal Swift PTY helper (`kb-pty`), target-locked Computer Use helper (`kb-cu-helper`) and native Speech recognition helper (`kb-speech`).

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
| Plugins, Skills & MCP | [docs/guides/plugins-skills-mcp.md](docs/guides/plugins-skills-mcp.md) | [فارسی](docs/guides/fa/plugins-skills-mcp.md) |
| 0.4.0 Release Notes (candidate, not published) | [docs/releases/RELEASE_NOTES_0.4.0.md](docs/releases/RELEASE_NOTES_0.4.0.md) | — |
| Release & Auto Update | [docs/guides/release-update.md](docs/guides/release-update.md) | [فارسی](docs/guides/fa/release-update.md) |
| Troubleshooting & limits | [docs/guides/troubleshooting.md](docs/guides/troubleshooting.md) | [فارسی](docs/guides/fa/troubleshooting.md) |
| Public-release readiness checklist | [docs/guides/public-release-checklist.md](docs/guides/public-release-checklist.md) | — |
| License (Apache-2.0) & notices | [`LICENSE`](LICENSE) · [`NOTICE`](NOTICE) · [attributions](THIRD_PARTY_NOTICES.md) | — |
| Public release runbook & GitHub protection | [docs/guides/public-release-runbook.md](docs/guides/public-release-runbook.md) | — |
| Homebrew tap structure | [packaging/homebrew-tap/README.md](packaging/homebrew-tap/README.md) | — |

## Contributing, issues and roadmap

- [CONTRIBUTING.md](CONTRIBUTING.md) — development workflow, conventions, and PR rules (never merge or release without owner approval).
- [Bug report](https://github.com/Mohammad-Alipour/kimia/issues/new?template=bug_report.yml) / [Feature request](https://github.com/Mohammad-Alipour/kimia/issues/new?template=feature_request.yml) — use GitHub issue forms (once repo is public).
- [SECURITY.md](SECURITY.md) — private vulnerability reporting; never open public issues for vulnerabilities.
- [ROADMAP.md](ROADMAP.md), [CHANGELOG.md](CHANGELOG.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) (live verification ledger).

## License

**Licensed under the [Apache License 2.0](LICENSE)** — Copyright (c) 2026 Mohammad Alipour (see also [`NOTICE`](NOTICE)). You may use, modify and redistribute the code under Apache-2.0 terms, including its patent grant and license/notice preservation requirements. **Trademark notice (Apache-2.0 §6):** this license does not grant rights to use the **Kimia** name or logo #03 artwork except to describe the origin of the work. Kimia is an independent, unofficial project: "Kimi" and "Kimi Code" belong to Moonshot AI and no endorsement is implied. Third-party component licenses and attributions are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) (ACP SDK Apache-2.0, Electron MIT/Chromium notices, React MIT, etc.). The license audit behind this choice is recorded in [Final Apache-2.0 Review](docs/guides/license-final-review.md).
