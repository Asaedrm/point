#!/bin/bash
set -euo pipefail
umask 077
export LC_ALL=C
cd /var/lib/cobrario-staging
ok=true
warn() { logger -t cobrario-staging -p daemon.err -- "$1"; printf '%s\n' "$1" >&2; ok=false; }
for url in https://api.cobrario.com/readyz https://app.cobrario.com/ https://caja.cobrario.com/ https://admin.cobrario.com/ https://wallet.cobrario.com/ https://laveracruzana.cobrario.com/ https://papelytinta.cobrario.com/; do
  status=$(curl --silent --proto '=https' --output /dev/null --max-time 6 --write-out '%{http_code}' "$url") || status=000
  test "$status" = 200 || warn "HTTP $status $url"
done
for svc in point-api-arzszjqlmokvbuqv3usjs8rb point-web-dctvpsbvabx3xjgqecmvmrxm; do
  test "$(docker inspect --format '{{.State.Health.Status}}' "$svc")" = healthy || warn "container $svc"
  mem=$(docker stats --no-stream --format '{{.MemPerc}}' "$svc" | cut -d. -f1) || mem=100
  test "${mem:-100}" -lt 85 || warn "memoria $svc"
done
data=/data/point-staging/sqlite
for path in "$data" archives; do
  test "$(df -P "$path" | awk 'NR==2 {print $5+0}')" -lt 85 || warn "disco $path"
done
[[ -f $data/point.sqlite && -s $data/point.sqlite && ! -L $data/point.sqlite ]] || warn 'base ausente o inválida'
leftover=$(find "$data" -maxdepth 1 \( -name 'pilot-????????T??????Z.sqlite*' -o -name '.point-backup-*' \) -mmin +5 -print -quit) || leftover=unknown
[[ -z $leftover ]] || warn 'revisar instantáneas sin cifrar en el volumen'
openssl x509 -checkend 604800 -noout -in recipient.pem >/dev/null || warn 'certificado de copias próximo a expirar o inválido'
check_latest() (
  [[ -d archives && ! -L archives ]] || exit 1
  cd archives || exit 1
  shopt -s nullglob
  files=(pilot-????????T??????Z.cms)
  (( ${#files[@]} > 0 )) || exit 1
  file=${files[${#files[@]}-1]}
  [[ $file =~ ^pilot-([0-9]{8})T([0-9]{2})([0-9]{2})([0-9]{2})Z\.cms$ ]] || exit 1
  # Use the UTC snapshot time, not mtime. Touching or re-copying an old file must not reset its age.
  stamp=$(date -u -d "${BASH_REMATCH[1]} ${BASH_REMATCH[2]}:${BASH_REMATCH[3]}:${BASH_REMATCH[4]}" +%s) || exit 1
  age=$(( $(date -u +%s) - stamp ))
  (( age >= 0 && age <= 27 * 3600 )) || exit 1
  [[ -f $file && -s $file && ! -L $file && -f $file.sha256 && -s $file.sha256 && ! -L $file.sha256 ]] || exit 1
  actual=$(sha256sum "$file") || exit 1
  expected=$(cat "$file.sha256") || exit 1
  [[ -n $actual && $actual == "$expected" ]]
)
check_latest || warn 'última copia ausente, dañada o fuera de las últimas 27 h'
"$ok"
