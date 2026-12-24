# ADR-0001: npm lockfile, built-in node:sqlite, and esbuild/Vite single-app bundling

Date: 2026-12-24/25
Status: Accepted (evidence-driven)

## Context
Spec starter suggested pnpm, `better-sqlite3` (native module), and a multi-package pnpm workspace layout. On the target machine we observed:

1. `pnpm install` repeatedly stalled during dependency resolution with `ECONNRESET` and `ERR_SOCKET_TIMEOUT` on `registry.npmjs.org` even with `--dns-result-order=ipv4first`, failing to produce `node_modules` over several attempts. Forcing IPv4 and using npm 11.21.3 with `--prefer-online` succeeded deterministically (`NPM_EXIT=0`, `package-lock.json` generated).
2. Node 26.15.1 includes built-in `node:sqlite` (SQLite 3.55.0) with FTS5, WAL, savepoint transactions and async `backup()`. Electron 45.8.2 embeds Node v24.24.0 which also exposes `node:sqlite` (verified directly with `ELECTRON_RUN_AS_NODE=1 electron -e ...`).
3. Official Kimi CLI is not present on PATH after a Kimi Code Desktop-only install; we installed the official native single binary via `https://code.kimi.ai/kimi-code/install.sh` (global mirror matching the logged-in global account, `KIMI_NO_MODIFY_PATH=1`) into `~/.kimi-code/bin/kimi`, verified SHA256 manifest checksum (done by official script) and symlinked `~/.local/bin/kimi`. Version: `2.11.0`, Mach-O arm64. `kimi doctor` OK. No credentials copied; CLI reuses official `~/.kimi-code` OAuth state.

## Decision
- Package manager and lockfile: **npm** with committed `package-lock.json` (`npm ci` reproducibility). Conventional `node_modules` layout also avoids Electron packaging symlink pitfalls.
- Database: **`node:sqlite` (`DatabaseSync`)**, built into Node/Electron. Eliminates native ABI rebuild risk for Electron 45 arm64 and keeps tests running in Node 26 against the exact same driver.
- Bundling: **esbuild** for main (ESM `.mjs`), preload (CJS `.cjs`, external `electron`), and the per-session MCP stdio gateway (`dist/gateway/gateway.mjs`). **Vite 6** for the React renderer. External in main bundle: `electron` and Node built-ins (`node:*`); all pure-JS packages (`zod`, `@agentclientprotocol/sdk`, `@modelcontextprotocol/sdk`, `croner`) are bundled for self-contained startup.
- Single repository package with strict module boundaries (`packages/protocol`, `packages/kimi-adapter`, `packages/storage`, `packages/core`, `packages/tools`, `apps/desktop/src/{main,preload,renderer}`) connected via tsconfig path aliases and bundled by esbuild/Vite. Renderer is typechecked and linted separately and forbidden from importing Node/Electron/core modules.

## Consequences
- No native Node addon compilation; smaller attack surface and reproducible builds.
- `package-lock.json` is the authoritative lockfile. CI uses `npm ci`.
- Kimi CLI remains an external official binary resolved via safe absolute discovery paths (`~/.kimi-code/bin/kimi`, `~/.local/bin/kimi`, `/opt/homebrew/bin/kimi`, `/usr/local/bin/kimi`, PATH entries) plus explicit user override in Settings.
