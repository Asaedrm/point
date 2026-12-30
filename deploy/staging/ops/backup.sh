#!/bin/bash
# Run as root on the staging host. No signing, SMTP, FCM, TOTP or API keys.
set -euo pipefail
umask 077
export LC_ALL=C
base=/var/lib/cobrario-staging
api=point-api-arzszjqlmokvbuqv3usjs8rb
data=/data/point-staging/sqlite
cd "$base"
exec 9>backup.lock
flock -n 9
test -f recipient.pem
openssl x509 -checkend 604800 -noout -in recipient.pem
test "$(docker inspect --format '{{.State.Health.Status}}' "$api")" = healthy
test -f "$data/point.sqlite" && test -s "$data/point.sqlite" && test ! -L "$data/point.sqlite" || exit 1
test -d archives && test ! -L archives || exit 1
# Reserve room for VACUUM, journal and encryption even on a shared filesystem.
size=$(stat -c %s "$data/point.sqlite")
if [[ -f $data/point.sqlite-wal ]]; then size=$((size + $(stat -c %s "$data/point.sqlite-wal"))); fi
for path in "$data" archives; do
  df -Pk "$path" | awk -v need="$((3 * size / 1024 + 65536))" \
    'NR==2 {ok=($4 > need && $5+0 < 85)} END {exit !ok}' || { echo 'Falta espacio para la copia' >&2; exit 1; }
done
id="pilot-$(date -u +%Y%m%dT%H%M%SZ)"
target="$base/archives/$id.cms"
plain="$data/$id.sqlite"
for path in "$plain" "$target" "$target.part" "$target.sha256" "$target.sha256.part"; do
  [[ ! -e $path && ! -L $path ]] || exit 1
done
cleanup() {
  for path in "$plain" "$target.part" "$target.sha256.part"; do
    if [[ -f $path && ! -L $path ]]; then unlink "$path"; fi
  done
}
trap cleanup EXIT
docker exec "$api" /app/backend/target/release/point-api backup "/data/$id.sqlite"
test -f "$plain" && test -s "$plain" && test ! -L "$plain" || exit 1
openssl cms -encrypt -binary -aes-256-gcm -in "$plain" -outform DER -out "$target.part" recipient.pem
test "$(stat -c %s "$target.part")" -gt "$(stat -c %s "$plain")"
openssl cms -cmsout -noout -inform DER -in "$target.part"
unlink "$plain"
digest=$(sha256sum "$target.part" | cut -d' ' -f1)
printf '%s  %s.cms\n' "$digest" "$id" > "$target.sha256.part"
sync -f "$target.part" "$target.sha256.part"
# Publish the archive last. Both links fail if their destinations already exist.
ln -T "$target.sha256.part" "$target.sha256"
ln -T "$target.part" "$target"
sync -f archives
cd archives
sha256sum -c "$id.cms.sha256"
cat "$id.cms.sha256"
# Keep one older verified generation even after an extended outage. Never retire
# legacy archives, unexpected names or files without matching checksums.
shopt -s nullglob
archives=(pilot-????????T??????Z.cms)
kept=false
for ((i=${#archives[@]}-1; i>=0; --i)); do
  file=${archives[i]}
  [[ $file =~ ^pilot-[0-9]{8}T[0-9]{6}Z\.cms$ && $file < $id.cms ]] || continue
  [[ -f $file && ! -L $file && -f $file.sha256 && ! -L $file.sha256 ]] || continue
  if "$kept" && [[ -z $(find "$file" -mtime +30 -print -quit) ]]; then continue; fi
  actual=$(sha256sum "$file")
  expected=$(cat "$file.sha256")
  [[ -n $actual && $actual == "$expected" ]] || continue
  if ! "$kept"; then kept=true; continue; fi
  unlink "$file"
  unlink "$file.sha256"
done
