# Contributing

> **UI language & content rule:** Kimia's interface is strictly English-only (no UI language switcher; all labels, tooltips, notifications and errors are English). Do not add UI translation layers. Multilingual **user/model content** (Persian, Arabic, etc.) must keep `dir="auto"` bidi support, Vazirmatn RTL rendering and LTR code/path blocks.
 to Kimia

Thank you for helping improve **Kimia** (`Mohammad-Alipour/kimia`). Kimia is an independent, unofficial macOS desktop workspace powered by the official Kimi Code CLI over ACP.

Please read `AGENTS.md` (the repository engineering and safety contract) and the [Development guide](docs/guides/development.md) before starting work.

## Ground rules

1. **Owner approval for irreversible or external actions.** Never merge a pull request, change repository visibility, rename the repository, change the project license (currently Apache-2.0), delete branches, rewrite history, or publish a public GitHub Release without the explicit approval of the repository owner.
2. **No fake production behavior.** Do not ship mock data, fabricated metrics/progress, dead controls without a truthful explanation, or simulated features labeled as complete in production code paths. Test fixtures are allowed only in `test/` or explicitly labeled demo-capture scripts, never as default production behavior.
3. **Security invariants stay intact:**
   - Always Ask / least privilege by default; only `default` and `plan` permission modes may be enabled; never add auto-YOLO bypasses.
   - Never read, copy, or commit Kimi OAuth tokens, cookies, keychain secrets, private signing certificates, or `.env` files.
   - Never modify global `~/.kimi-code/config.toml` or silently switch to API-key billing.
   - Never disable Gatekeeper checks in scripts/docs as a "fix" for unsigned builds; be honest about signing/notarization status.
   - Do not modify the signed app bundle (`Contents/Resources`, `Info.plist`) at runtime to change icons.
4. **Compatibility identifiers.** Keep `appId` (`ai.kimibot.desktop`), the `userData` path (`~/Library/Application Support/KimiBot`), `kimi-bot.sqlite`, the `Kimi Bot Safe Storage` keychain service pin, and IPC channels stable unless the owner explicitly approves a breaking change.
5. **License discipline (Apache-2.0).** Kimia is licensed under the [Apache License 2.0](LICENSE); by contributing you agree that your contributions are licensed under Apache-2.0 (see `NOTICE` and `THIRD_PARTY_NOTICES.md`). Do not change or replace the project license without explicit owner approval. Do not copy non-permissively licensed UI code or assets (e.g. PolyForm Noncommercial OpenBot Desktop code); preserve third-party licenses and cite upstream licenses in `THIRD_PARTY_NOTICES.md` when reusing permissive code.

## Local setup (macOS Apple Silicon)

- macOS on Apple Silicon, Xcode Command Line Tools (`xcode-select --install`), Node.js `>= 24.15`, npm 11, and official Kimi Code CLI 2.x for live smoke checks (not needed for unit/E2E fixture suites).
- Setup and standard commands:

```bash
npm ci --no-audit --no-fund
(cd node_modules/electron && node install.js)
node node_modules/esbuild/install.js

npm run lint
npm run typecheck
npm test
npm run build
KIMI_BOT_NO_LIVE_PROVIDER=1 npm run test:e2e
npm run secret:scan
node scripts/security-audit-history.mjs
```

## Branch and commit workflow

1. Create a focused feature branch from the appropriate base (coordinate with maintainers if PRs are stacked).
2. Make small, coherent commits with [Conventional Commits](https://www.conventionalcommits.org/) messages in English (`fix(scope): ...`, `feat(scope): ...`, `docs: ...`).
3. Add or update tests for every bug fix and feature (unit/integration in `test/unit` and `test/integration`, and relevant Electron UI E2E in `scripts/run-e2e.mjs`). Prefer real SQLite, real subprocesses and real local HTTP servers over mocks.
4. Run all checks above before pushing, check `git diff --check`, and make sure no generated secrets, screenshots with private paths or large build outputs (`dist/`, `release/`) are committed (`release/` and `dist/` are gitignored).
5. Open a pull request using the PR template, describing actual commands run, observed results and untested/blocked areas honestly.
6. Update `IMPLEMENTATION_STATUS.md` and `CHANGELOG.md` when behavior changes.

## Reporting issues

Use the [Bug report](.github/ISSUE_TEMPLATE/bug_report.yml) or [Feature request](.github/ISSUE_TEMPLATE/feature_request.yml) forms. Report security vulnerabilities privately according to [SECURITY.md](SECURITY.md). By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
