#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/resources/native"
TMP_DIR="$(mktemp -d /tmp/kimia-native-build.XXXXXX)"
cat > "$TMP_DIR/speech-Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>ai.kimibot.speech</string>
<key>CFBundleName</key><string>kb-speech</string>
<key>CFBundleExecutable</key><string>kb-speech</string>
<key>NSMicrophoneUsageDescription</key><string>Kimia uses the microphone for voice dictation and voice mode in the message composer.</string>
<key>NSSpeechRecognitionUsageDescription</key><string>Kimia uses speech recognition to convert your voice to text in the message composer.</string>
</dict></plist>
PLIST
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Compiling kb-pty (universal arm64 + x86_64)..."
swiftc -O -target arm64-apple-macosx14.0 "$ROOT/native/kb-pty.swift" -o "$TMP_DIR/kb-pty-arm64"
swiftc -O -target x86_64-apple-macosx14.0 "$ROOT/native/kb-pty.swift" -o "$TMP_DIR/kb-pty-x86_64"
lipo -create "$TMP_DIR/kb-pty-arm64" "$TMP_DIR/kb-pty-x86_64" -output "$ROOT/resources/native/kb-pty"

echo "Compiling kb-cu-helper (universal arm64 + x86_64)..."
swiftc -O -target arm64-apple-macosx14.0 "$ROOT/native/kb-cu.swift" -o "$TMP_DIR/kb-cu-arm64" -framework AppKit
swiftc -O -target x86_64-apple-macosx14.0 "$ROOT/native/kb-cu.swift" -o "$TMP_DIR/kb-cu-x86_64" -framework AppKit
lipo -create "$TMP_DIR/kb-cu-arm64" "$TMP_DIR/kb-cu-x86_64" -output "$ROOT/resources/native/kb-cu-helper"

echo "Compiling kb-speech (universal arm64 + x86_64)..."
swiftc -O -target arm64-apple-macosx14.0 "$ROOT/native/kb-speech.swift" -o "$TMP_DIR/kb-speech-arm64" -framework Speech -framework AVFoundation -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$TMP_DIR/speech-Info.plist"
swiftc -O -target x86_64-apple-macosx14.0 "$ROOT/native/kb-speech.swift" -o "$TMP_DIR/kb-speech-x86_64" -framework Speech -framework AVFoundation -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$TMP_DIR/speech-Info.plist"
lipo -create "$TMP_DIR/kb-speech-arm64" "$TMP_DIR/kb-speech-x86_64" -output "$ROOT/resources/native/kb-speech"

codesign --force --sign - "$ROOT/resources/native/kb-pty" 2>/dev/null || true
codesign --force --sign - "$ROOT/resources/native/kb-cu-helper" 2>/dev/null || true
codesign --force --sign - "$ROOT/resources/native/kb-speech" 2>/dev/null || true
chmod 0755 "$ROOT/resources/native/kb-pty" "$ROOT/resources/native/kb-cu-helper" "$ROOT/resources/native/kb-speech"
"$ROOT/resources/native/kb-cu-helper" permissions
lipo -info "$ROOT/resources/native/kb-pty" "$ROOT/resources/native/kb-cu-helper" "$ROOT/resources/native/kb-speech"
file "$ROOT/resources/native/kb-pty" "$ROOT/resources/native/kb-cu-helper" "$ROOT/resources/native/kb-speech"
