#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/resources/native"
echo "Compiling kb-pty (arm64)..."
swiftc -O -target arm64-apple-macosx14.0 "$ROOT/native/kb-pty.swift" -o "$ROOT/resources/native/kb-pty"
echo "Compiling kb-cu-helper (arm64)..."
swiftc -O -target arm64-apple-macosx14.0 "$ROOT/native/kb-cu.swift" -o "$ROOT/resources/native/kb-cu-helper" -framework AppKit
codesign --force --sign - "$ROOT/resources/native/kb-pty" 2>/dev/null || true
codesign --force --sign - "$ROOT/resources/native/kb-cu-helper" 2>/dev/null || true
chmod 0755 "$ROOT/resources/native/kb-pty" "$ROOT/resources/native/kb-cu-helper"
"$ROOT/resources/native/kb-cu-helper" permissions
file "$ROOT/resources/native/kb-pty" "$ROOT/resources/native/kb-cu-helper"
