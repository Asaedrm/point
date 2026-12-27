#!/bin/sh
# Sign the local demo outside synced folders. Finder metadata can invalidate a bundle.
set -eu
out="src-tauri/target/release/bundle/macos"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ditto --norsrc --noextattr "$out/Cobrario.app" "$work/Cobrario.app"
codesign --force --sign - "$work/Cobrario.app"
codesign --verify --deep --strict "$work/Cobrario.app"
ditto -c -k --keepParent --norsrc --noextattr "$work/Cobrario.app" "$out/Cobrario-macOS.zip"
echo "$out/Cobrario-macOS.zip"
