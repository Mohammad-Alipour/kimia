# Third-Party Notices

Kimi Bot is an independent, unofficial application. It does **not** bundle or redistribute the Kimi Code CLI; users provide their own separately installed official Kimi Code CLI 2.x and complete official OAuth login directly with Kimi Code.

## Engine & reference licenses (external / separately installed)
- **Kimi Code CLI** (https://github.com/MoonshotAI/kimi-code) — MIT License, Copyright (c) 2026 Moonshot AI. Used at runtime as an external subprocess (`kimi acp`) via the official Agent Client Protocol; source code not copied.
- **OpenBot Desktop** (openbot-hub/openbot) — PolyForm Noncommercial 1.0.0. Public architecture docs were consulted only; **no OpenBot Desktop source code, assets, UI pixels, or translations are included**.
- **Grok Bot / Cursor** — public product behavior references only. No logos, marks, text or proprietary artwork used.
- **Kimi Code brand** — Kimi and Kimi Code belong to Moonshot AI. The Kimi Bot name/icon is original geometric artwork (three offset arcs around a dot) created for this project and does not reproduce Kimi's mark.

## Runtime dependencies (bundled into build outputs)
- `@agentclientprotocol/sdk` 1.9.0 — Apache-2.0 (Zed Industries / ACP contributors). Apache-2.0 license text: http://www.apache.org/licenses/LICENSE-2.0 and in node_modules/@agentclientprotocol/sdk/LICENSE-APACHE.
- `@modelcontextprotocol/sdk` 1.32.3 — MIT License.
- `react` / `react-dom` 19.3.1 — MIT License (Meta Platforms, Inc.).
- `react-markdown` 9.1.0 — MIT License (Titus Wormer); `remark-gfm` 4.0.1 — MIT License.
- `zod` 3.25.76 — MIT License (Colin McDonnell).
- `croner` 9.1.0 — MIT License (Hexagon / Croner contributors).
- `lucide-react` 0.468.0 — ISC License (Lucide contributors).

## UI & development dependencies
- `@xterm/xterm` 6.0.0, `@xterm/addon-fit` 0.11.0 — MIT License (xterm.js contributors).
- Electron 45.8.2 — MIT License (Electron contributors / OpenJS Foundation) plus Chromium/Blink third-party licenses bundled inside Electron.app.
- electron-builder 26.18.0 — MIT License; esbuild 0.28.2 — MIT License; Vite 6.4.6 — MIT License; Vitest 3.2.4 — MIT License; playwright-core 1.66.1 — Apache-2.0 (test only).

Full license texts for every npm dependency are available via `npm license-check` or directly in each package's `node_modules/<pkg>/LICENSE*` file. Preserve Electron's built-in Chromium license files inside `Kimi Bot.app/Contents/Frameworks` when redistributing.
