#!/usr/bin/env bash
# The same health and isolation checks run against local containers and the public proxy.
set -euo pipefail
case "${1:-}" in
  staging) domain=staging.cobrario.com; other=cobrario.com ;;
  production) domain=cobrario.com; other=staging.cobrario.com ;;
  *) exit 2 ;;
esac
[[ ${GITHUB_SHA:-} =~ ^[0-9a-f]{40}$ ]] || exit 2
request() {
  local host=$1 path=$2
  shift 2
  local url="https://$host"
  if [[ ${LOCAL_CONTAINERS:-} == 1 ]]; then
    url=http://127.0.0.1:8080
    if [[ $host == api.* ]]; then url=http://127.0.0.1:4303; fi
  fi
  curl --silent --show-error --max-time 10 --retry 4 --retry-delay 2 --retry-connrefused \
    -H "Host: $host" "$@" "$url$path"
}
info=$(request "api.$domain" "/readyz?rev=$GITHUB_SHA" -f)
jq -e --arg env "$1" --arg sha "$GITHUB_SHA" \
  '.ready == true and .environment == $env and .revision == $sha' <<<"$info" >/dev/null
for prefix in app. caja. wallet. admin. ''; do
  request "$prefix$domain" "/version.json?rev=$GITHUB_SHA" -f |
    jq -e --arg env "$1" --arg sha "$GITHUB_SHA" '.environment == $env and .revision == $sha' >/dev/null
  [[ $(request "$prefix$domain" / -o /dev/null -w '%{http_code}') == 200 ]]
done
request "api.$domain" /mock/info -f -d '{}' -H "Origin: https://app.$domain" |
  jq -e --arg url "https://wallet.$domain/" '.url == $url' >/dev/null
[[ $(request "api.$domain" /mock/info -d '{}' -H "Origin: https://app.$other" -o /dev/null -w '%{http_code}') == 403 ]]
# Check the channel before exercising credentials or creating any business data.
identity_status() {
  request "api.$domain" /api/pos/identity -H "Origin: https://app.$domain" \
    -H 'Content-Type: application/json' -d '{"action":"config"}' -o /dev/null -w '%{http_code}' "$@"
}
[[ $(identity_status -H "X-Point-Environment: $1") == 200 ]]
if [[ $1 == production ]]; then
  [[ $(identity_status) == 412 ]]
  [[ $(identity_status -H 'X-Point-Environment: staging') == 412 ]]
else
  [[ $(identity_status -H 'X-Point-Environment: production') == 412 ]]
fi
echo "$1 · $GITHUB_SHA · API, cinco destinos web y aislamiento de orígenes verificados"
