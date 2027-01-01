#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="${1:-arm64}"
case "$ARCH" in arm64|x64) ;; *) echo "Arch must be arm64 or x64"; exit 1 ;; esac

EXPECTED_LIPO=$([ "$ARCH" = "arm64" ] && echo arm64 || echo x86_64)
VERSION="$(node -p 'JSON.parse(require("fs").readFileSync("package.json","utf8")).version' --input-type=commonjs 2>/dev/null || node -e 'console.log(require("./package.json").version)' "$ROOT")"
DMG="$ROOT/release/Kimia-${VERSION}-${ARCH}.dmg"
[ -f "$DMG" ] || { echo "DMG missing for arch $ARCH (expected release/Kimia-<version>-${ARCH}.dmg)"; exit 1; }

echo "DMG: $DMG"
echo "SHA256:" && shasum -a 256 "$DMG"
MOUNT="/tmp/kimia-dmg-mount-$$"
mkdir -p "$MOUNT"
hdiutil attach "$DMG" -nobrowse -readonly -mountpoint "$MOUNT" >/tmp/kb-hdiutil.log
VERIFY_TMP="$(mktemp -d /tmp/kimia-dmg-verify-XXXXXX)"
trap 'pkill -9 -f "$VERIFY_TMP" 2>/dev/null || true; hdiutil detach "$MOUNT" -quiet || true; rm -rf "$MOUNT" "$VERIFY_TMP"' EXIT

test -d "$MOUNT/Kimia.app" || { echo "Missing Kimia.app inside DMG"; exit 1; }
test -L "$MOUNT/Applications" || { echo "Missing drag-to-Applications symlink in DMG"; exit 1; }

PLIST="$MOUNT/Kimia.app/Contents/Info.plist"
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$PLIST")" = "ai.kimibot.desktop" ] || { echo "Unexpected bundle identifier"; exit 1; }
[ -f "$MOUNT/Kimia.app/Contents/Resources/icon.icns" ] || { echo "Missing default icon.icns"; exit 1; }
[ -f "$MOUNT/Kimia.app/Contents/Resources/resources/icons/icon-dark.icns" ] || { echo "Missing dark Dock icon resource"; exit 1; }
[ -f "$MOUNT/Kimia.app/Contents/Resources/resources/icons/icon-light.icns" ] || { echo "Missing light Dock icon resource"; exit 1; }

BIN="$MOUNT/Kimia.app/Contents/MacOS/Kimia"
ARCHS=$(lipo -archs "$BIN")
echo "Main executable lipo archs: $ARCHS (expected exact $EXPECTED_LIPO)"
[ "$ARCHS" = "$EXPECTED_LIPO" ] || { echo "Binary architecture mismatch: expected $EXPECTED_LIPO got $ARCHS"; exit 1; }

codesign --verify --deep --strict "$MOUNT/Kimia.app"
echo "codesign --verify --deep --strict PASS (Ad-hoc signed bundle integrity verified)."

if [ "$ARCH" != "arm64" ]; then
  echo "Verified $ARCH package structure and architectures (skipping host install on non-matching arch)."
  exit 0
fi

DEST_DIR="$VERIFY_TMP/Applications"
DATA_DIR="$VERIFY_TMP/data"
mkdir -p "$DEST_DIR" "$DATA_DIR"
ditto "$MOUNT/Kimia.app" "$DEST_DIR/Kimia.app"

codesign -dv "$DEST_DIR/Kimia.app" 2>&1 | head -6 || true
echo "Launching isolated DMG copy via LaunchServices 'open' with dedicated data dir (never touches ~/Applications/Kimia.app or real user data)..."
open -n "$DEST_DIR/Kimia.app" --args --kimia-data-dir="$DATA_DIR" --use-mock-keychain
RUNNING=false
HEALTH_OK=false
for _ in $(seq 1 20); do
  if pgrep -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" >/dev/null; then
    RUNNING=true
    if ls "$DATA_DIR/updates/launch-health-"*.json >/dev/null 2>&1; then
      HEALTH_OK=true
      break
    fi
  fi
  sleep 1
done
if [ "$RUNNING" = "true" ]; then
  echo "Isolated app is RUNNING from $DEST_DIR after LaunchServices open (health marker: $HEALTH_OK)"
  # Wait briefly for SQLite initialization and verify database integrity if created.
  DB_FILE="$DATA_DIR/kimi-bot.sqlite"
  if [ -f "$DB_FILE" ]; then
    INTEGRITY="$(sqlite3 -readonly "$DB_FILE" 'PRAGMA integrity_check;' 2>&1 || true)"
    echo "SQLite integrity_check: $INTEGRITY"
    [ "$INTEGRITY" = "ok" ] || { echo "FAIL: SQLite integrity_check failed: $INTEGRITY"; exit 1; }
    SCHEMA_VER="$(sqlite3 -readonly "$DB_FILE" 'SELECT COALESCE(MAX(version),0) FROM schema_migrations;' 2>&1 || true)"
    echo "SQLite schema_migrations max version: $SCHEMA_VER"
  else
    echo "NOTE: SQLite DB file not yet present at $DB_FILE (checked after wait)"
  fi
  pkill -TERM -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" || true
  for _ in 1 2 3 4 5; do
    if ! pgrep -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" >/dev/null; then break; fi
    sleep 1
  done
  pkill -9 -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" || true
  pkill -9 -f "$VERIFY_TMP" || true
  sleep 1
  echo "PASS: DMG verified and Kimia.app launched via LaunchServices in isolated temp dir (Stable app untouched)"
else
  echo "FAIL: isolated app did not stay running after open"
  exit 1
fi
