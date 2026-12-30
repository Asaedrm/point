#!/bin/sh
# Refuse to point a new build at the old pilot after a DNS cutover.
set -eu
case "${1:-}" in
  pilot) origin=https://api.cobrario.com; expected=staging ;;
  staging) origin=https://api.staging.cobrario.com; expected=staging ;;
  production) origin=https://api.cobrario.com; expected=production ;;
  *) exit 2 ;;
esac
ready=$(curl -fsS --max-time 10 "$origin/readyz")
printf '%s' "$ready" | jq -e --arg env "$expected" \
  '.service == "point-api" and .ready == true and .environment == $env' >/dev/null ||
  { echo 'La API no corresponde al entorno solicitado.' >&2; exit 1; }
channel=$1
shift
for arg in "$@"; do
  case "$arg" in *POINT_POS_URL*|*POINT_ENVIRONMENT*|*dart-define-from-file*) exit 2 ;; esac
done
exec "$(dirname "$0")/run.sh" "$@" "--dart-define=POINT_POS_URL=$origin" "--dart-define=POINT_ENVIRONMENT=$channel"
