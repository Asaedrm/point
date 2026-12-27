#!/bin/bash
# Run as root on the staging host. No signing, SMTP, FCM, TOTP or API keys.
set -euo pipefail
umask 077
base=/var/lib/cobrario-staging
api=point-api-arzszjqlmokvbuqv3usjs8rb
data=/data/point-staging/sqlite
cd "$base"
exec 9>backup.lock
flock -n 9
test -f recipient.pem
openssl x509 -checkend 604800 -noout -in recipient.pem
test "$(docker inspect --format '{{.State.Health.Status}}' "$api")" = healthy
id="pilot-$(date -u +%Y%m%dT%H%M%SZ)"
target="$base/archives/$id.cms"
plain="$data/$id.sqlite"
test ! -e "$target" && test ! -e "$plain" || exit 1
docker exec "$api" /app/backend/target/release/point-api backup "/data/$id.sqlite"
trap 'unlink "$plain"; if test -f "$target.part"; then unlink "$target.part"; fi' EXIT
test -s "$plain" && test ! -L "$plain" || exit 1
openssl cms -encrypt -binary -aes-256-gcm -in "$plain" -outform DER -out "$target.part" recipient.pem
test -s "$target.part"
mv -n "$target.part" "$target"
sha256sum "$target"
# Only rotate files created by this job. Never delete the last successful copy.
find "$base/archives" -type f -name 'pilot-????????T??????Z.cms' -mtime +30 -delete
