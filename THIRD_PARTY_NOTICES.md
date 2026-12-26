# Third-Party Notices

Kimia (formerly Kimi Bot) is an independent, unofficial application. It does **not** bundle or redistribute the Kimi Code CLI; users provide their own separately installed official Kimi Code CLI 2.x and complete official OAuth login directly with Kimi Code.

## Project name and artwork
- **Name `Kimia`:** display name chosen and approved by the project owner. This is not a legal clearance or trademark opinion; third-party software/AI uses of the name are summarized in `docs/guides/public-release-checklist.md` for pre-publication review.
- **Logo (design #03):** original geometric terminal-robot icon supplied and approved by the project owner in `assets/brand/kimia-icon-dark.png` and `assets/brand/kimia-icon-light.png`. It is project artwork and does **not** reproduce the Kimi Code logo, Grok Bot logo or OpenBot logo. Owners retain copyright in their commissioned artwork.
- **Third-party brand names:** "Kimi" and "Kimi Code" belong to Moonshot AI. "Grok" / "Grok Bot" and "Cursor" belong to xAI / Cursor as applicable. Mentioned only for interoperability and non-endorsement notices.

## Engine & reference licenses (external / separately installed)
- **Kimi Code CLI** (https://github.com/MoonshotAI/kimi-code) — MIT License, Copyright (c) 2026 Moonshot AI. Used at runtime as an external subprocess (`kimi acp`) via the official Agent Client Protocol; CLI source code and logo are not copied.
- **OpenBot Desktop** — PolyForm Noncommercial 1.0.0. Public architecture docs were consulted only; **no OpenBot Desktop source code, assets, UI pixels, or translations are included**.
- **Grok Bot / Cursor** — public product behavior references only. No logos, marks, text or proprietary artwork used.

## Runtime dependencies (bundled or packaged with the app)
- `electron` 45.8.2 — MIT License (Electron contributors / OpenJS Foundation) plus Chromium/Blink third-party license files bundled inside `Kimia.app/Contents/Frameworks`. Preserve those files when redistributing.
- `electron-updater` 6.8.11 and its runtime dependencies (`builder-util-runtime` MIT, `js-yaml` MIT, `fs-extra` MIT, `lazy-val` MIT, `tiny-typed-emitter` MIT, `semver` ISC, `lodash.isequal` MIT, `lodash.escaperegexp` MIT) — MIT / ISC licenses.
- `@agentclientprotocol/sdk` 1.9.0 — Apache-2.0 (Zed Industries / ACP contributors). License text: http://www.apache.org/licenses/LICENSE-2.0 and in `node_modules/@agentclientprotocol/sdk/LICENSE-APACHE`.
- `@modelcontextprotocol/sdk` 1.32.3 — MIT License.
- `react` / `react-dom` — MIT License (Meta Platforms, Inc.).
- `react-markdown` — MIT License; `remark-gfm` — MIT License.
- `zod` — MIT License (Colin McDonnell).
- `croner` — MIT License.
- `lucide-react` — ISC License (Lucide contributors).
- `@xterm/xterm` and `@xterm/addon-fit` — MIT License (xterm.js contributors).

## Build & development tools (not redistributed inside production runtime logic beyond normal build outputs)
- `electron-builder` (MIT), `esbuild` (MIT), `vite` (MIT), `typescript` (Apache-2.0), `eslint` (MIT), `vitest` (MIT), `playwright-core` (Apache-2.0, tests only), `tsx` (MIT).

Exact installed versions and licenses are recorded in `package-lock.json` and each package's `node_modules/<pkg>/LICENSE*` file.
