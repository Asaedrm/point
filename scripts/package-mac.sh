#!/bin/sh
# Sign the local demo outside synced folders. Finder metadata can invalidate a bundle.
set -eu
out="src-tauri/target/release/bundle/macos"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ditto --norsrc --noextattr "$out/Point.app" "$work/Point.app"
codesign --force --sign - "$work/Point.app"
codesign --verify --deep --strict "$work/Point.app"
ditto -c -k --keepParent --norsrc --noextattr "$work/Point.app" "$out/Point-macOS.zip"
echo "$out/Point-macOS.zip"
