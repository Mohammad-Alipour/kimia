# Development Guide

Language: **English** · Back to [README](../../README.md) · Contract: [AGENTS.md](../../AGENTS.md), [CONTRIBUTING.md](../../CONTRIBUTING.md)

## Environment and dependencies

- Apple Silicon Mac with Xcode Command Line Tools (`xcode-select --install`, provides `swiftc`, `sips`, `iconutil`, `codesign`, `hdiutil`).
- Node.js `>= 24.15` (CI uses `24.x` via `actions/setup-node`; local development also verified on `v26.15.1`). `node:sqlite` is built into Node 24+ and Electron 45, avoiding native ABI rebuilds.
- npm 11 (`packageManager: "npm@11.21.3"`). npm 11 blocks dependency `postinstall` scripts by default, so Electron and esbuild binaries must be ensured after `npm ci`:

```bash
npm ci --no-audit --no-fund
(cd node_modules/electron && node install.js)
node node_modules/esbuild/install.js
bash scripts/build-cu-helper.sh
node scripts/build-icons.mjs   # optional; regenerates ICNS/PNGs from committed assets/brand masters
```

If npm network calls stall behind IPv6/proxy routes, run with `NODE_OPTIONS="--dns-result-order=ipv4first"`.

## Standard commands

| Command | What it runs |
|---|---|
| `npm run lint` | ESLint (`eslint.config.mjs`) across `packages`, `apps`, `scripts` (zero warnings allowed) |
| `npm run typecheck` | Strict `tsc --noEmit` for main (`tsconfig.main.json`) and renderer (`tsconfig.renderer.json`) |
| `npm test` | Vitest unit + integration suites (`test/unit/**/*.test.ts`, `test/integration/**/*.test.ts`) |
| `npm run build` | esbuild main ESM bundle (`dist/main/index.mjs`, external `electron`, `node:*` (`semver` and `yauzl` pure JS are bundled; `original-fs` is loaded via `createRequire`)), preload CJS (`dist/preload/index.cjs`), stdio gateway (`dist/gateway/gateway.mjs`), Vite React renderer (`dist/renderer/`), copies icon PNG |
| `npm start` / `npm run dev` | Build and launch Electron locally (`electron .`) |
| `npm run test:e2e` | Full build + `scripts/run-e2e.mjs` Playwright Electron suite with test-only ACP fixture (`test/helpers/fake-kimi-cli.mjs`) |
| `npm run smoke:acp` | Live ACP smoke gate against real installed Kimi Code CLI (`scripts/smoke-acp.ts`, uses real quota on tiny fixtures) |
| `npm run dist` | Build + universal Swift helpers + `electron-builder` Ad-hoc arm64 DMG + ZIP (`--publish never`, signed in `after-pack.cjs`) |
| `npm run dist:x64` / `npm run dist:both` | Build Intel `x64` or both architectures DMG + ZIP (Ad-hoc signed) |
| `npm run verify:dist` | `scripts/verify-dmg.sh`: DMG mount, structure, `ai.kimibot.desktop`, icons, `codesign --verify --deep --strict`, exact `lipo` arch, install to `~/Applications/Kimia.app` and LaunchServices launch (`verify-package-arch.mjs` checks each arch separately) |
| `npm run secret:scan` | Working-tree credential pattern scan (`scripts/secret-scan.mjs`) |
| `npm run audit:history` | Full git-history unique-blob credential scan (`scripts/security-audit-history.mjs`) — exits 1 on any hit |

## Test suites and what is real vs fixture

- **Unit tests (`test/unit/`):** pure policies, schemas, IPC contract validation, browser policy, paths/routines, storage helpers, updater/icon release policy (`release-readiness.test.ts`).
- **Integration tests (`test/integration/`):** real `Orchestrator` + SQLite on temp dirs, real ACP subprocess protocol (`fake-kimi-cli.mjs` — test-only fixture speaking real ACP JSON-RPC over stdio), real MCP fixture server over stdio, real OS child processes for Computer Use abort tests (writing real files on disk to prove SIGKILL halts side effects), real `safeStorage` Keychain cipher where available, real mixed-ref secret migration and pre-migration `VACUUM INTO` backups.
- **Electron E2E (`scripts/run-e2e.mjs`):** launches real Electron via `playwright-core`, drives real UI DOM clicks, real approval cards, real xterm PTY, real `WebContentsView` browser against a local HTTP server, MCP key rotation/delete modal, worktree commit scoping, full app quit/relaunch persistence, App Icon Dark/Light/System switching and persistence across restart (using real `nativeTheme` in main), and the custom updater verifying real Ed25519-signed release manifests (`kimia-release.json` + `.sig`) served by a loopback HTTP test server, plus Persian RTL and light/dark theme checks.
- **Live provider checks (not in CI — CI has no Kimi credentials):**
  - `npm run smoke:acp` — real `kimi acp` handshake, login check, prompt/stream, permission reject & allow, cancel, reload/resume.
  - `LIVE_APP_EXECUTABLE="$HOME/Applications/Kimia.app/Contents/MacOS/Kimia" node scripts/verify-live-gui.mjs` — packaged app driven with real Kimi.
  - `LIVE_APP_EXECUTABLE=... node scripts/verify-live-delegation.mjs` — model draft + peer delegation.

## Code conventions and adding features safely

1. **Business logic outside Electron/React:** keep pure policy in `packages/core` or `packages/protocol` (`update-policy.ts` style, zero Electron imports). Main process adapters wire them to `app`, `nativeTheme`, `safeStorage`, `autoUpdater` and `shell`.
2. **IPC contract first:** add method to `IPC_CONTRACT` in `packages/protocol/src/ipc.ts` with Zod `req` schema; add `case` in `apps/desktop/src/main/ipc.ts` `switch`; call via `api()` in renderer. Never accept file paths, URLs for installation/feed, or HTML from renderer without explicit validation and allowlisting.
3. **esbuild externals:** main bundle externalizes `electron` and `node:*`. Pure JS libraries such as `semver` and `yauzl` are bundled into `dist/main/index.mjs`. Do not import Electron-only modules (`updater.ts`, `node:fs`, `node:crypto`) into renderer; `release-manifest.ts` and `update-policy.ts` are pure/shared. `electron-updater` has been removed.
4. **Renderer styling:** reuse CSS custom properties (`--base`, `--side`, `--surface`, `--line`, `--text`, `--muted`, `--blue`, etc.) and existing `.card`, `.btn`, `.input`, `.select`, `.check-row` classes. Keep pure-black dark theme and current layout/UX; verify both 1440×900 and minimum 1024×720 window sizes.
5. **GitHub workflows:** pin third-party actions to full commit SHA + comment. Keep release publishing isolated to `release.yml` (never triggered by PRs).
6. **Commit & PR hygiene:** Conventional Commits, `git diff --check`, no `dist/`, `release/`, `.env` or secrets staged. Never force-push or rewrite history without explicit owner permission. Never merge PRs or publish releases automatically.

## Updating icons or brand assets

Approved masters live at `assets/brand/kimia-icon-dark.png` and `assets/brand/kimia-icon-light.png` (do not replace with Kimi Code or Grok logos). After replacing masters with owner-approved artwork:

```bash
npm run icon   # runs scripts/build-icons.mjs (sips + iconutil only; no external image deps)
```

This regenerates `resources/icon.icns` (Dark default), `resources/icon.png`, `resources/icons/icon-{dark,light}.{icns,png}` and 256px previews in `apps/desktop/public/icons/`. Re-run `npm run build` and package to verify `Contents/Resources/icon.icns` in the bundle.
