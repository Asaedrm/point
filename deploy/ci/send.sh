#!/usr/bin/env bash
# The host key comes from a protected environment, never from a network scan.
set -euo pipefail
branch=staging
if [[ $CHANNEL == production ]]; then branch=main; fi
[[ $CHANNEL == production || $CHANNEL == staging ]]
[[ $1 == services || $1 == desktop ]]
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ && $DEPLOY_HOST =~ ^[[:alnum:]][[:alnum:].-]+$ ]]
[[ $GITHUB_REF == refs/heads/$branch && $GITHUB_SHA == "$(gh api "repos/$GITHUB_REPOSITORY/commits/$branch" --jq '.sha')" ]]
umask 077
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
printf '%s\n' "${SSH_KEY:?}" > "$dir/key"
printf '%s\n' "${SSH_KNOWN_HOSTS:?}" > "$dir/known"
unset SSH_KEY SSH_KNOWN_HOSTS
remote=(ssh -F /dev/null -T -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=15
        -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$dir/known"
        -o GlobalKnownHostsFile=/dev/null -i "$dir/key" "cobrario-$CHANNEL-$1@$DEPLOY_HOST")
case $1 in
  services)
    [[ $API_DIGEST =~ ^sha256:[a-f0-9]{64}$ && $WEB_DIGEST =~ ^sha256:[a-f0-9]{64}$ ]]
    if [[ $CHANNEL == production ]]; then
      bash deploy/ci/verify.sh staging
      # A successful response from the old pilot must never authorize the initial cutover.
      status=$(curl -sS --max-time 10 -w '%{http_code}' -o "$dir/current" https://api.cobrario.com/readyz)
      case $status in
        200) jq -e '.service == "point-api" and .environment == "production"' "$dir/current" >/dev/null ;;
        404|502|503) ! grep -q staging "$dir/current" || exit 1 ;;
        *) exit 1 ;;
      esac
    fi
    printf '%s\n%s\n' "$GITHUB_ACTOR" "${GH_TOKEN:?}" |
      "${remote[@]}" "services $CHANNEL $GITHUB_SHA $API_DIGEST $WEB_DIGEST"
    bash deploy/ci/verify.sh "$CHANNEL" ;;
  desktop)
    [[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
    bash deploy/ci/verify.sh "$CHANNEL"
    python3 -B deploy/ci/preflight.py
    files=(Cobrario.app.tar.gz)
    if [[ $CHANNEL == staging ]]; then
      files+=(darwin-aarch64/Cobrario.app.tar.gz darwin-x86_64/Cobrario.app.tar.gz)
    fi
    {
      if [[ $CHANNEL == staging ]]; then printf 'cobrario-macos-v2\n'; fi
      for path in "${files[@]}"; do
        file="desktop/$path"
        if [[ $CHANNEL == staging ]]; then printf '%d\n' "$(wc -c < "$file")"; fi
        tr -d '\r\n' < "$file.sig"
        printf '\n'
        cat "$file"
      done
    } | "${remote[@]}" "desktop $CHANNEL $GITHUB_SHA $VERSION"
    domain=cobrario.com
    if [[ $CHANNEL == staging ]]; then domain=staging.cobrario.com; fi
    base="https://app.$domain/desktop/$CHANNEL"
    curl -fsS --max-time 20 "$base/latest.json" |
      jq -e --arg version "$VERSION" --arg sha "$GITHUB_SHA" '.version == $version and .revision == $sha' >/dev/null
    for path in "${files[@]}"; do
      url="$base/$VERSION/$path"
      curl -fsS --max-time 180 "$url" | cmp - "desktop/$path"
      if [[ $CHANNEL == staging ]]; then
        # Confirm the proxy delivers the exact requested interval, not a full 200.
        curl -fsS --max-time 15 --range 17-80 -D "$dir/headers" "$url" -o "$dir/part"
        grep -Eiq '^content-range: bytes 17-80/[0-9]+' "$dir/headers"
        dd if="desktop/$path" bs=1 skip=17 count=64 2>/dev/null | cmp - "$dir/part"
      fi
    done
    echo "Instalador macOS · $base/$VERSION/Cobrario.app.tar.gz" >> "$GITHUB_STEP_SUMMARY" ;;
  *) exit 2 ;;
esac
