#!/bin/sh
# Run from repository root after compiling the staging profile.
set -eu
export COPYFILE_DISABLE=1
for app in point wallet admin; do
  dir=dist/staging/$app/browser
  grep -Fq '<title>Staging · ' "$dir/index.html"
  grep -Fq 'https://api-point-staging.asaedrm.com' "$dir"/*.js
  if grep -Eq 'https?://(point|wallet|admin)\.asaedrm\.com' "$dir"/*.js; then
    echo "Destino de producción en $app" >&2
    exit 1
  fi
  if find "$dir" \( -type l -o -name '*.map' -o -name '.*' \) -print | grep -q .; then
    echo "Revisa archivos adicionales en $app" >&2
    exit 1
  fi
done
tar -czf - deploy/staging/Dockerfile.web deploy/staging/web.ts deploy/staging/origins.ts \
  dist/staging/point/browser dist/staging/wallet/browser dist/staging/admin/browser
