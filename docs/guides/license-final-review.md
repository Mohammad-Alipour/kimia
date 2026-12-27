# Final Apache-2.0 License Review (Applied by Owner Approval)

Language: **English** · Related: [License Recommendation](license-recommendation.md), [Third-Party Notices](../../THIRD_PARTY_NOTICES.md), [Public Release Checklist](public-release-checklist.md)

**Status (2026-12-27): APPROVED AND APPLIED by project owner.** `LICENSE` (verbatim Apache-2.0 LF text, sha256 `50e6751797c50dedd75ef1b8a0d9e42f5f8472e9fbce91f34718e9f97b0c780a`), `NOTICE`, `package.json` `"license": "Apache-2.0"`, READMEs, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md` and `extraResources` bundling of `NOTICE` are updated per the approved plan below.

## 1. Dependency license compatibility (measured now from lockfile + installed packages)

Scanned all **`720` non-link package install paths** in `package-lock.json` and cross-checked installed `node_modules/<pkg>/package.json` license fields:

| Declared license (or license expression) | Install paths |
|---|---|
| `MIT` | 604 |
| `ISC` | 50 |
| `Apache-2.0` | 24 |
| `BSD-2-Clause` | 12 |
| `BSD-3-Clause` | 12 |
| `BlueOak-1.0.0` | 11 |
| `Python-2.0` | 1 |
| `CC-BY-4.0` | 1 |
| `WTFPL OR ISC` | 1 |
| `WTFPL` | 1 |
| `0BSD` | 1 |
| `(MIT OR CC0-1.0)` | 1 |
| `(WTFPL OR MIT)` | 1 |

- **Copyleft / source-available scan:** **0** packages with `GPL`, `AGPL`, `LGPL`, `SSPL`, `PolyForm` or `Commons Clause` identifiers.
- **Special non-MIT/ISC/Apache items checked individually:**
  - `argparse` (`Python-2.0`): permissive OSI-approved license, compatible with Apache-2.0 redistribution (preserve license notice).
  - `caniuse-lite` (`CC-BY-4.0`): browser compatibility data used in build tooling, not linked as executable code; attribution notice suffices (already listed via notices / build tooling notes).
  - Dual-license / public-domain packages (`sanitize-filename` `WTFPL OR ISC` → choose ISC; `type-fest` `(MIT OR CC0-1.0)` → choose MIT; `utf8-byte-length` `(WTFPL OR MIT)` → choose MIT; `truncate-utf8-bytes` `WTFPL` → public-domain dedication compatible with Apache-2.0): all compatible when the permissive option is chosen.
- **Runtime engine compatibility:** official Kimi Code CLI is **not bundled or redistributed** by Kimia — users install the official CLI separately (MIT-licensed CLI, used via documented `kimi acp` subprocess and official OAuth login). External CLI license therefore imposes no conflict on Kimia's source license.
- **Conclusion on compatibility:** **Apache License 2.0 is fully compatible with all runtime and build dependencies.**

## 2. Code, artwork, trademark and third-party notices ownership review

- **Source code ownership:** repository source code is authored within this project for the project owner (**Mohammad Alipour**, confirmed via `gh api user` name `Mohammad Alipour`). Scanned `apps/desktop/src`, `packages/`, `native/` and `scripts/` for third-party copyright headers / SPDX headers — **no copied third-party source headers** found.
- **Clean-room UI policy honored:** OpenBot Desktop (PolyForm Noncommercial 1.0.0) public architecture docs were consulted only — **no OpenBot source code, assets, translations or UI pixels** are included. No Grok Bot, Cursor, Kimi Code or Moonshot logos/marks are used as project marks. `THIRD_PARTY_NOTICES.md` documents these facts.
- **Logo & graphic assets:** selected logo #03 (`assets/brand/kimia-icon-dark.png`, `kimia-icon-light.png` and derived `resources/icon.icns`, `resources/icons/*` and tray template assets) are original project artwork supplied and approved by the owner. Project code is distinct from these marks.
- **Trademark note (Apache-2.0 §6):** Apache-2.0 licenses copyright in code but **does not grant trademark rights** in names or logos. The license + `NOTICE` setup below explicitly keeps the Kimia name/logo trademark rights with the owner while open-sourcing code.
- **Fonts:** desktop app bundles **no font files** (uses system font stack), so no font redistribution license obligations arise in desktop packages (Vazirmatn/OFL in handoff assets belongs to the separate website project).
- **Bundled third-party license texts verified inside built `.app`:**
  - `Contents/Resources/LICENSE.electron.txt` — Electron MIT license (present).
  - `Contents/Resources/LICENSES.chromium.html` — Chromium/Blink third-party licenses (present).
  - `Contents/Resources/THIRD_PARTY_NOTICES.md` — project third-party notices (shipped via `extraResources` in `electron-builder.yml`; updated in this commit).
- **`THIRD_PARTY_NOTICES.md` corrections already applied (metadata accuracy only, not license selection):**
  - ACP SDK license file path corrected to `node_modules/@agentclientprotocol/sdk/LICENSE` (verified Apache-2.0 text; `LICENSE-APACHE` did not exist and `NOTICE` file does not exist in ACP SDK package).
  - Verified runtime dependency versions/licenses: ACP SDK `1.9.0` (Apache-2.0), Electron `45.8.2` (MIT + Chromium notices), `@modelcontextprotocol/sdk` `1.32.3` (MIT), `react`/`react-dom` `19.3.1` (MIT), `zod` `3.25.76` (MIT), `croner` `9.1.0` (MIT), `semver` `7.8.6` (ISC), `yauzl` `3.4.0` (MIT), `lucide-react` `0.468.0` (ISC), `react-markdown` `9.1.0` (MIT), `remark-gfm` `4.0.1` (MIT).

## 3. Exact changes prepared (applied ONLY after owner's explicit approval)

When the owner confirms **"apply Apache-2.0"**, apply this exact coherent set in one small commit **before tagging the release** (so `package.json` inside `app.asar` and `release.yml` metadata reflect the chosen license):

1. **Add `LICENSE`:** verbatim official Apache License Version 2.0, January 2004 text (exact canonical text available locally in `node_modules/@agentclientprotocol/sdk/LICENSE` — 10,783 bytes — verified header `Apache License / Version 2.0, January 2004`; no custom modifications).
2. **Add `NOTICE`** at repository root (and optionally list in `extraResources` so it ships next to `THIRD_PARTY_NOTICES.md` inside `.app`):
   ```text
   Kimia
   Copyright (c) 2026 Mohammad Alipour

   Licensed under the Apache License, Version 2.0 (the "License"); you may not use
   this file except in compliance with the License. You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software distributed
   under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR
   CONDITIONS OF ANY KIND, either express or implied.

   Third-party components and attribution notices are listed in THIRD_PARTY_NOTICES.md.
   In particular, @agentclientprotocol/sdk is licensed under the Apache License 2.0
   (Zed Industries / Agent Client Protocol contributors).

   Trademark notice: This license does not grant permission to use the trade names,
   trademarks, service marks or product names of the Licensor, including the name
   "Kimia" and the Kimia logo artwork, except as required for reasonable and customary
   use in describing the origin of the work and reproducing the content of this NOTICE
   file (Apache License 2.0, Section 6). "Kimi" and "Kimi Code" are trademarks of their
   respective owner (Moonshot AI); Kimia is an independent, unofficial project.
   ```
3. **`package.json`:** change `"license": "UNLICENSED"` → `"license": "Apache-2.0"` (keep `"author": "Mohammad Alipour"` and internal `"name": "kimi-bot"` unchanged for compatibility).
4. **`THIRD_PARTY_NOTICES.md`:** update the "License (status pending owner confirmation)" bullet to:
   `- **License:** Apache License 2.0 (\`LICENSE\` in repository root). Copyright (c) 2026 Mohammad Alipour. Brand name "Kimia" and logo #03 trademark rights are retained by the owner (Apache-2.0 §6).`
   (and reference `NOTICE` alongside `LICENSE`).
5. **`README.md` and `README.fa.md` License section:** replace the `UNLICENSED` paragraph with Apache-2.0 licensing statement linking `LICENSE` and `NOTICE` (and keep the non-affiliation note: Kimia brand/logo are project marks, "Kimi"/"Kimi Code" belong to Moonshot AI, independent unofficial project). Add a `License` line to the docs table pointing to `LICENSE` and `NOTICE`.
6. **`CONTRIBUTING.md` ground rule 1 & 5:** replace `"select/change the project license"` ground rule (keep owner approval for license *changes*) and replace rule 5 with: project is licensed under Apache-2.0; contributions are submitted under Apache-2.0; do not copy non-permissive code/assets and keep `THIRD_PARTY_NOTICES.md` updated.
7. **`CHANGELOG.md`:** add `Changed: Project license set to Apache-2.0 by owner approval with LICENSE, NOTICE and updated attribution` under `[0.3.0]`.
8. **Rebuild & re-verify final packages after applying license:** because `package.json` is packed inside `app.asar` (and optionally `NOTICE` in `Resources`), rebuild arm64/x64 DMG/ZIP from the new commit and re-run preflight/signing so shipped `app.asar` contains `"license": "Apache-2.0"`.

## 4. Approval record

Owner explicitly approved Apache-2.0 on 2026-12-27 and instructed merging PR #2 then PR #3 with Merge Commit. Original approval options kept below for audit context:

Reply with one of:
- **"تأیید می‌کنم مجوز Apache-2.0 اعمال شود"** (or "apply Apache-2.0") — then items in section 3 are applied in one small commit on `feat/kimia-release-readiness` and final packages rebuilt from that exact commit.
- Or specify adjustments (e.g. copyright year/name string or keeping trademark text as above).
