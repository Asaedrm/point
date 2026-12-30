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

bundle() {
  CARGO_TARGET_DIR="$1" TAURI_SIGNING_PRIVATE_KEY="$TAURI_SIGNING_PRIVATE_KEY" \
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$TAURI_SIGNING_PRIVATE_KEY_PASSWORD" \
    bun --no-env-file run tauri bundle --ci --config src-tauri/target/channel.json --target "$2-apple-darwin" --bundles app
}

export -n TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
target="$PWD/src-tauri/target"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bundle "$target" universal
if [[ $CHANNEL == staging ]]; then
  # Slice the exact same build outside Cargo's cached directories. Tauri signs
  # each app and each updater archive independently, without recompiling Rust.
  for arch in aarch64 x86_64; do
    release="$tmp/$arch-apple-darwin/release"
    mkdir -p "$release"
    lipo "$target/universal-apple-darwin/release/point" -thin "${arch/aarch64/arm64}" -output "$release/point"
    bundle "$tmp" "$arch"
  done
fi
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD

verify_and_copy() {
  local archive="$1/$2-apple-darwin/release/bundle/macos/$name.app.tar.gz"
  local dir="$tmp/check-$2" dest="$3/Cobrario.app.tar.gz"
  local app="$dir/$name.app"
  # Check the app users actually receive, including the executable's slices.
  mkdir "$dir"
  tar -xzf "$archive" -C "$dir"
  codesign --verify --strict --deep "$app"
  if [[ $CHANNEL == production ]]; then
    codesign -dv --verbose=4 "$app" 2>&1 | grep -Fx "TeamIdentifier=$APPLE_TEAM_ID"
    xcrun stapler validate "$app"
  else
    codesign -dv --verbose=4 "$app" 2>&1 | grep -Fx 'Signature=adhoc'
  fi
  [[ $(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist") == "$id" ]]
  [[ $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist") == "$VERSION" ]]
  if [[ $2 == universal ]]; then
    lipo "$app/Contents/MacOS/point" -verify_arch arm64 x86_64
  else
    [[ $(lipo -archs "$app/Contents/MacOS/point") == "${2/aarch64/arm64}" ]]
  fi
  # The receiver verifies this signature against the channel's public key.
  base64 -D < "$archive.sig" | awk -F '\t' -v version="$VERSION" '
    NR == 3 && /^trusted comment: / { for (i=2; i<=NF; i++) if ($i == "version:" version) found++ }
    END { exit !(found == 1 && NR == 4) }'
  mkdir "$3"
  cp "$archive" "$dest"
  cp "$archive.sig" "$dest.sig"
  test -s "$dest.sig"
}

verify_and_copy "$target" universal desktop
if [[ $CHANNEL == staging ]]; then
  for arch in aarch64 x86_64; do
    verify_and_copy "$tmp" "$arch" "desktop/darwin-$arch"
  done
fi
