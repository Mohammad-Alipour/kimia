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
trap 'hdiutil detach "$MOUNT" -quiet || true; rm -rf "$MOUNT"' EXIT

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

DEST_DIR="$HOME/Applications"
mkdir -p "$DEST_DIR"
pkill -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" 2>/dev/null || true
rm -rf "$DEST_DIR/Kimia.app"
ditto "$MOUNT/Kimia.app" "$DEST_DIR/Kimia.app"

codesign -dv "$DEST_DIR/Kimia.app" 2>&1 | head -6 || true
echo "Launching installed app via LaunchServices 'open'..."
open -n "$DEST_DIR/Kimia.app"
sleep 6
if pgrep -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" >/dev/null; then
  echo "Installed app is RUNNING from $DEST_DIR after LaunchServices open"
  pkill -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" || true
  sleep 1
  echo "PASS: DMG verified and Kimia.app launched via LaunchServices"
else
  echo "FAIL: installed app did not stay running after open"
  exit 1
fi
