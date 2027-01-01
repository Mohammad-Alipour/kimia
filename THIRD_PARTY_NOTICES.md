# Third-Party Notices

Kimia (formerly Kimi Bot) is an independent, unofficial application. It does **not** bundle or redistribute the Kimi Code CLI; users provide their own separately installed official Kimi Code CLI 2.x and complete official OAuth login directly with Kimi Code.

## Project name, license and artwork
- **License:** **Apache License 2.0** (`LICENSE` and `NOTICE` in repository root, with `NOTICE` also bundled at `Contents/Resources/NOTICE` inside `.app`). Copyright (c) 2026 Mohammad Alipour. Brand name "Kimia" and logo #03 trademark rights are retained by the owner (Apache License 2.0 §6). Full compatibility and ownership audit: `docs/guides/license-final-review.md`.
- **Name `Kimia`:** display name chosen and approved by the project owner. Preliminary brand overlap notes (not a legal opinion) are in `docs/guides/public-release-checklist.md`.
- **Logo (design #03):** original geometric terminal-robot icon supplied and approved by the project owner in `assets/brand/kimia-icon-dark.png` and `assets/brand/kimia-icon-light.png`. Project artwork — does not reproduce the Kimi Code, Grok Bot or OpenBot logo.
- **Third-party brand names:** "Kimi" and "Kimi Code" belong to Moonshot AI; "OpenAI" and "ChatGPT" belong to OpenAI; "Claude" belongs to Anthropic; "Gemini" and "Antigravity" belong to Google; "Cursor" belongs to Anysphere; "Groq", "Mistral AI", "DeepSeek", "OpenRouter", "Ollama", "LM Studio" and "OpenCode" belong to their respective owners. Mentioned only for interoperability and non-endorsement notices.
- **GapCode / GapGPT logo (`apps/desktop/public/providers/gapgpt-icon-v3.png`):** official GapGPT icon served from `https://gapgpt.ir/model_icons/gapgpt-icon-v3.png` (GapCode is GapGPT's coding product). Included solely to identify the GapCode provider and its account options in Kimia's Providers UI (nominative identification; trademark rights belong to GapGPT / aawaat; no endorsement implied).
- **Provider brand marks in Providers UI (`apps/desktop/src/renderer/components/provider-brand-icons.ts`):** SVG path data for OpenAI, Anthropic, Google/Gemini, Moonshot/Kimi, Cursor, OpenRouter, DeepSeek, Mistral, Ollama, LM Studio and OpenCode are derived from [Simple Icons](https://simpleicons.org), released under **CC0 1.0 Universal (public domain dedication, https://creativecommons.org/publicdomain/zero/1.0/)** — no copyright claim over Simple Icons' compiled dataset, and third-party trademarks remain property of their respective owners. Marks are rendered monochrome in a neutral container solely to identify the selected provider/account. Groq, Antigravity and Custom use simple original geometric vector shapes drawn in this project.

## Engine & reference licenses (external / separately installed)
- **Kimi Code CLI** (https://github.com/MoonshotAI/kimi-code) — MIT License, Copyright (c) 2026 Moonshot AI. Used at runtime as an external subprocess (`kimi acp`) via the official Agent Client Protocol; CLI source code and logo are not copied.
- **OpenBot Desktop** — PolyForm Noncommercial 1.0.0. Public architecture docs were consulted only; no OpenBot Desktop source code, assets, UI pixels, or translations are included.
- **Grok Bot / Cursor** — public product behavior references only. No logos, marks, text or proprietary artwork used.

## Runtime dependencies (packaged or loaded by the app)
- `electron` 45.8.2 — MIT License (Electron contributors / OpenJS Foundation) plus Chromium/Blink third-party license files bundled by Electron at `Kimia.app/Contents/Resources/LICENSE.electron.txt` and `Kimia.app/Contents/Resources/LICENSES.chromium.html` (verified present in built bundles; Electron's bundled Squirrel/Mantle/ReactiveObjC frameworks are Electron runtime components). Preserve those files when redistributing.
- `@agentclientprotocol/sdk` 1.9.0 — **Apache-2.0** (Zed Industries / ACP contributors). License text: http://www.apache.org/licenses/LICENSE-2.0 and in `node_modules/@agentclientprotocol/sdk/LICENSE` (Apache-2.0 header verified; package declares `"license": "Apache-2.0"` version `1.9.0`). Apache-2.0 requires preservation of license and any NOTICE where applicable.
- `@modelcontextprotocol/sdk` — MIT License.
- `react` / `react-dom` — MIT License.
- `react-markdown` / `remark-gfm` — MIT License.
- `zod` — MIT License.
- `croner` — MIT License.
- `semver` — ISC License (Isaac Z. Schlueter).
- `yauzl` — MIT License (Josh Wolfe) — used for ZIP entry pre-validation and safe extraction in the custom updater.
- `lucide-react` — ISC License (Lucide contributors).
- **Vazirmatn** (`33.0.3` variable font, bundled locally for Persian UI typography at `dist/renderer/fonts/Vazirmatn-Variable.woff2`) — **SIL Open Font License 1.1** (Copyright 2015 The Vazirmatn Project Authors). Full license text bundled alongside the font as `fonts/OFL-Vazirmatn.txt` and included in source at `apps/desktop/public/fonts/OFL-Vazirmatn.txt`.
- `@xterm/xterm` and `@xterm/addon-fit` — MIT License (xterm.js contributors).

## Build & development tools (not redistributed as app runtime dependencies)
- `electron-builder` (MIT), `esbuild` (MIT), `vite` (MIT), `typescript` (Apache-2.0), `eslint` (MIT), `vitest` (MIT), `playwright-core` (Apache-2.0, tests only), `tsx` (MIT).
- Custom updater replaces `electron-updater` (which was removed from dependencies) and uses Node built-in `crypto` Ed25519 signature verification, SHA-256 hashing and `yauzl` for safe extraction.

Exact versions and license texts are recorded in `package-lock.json` and each package's `node_modules/<pkg>/LICENSE*` file.
