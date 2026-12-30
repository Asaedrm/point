#!/bin/bash
# Run from a fresh, checksum-verified private release directory on staging.
# Only the supported backup command touches the running service.
set -euo pipefail
umask 077
test "$(id -u)" = 0
sha256sum -c SHA256SUMS
tag=$(sha256sum api.tar.gz | cut -c1-12)
web=$(sha256sum web.tar.gz | cut -c1-12)
img=point-staging:$tag
static=point-web-staging:$web
data=/data/point-staging/sqlite
api=point-api-arzszjqlmokvbuqv3usjs8rb
frontend=point-web-dctvpsbvabx3xjgqecmvmrxm
for service in "$api" "$frontend"; do
  docker inspect --format '{{.Config.Image}} {{.State.Health.Status}}' "$service"
  test "$(docker inspect --format '{{.State.Health.Status}}' "$service")" = healthy
done
mkdir api web
tar -xzf api.tar.gz -C api
tar -xzf web.tar.gz -C web
docker build -f api/deploy/staging/Dockerfile -t "$img" api > api.log 2>&1
echo "API $img"
docker build -f web/deploy/staging/Dockerfile.web -t "$static" web > web.log 2>&1
echo "WEB $static"
snap=before-portals-$tag.sqlite
test ! -e "$snap" && test ! -e "$data/$snap"
docker exec "$api" /app/backend/target/release/point-api backup "/data/$snap"
test -s "$data/$snap" && test ! -L "$data/$snap"
mv -n "$data/$snap" "$snap"
sha256sum "$snap" > before.sha256
sha256sum -c before.sha256
# The temporary container sees only a sanitized backup, with no network or provider configuration.
docker run --rm --network none --no-healthcheck --cpus=1.5 --memory=768m --cap-drop ALL \
  --security-opt no-new-privileges --read-only --tmpfs /tmp:size=32m,mode=1777 \
  --tmpfs /data:size=320m,mode=0700,uid=10001,gid=10001 -v "$PWD/$snap:/backup.sqlite:ro" "$img" bun -e '
import { Database } from "bun:sqlite";
import { copyFileSync } from "node:fs";
import assert from "node:assert/strict";
const path="/data/point.sqlite";
copyFileSync("/backup.sqlite",path);
const totals = (db) => ["pos_sales","pos_products","branches","wallet_accounts","support_cases","support_messages","orders"].map(t=>db.query("SELECT count(*) FROM "+t).values()[0][0]).concat(db.query("SELECT coalesce(sum(total-credited),0) FROM pos_sales").values()[0]);
const source=new Database(path,{readonly:true});
const before=totals(source);
source.close();
const child=Bun.spawn(["bun","scripts/serve-staging.js"],{stdout:"ignore",stderr:"inherit"});
try {
  let ready=false;
  for(let i=0;i<60&&!ready;i++){
    await Bun.sleep(250);
    ready=await fetch("http://127.0.0.1:4303/readyz").then(r=>r.ok).catch(()=>false);
  }
  assert(ready);
  const db=new Database(path,{readonly:true});
  assert.deepEqual(totals(db),before);
  assert.equal(db.query("PRAGMA integrity_check").values()[0][0],"ok");
  assert.equal(db.query("PRAGMA foreign_key_check").all().length,0);
  for(const table of ["staff_sessions","staff_admin_sessions","staff_devices","wallet_sessions","push_devices","wallet_support_cases","business_map_consent"])
    assert.equal(db.query("SELECT count(*) FROM "+table).values()[0][0],0);
  assert.equal(db.query("SELECT count(*) FROM support_inbox").values()[0][0],before[4]);
  console.log("PRESERVED sales,products,branches,wallet,cases,messages,orders,netCents",before.join(","));
  db.close();
} finally { child.kill(); await child.exited; }'
sha256sum -c before.sha256
echo MIGRATION_OK
