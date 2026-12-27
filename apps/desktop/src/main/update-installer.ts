import fs from 'node:fs';
import path from 'node:path';

/**
 * Static macOS guided-install helper script. All runtime values are passed as positional argv ($1..$8)
 * and strictly validated before use — no downloaded code or release-note text is ever executed.
 *
 * Args:
 *   $1 OLD_PID           process id of the closing Kimia app
 *   $2 TARGET_APP        absolute path to installed Kimia.app to replace (user-owned .app)
 *   $3 STAGED_APP        absolute path to verified staged Kimia.app (same content as signed archive)
 *   $4 RESULT_JSON       path to write machine-readable result JSON (consumed once at next startup)
 *   $5 EXPECTED_VERSION  SemVer of new version (strictly charset-validated below)
 *   $6 EXPECTED_ARCH     arm64 or x64
 *   $7 DATA_DIR          userData directory to reopen via --kimia-data-dir
 */
export function buildInstallHelperScript(): string {
  return `#!/bin/sh
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

if [ "$#" -ne 7 ]; then
  echo "Expected 7 arguments" >&2
  exit 2
fi

OLD_PID="$1"
TARGET_APP="$2"
STAGED_APP="$3"
RESULT_JSON="$4"
EXPECTED_VERSION="$5"
EXPECTED_ARCH="$6"
DATA_DIR="$7"
[ -n "$DATA_DIR" ] || exit 2

case "$OLD_PID" in ''|*[!0-9]*) exit 2 ;; esac
case "$EXPECTED_VERSION" in ''|*[!0-9A-Za-z.-]*) exit 2 ;; esac
case "$EXPECTED_ARCH" in arm64|x64) ;; *) exit 2 ;; esac
case "$TARGET_APP" in
  /System/*|/usr/*|/bin/*|/sbin/*) exit 2 ;;
  *.app) ;;
  *) exit 2 ;;
esac
case "$STAGED_APP" in
  *.app) ;;
  *) exit 2 ;;
esac
[ "$(printf '%s' "$TARGET_APP" | tr -d '\\r\\n')" = "$TARGET_APP" ] || exit 2
[ "$(printf '%s' "$STAGED_APP" | tr -d '\\r\\n')" = "$STAGED_APP" ] || exit 2

mkdir -p "$(dirname "$RESULT_JSON")"
LOG_FILE="$(dirname "$RESULT_JSON")/install-helper.log"
exec >> "$LOG_FILE" 2>&1
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] guided install helper started target=$TARGET_APP version=$EXPECTED_VERSION arch=$EXPECTED_ARCH"

PARENT_DIR="$(dirname "$TARGET_APP")"
BACKUP_APP="$PARENT_DIR/.Kimia-backup-$$.app"
BACKUP_DIR="$PARENT_DIR"

write_result() {
  # Status codes and reasons are fixed internal strings; version is charset-validated above.
  printf '{"status":"%s","code":"%s","version":"%s"}\\n' "$1" "$2" "$3" > "$RESULT_JSON"
  chmod 0600 "$RESULT_JSON" 2>/dev/null || true
}

open_bundle() {
  /usr/bin/open -n "$1" --args "--kimia-data-dir=$DATA_DIR" >/dev/null 2>&1 || true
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
  case " $ARCHS " in *" $EXPECTED_ARCH "*) ;; *) return 1 ;; esac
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
  sleep 0.2
done

# 2. Pre-swap checks — target app still untouched on any failure here.
if ! verify_bundle_full "$STAGED_APP"; then
  echo "Staged bundle failed pre-swap verification; leaving current app untouched"
  write_result "aborted" "PRE_SWAP_CHECK_FAILED" "$EXPECTED_VERSION"
  open_bundle "$TARGET_APP"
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
  open_bundle "$TARGET_APP"
  exit 1
fi

rollback_swap() {
  CODE="$1"
  echo "Swap/post-check failed ($CODE); rolling back previous app bundle"
  rm -rf "$TARGET_APP"
  if mv "$BACKUP_APP" "$TARGET_APP"; then
    write_result "rolled_back" "$CODE" "$EXPECTED_VERSION"
  else
    write_result "rollback_failed" "$CODE" "$EXPECTED_VERSION"
  fi
  open_bundle "$TARGET_APP"
  exit 1
}

# 4. Place staged bundle (try atomic move, fallback to ditto copy for cross-volume staging).
if ! mv "$STAGED_APP" "$TARGET_APP"; then
  if ! /usr/bin/ditto "$STAGED_APP" "$TARGET_APP"; then
    rollback_swap "STAGE_COPY_FAILED"
  fi
fi

# 5. Post-swap verification (including full codesign integrity) with automatic rollback on failure.
if ! verify_bundle_full "$TARGET_APP"; then
  rollback_swap "POST_SWAP_VERIFY_FAILED"
fi
if ! verify_codesign_post "$TARGET_APP"; then
  rollback_swap "POST_SWAP_CODESIGN_FAILED"
fi

write_result "success" "INSTALLED" "$EXPECTED_VERSION"
echo "Install succeeded; launching Kimia $EXPECTED_VERSION"
open_bundle "$TARGET_APP"
exit 0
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
