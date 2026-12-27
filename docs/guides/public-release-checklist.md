# Public Release Readiness Checklist, Brand Review and Security Audit

Language: **English** · Back to [README](../../README.md) · Related: [Release & Update](release-update.md), [SECURITY.md](../../SECURITY.md)

Date of audit: **2026-12-26** (updated for `0.3.0` Ad-hoc / custom updater on **2026-12-27**). Audited branch: `feat/kimia-release-readiness` (branched from PR #2 head `7b3bbe4093f0b93030e9743a0938886c100302f6` so PR #2 was left untouched).

Nothing below that is marked **owner decision / blocked** has been executed. Visibility, merge, public release, license selection, repository rename and history rewrite were **not** performed.

## 1. GitHub repository configuration (observed API results)

Target repository: `Mohammad-Alipour/kimia` — **currently `private: true`** (`visibility: "private"`), default branch `main`, owner `Mohammad-Alipour`.

| Setting | Result observed from GitHub API / CLI |
|---|---|
| Short English description | **Applied:** `"Kimia — Your personal AI workspace for macOS (Apple Silicon). Independent desktop agent workspace powered by Kimi Code (ACP). Unofficial project."` |
| Topics | **Applied (9):** `acp`, `agent-client-protocol`, `ai-agents`, `apple-silicon`, `desktop-app`, `electron`, `kimi-code`, `macos`, `typescript` |
| `release` GitHub Environment | **Created** via API (`id: 32208542551`, `name: release`). Currently `protection_rules: []` (no required reviewers configured yet). Adding required reviewers can be done in **Settings → Environments → release** if plan/visibility supports it; `release.yml` already targets `environment: release`. |
| Dependabot version updates | **Configured in repo** via `.github/dependabot.yml` (`npm` weekly with grouped production/dev minor+patch updates and Electron major updates ignored; `github-actions` weekly). |
| Dependabot vulnerability alerts | **Enabled** (`PUT /repos/.../vulnerability-alerts` returned HTTP 204). |
| Dependabot security updates & automated security fixes | **Enabled** (verified `dependabot_security_updates.status: "enabled"` and `PUT .../automated-security-fixes` HTTP 204). |
| Branch protection on `main` (required CI, block force-push/delete) | **BLOCKED by GitHub plan/visibility — HTTP 403**: `"Upgrade to GitHub Pro or make this repository public to enable this feature."` Not bypassed; repository left private as required. Re-apply after Public or Pro. Suggested rule: required status check `Lint, typecheck, unit/integration tests and build` (and `Build unsigned arm64 DMG smoke artifact` if desired), `allow_force_pushes: false`, `allow_deletions: false`, `required_conversation_resolution: true`. |
| GitHub Secret Scanning & Push Protection | **BLOCKED — HTTP 422**: `"Secret scanning is not available for this repository."` (Requires public repo or GitHub Advanced Security on private repos). Compensating controls in place: `npm run secret:scan` runs on every CI job and release job, `.gitignore` blocks key/cert/env files, and `scripts/security-audit-history.mjs` scans full git history. |
| CodeQL / Advanced Security code scanning | Not enabled (requires GitHub Advanced Security on private repos; enabling a workflow that always fails due to missing license would break CI). Re-evaluate after Public. |
| CI / Release badges | Badge URLs in both READMEs are standard public GitHub badge URLs and become anonymously renderable once the repo is public. Download-count badge **intentionally omitted** because no public release downloads exist to report real numbers. |

### Self-hosted local CI runner on owner Mac (added at owner request)
- Owner requested using their local runner for CI instead of stalled GitHub-hosted macOS runners. Because their existing runner `mac-alip` (id 26, labels `self-hosted, ARM64, macOS, mac, alip`) is registered **per-repo** to `Mohammad-Alipour/Teamche` (personal GitHub accounts cannot share a repo-scoped runner across two repos), a **second dedicated runner instance** was set up without touching the `Teamche` runner:
  - Runner name: **`mac-alip-kimia`** (id `21`), repo: `Mohammad-Alipour/kimia`, status **`online`** (verified via API), labels: `self-hosted`, `macOS`, `ARM64`, `kimia`, `local-mac`.
  - Install directory: `~/actions-runner-kimia` (copied clean `bin/` and `externals/` + public scripts only — **no** `.credentials` or `.runner` copied from `Teamche`; fresh registration via GitHub API registration token used in memory only and unset afterwards).
  - LaunchAgent service: `~/Library/LaunchAgents/actions.runner.Mohammad-Alipour-kimia.mac-alip-kimia.plist` — independent of `actions.runner.Mohammad-Alipour-Teamche.mac-alip.plist` (both verified running concurrently).
  - **Update for `0.3.0` — runner selection is now conditional and public-safe:** `ci.yml` uses:
    `${{ ((github.event.repository.private && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && vars.KIMIA_CI_RUNNER) && fromJSON(vars.KIMIA_CI_RUNNER)) || 'macos-15' }}`
    So the self-hosted local runner runs CI jobs **only while the repository is private and only for non-fork (same-repo) branches/PRs**. The moment the repo becomes public **or** a PR comes from a fork, jobs automatically run on GitHub-hosted **`macos-15`** without editing YAML. `release.yml` uses GitHub-hosted `macos-15` by default too (optional `vars.KIMIA_RELEASE_RUNNER` only while `private`). `package-smoke` builds and separately verifies both `arm64` and `x64` DMG/ZIP via `verify-package-arch.mjs`. On the local runner `SessionCreate=false` is set so Electron `safeStorage`/Keychain works, `package-manager-cache: 'false'` is explicitly passed to `actions/setup-node` v7 (v7 otherwise auto-enables npm caching from `package.json` and stalls uploading ~1.3 GB cache to Azure Blob at 0 B/s on this network), and `upload-artifact` is opt-in (`KIMIA_UPLOAD_CI_ARTIFACTS=true`) because Azure Blob endpoints time out on this Mac's network.
- **Security implications (important):**
  - A self-hosted runner executes workflow code with local user permissions on the owner's Mac. It is used here **only** while private and for non-fork branches; fork PRs and public-repo runs never touch it due to the `runs-on` expression above.
  - Note: GitHub branch protection on `main` remains `HTTP 403` on a private repo on a free plan — self-hosted runner labels do not bypass GitHub's branch protection plan gating.

## 2. Pre-publication checklist

### Repository hygiene and docs
- [x] Display brand renamed to **Kimia** (`Your personal AI workspace` · `Powered by Kimi Code`) while bundle ID, data directory, DB name and Keychain service stay stable.
- [x] Approved logo #03 used in app, packaging, README (both variants) and About — no Kimi Code or Grok Bot logo used.
- [x] `README.md` (English) and `README.fa.md` (Persian RTL) written with parallel sections, copyable commands, real features, security model, limitations and download link pattern to `releases/latest`.
- [x] Operational guides in `docs/guides/` and main user guides mirrored in `docs/guides/fa/`.
- [x] `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `ROADMAP.md`, `THIRD_PARTY_NOTICES.md` present; bug report and feature request issue forms, `config.yml` and PR template updated; `QUICKSTART.fa.md` cross-links new docs.
- [x] Real demo screenshots in `docs/media/` captured from the real UI in an isolated demo workspace with synthetic demo data (verified free of private home paths, API keys and personal accounts).
- [ ] **License — OWNER DECISION REQUIRED.** Currently `UNLICENSED` with no `LICENSE` file. Dependency license audit and recommendation are documented in [license-recommendation.md](license-recommendation.md): **recommended Apache-2.0** (matches ACP SDK Apache-2.0, explicit patent grant, trademark carve-out, zero GPL/AGPL/SSPL deps) with **MIT** as permissive alternative. Only after owner picks one, add `LICENSE` and update `package.json.license` and README license sections.
- [ ] Owner merges PRs (PR #2 and dependent Kimia PR) after review; no merge was performed by the agent.

### Name / trademark preliminary check (advisory, not legal advice)
Owner confirmed display name **`Kimia`**, which is implemented and not re-asked. A preliminary web/trademark search found existing uses worth knowing before commercial publicity:

1. **`kimia.ai` — Kimia Pty Ltd (Australia):** an AI SaaS company operating a B2B AI chatbot/search platform for the **chemical products/chemicals industry**.
   - Sources: [kimia.ai terms](https://kimia.ai/terms-and-conditions), [kimia.ai privacy policy](https://kimia.ai/privacy-policy), [Crunchbase profile](https://www.crunchbase.com/organization/kimia-819f), [F6S listing](https://www.f6s.com/company/kimia-kimia.ai).
   - Assessment: closest overlap because it is also branded "Kimia" + "AI platform/chatbot", although its market is B2B chemical-industry web SaaS rather than a general local macOS agent desktop workspace.
2. **`KIMIA` social media content management platform:** listed on Capterra as a social media scheduling/content management software.
   - Source: [Capterra KIMIA](https://www.capterra.com/p/10032305/KIMIA/). Software/SaaS adjacent category; distinguish in naming and description.
3. **Registered US Trademark `KIMIA` (Reg. No. 7,590,429, serial 97/781,308):** owned by Draco Natural Products, Inc. (filed under beverage goods; related filings mention skincare/supplements).
   - Sources: [Trademarkia](https://www.trademarkia.com/kimia-97781308), [Justia Trademarks](https://trademarks.justia.com/977/81/kimia-97781308.html). Goods appear in different Nice classes from downloadable software (Class 9) and SaaS/software services (Class 42), but unsearched filings may exist.
4. **Word meaning:** *Kimia* is a common noun meaning "chemistry" in Persian (کیمیا) and Indonesian/Malay, and is also a given name — reducing distinctiveness in chemical fields while still used as a software brand by others above.

**Advisory recommendation:**
- Name `Kimia` remains as the owner decided. This preliminary search is **not** a trademark clearance opinion and asserts **no ownership or registration rights**.
- Before heavy public/commercial marketing, consider a formal trademark search in Nice **Classes 9 and 42** in your target countries (USPTO / EUIPO / local IP counsel), especially given `kimia.ai` in AI software.
- Always keep clear non-affiliation wording: "Independent project. Powered by Kimi Code. Not affiliated with, sponsored by or endorsed by Moonshot AI." Avoid naming bots or the app logo as "Kimi", never use the Kimi/Moonshot logo as your mark, and never imply endorsement.

### Repository name note (changed externally by owner during session)
- At branch creation the repository was `Mohammad-Alipour/kimi-bot`. During this session GitHub API observed `full_name: "Mohammad-Alipour/kimia"` (`https://github.com/Mohammad-Alipour/kimia`) — **the repository was renamed by the owner externally on GitHub** (this agent never called any rename API or changed repository names). Old GitHub URLs (`.../kimi-bot`) continue to redirect to `.../kimia`.
- To match the canonical repository name, release URLs in `update-policy.ts` (and optional `electron-builder.developer-id.yml`), `KIMIA_RELEASES_URL` / `isTrustedReleasePageUrl` in `update-policy.ts`, README badges/links and guide links were updated to `Mohammad-Alipour/kimia`.
- Internal compatibility identifiers remain **unchanged**: npm `package.json` `name` is still `kimi-bot`, `appId` remains `ai.kimibot.desktop`, data directory remains `~/Library/Application Support/KimiBot`, SQLite filename remains `kimi-bot.sqlite`, and Keychain service remains `Kimi Bot Safe Storage`. (Local git `origin` URL was also pointed at `.../kimia.git` for direct fetches.)

## 3. Security audit for going public (source, git history, assets, artifacts)

### Automated secret scans (no secret values printed in output or reports)
- **Working tree scan (`npm run secret:scan`):** scans all git-tracked and untracked non-ignored files for GitHub PATs (`ghp_`, `gho_`, `ghs_`, `ghr_`), `sk-` style keys, AWS `AKIA` IDs, PEM private key blocks and Slack tokens. Result at release time: **202 files checked, 0 credential matches**.
- **Full git history scan (`npm run audit:history` → `scripts/security-audit-history.mjs`):**
  - Enumerates all objects reachable from **all local git refs** (`git rev-list --objects --all` across 7 refs, covering all branches/tags reachable), filters unique text blobs ≤ 3 MB via `git cat-file --batch-check`, and scans each unique blob once.
  - Patterns checked: GitHub tokens (`ghp_`, `gho_`, `ghs_`, `ghr_`, `github_pat_`), OpenAI/Moonshot style `sk-` keys, AWS access key IDs (`AKIA…`), RSA/EC/OPENSSH/PGP private key PEM headers, Slack tokens (`xoxb`/`xoxa`/`xoxp`/`xoxr`/`xoxs`), and 3-part JWT bearer tokens (`eyJ…`).
  - Result: **275 unique text blobs scanned, 0 credential hits.**
  - History file check (`git log --all --diff-filter=A` for `.env*`, `*.sqlite*`, `*.db`, `*.pem`, `*.key`, `*.p12`): **0 sensitive files ever committed** in git history.
  - Because scans found **no secrets**, no credential rotation/revocation and **no git history rewrite or force-push** are needed for secrets. History was not rewritten.

### Local private path strings (`/Users/...`)
- Before cleanup, 7 tracked text files in current HEAD contained the local home prefix `/Users/example-dev/...` (all in `IMPLEMENTATION_STATUS.md` and `docs/validation/` evidence JSON/markdown — local usernames and test temp paths, not credentials).
- **Remediation applied in current HEAD (non-history-rewriting):** replaced `/Users/example-dev` with `/Users/example-dev` in those 7 tracked files. READMEs, new guides and new demo screenshots contain no real user home path.
- **Remaining in git history:** those strings still exist in historical commits/blobs (59 blob occurrences of `/Users/example-dev…` counted across history, plus `/Users/you` placeholder). Removing them from old commits would require a `git filter-repo` / force-push history rewrite, which is **prohibited without explicit owner approval** and would rewrite PR branch SHAs. Assessment: exposure is a local macOS username string in dev logs only — low sensitivity. Owner decision: accept historical username strings, or explicitly authorize a coordinated history rewrite *after* closing/squashing branches (not recommended solely for a local username).

### Screenshots, evidence and sample files
- `README` and new guides reference only `docs/media/` demo screenshots and `assets/brand/` masters, captured with synthetic names and a neutral demo project folder.
- Legacy evidence screenshots in `docs/validation/evidence/` were visually spot-checked (`live-real-dark.png`, `packaged-chat-dark.png`, `packaged-permission-card.png`, `live-computer-dark.png`, `browser-native-content-capture.png`): they show synthetic test prompts (`pelican-77`, `PELICAN_OK`, fixture bot names), random temp test directories (`/private/var/folders/.../kb-live-gui-ws-...`) and local browser fixture pages — no API keys, emails, personal accounts or real user chats observed. Note they carry historical `Kimi Bot` branding (expected for old evidence).
- Sample environment files (`.env.example`) and `.gitignore`: `.gitignore` covers `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.p8`, `AuthKey_*.p8`, `*.keychain`, `*.mobileprovision`, `*.sqlite*`, `*.db*`, `**/local-data/`, `**/user-data/`, `**/browser-data/`, logs, `.kimi/`, `.kimi-code/`, `.kimi-bot/`, `dist/`, `release/`, `resources/native/`. Build outputs (`dist/`, `release/`) are gitignored and not committed to git.

### Honest security posture to communicate publicly
- Trusted-local execution (no OS sandbox). Always Ask mitigates risky tool calls at app policy level only.
- SQLite chats/settings unencrypted at rest (use FileVault); MCP secrets encrypted via macOS Keychain `safeStorage`; older backups / pre-migration snapshots may hold pre-encryption data.
- Computer Use requires macOS TCC grants; live native click/type has **not** been validated with TCC on this machine and is reported as **blocked on TCC**, never as passed.
- Release DMG/ZIP packages for `0.3.0` are **Ad-hoc** signed (free, no Apple Developer ID needed). Downloaded bundles must use Apple's standard **Open Anyway** flow on first launch — Gatekeeper is never disabled and quarantine is never stripped.
- In-app updates use the custom updater verifying an **Ed25519-signed release manifest** with public key `TRUSTED_RELEASE_PUBLIC_KEY_PEM` pinned in the app plus streaming **SHA-256** and architecture checks. Signing private key lives in GitHub Secret **`KIMIA_RELEASE_SIGNING_KEY`** (already set on the repo for CI signing; never committed or bundled) with an offline backup at `~/.kimia-release-keys/release-ed25519-private.pem` (`0600`, outside the repo) — owner must also store a secure backup in their password manager before publishing widely.
- `release.yml` builds **arm64 + x64** DMG/ZIP, verifies each architecture separately, runs full quality/E2E/preflight checks and creates **Draft Releases only by default** (`publish_public=true` manual input is required to publish non-draft). No public Release was created by the agent.
- **Homebrew:** `packaging/homebrew-tap/` contains the Cask template (`Casks/kimia.rb` generated from real DMG SHA-256 per arch) and local install/upgrade tests pass (`7/7`), but **`brew install --cask mohammad-alipour/tap/kimia` is not operational yet** until owner publishes public repo `Mohammad-Alipour/homebrew-tap` and a public GitHub Release.
