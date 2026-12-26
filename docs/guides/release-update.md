# Release and Auto Update Guide

Language: **English** · [فارسی](fa/release-update.md) · Back to [README](../../README.md)

## Summary of how updates work on macOS

- Kimia uses **`electron-updater` `6.8.11`** with **`electron-builder` `26.18.0`** and **GitHub Releases** as provider (`owner: Mohammad-Alipour`, `repo: kimi-bot`).
- On macOS, `electron-updater`'s `MacUpdater` uses **Squirrel.Mac** under the hood. Two consequences are non-negotiable per official Electron Builder docs (<https://www.electron.build/auto-update>):
  1. A **`zip`** target must be built alongside `dmg` so `latest-mac.yml` references the ZIP payload.
  2. **macOS code signing is required** for updates to install. Squirrel.Mac validates the code signature of the incoming update bundle against the running app; unsigned or ad-hoc bundles are rejected. `electron-updater` also verifies `sha512` from `latest-mac.yml` during download.
- **SemVer and channels:**
  - Stable channel is electron-builder's `latest` channel (`latest-mac.yml`). Only non-prerelease versions are published to `/releases/latest` and marked `--latest` by the release workflow.
  - Opt-in Beta channel sets `betaUpdates: true` in settings: `autoUpdater.channel = 'beta'`, `allowPrerelease = true` (reads `beta-mac.yml` / prerelease releases). After every channel assignment the app explicitly resets `allowDowngrade = false`, because electron-updater's channel setter otherwise sets `allowDowngrade = true` automatically. Downgrading is never offered by default.

## In-app Update Manager behavior (`apps/desktop/src/main/updater.ts`)

### What runs automatically

- On startup (after `app.whenReady` and `Orchestrator` init), periodic timers start if `autoCheckUpdates` is enabled:
  - Initial background check ~20 seconds after launch.
  - Subsequent checks every **4 hours**.
- Timers are `.unref()`ed so they never keep the app process alive. Errors in background checks are caught and recorded into state — never unhandled rejections and never repeated modal popups. A non-intrusive sidebar pill appears only when an update is available/downloading/downloaded (with **Later** to dismiss that version locally).
- **Auto-download is OFF by default** (`autoDownloadUpdates: false`) and requires explicit opt-in in Settings → About → Updates. Even when enabled, installation/restart is **never** automatic (`autoInstallOnAppQuit = false`, `electron-updater`'s own `autoDownload` kept `false` so all downloads go through our controlled `download()` method with its own `CancellationToken`).

### Manual actions and UI states (`Settings → About → Updates`)

- **Check for Updates** (`updatesCheck`) → states `checking` → `available` / `not-available` / `error`.
- **Download & Install** (`updatesDownload`) → `downloading` with real `percent`, `bytesPerSecond`, `transferredBytes`, `totalBytes` from `download-progress` events (IPC pushed at ~120 ms throttle; never synthetic progress). Duplicate clicks while a download is in flight are ignored via `downloadPromise` guard.
- **Cancel** (`updatesCancelDownload`) → cancels the `CancellationToken`; `update-cancelled` event restores state to `available` (or `idle`).
- **Retry** (`updatesCheck` or re-download on `available`) after an error.
- Error mapping (`friendlyUpdateError`) turns DNS/refused/timeout/Chromium `net::ERR_*`/5xx into an offline message, `404` into a clear "release feed not available (or repository still private)" message, checksum mismatch into a checksum error, and signature rejection into a macOS signature message — never exposing raw URLs with credentials or stack traces.
- **Release notes:** `releaseNotes` from metadata are converted to plain text by `sanitizeReleaseNotes` (removes `<script>`/`<style>` blocks and all tags, decodes basic entities, strips control chars, caps at 6000 chars) and rendered as a plain text React child (`white-space: pre-wrap`), never via `dangerouslySetInnerHTML`.

### Safe install policy (`Restart & Install`)

`updatesRestartAndInstall` evaluates `evaluateInstallGuard` using **live Orchestrator state**:

1. `status` must be `downloaded`.
2. **Active work check (must all be zero/false):**
   - active agent turns (`activeRuns`)
   - starting/opening sessions (`openingJobs`)
   - queued jobs (`queuedJobs`)
   - pending approval cards (`pendingApprovals`)
   - active Computer Use lease (`cu.getLease() !== null`)
   If any is present → returns `{ ok: false, code: 'UPDATE_WORK_ACTIVE', reasons: [...] }`, writes an `update_install_blocked` audit entry and **never** calls `quitAndInstall`.
3. **Signature check:** `canAutoInstall` is computed once at startup via `codesign -dv` on the app bundle and requires `Authority=Developer ID Application` with a non-empty TeamIdentifier and not ad-hoc. On unsigned builds `restartAndInstall` returns `UPDATE_UNSIGNED_BUILD` with instructions to use the manual DMG download (so unsigned users never trigger a broken half-quit).
4. **Squirrel readiness:** `squirrelReady` is only set on Electron native `autoUpdater`'s `'update-downloaded'` event (Squirrel finished its own fetch/verification from the local proxy — not merely `electron-updater`'s early `update-downloaded` event). Otherwise returns `UPDATE_SQUIRREL_NOT_READY`.
5. **Pre-update safety backup:** before calling `quitAndInstall`, `orch.appCreateBackup({})` creates a fresh SQLite backup. If backup creation throws, install is cancelled with `UPDATE_BACKUP_FAILED` rather than risking upgrade without a restore point.
6. `prepareQuitForInstall` disposes embedded browser views and sets main's explicit-quit flags so `before-quit` and window `close` handlers don't block with the active-work dialog, then calls `autoUpdater.quitAndInstall(false, true)` (non-silent install with relaunch after install).

## Feed URL and token security

- Production build relies on electron-builder-generated `Contents/Resources/app-update.yml` from `publish` in `electron-builder.yml` (GitHub provider). **Do not use `setFeedURL` for arbitrary URLs from renderer** — renderer IPC has no parameter for feed URLs.
- The only `setFeedURL` override in code is gated by **both** `KIMI_BOT_TEST_UPDATER === '1'` and `KIMI_TEST_FEED_URL` passing `isAllowedLoopbackFeedUrl` (only credential-free `http://127.0.0.1` or `http://localhost` URLs; HTTPS or remote hosts or embedded credentials are rejected). That path also enables `forceDevUpdateConfig` only inside that explicit test mode and disables background timer (`KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER=1` supported for deterministic tests).
- **No GitHub PAT/token is ever shipped in client bundles, JS, or `app-update.yml`.** Credentials for publishing exist only in GitHub Actions secrets during CI. Consequently:
  - When the repository becomes **public**, standard `https://github.com/Mohammad-Alipour/kimi-bot/releases` downloads (via `electron-updater`'s public GitHub provider) work without any client token.
  - While the repository stays **private**, public GitHub release asset URLs return 404 to anonymous clients. electron-updater's private-repo mode requires a user-supplied `GH_TOKEN` — which we deliberately do **not** distribute to general users. Until the repo is public, in-app GitHub checks cleanly surface the "release feed not available" state and point to manual download.

## Release pipeline (`.github/workflows/release.yml`)

Separate from PR CI (`.github/workflows/ci.yml` — a PR can **never** create a release).

### Triggers and guards

- **Tag push** matching `v*` (`vX.Y.Z` or prerelease `vX.Y.Z-beta.1`), or manual **`workflow_dispatch`** with an existing merged tag name and optional `allow_unsigned_draft` (default `false`).
- Guards before any build/publish:
  1. `scripts/verify-release-tag.mjs` checks strict SemVer format and exact equality with `package.json` `version`.
  2. Verifies tag commit is an ancestor of `origin/main` (`git merge-base --is-ancestor`) — release only from merged commits.
  3. Refuses to proceed if a non-draft GitHub Release for that tag already exists (prevents duplicate release).
  4. Runs secret scan, lint, strict typecheck, all unit/integration tests and production build.
- `concurrency` group per tag with `cancel-in-progress: false` (never interrupt a release half-way to start a duplicate).
- Job uses `permissions: { contents: write }` only on the release job (top-level workflow `contents: read`) and `environment: release` so GitHub Environment protection rules can require maintainer approval once enabled by plan.

### Signing, notarization and fail-closed behavior

- **With Apple credentials configured:** builds via `electron-builder.signed.yml` (same `appId` `ai.kimibot.desktop`, `productName: Kimia`, `hardenedRuntime: true`, `notarize: true`, `target: dmg + zip` for arm64). Verifies with `codesign --verify --deep --strict`, `xcrun stapler validate` and `spctl -a -t exec -vv` before creating the GitHub Release (`gh release create ... --verify-tag`, `--latest` for stable / `--prerelease` for tags containing `-`). Uploads DMG, ZIP, `latest-mac.yml`, `.blockmap` files, `SHA256SUMS.txt` and bilingual `release/release-notes.md` (generated by `scripts/build-release-notes.mjs` from `CHANGELOG.md`).
- **Without Apple credentials (default):** step **Block public release when unsigned** exits 1 and publishes **nothing** (not even a public draft). The job fails visibly so an unsigned build can never masquerade as a signed public release.
- **Explicit unsigned dev test:** running `workflow_dispatch` with `allow_unsigned_draft: true` builds unsigned dev DMG/ZIP and creates a **`--draft` release titled `UNSIGNED DEV DRAFT`** (draft releases are never shown at `releases/latest` and are only visible to collaborators). Never use draft unsigned builds for auto-update testing of installation.

### How the owner securely sets Apple secrets (never send passwords in chat)

Go to GitHub repository **Settings → Secrets and variables → Actions → New repository secret** (only the owner with repo admin access):

1. Export your `Developer ID Application` certificate + private key from Keychain Access as a `.p12` with a strong export password. Base64-encode it locally (macOS command):
   ```bash
   base64 -i DeveloperIDApplication.p12 | pbcopy
   ```
   Create secret **`CSC_LINK`** with the base64 string (or a `data:application/pkcs12;base64,...` URI), and secret **`CSC_KEY_PASSWORD`** with the `.p12` export password.
2. Recommended notarization via App Store Connect API key (per `electron-builder` schema recommendation — <https://www.electron.build/notarize>):
   - In App Store Connect → Users and Access → Integrations → App Store Connect API → Keys, generate a key with **Developer** role and download `AuthKey_XXXXXX.p8` (downloadable once).
   - Base64 encode locally without printing key contents:
     ```bash
     base64 -i AuthKey_XXXXXX.p8 | pbcopy
     ```
   - Set secrets **`APPLE_API_KEY_P8_BASE64`** (base64 of `.p8`), **`APPLE_API_KEY_ID`** (Key ID), **`APPLE_API_ISSUER`** (Issuer UUID from App Store Connect).
   - `release.yml` writes the `.p8` into `$RUNNER_TEMP/AuthKey_<id>.p8` with `chmod 600` inside the runner step and sets `APPLE_API_KEY` to that path for electron-builder's `@electron/notarize` integration. `.gitignore` blocks committing `*.p8` and `AuthKey_*.p8`.
   - Alternative (less recommended than API key): secrets **`APPLE_ID`**, **`APPLE_APP_SPECIFIC_PASSWORD`** (app-specific password from appleid.apple.com, not your main Apple password), and **`APPLE_TEAM_ID`**.

After adding secrets, publish flow is: owner merges approved PR into `main` → owner pushes tag `git tag v0.2.0 <merged-sha> && git push origin v0.2.0` (with `package.json` version `0.2.0`) → `release` workflow runs (optionally requiring `release` environment approval once configured).

## Compatibility, schema backups and recovery

- Bundle ID (`ai.kimibot.desktop`), executable name on upgrade (`Kimia.app`), data directory (`~/Library/Application Support/KimiBot`), SQLite filename (`kimi-bot.sqlite`) and Keychain service (`Kimi Bot Safe Storage`) stay constant across updates. Squirrel requires bundle ID and signing Team ID consistency across versions — never change them in a minor update.
- **Schema migrations:** SQLite migrations are transactional and versioned. Before running pending migrations on an existing database, `AppDatabase` runs `VACUUM INTO` into `<dataDir>/backups/pre-migrate-v<from>-to-v<to>-<timestamp>.sqlite` (mode `0600`, last 5 retained). If backup fails, migration does not run.
- **Pre-update backup:** before signed `quitAndInstall`, `appCreateBackup` writes an online SQLite backup into the backups directory.
- **Recovery path after a bad release or migration issue:**
  - Automatic in-app downgrade via updater is **disabled by policy** (`allowDowngrade: false`).
  - To recover data from a bad migration: quit Kimia, back up the current `KimiBot` folder aside, and use Settings → Data & Backup → **Dry-run & restore…** on a pre-migration or pre-update backup, or manually replace `kimi-bot.sqlite` with a verified `.sqlite` backup while Kimia is closed and relaunch.
  - To roll back the app binary: download and install the previous signed `Kimia-<oldVersion>-arm64.dmg` from GitHub Releases manually (overwrite `Kimia.app` while closed). Because schema versions only move forward, rolling back binary across a schema migration requires also restoring the pre-migration SQLite snapshot — never mix an old binary with a newer incompatible DB without checking schema version.
  - Verified in tests: backup file creation, pre-migration snapshot integrity/schema version/row preservation, and dry-run restore checks (`storage.test.ts` and integration tests). Full in-place file-swap restore + relaunch and signed Squirrel rollback have **not** been executed end-to-end in CI and are not claimed as tested.

## Two-version updater verification (what is tested vs blocked)

- **Tested locally / E2E:**
  - `scripts/run-e2e.mjs` step 29 runs real `electron-updater` `checkForUpdates()` over a local HTTP server serving `latest-mac.yml`: higher SemVer (`0.9.0`) detected, equal (`0.2.0`) and older (`0.1.0`) versions not offered, corrupt YAML produces `error` state, dropped connection produces friendly offline message, release notes script stripped, `updatesRestartAndInstall` refused when nothing downloaded.
  - Unit/integration tests cover guard evaluation against real SQLite pending approval state and `evaluateInstallGuard` reason codes.
  - Packaged two-version script (`scripts/verify-updater-packaged.mjs`) builds real `0.2.0` and `0.2.1` packages, serves real electron-builder `latest-mac.yml` and real `0.2.1` ZIP over local HTTP to the packaged `0.2.0` app, verifies higher-version detection, real download progress and `sha512` verification of the real ZIP, equal/older/downgrade non-offering, offline/corrupt metadata errors, tampered sha512 checksum rejection, real mid-download cancel with byte-transfer halt and full retry. On unsigned packages `electron-updater` completes and sha512-verifies the ZIP download (`status: downloaded`), while Kimia's own policy refuses `quitAndInstall` (`UPDATE_UNSIGNED_BUILD`) so the app never half-quits; Squirrel's internal signature rejection within the test window was not separately observed. Signed Squirrel install is recorded as blocked on Apple Developer ID credentials. See `docs/validation/updater-packaged-evidence.json` and the final report for exact observed results.
- **BLOCKED without Apple Developer ID certificate:**
  - A complete signed macOS Squirrel auto-install that quits, replaces `Kimia.app` and relaunches into the new signed version. Recorded honestly as **blocked on Apple signing credentials**, never claimed as passing on unsigned packages.
