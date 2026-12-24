#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DMG="$ROOT/release/KimiBot-arm64.dmg"
[ -f "$DMG" ] || { echo "DMG missing: $DMG"; exit 1; }

echo "SHA256:" && shasum -a 256 "$DMG"
MOUNT="/tmp/kb-dmg-mount-$$"
mkdir -p "$MOUNT"
hdiutil attach "$DMG" -nobrowse -readonly -mountpoint "$MOUNT" >/tmp/kb-hdiutil.log
trap 'hdiutil detach "$MOUNT" -quiet || true; rm -rf "$MOUNT"' EXIT

test -d "$MOUNT/Kimi Bot.app" || { echo "Missing Kimi Bot.app inside DMG"; exit 1; }
test -L "$MOUNT/Applications" || { echo "Missing drag-to-Applications symlink in DMG"; ls -la "$MOUNT"; exit 1; }
echo "DMG contents verified (Kimi Bot.app + Applications symlink)."

BIN="$MOUNT/Kimi Bot.app/Contents/MacOS/Kimi Bot"
echo "App executable architectures:" && file "$BIN"
ARCHS=$(lipo -archs "$BIN")
echo "lipo archs: $ARCHS"
case "$ARCHS" in *arm64*) ;; *) echo "DMG app is not arm64"; exit 1 ;; esac

# Install to real user Applications directory (no sudo needed) and launch via LaunchServices (Finder-equivalent)
DEST_DIR="$HOME/Applications"
mkdir -p "$DEST_DIR"
rm -rf "$DEST_DIR/Kimi Bot.app"
ditto "$MOUNT/Kimi Bot.app" "$DEST_DIR/Kimi Bot.app"

codesign -dv "$DEST_DIR/Kimi Bot.app" 2>&1 | head -5 || true
echo "Launching installed app via LaunchServices 'open'..."
open -n "$DEST_DIR/Kimi Bot.app"
sleep 6
if pgrep -f "Kimi Bot.app/Contents/MacOS/Kimi Bot" >/dev/null; then
  echo "Installed app is RUNNING from $DEST_DIR after LaunchServices open"
  osascript -e 'tell application "Kimi Bot" to quit' || true
  sleep 3
  if pgrep -f "Kimi Bot.app/Contents/MacOS/Kimi Bot" >/dev/null; then
    pkill -f "Kimi Bot.app/Contents/MacOS/Kimi Bot" || true
  fi
  echo "PASS: DMG verified and installed app launched via LaunchServices"
else
  echo "FAIL: installed app did not stay running after open"
  exit 1
fi
