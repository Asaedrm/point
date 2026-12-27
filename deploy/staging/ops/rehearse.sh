#!/bin/bash
# Inputs are unpacked from the checksum-verified pilot bundle in a fresh root directory.
# Never modify shared volumes or replace the running image during a rehearsal.
set -euo pipefail
umask 077
test "$(id -u)" = 0
test ! -e api && test ! -e web || exit 1
sha256sum -c SHA256SUMS
tag=$(sha256sum api.tar.gz | cut -c1-12)
web=$(sha256sum web.tar.gz | cut -c1-12)
img=point-staging:$tag
static=point-web-staging:$web
d=/data/point-staging/sqlite
a=point-api-arzszjqlmokvbuqv3usjs8rb
mkdir api web
tar -xzf api.tar.gz -C api
tar -xzf web.tar.gz -C web
docker build -f api/deploy/staging/Dockerfile -t "$img" api > api.log 2>&1
echo "API $img"
docker build -f web/deploy/staging/Dockerfile.web -t "$static" web > web.log 2>&1
echo "WEB $static"
snap=before-plus-$tag.sqlite
docker exec "$a" /app/backend/target/release/point-api backup "/data/$snap"
test -s "$d/$snap"
mv -n "$d/$snap" "$snap"
sha256sum "$snap" > before.sha256
sha256sum -c before.sha256
chmod 644 isolated-*.ts plus-load.js
# Parent is 0700. Backup is only readable by the unprivileged app user in the test container.
isolated=(docker run --rm --network none --no-healthcheck --cpus=1.5 --memory=768m --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:size=480m,mode=1777)
for which in isolated-bench isolated-lan; do
  "${isolated[@]}" -v "$PWD/$snap:/backup.sqlite:ro" -v "$PWD/$which.ts:/$which.ts:ro" "$img" bun "/$which.ts"
done
sha256sum -c before.sha256
mkdir ensayo
cp "$snap" ensayo/point.sqlite
chown -R 10001:10001 ensayo
name="cobrario-check-$tag"
"${isolated[@]}" -d --name "$name" -v "$PWD/ensayo:/data" "$img" >/dev/null
trap 'docker stop "$name" >/dev/null 2>&1 || true' EXIT
for i in {1..15}; do
  if docker exec "$name" bun -e "if(!(await fetch('http://127.0.0.1:4303/readyz')).ok)process.exit(1)" 2>/dev/null; then break; fi
  sleep 1
done
docker exec "$name" bun -e 'import {Database} from "bun:sqlite";import assert from "node:assert/strict";
const db=new Database("/data/point.sqlite",{readonly:true});
const scalar=(sql)=>db.query(sql).values()[0][0];
assert((await fetch("http://127.0.0.1:4303/readyz")).ok);
assert.equal(scalar("PRAGMA integrity_check"),"ok");
assert.equal(db.query("PRAGMA foreign_key_check").all().length,0);
for(const table of ["wallet_sessions","staff_sessions","staff_devices","push_devices"])assert.equal(scalar("SELECT count(*) FROM "+table),0);
assert.equal(db.query("select count(*) from shop_aliases where slug in (?,?)").values("laveracruzana","papelytinta")[0][0],2);
console.log("MIGRATION_OK",scalar("select count(*) from shop_domains"),"shops",scalar("select count(*) from orders"),"orders");'
docker stop "$name" >/dev/null
trap - EXIT
echo VERIFIED
"${isolated[@]}" -v "$PWD/plus-load.js:/app/tests/plus-load.js:ro" "$img" bun /app/tests/plus-load.js > load.log 2>&1
tail -2 load.log
echo LOAD_OK
