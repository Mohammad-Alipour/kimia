import fs from 'node:fs';
import path from 'node:path';

export interface PendingInstallMeta {
  expectedVersion: string;
  previousVersion: string;
  backupAppPath: string;
  targetAppPath: string;
}

export function evaluateRollbackSafety(opts: {
  newInstanceRunning: boolean;
  currentSchemaVersion: number | null;
  backupMaxSchemaVersion: number;
}): { allowed: boolean; code: string } {
  if (opts.newInstanceRunning) return { allowed: false, code: 'NEW_VERSION_STILL_RUNNING' };
  if (opts.currentSchemaVersion === null || !Number.isInteger(opts.currentSchemaVersion) || opts.currentSchemaVersion < 0) {
    return { allowed: false, code: 'SCHEMA_CHECK_UNAVAILABLE' };
  }
  if (opts.currentSchemaVersion > opts.backupMaxSchemaVersion) {
    return { allowed: false, code: 'SCHEMA_NEWER_THAN_BACKUP' };
  }
  return { allowed: true, code: 'OK' };
}

/**
 * Removes retained previous-version backup and pending metadata ONLY after the new version itself has
 * booted to main-window loaded UI (`currentVersion === expectedVersion` and same real bundle path).
 * Never deletes paths outside the target bundle's parent directory or non-backup names.
 */
export function finalizeHealthyInstallIfPending(opts: {
  dataDir: string;
  bundlePath: string;
  currentVersion: string;
}): { completed: boolean; reason: string } {
  const updatesDir = path.join(opts.dataDir, 'updates');
  const metaPath = path.join(updatesDir, 'pending-install.json');
  if (!fs.existsSync(metaPath)) return { completed: false, reason: 'NO_PENDING' };

  let meta: Partial<PendingInstallMeta>;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<PendingInstallMeta>;
  } catch {
    return { completed: false, reason: 'INVALID_META_JSON' };
  }
  if (!meta || typeof meta.expectedVersion !== 'string' || !/^[0-9A-Za-z.-]{3,64}$/.test(meta.expectedVersion)
    || typeof meta.targetAppPath !== 'string' || !meta.targetAppPath.endsWith('.app')
    || typeof meta.backupAppPath !== 'string') {
    return { completed: false, reason: 'INVALID_META_FIELDS' };
  }
  if (opts.currentVersion !== meta.expectedVersion) return { completed: false, reason: 'VERSION_MISMATCH' };

  const targetBundle = path.resolve(opts.bundlePath);
  const parentDir = path.dirname(targetBundle);
  const backupPath = path.resolve(meta.backupAppPath);
  if (!/^\.Kimia-backup-\d+\.app$/.test(path.basename(backupPath)) || path.dirname(backupPath) !== parentDir) {
    return { completed: false, reason: 'BACKUP_PATH_UNSAFE' };
  }
  try {
    const targetReal = fs.realpathSync(path.resolve(meta.targetAppPath));
    const currentReal = fs.realpathSync(targetBundle);
    if (targetReal !== currentReal) return { completed: false, reason: 'BUNDLE_PATH_MISMATCH' };
  } catch {
    return { completed: false, reason: 'BUNDLE_PATH_UNREADABLE' };
  }

  try {
    fs.rmSync(backupPath, { recursive: true, force: true });
    fs.rmSync(metaPath, { force: true });
    for (const name of fs.readdirSync(updatesDir)) {
      if (/^(launch-health|boot-marker)-\d+\.json(\.tmp-\d+)?$/.test(name)) {
        try { fs.rmSync(path.join(updatesDir, name), { force: true }); } catch { /* best effort */ }
      }
    }
  } catch {
    return { completed: false, reason: 'CLEANUP_FAILED' };
  }
  return { completed: true, reason: 'OK' };
}

/**
 * Static macOS guided-install helper script. All runtime values are passed as positional argv ($1..$9)
 * and strictly validated before use — no downloaded code or release-note text is ever executed.
 *
 * Decision is based on actual execution evidence (boot marker written at main module entry before DB init,
 * and health marker written after main window load), NEVER solely on the quarantine xattr.
 *
 * Args:
 *   $1 OLD_PID             process id of the closing Kimia app
 *   $2 TARGET_APP          absolute path to installed Kimia.app to replace
 *   $3 STAGED_APP          absolute path to verified staged Kimia.app
 *   $4 RESULT_JSON         path to write machine-readable result JSON (consumed once at startup)
 *   $5 EXPECTED_VERSION    SemVer of new version
 *   $6 EXPECTED_ARCH       arm64 or x64 (mapped to lipo arm64 / x86_64)
 *   $7 DATA_DIR            userData directory
 *   $8 HEALTH_TIMEOUT_SEC  max seconds to wait for launch health handshake (2..120)
 *   $9 BACKUP_SCHEMA_VERSION  max DB schema version supported by previous (backup) app
 */
export function buildInstallHelperScript(): string {
  return `#!/bin/sh
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

if [ "$#" -ne 9 ]; then
  echo "Expected 9 arguments" >&2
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
BACKUP_SCHEMA_VERSION="$9"

case "$OLD_PID" in ''|*[!0-9]*) exit 2 ;; esac
case "$EXPECTED_VERSION" in ''|*[!0-9A-Za-z.-]*) exit 2 ;; esac
case "$BACKUP_SCHEMA_VERSION" in ''|*[!0-9]*) exit 2 ;; esac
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
for P in "$TARGET_APP" "$STAGED_APP" "$DATA_DIR"; do
  case "$P" in *'"'*|*'\\'*) exit 2 ;; esac
  [ -n "$P" ] || exit 2
  [ "$(printf '%s' "$P" | tr -d '\\r\\n')" = "$P" ] || exit 2
done

mkdir -p "$(dirname "$RESULT_JSON")"
LOG_FILE="$(dirname "$RESULT_JSON")/install-helper.log"
exec >> "$LOG_FILE" 2>&1
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] guided install helper started target=$TARGET_APP version=$EXPECTED_VERSION arch=$EXPECTED_ARCH ($LIPO_ARCH) schema<=$BACKUP_SCHEMA_VERSION"

PARENT_DIR="$(dirname "$TARGET_APP")"
BACKUP_APP="$PARENT_DIR/.Kimia-backup-$$.app"
BACKUP_DIR="$PARENT_DIR"
UPDATES_DIR="$(dirname "$RESULT_JSON")"
PENDING_META="$UPDATES_DIR/pending-install.json"
BOOT_NAME="boot-marker-$$.json"
BOOT_FILE="$UPDATES_DIR/$BOOT_NAME"
HEALTH_NAME="launch-health-$$.json"
HEALTH_FILE="$UPDATES_DIR/$HEALTH_NAME"
PIDS_FILE="$UPDATES_DIR/.procs-$$.pids"

trap 'rm -f "$BOOT_FILE" "$HEALTH_FILE" "$PIDS_FILE" "$PENDING_META.tmp-$$"' EXIT

OPEN_CMD="/usr/bin/open"
if [ -n "\${KIMIA_TEST_OPEN_BIN:-}" ]; then
  case "$KIMIA_TEST_OPEN_BIN" in /*) ;; *) exit 2 ;; esac
  [ -x "$KIMIA_TEST_OPEN_BIN" ] || exit 2
  OPEN_CMD="$KIMIA_TEST_OPEN_BIN"
fi

write_result() {
  printf '{"status":"%s","code":"%s","version":"%s"}\\n' "$1" "$2" "$3" > "$RESULT_JSON"
  chmod 0600 "$RESULT_JSON" 2>/dev/null || true
}

write_pending_meta() {
  PV=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$BACKUP_APP/Contents/Info.plist" 2>/dev/null || echo unknown)
  case "$PV" in ''|*[!0-9A-Za-z.-]*) PV="unknown" ;; esac
  TMP_M="$PENDING_META.tmp-$$"
  printf '{"expectedVersion":"%s","previousVersion":"%s","backupAppPath":"%s","targetAppPath":"%s"}\\n' "$EXPECTED_VERSION" "$PV" "$BACKUP_APP" "$TARGET_APP" > "$TMP_M"
  chmod 0600 "$TMP_M" 2>/dev/null || true
  mv -f "$TMP_M" "$PENDING_META"
}

open_plain() {
  "$OPEN_CMD" -n "$1" --args "--kimia-data-dir=$DATA_DIR" >/dev/null 2>&1
}

open_with_markers() {
  "$OPEN_CMD" -n "$1" --args "--kimia-data-dir=$DATA_DIR" "--kimia-boot-marker=$2" "--kimia-update-health=$3" >/dev/null 2>&1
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

# Collect PIDs of processes actually running TARGET_APP binary with our DATA_DIR (never signal helpers or unrelated PIDs).
collect_target_pids() {
  : > "$PIDS_FILE"
  ps -axww -o pid=,command= > "$PIDS_FILE.raw" || true
  while IFS= read -r line; do
    case "$line" in *"$TARGET_APP/Contents/MacOS/Kimia"*) ;; *) continue ;; esac
    case "$line" in *" --type="*) continue ;; esac
    case "$line" in *"--kimia-data-dir=$DATA_DIR"*) ;; *) continue ;; esac
    P=$(printf '%s' "$line" | awk '{print $1}')
    case "$P" in ''|*[!0-9]*) continue ;; esac
    printf '%s\\n' "$P" >> "$PIDS_FILE"
  done < "$PIDS_FILE.raw"
  rm -f "$PIDS_FILE.raw"
}

# Gracefully ask any running new instance to exit; never SIGKILL and never touch files while one is still running.
ensure_new_instance_stopped() {
  collect_target_pids
  if [ ! -s "$PIDS_FILE" ]; then
    return 0
  fi
  while IFS= read -r P; do
    case "$P" in ''|*[!0-9]*) continue ;; esac
    CMD=$(ps -ww -p "$P" -o command= 2>/dev/null || true)
    case "$CMD" in *"$TARGET_APP/Contents/MacOS/Kimia"*) kill -TERM "$P" 2>/dev/null || true ;; esac
  done < "$PIDS_FILE"
  W=0
  while [ "$W" -lt 150 ]; do
    collect_target_pids
    if [ ! -s "$PIDS_FILE" ]; then
      rm -f "$PIDS_FILE"
      return 0
    fi
    /bin/sleep 0.1
    W=$((W + 1))
  done
  rm -f "$PIDS_FILE"
  return 1
}

check_schema_compatible() {
  DB_FILE="$DATA_DIR/kimi-bot.sqlite"
  if [ ! -f "$DB_FILE" ]; then
    CUR_SCHEMA="0"
  else
    CUR_SCHEMA=$(/usr/bin/sqlite3 -readonly "$DB_FILE" "SELECT COALESCE(MAX(version),0) FROM schema_migrations;" 2>/dev/null || echo "__ERR__")
  fi
  case "$CUR_SCHEMA" in
    ''|*[!0-9]*)
      SCHEMA_FAIL_CODE="SCHEMA_CHECK_UNAVAILABLE"
      return 1
      ;;
  esac
  if [ "$CUR_SCHEMA" -gt "$BACKUP_SCHEMA_VERSION" ]; then
    SCHEMA_FAIL_CODE="SCHEMA_NEWER_THAN_BACKUP"
    return 1
  fi
  return 0
}

rollback_swap() {
  CODE="$1"
  echo "Rollback requested ($CODE); checking process exclusivity and schema compatibility first"
  write_pending_meta
  if ! ensure_new_instance_stopped; then
    echo "New version process is still running after graceful TERM — refusing concurrent rollback"
    write_result "rollback_blocked" "NEW_VERSION_STILL_RUNNING" "$EXPECTED_VERSION"
    exit 1
  fi
  if ! check_schema_compatible; then
    echo "Rollback blocked for data safety ($SCHEMA_FAIL_CODE): backup bundle and user DB left untouched"
    write_result "rollback_blocked" "$SCHEMA_FAIL_CODE" "$EXPECTED_VERSION"
    exit 1
  fi
  rm -rf "$TARGET_APP"
  if mv "$BACKUP_APP" "$TARGET_APP"; then
    if ! verify_codesign_post "$TARGET_APP"; then
      write_result "rollback_failed" "BACKUP_CODESIGN_FAILED" "$EXPECTED_VERSION"
      exit 1
    fi
    rm -f "$PENDING_META"
    write_result "rolled_back" "$CODE" "$EXPECTED_VERSION"
    open_plain "$TARGET_APP" || true
    exit 1
  fi
  write_result "rollback_failed" "BACKUP_RESTORE_FAILED" "$EXPECTED_VERSION"
  exit 1
}

# 1. Wait for old app process to exit gracefully (never kill the user's app).
COUNT=0
while /bin/kill -0 "$OLD_PID" 2>/dev/null; do
  ST=$(ps -p "$OLD_PID" -o stat= 2>/dev/null || true)
  case "$ST" in Z*) break ;; esac
  COUNT=$((COUNT + 1))
  if [ "$COUNT" -gt 600 ]; then
    echo "App process $OLD_PID did not exit in time; aborting without changes"
    write_result "aborted" "APP_DID_NOT_EXIT" "$EXPECTED_VERSION"
    exit 1
  fi
  /bin/sleep 0.2
done

# 2. Pre-swap checks — target app untouched on any failure here.
if ! verify_bundle_full "$STAGED_APP"; then
  echo "Staged bundle failed pre-swap verification; leaving current app untouched"
  write_result "aborted" "PRE_SWAP_CHECK_FAILED" "$EXPECTED_VERSION"
  open_plain "$TARGET_APP" || true
  exit 1
fi

for OLD_B in "$BACKUP_DIR"/.Kimia-backup-*.app; do
  [ -d "$OLD_B" ] || continue
  [ "$OLD_B" = "$BACKUP_APP" ] && continue
  rm -rf "$OLD_B"
done

rm -rf "$BACKUP_APP"
if ! mv "$TARGET_APP" "$BACKUP_APP"; then
  echo "Failed to move current app to backup; aborting without touching target"
  write_result "aborted" "BACKUP_MOVE_FAILED" "$EXPECTED_VERSION"
  open_plain "$TARGET_APP" || true
  exit 1
fi

if ! mv "$STAGED_APP" "$TARGET_APP"; then
  if ! /usr/bin/ditto "$STAGED_APP" "$TARGET_APP"; then
    rollback_swap "STAGE_COPY_FAILED"
  fi
fi

if ! verify_bundle_full "$TARGET_APP"; then
  rollback_swap "POST_SWAP_VERIFY_FAILED"
fi
if ! verify_codesign_post "$TARGET_APP"; then
  rollback_swap "POST_SWAP_CODESIGN_FAILED"
fi

# 6. Launch verification based on real execution evidence, not quarantine attribute alone.
rm -f "$BOOT_FILE" "$HEALTH_FILE"
OPEN_RC=0
open_with_markers "$TARGET_APP" "$BOOT_NAME" "$HEALTH_NAME" || OPEN_RC=$?
echo "Launch open exit=$OPEN_RC; waiting up to $HEALTH_TIMEOUT_SEC s for boot/health markers"

ELAPSED=0
LIMIT=$((HEALTH_TIMEOUT_SEC * 10))
while [ "$ELAPSED" -lt "$LIMIT" ]; do
  if [ -f "$HEALTH_FILE" ] && /usr/bin/grep -q "\\"version\\":\\"$EXPECTED_VERSION\\"" "$HEALTH_FILE" 2>/dev/null; then
    rm -rf "$BACKUP_APP"
    rm -f "$PENDING_META"
    write_result "success" "INSTALLED" "$EXPECTED_VERSION"
    echo "Install verified: Kimia $EXPECTED_VERSION launched and completed UI initialization; backup removed."
    exit 0
  fi
  # Early exit: app started (boot marker exists) and process is already dead -> fail fast into rollback.
  if [ -f "$BOOT_FILE" ]; then
    BP=$(sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p' "$BOOT_FILE" | head -1)
    case "$BP" in
      ''|*[!0-9]*) ;;
      *)
        if ! /bin/kill -0 "$BP" 2>/dev/null; then
          echo "Booted new process $BP exited before UI health handshake; treating as launch failure"
          break
        fi
        ;;
    esac
  fi
  /bin/sleep 0.1
  ELAPSED=$((ELAPSED + 1))
done

if [ -f "$BOOT_FILE" ]; then
  # App binary/JS executed (so launch was not held before execution) but never reached healthy UI: real launch failure.
  echo "Boot marker found without health handshake; initiating verified safe rollback"
  rollback_swap "NEW_VERSION_LAUNCH_FAILED"
else
  # Our code never started executing within window: external pre-execution hold (Gatekeeper/Open Anyway or system policy).
  write_pending_meta
  write_result "gatekeeper_pending" "AWAITING_GATEKEEPER_APPROVAL" "$EXPECTED_VERSION"
  echo "App code never started executing within $HEALTH_TIMEOUT_SEC s (open exit=$OPEN_RC) -> gatekeeper_pending; backup retained at $BACKUP_APP"
  exit 0
fi
`;
}

export function writeInstallHelperScript(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, buildInstallHelperScript(), { mode: 0o700 });
  fs.chmodSync(filePath, 0o700);
}

export interface InstallResultFile {
  status: 'success' | 'gatekeeper_pending' | 'rolled_back' | 'rollback_blocked' | 'aborted' | 'rollback_failed';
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
    if (!['success', 'gatekeeper_pending', 'rolled_back', 'rollback_blocked', 'aborted', 'rollback_failed'].includes(j.status)) return null;
    if (!/^[A-Z0-9_]{3,60}$/.test(j.code)) return null;
    return { status: j.status as InstallResultFile['status'], code: j.code, version: j.version };
  } catch {
    try { fs.rmSync(p, { force: true }); } catch { /* ignore */ }
    return null;
  }
}
