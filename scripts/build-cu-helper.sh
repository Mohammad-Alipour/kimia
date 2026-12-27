#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/resources/native"
TMP_DIR="$(mktemp -d /tmp/kimia-native-build.XXXXXX)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Compiling kb-pty (universal arm64 + x86_64)..."
swiftc -O -target arm64-apple-macosx14.0 "$ROOT/native/kb-pty.swift" -o "$TMP_DIR/kb-pty-arm64"
swiftc -O -target x86_64-apple-macosx14.0 "$ROOT/native/kb-pty.swift" -o "$TMP_DIR/kb-pty-x86_64"
lipo -create "$TMP_DIR/kb-pty-arm64" "$TMP_DIR/kb-pty-x86_64" -output "$ROOT/resources/native/kb-pty"

echo "Compiling kb-cu-helper (universal arm64 + x86_64)..."
swiftc -O -target arm64-apple-macosx14.0 "$ROOT/native/kb-cu.swift" -o "$TMP_DIR/kb-cu-arm64" -framework AppKit
swiftc -O -target x86_64-apple-macosx14.0 "$ROOT/native/kb-cu.swift" -o "$TMP_DIR/kb-cu-x86_64" -framework AppKit
lipo -create "$TMP_DIR/kb-cu-arm64" "$TMP_DIR/kb-cu-x86_64" -output "$ROOT/resources/native/kb-cu-helper"

codesign --force --sign - "$ROOT/resources/native/kb-pty" 2>/dev/null || true
codesign --force --sign - "$ROOT/resources/native/kb-cu-helper" 2>/dev/null || true
chmod 0755 "$ROOT/resources/native/kb-pty" "$ROOT/resources/native/kb-cu-helper"
"$ROOT/resources/native/kb-cu-helper" permissions
lipo -info "$ROOT/resources/native/kb-pty" "$ROOT/resources/native/kb-cu-helper"
file "$ROOT/resources/native/kb-pty" "$ROOT/resources/native/kb-cu-helper"
