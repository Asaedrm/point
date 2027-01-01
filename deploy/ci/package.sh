#!/usr/bin/env bash
# Run at the root of the disposable profile. Only output/ enters the build context.
set -euo pipefail
[[ -f CI_PROFILE && $(cat CI_PROFILE) == "${1:-}" ]] || exit 2
case "${1:-}" in
  staging)
    dist=staging
    domain=staging.cobrario.com
    args=(scripts/release.ts --staging)
    entry=scripts/serve-staging.ts ;;
  production)
    dist=release
    domain=cobrario.com
    cp src/wallet-origins.ts deploy/staging/origins.ts
    args=(scripts/release.ts)
    entry=deploy/ci/api.ts ;;
  *) exit 2 ;;
esac
mkdir output
mkdir -p output/{web/dist,web/marketing,api/scripts}
bun --no-env-file "${args[@]}"
for app in point wallet admin; do
  folder="dist/$dist/$app/browser"
  grep -Fq "https://api.$domain" "$folder"/*.js
  test -s "$folder/index.html"
  test ! -e "$folder/catalogo-mx.txt"
  if find "$folder" \( -type l -o -name '*.map' -o -name '.*' \) -print | grep -q .; then exit 1; fi
done
(cd marketing && npm ci --no-audit --no-fund && npm run build)
grep -Fq "https://$domain/" marketing/dist/index.html
if [[ "$1" == staging ]]; then cp deploy/staging/origins.ts src/wallet-origins.ts; fi
bun build "$entry" --target=bun --outfile=output/api/scripts/api.js
bun build scripts/provision.ts --target=bun --outfile=output/api/scripts/provision.js
if [[ "$1" == staging ]]; then
  bun build scripts/provision-staging-wallet.ts scripts/seed-candidate.ts --target=bun --outdir=output/api/scripts
fi
bun build deploy/staging/web.ts --target=bun --outfile=output/web/web.js
mv "dist/$dist" output/web/dist/
mv marketing/dist output/web/marketing/
