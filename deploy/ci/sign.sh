#!/usr/bin/env bash
# GitHub-hosted ephemeral macOS runner. Do not pass signing credentials to build scripts.
set -euo pipefail
: "${TAURI_SIGNING_PRIVATE_KEY:?}" "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:?}"
case "${CHANNEL:-}" in
  production)
    : "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}" "${APPLE_SIGNING_IDENTITY:?}"
    : "${APPLE_ID:?}" "${APPLE_PASSWORD:?}" "${APPLE_TEAM_ID:?}"
    [[ $APPLE_SIGNING_IDENTITY == 'Developer ID Application: '* ]]
    name=Cobrario
    id=com.point.tienda ;;
  staging)
    # The staging config requests ad-hoc codesign. Never import an Apple identity here.
    unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY
    unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH
    name='Cobrario Staging'
    id=com.cobrario.staging.pos ;;
  *) exit 2 ;;
esac
bun --no-env-file run tauri bundle --ci --config src-tauri/target/channel.json --target universal-apple-darwin --bundles app
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
out=src-tauri/target/universal-apple-darwin/release/bundle/macos
app="$out/$name.app"
codesign --verify --strict --deep "$app"
if [[ $CHANNEL == production ]]; then
  codesign -dv --verbose=4 "$app" 2>&1 | grep -Fx "TeamIdentifier=$APPLE_TEAM_ID"
  xcrun stapler validate "$app"
else
  codesign -dv --verbose=4 "$app" 2>&1 | grep -Fx 'Signature=adhoc'
fi
[[ $(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist") == "$id" ]]
[[ $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist") == "$VERSION" ]]
lipo "$app/Contents/MacOS/point" -verify_arch arm64 x86_64
# Reject a detached signature missing the version before transferring it. The
# receiver verifies the signature against the channel's key before publication.
base64 -D < "$app.tar.gz.sig" | awk -F '\t' -v version="$VERSION" '
  NR == 3 && /^trusted comment: / { for (i=2; i<=NF; i++) if ($i == "version:" version) found++ }
  END { exit !(found == 1 && NR == 4) }'
mkdir desktop
cp "$app.tar.gz" desktop/Cobrario.app.tar.gz
cp "$app.tar.gz.sig" desktop/Cobrario.app.tar.gz.sig
test -s desktop/Cobrario.app.tar.gz.sig
