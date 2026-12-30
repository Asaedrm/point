#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  staging) domain=staging.cobrario.com ;;
  production) domain=cobrario.com ;;
  *) exit 2 ;;
esac
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ ]]
for role in web api; do
  docker build -f deploy/ci/Dockerfile --target "$role" --build-arg "PROFILE=$1" \
    --build-arg "DOMAIN=$domain" --build-arg "REVISION=$GITHUB_SHA" \
    --tag "cobrario-$role:$1" output
done
trap 'docker rm -f ci-api ci-web >/dev/null 2>&1 || true' EXIT
# Scratch database and random test key. No secrets or production mounts on the CI runner.
docker run -d --name ci-api --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp --tmpfs /data:uid=10001,gid=10001,mode=0700 -p 127.0.0.1:4303:4303 \
  -e "POINT_TOTP_KEY=$(openssl rand -hex 32)" "cobrario-api:$1" sh -ec '
    binary=/app/backend/target/release/point-api
    "$binary" init
    if "$binary" init 2>/dev/null; then exit 1; fi
    "$binary" verify
    exec bun scripts/api.js'
docker run -d --name ci-web --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp -p 127.0.0.1:8080:8080 "cobrario-web:$1"
for container in ci-api ci-web; do
  for _ in {1..30}; do
    status=$(docker inspect --format '{{.State.Health.Status}}' "$container")
    [[ $status == starting ]] || break
    sleep 2
  done
  [[ $status == healthy ]] || { docker logs "$container"; exit 1; }
done
LOCAL_CONTAINERS=1 bash deploy/ci/verify.sh "$1"
