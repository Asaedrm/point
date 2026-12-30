#!/bin/sh
# Run from the project root. Transfer only these files to the build host.
set -eu
export COPYFILE_DISABLE=1
tar -czf - deploy/staging/Dockerfile deploy/staging/origins.ts deploy/staging/isolated-lan.ts \
  backend/Cargo.toml backend/Cargo.lock backend/src/*.rs backend/src/*.sql \
  package.json bun.lock scripts/serve-staging.ts scripts/staging-profile.ts scripts/seed-candidate.ts scripts/provision.ts scripts/provision-staging-wallet.ts scripts/point-api.ts \
  scripts/point-webhook.ts scripts/rust-bridge.ts scripts/shop-gateway.ts scripts/fcm.ts scripts/live.ts scripts/store-domain.ts scripts/wallet-session.ts scripts/mercado-pago.ts \
  scripts/identity.ts scripts/identity-codes.ts scripts/identity-mail.ts scripts/identity-keys.ts scripts/identity-social.ts
