# Open-Source License Recommendation (For Owner Decision)

**Status: APPLIED (2026-12-27).** Owner chose and approved **Apache License 2.0**; `LICENSE` and `NOTICE` are present at repository root and `package.json` is `"Apache-2.0"`. This document remains as the recorded audit and rationale behind that decision.

## 1. Dependency license audit (measured on installed lockfile tree)

We scanned `package-lock.json` `packages` entries and cross-checked installed `node_modules/<pkg>/package.json` `license` fields (720 non-link install paths; re-verified 2026-12-27). Distribution of licenses found:

| License | Package count (install paths) | Notes for compatibility |
|---|---|---|
| `MIT` | 604 | Permissive; compatible with MIT and Apache-2.0. |
| `ISC` | 50 | Permissive (including `semver`, `lucide-react`); compatible with MIT and Apache-2.0. |
| `Apache-2.0` | 24 | Includes official `@agentclientprotocol/sdk` (Apache-2.0, Zed Industries, version `1.9.0`); compatible with Apache-2.0. |
| `BSD-2-Clause` / `BSD-3-Clause` | 24 (12 + 12) | Permissive; compatible with MIT and Apache-2.0 (preserve copyright/license notices). |
| `BlueOak-1.0.0` / `0BSD` | 12 (11 + 1) | Permissive modern/public-domain-equivalent licenses; compatible with Apache-2.0. |
| `Python-2.0` | 1 | `argparse` — permissive license, compatible with Apache-2.0. |
| `CC-BY-4.0` | 1 | `caniuse-lite` — build/compat data only, attribution notice suffices. |
| Public-domain/dual permissive (`WTFPL OR ISC`, `WTFPL`, `(MIT OR CC0-1.0)`, `(WTFPL OR MIT)`) | 4 | Choose permissive option (ISC / MIT / CC0 / public-domain dedication) — all Apache-2.0 compatible. |
| **Total non-link install paths in `package-lock.json`** | **720** | **Zero GPL, AGPL, LGPL, SSPL, PolyForm or source-available copyleft packages.** |

- **Zero GPL, AGPL, LGPL, SSPL, PolyForm or Commons Clause packages** were found in dependencies — neither permissive option triggers copyleft conflict.
- Bundled runtime dependencies of the Electron app (`react`, `react-dom`, `zod`, `croner`, `lucide-react` ISC, `@modelcontextprotocol/sdk` MIT, `react-markdown`/`remark-gfm` MIT, `yauzl` MIT, `semver` ISC) are all MIT/ISC except `@agentclientprotocol/sdk` (Apache-2.0). Electron itself is MIT with bundled Chromium third-party notices already included inside `Kimia.app` (preserve them when redistributing — noted in `THIRD_PARTY_NOTICES.md`).
- Kimia does **not** bundle or redistribute Kimi Code CLI (users install official MIT-licensed CLI separately and log in with their own account). Logo design #03 is original project artwork owned/commissioned by owner.

## 2. Recommended primary option: **Apache-2.0**

Why Apache-2.0 fits Kimia well:

1. **Natural match with ACP SDK:** `@agentclientprotocol/sdk` is already Apache-2.0; keeping the same license avoids mixing license obligations and keeps attribution simple (include `NOTICE`/license preservation for ACP code if any is ever vendored).
2. **Explicit patent grant & retaliation clause:** gives contributors and downstream distributors clearer patent protection than bare MIT.
3. **Trademark clause:** Apache-2.0 explicitly says the license does not grant rights to project trade names or marks — helpful because **Kimia** brand name and logo #03 belong to the owner while code is open. You can open-source code while keeping brand identity protected (still verify name clearance — see `public-release-checklist.md` for the `kimia.ai` overlap note).
4. Commercial-friendly and widely recognized by corporate users.

## 3. Solid alternative: **MIT**

- Simplest, shortest license and maximum familiarity/permissiveness for a desktop utility. Compatible with every license in the dependency audit (when combined with Apache-2.0 dependencies, comply by keeping their LICENSE/NOTICE files, which `THIRD_PARTY_NOTICES.md` and `app.asar`/framework bundles already facilitate — include explicit attribution for Apache-2.0 ACP SDK in redistributed notices).
- Slightly weaker than Apache-2.0 on explicit patent grant and trademark wording.

## 4. Other options (not preferred here)

- **AGPL-3.0 / GPLv3:** copyleft would require derivative works to adopt GPL-family licenses — unnecessary friction for a local developer tool ecosystem and not needed by any current dependency. Not recommended unless owner specifically wants strong copyleft.

## 5. Owner action once decided

1. Tell the agent which license to apply (e.g. `Apache-2.0` or `MIT`).
2. Then and only then: add `LICENSE` (exact official text, copyright holder `Mohammad Alipour` / project copyright line as owner wishes), update `package.json` `"license"`, add `NOTICE` (project copyright + ACP attribution, plus brand trademark non-grant note — Apache-2.0 §6 does not grant trademark rights), update README EN/FA License sections, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md` and `CHANGELOG.md` — full ready-to-apply plan in [license-final-review.md](license-final-review.md).
