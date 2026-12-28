# Public Release Runbook (Prepared — Execution Requires Separate Owner Approvals)

Language: **English** · Related: [Release & Update](release-update.md), [Public Release Checklist](public-release-checklist.md), [Installation](installation.md), [SECURITY.md](../../SECURITY.md)

> **Safety boundary:** This document is prepared configuration and reviewed commands. **Nothing here was executed to make the repository public, delete/replace the existing Draft for publish, create a public tag or publish a Release.** Each phase below stops and requires the owner’s **separate explicit confirmation**.

## Phase 0 — State verified before Public (private phase)

- Project license is **Apache-2.0** (`LICENSE` verbatim official text, `NOTICE` bundled in app `Resources`), recorded in `package.json` and `package-lock.json`.
- PR #2 then PR #3 are merged to `main` via **Merge Commit** (`merge` method — preserves original commit ancestry).
- Repository visibility remains **`private`** and the older Draft Release is **not published**.
- CI and Release workflows run **only on GitHub-hosted `macos-15`** (`runs-on: macos-15` fixed); no self-hosted runner is registered on this repository (`actions/runners` `total_count: 0`).

## Phase 1 — Move and protect Release signing key in `release` Environment

Why: `release.yml` sets `environment: release` on its single job and reads `${{ secrets.KIMIA_RELEASE_SIGNING_KEY }}`. Scoping the key to the **Environment** (instead of repository-wide Actions secret) restricts access to that environment’s jobs and lets required reviewers / branch policies gate its use once public. The workflow never prints the key value and signing scripts never write it to disk in build directories.

### Current verified state (2026-12-27, already applied while Private)

- Signing key `KIMIA_RELEASE_SIGNING_KEY` **is already stored as an Environment secret on `release`** and the repository-level Actions secret was removed after verifying the environment copy (`repo secrets: []`, `release environment secrets: ['KIMIA_RELEASE_SIGNING_KEY']`). Workflow `release.yml` job has `environment: release`, so it reads this environment secret.
- `release` Environment deployment branch policy **is already active** (`protected_branches: false`, `custom_branch_policies: true`, protection rule type `branch_policy`) with allowed branch patterns **`main`** and **`v*`**. Consequence: a `workflow_dispatch` run of `release.yml` triggered on a feature branch cannot read the signing key; runs must target `main` or a `v*` tag (desired release behavior).
- Required reviewers on `release` returned **HTTP 422** on the current private plan (*"Please ensure the billing plan supports the required reviewers protection rule"*); apply on Public below once plan supports it (public repos include required reviewers on GitHub Free). Keep offline backup only at `~/.kimia-release-keys/release-ed25519-private.pem` (`0600`, outside repo) plus password-manager backup before Public.

### Reference / idempotent re-application commands (for key rotation or re-check; never print secret value)

```bash
# Idempotently set environment-scoped secret from local offline 0600 key file (stdin keeps key out of argv/logs)
gh secret set KIMIA_RELEASE_SIGNING_KEY --repo Mohammad-Alipour/kimia --env release < "$HOME/.kimia-release-keys/release-ed25519-private.pem"

# Verify environment secret name present (names/dates only)
gh api repos/Mohammad-Alipour/kimia/environments/release/secrets --jq '[.secrets[].name]'

# Remove repo-level secret only if still present (safe to re-run)
if gh secret list --repo Mohammad-Alipour/kimia | awk '{print $1}' | grep -qx KIMIA_RELEASE_SIGNING_KEY; then
  gh secret delete KIMIA_RELEASE_SIGNING_KEY --repo Mohammad-Alipour/kimia
fi

# Confirm final scope
gh secret list --repo Mohammad-Alipour/kimia
gh api repos/Mohammad-Alipour/kimia/environments/release/secrets --jq '[.secrets[].name]'
```

### Protect `release` Environment required reviewers after Public (plan-dependent; reviewed API schema body)

Official OpenAPI schema for `PUT /repos/{owner}/{repo}/environments/{environment_name}` allows keys `wait_timer`, `prevent_self_review`, `reviewers`, `deployment_branch_policy` (key is **`reviewers`**, not `protection_rules`):

```bash
REPO="Mohammad-Alipour/kimia"
OWNER_ID="$(gh api users/Mohammad-Alipour --jq '.id')"
python3 - "$OWNER_ID" <<'PY' | gh api -X PUT repos/Mohammad-Alipour/kimia/environments/release --input - --jq '{name, protection_rules: [.protection_rules[].type], deployment_branch_policy}'
import json, sys
uid = int(sys.argv[1])
print(json.dumps({
  "reviewers": [{"type": "User", "id": uid}],
  "prevent_self_review": False,
  "deployment_branch_policy": {"protected_branches": False, "custom_branch_policies": True}
}))
PY

# Idempotently ensure branch policies main and v* exist
python3 - <<'PY'
import json, subprocess
api = 'repos/Mohammad-Alipour/kimia/environments/release/deployment-branch-policies'
existing = json.loads(subprocess.check_output(['gh', 'api', api], text=True)).get('branch_policies', [])
pairs = {(b['name'], b.get('type', 'branch')) for b in existing}
# Remove legacy branch-typed 'v*' policy if present (it only matches branches, not tags).
for b in existing:
    if b['name'] == 'v*' and b.get('type', 'branch') == 'branch':
        subprocess.run(['gh', 'api', '-X', 'DELETE', f"{api}/{b['id']}"], check=True)
for name, pol_type in [('main', 'branch'), ('v*', 'tag')]:
    if (name, pol_type) not in pairs:
        subprocess.run(['gh', 'api', '-X', 'POST', api, '-H', 'X-GitHub-Api-Version: 2022-11-28', '-f', f'name={name}', '-f', f'type={pol_type}'], check=True, stdout=subprocess.DEVNULL)
print('branch policies:', sorted(names | {'main', 'v*'}))
PY

gh api repos/Mohammad-Alipour/kimia/environments/release --jq '{name, protection_rules: [.protection_rules[] | .type], deployment_branch_policy}'
```

Note on `prevent_self_review`: keep `false` for a single-maintainer repo so owner can approve their own `release` deployment after review; set `true` only if another trusted reviewer exists.

## Phase 2 — Protect `main` branch (after Public approval)

On the current private free plan, branch protection API returns HTTP 403. After Public is approved and CI has run once on GitHub-hosted runners (so check names exist on the repo):

```bash
gh api -X PUT repos/Mohammad-Alipour/kimia/branches/main/protection --input - --jq '{required_status_checks, enforce_admins, allow_force_pushes, allow_deletions}' <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Lint, typecheck, unit/integration tests and build",
      "Build and verify arm64 and x64 DMG/ZIP packages (Ad-hoc)"
    ]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": null,
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "block_creations": false,
  "required_conversation_resolution": true,
  "lock_branch": false,
  "allow_fork_syncing": false
}
JSON
```

- `contexts` strings above are the exact `jobs.<id>.name` values in `.github/workflows/ci.yml` (checked against the file, not guessed).
- `required_linear_history: false` is intentional because merges use **Merge Commit**.
- `required_pull_request_reviews: null` suits a single-maintainer repository (PRs are still required for feature branches by workflow discipline). If collaborators join, add `"required_pull_request_reviews": {"dismiss_stale_reviews": true, "required_approving_review_count": 1}`.
- `enforce_admins` starts `false` so the owner is never locked out while verifying GitHub-hosted billing/queues; after one full green CI on `main`, set `"enforce_admins": true` via `gh api -X PATCH repos/Mohammad-Alipour/kimia/branches/main/protection/enforce_admins` (or Settings → Branches UI) to make even admins bound by checks.

Enable security scanning & SHA pinning after Public:

```bash
gh api -X PATCH repos/Mohammad-Alipour/kimia --input - --jq '.security_and_analysis' <<'JSON'
{
  "security_and_analysis": {
    "secret_scanning": { "status": "enabled" },
    "secret_scanning_push_protection": { "status": "enabled" }
  }
}
JSON

gh api -X PUT repos/Mohammad-Alipour/kimia/actions/permissions --input - --jq '{enabled, allowed_actions, sha_pinning_required}' <<'JSON'
{
  "enabled": true,
  "allowed_actions": "all",
  "sha_pinning_required": true
}
JSON
```

## Phase 3 — CI on GitHub-hosted runners after Public

1. Confirm repository is public only after separate owner approval, then trigger CI on `main` (or the merge commit before tagging):
   ```bash
   gh workflow run ci.yml --repo Mohammad-Alipour/kimia --ref main
   gh run list --repo Mohammad-Alipour/kimia --workflow ci.yml --limit 3
   ```
2. Do **not** approve fork pull request workflow runs blindly and do **not** re-add `KIMIA_CI_RUNNER` or self-hosted runner labels.
3. Tag `v0.3.0` only on a commit on `origin/main` with passing CI and `package.json` `version == "0.3.0"`, `license == "Apache-2.0"`.

## Phase 4 — Exact tag commit and building packages from exact tag

### Create Git tag on exact merged main commit (separate owner action)

```bash
git fetch origin main
git rev-parse origin/main   # verify this is the merge commit you intend to release
git show origin/main:package.json | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d["version"]=="0.3.0" and d["license"]=="Apache-2.0"; print("version/license OK")'
git show origin/main:LICENSE >/dev/null && git show origin/main:NOTICE >/dev/null

# Tag the exact origin/main commit (annotated tag). Do not force-move existing tags.
TAG_TARGET="$(git rev-parse origin/main)"
git tag -a v0.3.0 "$TAG_TARGET" -m "Kimia v0.3.0"
# Pushing tag triggers release.yml -> creates/updates DRAFT ONLY (never public on push):
git push origin refs/tags/v0.3.0

# Confirm peeled commit of remote tag equals target commit:
git ls-remote --tags origin refs/tags/v0.3.0 'refs/tags/v0.3.0^{}'
```

**Tag push behavior in `release.yml`:** `ALLOW_UNMERGED_DRAFT` is `0` on tag push, so `verify-release-tag.mjs` enforces tag commit == build commit and ancestry in `origin/main`. It builds on GitHub-hosted `macos-15`, signs with Environment `KIMIA_RELEASE_SIGNING_KEY`, verifies preflight and updates the Draft Release `v0.3.0` in place (`--draft`, `--verify-tag`, upload `--clobber` of the exact 9 release files and `gh release edit --tag "$RELEASE_TAG" --target "$GITHUB_SHA" --draft=true`). **It never publishes to public on tag push.**

### Verify the Draft Release was replaced by exact tag build (Draft only — still NOT published)

```bash
TAG=v0.3.0
TAG_SHA="$(git rev-parse refs/tags/v0.3.0^{commit})"
gh release view "$TAG" --repo Mohammad-Alipour/kimia --json tagName,isDraft,targetCommitish,assets --jq '{tagName, isDraft, targetCommitish, assetCount: (.assets|length)}'
# targetCommitish may be tag name on tag-push drafts; verify release's commit via API and asset digests:
gh api repos/Mohammad-Alipour/kimia/releases?per_page=20 --jq --arg t "$TAG" '.[] | select(.tag_name==$t) | {id, draft, prerelease, target_commitish, assets: [.assets[] | {name, size, digest, state}]}'
```

If running a **manual clean local build** from the exact tag instead of GitHub Actions (only on owner instruction):

```bash
set -euo pipefail
TAG=v0.3.0
WT="$(mktemp -d /tmp/kimia-tag-build-XXXXXX)"
git -C "$HOME/Downloads/kimi-bot" worktree add --detach "$WT" "$TAG"
cd "$WT"
export NODE_OPTIONS="--dns-result-order=ipv4first"
npm ci --no-audit --no-fund
node node_modules/esbuild/install.js || true
(cd node_modules/electron && node install.js)
bash scripts/build-cu-helper.sh

# Enforce tag == checked-out commit == origin tag commit and ancestry in origin/main:
GITHUB_EVENT_NAME=push RELEASE_TAG="$TAG" EXPECTED_COMMIT_SHA="$(git rev-parse HEAD)" node scripts/verify-release-tag.mjs

npm run dist:both
node scripts/verify-package-arch.mjs --arch arm64
node scripts/verify-package-arch.mjs --arch x64

node scripts/build-release-notes.mjs
KIMIA_RELEASE_SIGNING_KEY="$(cat "$HOME/.kimia-release-keys/release-ed25519-private.pem")" node scripts/release-signing.mjs --dir release --version "$TAG" --arches arm64,x64
node scripts/update-homebrew-cask.mjs
cp packaging/homebrew-tap/Casks/kimia.rb release/homebrew-kimia.rb
node scripts/verify-release-artifacts.mjs --arches arm64,x64

# Confirm app.asar inside both bundles has Apache-2.0 and NOTICE shipped in Resources:
python3 - <<'PY'
import subprocess, json, os
for d in ['release/mac-arm64', 'release/mac']:
    out = '/tmp/kb-asar-tag-check-' + d.split('/')[-1]
    subprocess.run(['rm', '-rf', out], check=True)
    subprocess.run(['npx', 'asar', 'extract', f'{d}/Kimia.app/Contents/Resources/app.asar', out], check=True)
    assert json.load(open(out + '/package.json'))['license'] == 'Apache-2.0'
    assert os.path.exists(f'{d}/Kimia.app/Contents/Resources/NOTICE')
    print('OK:', d)
PY

# Upload/replace Draft assets ONLY (refuses to touch any non-draft release):
TAG="$TAG" python3 - <<'PY'
import json, subprocess, os, time
tag = os.environ['TAG']
rels = json.loads(subprocess.check_output(['gh', 'api', 'repos/Mohammad-Alipour/kimia/releases?per_page=30'], text=True))
drafts = [r for r in rels if r['tag_name'] == tag and r['draft']]
assert len(drafts) == 1, f'Expected exactly one Draft for {tag}, got {len(drafts)}'
rid = drafts[0]['id']
files = [
    f'release/Kimia-0.3.0-arm64.dmg', f'release/Kimia-0.3.0-arm64.zip',
    f'release/Kimia-0.3.0-x64.dmg', f'release/Kimia-0.3.0-x64.zip',
    'release/SHA256SUMS.txt', 'release/kimia-release.json', 'release/kimia-release.json.sig',
    'release/homebrew-kimia.rb', 'release/release-notes.md',
]
for f in files:
    subprocess.run(['gh', 'release', 'upload', tag, f, '--repo', 'Mohammad-Alipour/kimia', '--clobber'], check=True, timeout=900)
# Update target commit AND tag_name together on draft (never draft=false):
subprocess.run(['gh', 'api', '-X', 'PATCH', f'repos/Mohammad-Alipour/kimia/releases/{rid}',
                '-f', f'tag_name={tag}', '-f', f'target_commitish={tag}', '-f', 'draft=true'],
               check=True, stdout=subprocess.DEVNULL)
print('Draft updated with verified tag-built assets (still draft).')
PY
```

## Phase 5 — Public release (ONLY after separate explicit owner confirmation)

Stop until the owner explicitly approves publishing the public Release. Never publish the old untested Draft (`faafc1e`). Only after replacing/verifying assets from the exact `v0.3.0` tag commit and confirming CI green on `main`:

```bash
# Execute ONLY after owner says "تأیید انتشار Release نهایی":
gh release view v0.3.0 --repo Mohammad-Alipour/kimia --json isDraft,tagName --jq '.isDraft == true'
gh release edit v0.3.0 --repo Mohammad-Alipour/kimia --draft=false --latest --prerelease=false

# Verify public release is visible and signed manifest matches local staged artifacts:
gh release view v0.3.0 --repo Mohammad-Alipour/kimia --json url,isDraft,isPrerelease,tagName,assets
gh api repos/Mohammad-Alipour/kimia/releases/latest --jq '{tag_name, draft, prerelease, html_url}'

# After public release is live: Homebrew tap repo Mohammad-Alipour/homebrew-tap (owner approval required) receives
# Casks/kimia.rb from the release's homebrew-kimia.rb asset (exact final DMG hashes) and remote brew install is then tested.
```

## Separate owner approvals still required (checklist)

1. **Public repository** (`private → public` for `Mohammad-Alipour/kimia`): requires separate explicit confirmation ("تأیید می‌کنم مخزن Public شود").
2. **Applying main branch protection / environment protection rules on GitHub** (runbook commands above): API application can be done once public; `enforce_admins` toggle left to owner preference.
3. **Replacing old Draft Release assets from exact tag build / pushing tag `v0.3.0`**: tag push itself updates Draft — separate explicit confirmation before pushing tag `v0.3.0` is recommended so no Draft mutation happens unexpectedly.
4. **Publishing final public Release** (`draft=false`): requires separate explicit confirmation ("تأیید می‌کنم Release نهایی منتشر شود") — **never** publish the old Draft from `faafc1e`.
5. **Creating/publishing public Homebrew tap repository** `Mohammad-Alipour/homebrew-tap`: separate explicit confirmation.
