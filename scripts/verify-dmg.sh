#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DMG="${1:-$(ls -t "$ROOT"/release/Kimia-*-arm64.dmg 2>/dev/null | head -1 || true)}"
[ -n "$DMG" ] && [ -f "$DMG" ] || { echo "DMG missing (expected release/Kimia-<version>-arm64.dmg)"; exit 1; }

echo "DMG: $DMG"
echo "SHA256:" && shasum -a 256 "$DMG"
MOUNT="/tmp/kimia-dmg-mount-$$"
mkdir -p "$MOUNT"
hdiutil attach "$DMG" -nobrowse -readonly -mountpoint "$MOUNT" >/tmp/kb-hdiutil.log
trap 'hdiutil detach "$MOUNT" -quiet || true; rm -rf "$MOUNT"' EXIT

test -d "$MOUNT/Kimia.app" || { echo "Missing Kimia.app inside DMG"; exit 1; }
test -L "$MOUNT/Applications" || { echo "Missing drag-to-Applications symlink in DMG"; ls -la "$MOUNT"; exit 1; }
echo "DMG contents verified (Kimia.app + Applications symlink)."

PLIST="$MOUNT/Kimia.app/Contents/Info.plist"
[ "$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$PLIST")" = "ai.kimibot.desktop" ] || { echo "Unexpected bundle identifier"; exit 1; }
[ -f "$MOUNT/Kimia.app/Contents/Resources/icon.icns" ] || { echo "Missing default icon.icns"; exit 1; }
[ -f "$MOUNT/Kimia.app/Contents/Resources/resources/icons/icon-dark.icns" ] || { echo "Missing dark Dock icon resource"; exit 1; }
[ -f "$MOUNT/Kimia.app/Contents/Resources/resources/icons/icon-light.icns" ] || { echo "Missing light Dock icon resource"; exit 1; }
[ -f "$MOUNT/Kimia.app/Contents/Resources/app-update.yml" ] || { echo "Missing app-update.yml for electron-updater"; exit 1; }
[ -f "$ROOT/release/latest-mac.yml" ] || { echo "Missing latest-mac.yml updater metadata"; exit 1; }
ls "$ROOT"/release/Kimia-*-arm64.zip >/dev/null || { echo "Missing updater ZIP artifact"; exit 1; }

BIN="$MOUNT/Kimia.app/Contents/MacOS/Kimia"
echo "App executable architectures:" && file "$BIN"
ARCHS=$(lipo -archs "$BIN")
echo "lipo archs: $ARCHS"
case "$ARCHS" in *arm64*) ;; *) echo "DMG app is not arm64"; exit 1 ;; esac

DEST_DIR="$HOME/Applications"
mkdir -p "$DEST_DIR"
pkill -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" 2>/dev/null || true
rm -rf "$DEST_DIR/Kimia.app"
ditto "$MOUNT/Kimia.app" "$DEST_DIR/Kimia.app"

codesign -dv "$DEST_DIR/Kimia.app" 2>&1 | head -5 || true
echo "Launching installed app via LaunchServices 'open'..."
open -n "$DEST_DIR/Kimia.app"
sleep 6
if pgrep -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" >/dev/null; then
  echo "Installed app is RUNNING from $DEST_DIR after LaunchServices open"
  osascript -e 'tell application "Kimia" to quit' || true
  sleep 3
  if pgrep -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" >/dev/null; then
    pkill -f "$DEST_DIR/Kimia.app/Contents/MacOS/Kimia" || true
  fi
  echo "PASS: DMG verified and Kimia.app launched via LaunchServices"
else
  echo "FAIL: installed app did not stay running after open"
  exit 1
fi
