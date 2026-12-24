# 08 — GitHub repository and delivery contract

## Owner decision
The owner has chosen **Private**. The actual GitHub owner still must be confirmed on the Mac at execution time. Repository name: `kimi-bot`. Do not create a repo in any preconnected or organizational account until the user confirms the exact `OWNER/kimi-bot`. Do not change visibility to public without a new explicit decision. This package does not create a remote itself.

## Safe bootstrap (run in project root, inspect each step)
1. Verify root, no unrelated git history, no unrelated workspace files; don't run git init over an existing repository or nested worktree.
2. `git status` and `git remote -v` if repository exists; resolve existing origin first. `gh auth status` and `gh api user --jq .login`. If needed ask user to run `gh auth login` via official interactive flow. Never request a token in chat.
3. Display authenticated login, exact intended owner/name, Private visibility, and ask confirmed owner. Do not assume a user/org with similar name is correct.
4. If clean fresh directory and no repo exists, bootstrap locally:
```bash
git init -b main
git status --short
# Review files; secret-scan before staging. Stage only project files.
git add AGENTS.md MASTER_PROMPT.md QUICKSTART.fa.md README.md IMPLEMENTATION_STATUS.md docs .github .gitignore
git diff --cached --check
git diff --cached --stat
git commit -m "docs: bootstrap agent desktop implementation specification"
```
5. After user confirms, verify whether existing repository of same name belongs to right owner; if already exists, inspect default branch and history before any write. Do not reuse/overwrite a non-empty repo. Only if **new** and origin absent:
```bash
# Replace CONFIRMED_OWNER with the exact explicitly confirmed account.
gh repo create CONFIRMED_OWNER/kimi-bot --private --source=. --remote=origin --push
git remote -v
gh repo view CONFIRMED_OWNER/kimi-bot --json nameWithOwner,visibility,url,defaultBranchRef
```
Verify returned owner/visibility and URL. Preserve local work on auth/network failure; do not retry uncertain creation blindly. For an existing verified repo clone/sync carefully, preserve owner's history, no force pushes.
6. If GitHub is unavailable, continue locally with commits; report missing auth/destination. Do not print tokens, signing secrets, private Kimi transcripts or unrelated repository content.

## Git workflow
- Default main protected when supported by plan/settings (owner approval to change protection); feature branches e.g. `feat/desktop-kimi-chat`, `feat/agent-teams-tasks-git`. One coherent PR per major slice, avoid unnecessary micro-PRs. Conventional commit messages, small logical commits within larger slice if helpful.
- Each PR includes requirement IDs/scope, design change, actual evidence, security considerations, screenshots only of disposable demo data, known limitations. Use pull_request_template.md.
- Run tests locally before branch push, inspect git diff, secret scan and git diff --check. Push only verified origin/branch with user's consent as per repo rules. Draft PR for incomplete work, no merge without explicitly granted authority, never force-push, don't commit personal files or signed binaries.
- Use GitHub Issues for big slices, link issue/PR/report; optionally create milestones R0/R1/R2/R3. Create Project board if owner wants it and correct account supports it. Avoid dozens of trivial tickets. Update IMPLEMENTATION_STATUS.md and actual PR links.
- CI on PR and main push after scripts exist: lockfile install, lint/typecheck/test/build; Electron/SQLite native build smoke on verified macOS architecture, packaging only after implementation. Pin actions to trusted revisions, minimal token permissions, no secret access from untrusted fork PRs, don't use dangerous pull_request_target with foreign code. Dependency auditing and secret scan. No auto merge or auto publishing.
- Signing, notarization and publication: later after owner explicitly supplies Apple Developer identity through secure GitHub Actions secrets or local Keychain and approves release. Never print or commit signing material. Versioned GitHub Releases with DMG checksum and separate unsigned development artifact labeling. Verify updater signatures; no untrusted download-based update.
- Release public only with explicit permission, license/brand review, signed/notarized build, safe data policy and verified tests. Until then private repo with no default new project open-source license; preserve third-party notices if permissive code incorporated.

## Pull request / issue acceptance
All acceptance IDs tracked; tests actually run, blocked checks separately identified, no secrets or mock production data, explicit user approvals, no unrelated files, report actual verified GitHub URL only.
