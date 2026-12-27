## Scope
- Why this change and user-visible behavior:
- Affected files / modules:
- Stacked on / depends on (PR #): (state clearly if another open PR is a prerequisite; never merge without owner approval)

## Validation (actual commands and observed results)
- [ ] `npm run lint` and `npm run typecheck` pass
- [ ] `npm test` passes (unit + integration, non-mock SQLite/subprocess where relevant)
- [ ] Relevant Electron E2E (`npm run test:e2e`) and/or packaged checks run; not-run checks stated explicitly below
- [ ] `npm run secret:scan` passes; `git diff --check` clean; no secrets, private paths or unapproved assets committed

Commands and observed counts/environment:

## Security, data and compatibility invariants
- [ ] Preserves Always Ask (`default`/`plan` only), IPC sender & Zod validation, MCP secret encryption and `ai.kimibot.desktop` / data directory / Keychain service continuity
- [ ] No license change or `LICENSE` file without explicit owner approval; no Gatekeeper bypass instructions; no claim of silent unattended auto-install
- [ ] No Merge or public Release performed (both require explicit owner approval)

## Known limitations / untested items
Be explicit: TCC-gated native Computer Use, Apple signing/notarization status, private-repo update feed limits, etc.
