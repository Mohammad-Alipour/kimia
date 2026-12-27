import fs from 'node:fs';
import path from 'node:path';

/**
 * Static macOS guided-install helper script. All runtime values are passed as positional argv ($1..$8)
 * and strictly validated before use — no downloaded code or release-note text is ever executed.
 *
 * Args:
 *   $1 OLD_PID            process id of the closing Kimia app
 *   $2 TARGET_APP         absolute path to installed Kimia.app to replace (user-owned .app)
 *   $3 STAGED_APP         absolute path to verified staged Kimia.app
 *   $4 RESULT_JSON        path to write machine-readable result JSON (consumed once at next startup)
 *   $5 EXPECTED_VERSION   SemVer of new version (strictly charset-validated below)
 *   $6 EXPECTED_ARCH      arm64 or x64 (mapped to lipo arch arm64 / x86_64)
 *   $7 DATA_DIR           userData directory to reopen via --kimia-data-dir
 *   $8 HEALTH_TIMEOUT_SEC max seconds to wait for new app health handshake (2..120)
 *
 * Install is reported `success` only after the new app writes its launch-health file with matching version.
 * Standard Gatekeeper first-launch hold on quarantined apps is not treated as a broken install (no rollback).
 */
export function buildInstallHelperScript(): string {
  return `#!/bin/sh
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

if [ "$#" -ne 8 ]; then
  echo "Expected 8 arguments" >&2
  exit 2
fi

OLD_PID="$1"
TARGET_APP="$2"
STAGED_APP="$3"
RESULT_JSON="$4"
EXPECTED_VERSION="$5"
EXPECTED_ARCH="$6"
DATA_DIR="$7"
HEALTH_TIMEOUT_SEC="$8"

case "$OLD_PID" in ''|*[!0-9]*) exit 2 ;; esac
case "$EXPECTED_VERSION" in ''|*[!0-9A-Za-z.-]*) exit 2 ;; esac
case "$EXPECTED_ARCH" in
  arm64) LIPO_ARCH="arm64" ;;
  x64) LIPO_ARCH="x86_64" ;;
  *) exit 2 ;;
esac
case "$HEALTH_TIMEOUT_SEC" in ''|*[!0-9]*) exit 2 ;; esac
if [ "$HEALTH_TIMEOUT_SEC" -lt 2 ] || [ "$HEALTH_TIMEOUT_SEC" -gt 120 ]; then
  exit 2
fi
case "$TARGET_APP" in
  /System/*|/usr/*|/bin/*|/sbin/*) exit 2 ;;
  *.app) ;;
  *) exit 2 ;;
esac
case "$STAGED_APP" in
  *.app) ;;
  *) exit 2 ;;
esac
[ -n "$DATA_DIR" ] || exit 2
[ "$(printf '%s' "$TARGET_APP" | tr -d '\\r\\n')" = "$TARGET_APP" ] || exit 2
[ "$(printf '%s' "$STAGED_APP" | tr -d '\\r\\n')" = "$STAGED_APP" ] || exit 2
[ "$(printf '%s' "$DATA_DIR" | tr -d '\\r\\n')" = "$DATA_DIR" ] || exit 2

mkdir -p "$(dirname "$RESULT_JSON")"
LOG_FILE="$(dirname "$RESULT_JSON")/install-helper.log"
exec >> "$LOG_FILE" 2>&1
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] guided install helper started target=$TARGET_APP version=$EXPECTED_VERSION arch=$EXPECTED_ARCH ($LIPO_ARCH)"

PARENT_DIR="$(dirname "$TARGET_APP")"
BACKUP_APP="$PARENT_DIR/.Kimia-backup-$$.app"
BACKUP_DIR="$PARENT_DIR"
UPDATES_DIR="$(dirname "$RESULT_JSON")"
HEALTH_NAME="launch-health-$$.json"
HEALTH_FILE="$UPDATES_DIR/$HEALTH_NAME"

trap 'rm -f "$HEALTH_FILE"' EXIT

# Test seam: updater only forwards KIMIA_TEST_OPEN_BIN with an explicit minimal environment when KIMI_BOT_TEST_UPDATER=1.
OPEN_CMD="/usr/bin/open"
if [ -n "\${KIMIA_TEST_OPEN_BIN:-}" ]; then
  case "$KIMIA_TEST_OPEN_BIN" in /*) ;; *) exit 2 ;; esac
  [ -x "$KIMIA_TEST_OPEN_BIN" ] || exit 2
  OPEN_CMD="$KIMIA_TEST_OPEN_BIN"
fi

write_result() {
  # Status codes and reasons are fixed internal strings; version is charset-validated above.
  printf '{"status":"%s","code":"%s","version":"%s"}\\n' "$1" "$2" "$3" > "$RESULT_JSON"
  chmod 0600 "$RESULT_JSON" 2>/dev/null || true
}

open_plain() {
  "$OPEN_CMD" -n "$1" --args "--kimia-data-dir=$DATA_DIR" >/dev/null 2>&1
}

open_with_health() {
  "$OPEN_CMD" -n "$1" --args "--kimia-data-dir=$DATA_DIR" "--kimia-update-health=$2" >/dev/null 2>&1
}

has_quarantine() {
  # Read-only check: never modifies or removes quarantine attributes.
  /usr/bin/xattr -p com.apple.quarantine "$1" >/dev/null 2>&1
}

verify_bundle_full() {
  APP="$1"
  [ -d "$APP" ] || return 1
  [ -f "$APP/Contents/Info.plist" ] || return 1
  BID=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$APP/Contents/Info.plist" 2>/dev/null || true)
  [ "$BID" = "ai.kimibot.desktop" ] || return 1
  BVER=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist" 2>/dev/null || true)
  [ "$BVER" = "$EXPECTED_VERSION" ] || return 1
  EXE="$APP/Contents/MacOS/Kimia"
  [ -f "$EXE" ] || return 1
  ARCHS=$(/usr/bin/lipo -archs "$EXE" 2>/dev/null || true)
  case " $ARCHS " in *" $LIPO_ARCH "*) ;; *) return 1 ;; esac
  return 0
}

verify_codesign_post() {
  /usr/bin/codesign --verify --deep --strict "$1" >/dev/null 2>&1
}

# 1. Wait for the app process to exit gracefully (never kill the user's app).
COUNT=0
while /bin/kill -0 "$OLD_PID" 2>/dev/null; do
  COUNT=$((COUNT + 1))
  if [ "$COUNT" -gt 600 ]; then
    echo "App process $OLD_PID did not exit in time; aborting without changes"
    write_result "aborted" "APP_DID_NOT_EXIT" "$EXPECTED_VERSION"
    exit 1
  fi
  /bin/sleep 0.2
done

# 2. Pre-swap checks — target app still untouched on any failure here.
if ! verify_bundle_full "$STAGED_APP"; then
  echo "Staged bundle failed pre-swap verification; leaving current app untouched"
  write_result "aborted" "PRE_SWAP_CHECK_FAILED" "$EXPECTED_VERSION"
  open_plain "$TARGET_APP" || true
  exit 1
fi

# Remove stale backups older than this run (only our own hidden backup prefix in same directory).
for OLD_B in "$BACKUP_DIR"/.Kimia-backup-*.app; do
  [ -d "$OLD_B" ] || continue
  [ "$OLD_B" = "$BACKUP_APP" ] && continue
  rm -rf "$OLD_B"
done

# 3. Move current app aside to same-volume backup (atomic rename).
rm -rf "$BACKUP_APP"
if ! mv "$TARGET_APP" "$BACKUP_APP"; then
  echo "Failed to move current app to backup; aborting without touching target"
  write_result "aborted" "BACKUP_MOVE_FAILED" "$EXPECTED_VERSION"
  open_plain "$TARGET_APP" || true
  exit 1
fi

rollback_swap() {
  CODE="$1"
  echo "Verification failed ($CODE); rolling back previous app bundle"
  rm -rf "$TARGET_APP"
  if mv "$BACKUP_APP" "$TARGET_APP"; then
    write_result "rolled_back" "$CODE" "$EXPECTED_VERSION"
    open_plain "$TARGET_APP" || true
  else
    write_result "rollback_failed" "$CODE" "$EXPECTED_VERSION"
  fi
  exit 1
}

# 4. Place staged bundle (try atomic move, fallback to ditto copy for cross-volume staging).
if ! mv "$STAGED_APP" "$TARGET_APP"; then
  if ! /usr/bin/ditto "$STAGED_APP" "$TARGET_APP"; then
    rollback_swap "STAGE_COPY_FAILED"
  fi
fi

# 5. Post-swap static verification (bundle id, version, lipo arch and full codesign integrity).
if ! verify_bundle_full "$TARGET_APP"; then
  rollback_swap "POST_SWAP_VERIFY_FAILED"
fi
if ! verify_codesign_post "$TARGET_APP"; then
  rollback_swap "POST_SWAP_CODESIGN_FAILED"
fi

# 6. Launch verification: success is written ONLY after new app reports health from UI init with expected version.
HAS_Q=0
if has_quarantine "$TARGET_APP"; then HAS_Q=1; fi
rm -f "$HEALTH_FILE"

OPEN_RC=0
open_with_health "$TARGET_APP" "$HEALTH_NAME" || OPEN_RC=$?

if [ "$OPEN_RC" -ne 0 ]; then
  if [ "$HAS_Q" = "1" ]; then
    # Standard Gatekeeper hold on quarantined download: leave valid install in place, tell user to Open Anyway.
    rm -rf "$BACKUP_APP"
    write_result "success" "INSTALLED_GATEKEEPER_PENDING" "$EXPECTED_VERSION"
    echo "Launch held by system policy on quarantined bundle; files left installed for user Open Anyway (open rc=$OPEN_RC)."
    exit 0
  fi
  rollback_swap "NEW_VERSION_OPEN_FAILED"
fi

ELAPSED=0
LIMIT=$((HEALTH_TIMEOUT_SEC * 10))
while [ "$ELAPSED" -lt "$LIMIT" ]; do
  if [ -f "$HEALTH_FILE" ] && /usr/bin/grep -q "\\"version\\":\\"$EXPECTED_VERSION\\"" "$HEALTH_FILE" 2>/dev/null; then
    rm -rf "$BACKUP_APP"
    write_result "success" "INSTALLED" "$EXPECTED_VERSION"
    echo "Install verified: Kimia $EXPECTED_VERSION launched and completed UI initialization."
    exit 0
  fi
  /bin/sleep 0.1
  ELAPSED=$((ELAPSED + 1))
done

if [ "$HAS_Q" = "1" ]; then
  rm -rf "$BACKUP_APP"
  write_result "success" "INSTALLED_GATEKEEPER_PENDING" "$EXPECTED_VERSION"
  echo "Quarantined bundle did not self-report within timeout — treated as standard Gatekeeper Open Anyway hold, not a broken install."
  exit 0
fi

echo "New version did not pass launch health check within $HEALTH_TIMEOUT_SEC s (non-quarantined bundle); restoring previous version."
rollback_swap "NEW_VERSION_LAUNCH_TIMEOUT"
`;
}

export function writeInstallHelperScript(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, buildInstallHelperScript(), { mode: 0o700 });
  fs.chmodSync(filePath, 0o700);
}

export interface InstallResultFile {
  status: 'success' | 'rolled_back' | 'aborted' | 'rollback_failed';
  code: string;
  version: string;
}

export function readAndConsumeInstallResult(userDataDir: string): InstallResultFile | null {
  const p = path.join(userDataDir, 'updates', 'last-install-result.json');
  if (!fs.existsSync(p)) return null;
  try {
    const raw = fs.readFileSync(p, 'utf8');
    if (raw.length > 4096) return null;
    const j = JSON.parse(raw) as Partial<InstallResultFile>;
    fs.rmSync(p, { force: true });
    if (!j || !j.status || !j.code || typeof j.version !== 'string') return null;
    if (!['success', 'rolled_back', 'aborted', 'rollback_failed'].includes(j.status)) return null;
    if (!/^[A-Z0-9_]{3,60}$/.test(j.code)) return null;
    return { status: j.status as InstallResultFile['status'], code: j.code, version: j.version };
  } catch {
    try { fs.rmSync(p, { force: true }); } catch { /* ignore */ }
    return null;
  }
}
