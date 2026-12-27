#!/bin/sh
# Run after bun scripts/release.ts --staging. Avoid Finder metadata while signing.
set -eu
bun run tauri build --config src-tauri/tauri.staging.conf.json --bundles app
out="src-tauri/target/release/bundle/macos"
app="Cobrario Staging.app"
zip="$out/Cobrario-Staging-macOS.zip"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
test "$(plutil -extract CFBundleIdentifier raw "$out/$app/Contents/Info.plist")" = com.cobrario.staging.pos
ditto --norsrc --noextattr "$out/$app" "$work/$app"
codesign --force --sign - "$work/$app"
codesign --verify --deep --strict "$work/$app"
ditto -c -k --keepParent --norsrc --noextattr "$work/$app" "$zip"
ditto -x -k "$zip" "$work/check"
codesign --verify --deep --strict "$work/check/$app"
# Copy the signed bundle contents back to the target. The archive remains
# usable even if a sync provider adds resource forks to the local .app.
ditto --norsrc --noextattr "$work/$app/Contents" "$out/$app/Contents"
codesign --verify --deep "$out/$app"
ditto --norsrc --noextattr "$out/$app" "$work/local/$app"
codesign --verify --deep --strict "$work/local/$app"
shasum -a 256 "$zip"
