#!/bin/bash
set -euo pipefail
umask 077
cd /var/lib/cobrario-staging
ok=true
warn() { logger -t cobrario-staging -p daemon.err -- "$1"; printf '%s\n' "$1" >&2; ok=false; }
for url in https://api.cobrario.com/readyz https://caja.cobrario.com/ https://admin.cobrario.com/ https://wallet.cobrario.com/ https://laveracruzana.cobrario.com/ https://papelytinta.cobrario.com/; do
  status=$(curl --silent --proto '=https' --output /dev/null --max-time 6 --write-out '%{http_code}' "$url") || status=000
  test "$status" = 200 || warn "HTTP $status $url"
done
for svc in point-api-arzszjqlmokvbuqv3usjs8rb point-web-dctvpsbvabx3xjgqecmvmrxm; do
  test "$(docker inspect --format '{{.State.Health.Status}}' "$svc")" = healthy || warn "container $svc"
  mem=$(docker stats --no-stream --format '{{.MemPerc}}' "$svc" | cut -d. -f1) || mem=100
  test "${mem:-100}" -lt 85 || warn "memoria $svc"
done
test "$(df -P /data | awk 'NR==2 {print $5+0}')" -lt 85 || warn 'disco'
test -n "$(find archives -name 'pilot-*.cms' -type f -size +0 -mmin -1620 -print -quit)" || warn 'sin copia cifrada durante 27 h'
"$ok"
