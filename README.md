# Kimi Bot — implementation starter kit

**Product name:** Kimi Bot (independent, unofficial application)
**Repository:** `kimi-bot` (Private; owner confirmation required).
**Native deliverable:** `KimiBot-arm64.dmg` containing `Kimi Bot.app`, installed in Applications; normal subsequent use from Finder, Dock, Spotlight or Launchpad without opening Terminal. Signing/notarization required for normal public distribution.
**Target:** macOS Apple Silicon; local-first, persistent AI teammates powered by the installed Kimi Code CLI 2.x.
**Status:** specification and implementation handoff only. No application code, live provider test, or GitHub repository has been created by this kit.

این پکیج برای تحویل مستقیم به Kimi Code آماده شده است. فایل‌ها را داخل یک پوشه خالی استخراج کنید و آن پوشه را در Kimi Code باز کنید. راهنمای فارسی در `QUICKSTART.fa.md` است. پرامپت شروع در `MASTER_PROMPT.md` است.

## Document map (read before implementation)

| File | Purpose |
| --- | --- |
| AGENTS.md | Repository-wide instructions and non-negotiable engineering rules |
| MASTER_PROMPT.md | Paste into Kimi Code to start implementation |
| QUICKSTART.fa.md | Local Mac and GitHub bootstrap instructions |
| docs/01-research.md | Source audit, compatibility, license and reference limitations |
| docs/02-product.md | Functional requirements and release scope |
| docs/03-architecture.md | Architecture, state, deployment and design decisions |
| docs/04-kimi-acp.md | Kimi integration contract and real validation gate |
| docs/05-ui-ux.md | Original desktop UX and interaction specification |
| docs/06-security.md | Threat model, permission boundaries and local-data practices |
| docs/07-delivery.md | Big vertical implementation slices, tests and release gates |
| docs/08-github.md | Repository lifecycle, CI, PR and publishing instructions |
| IMPLEMENTATION_STATUS.md | Durable progress ledger; update after each actual slice |
| .github/ | Issue and pull-request templates |

This kit intentionally does not include application source, pretend integrations, API keys, or copied code/assets from reference products. Build the vertical slices specified in the docs, beginning with a real provider validation.
