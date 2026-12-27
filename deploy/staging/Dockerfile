FROM rust:1.93-slim-bookworm AS rust
WORKDIR /build
COPY backend/ ./
RUN cargo build --release --locked --jobs 2

FROM oven/bun:1.4.3 AS gateway
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile --ignore-scripts
COPY scripts/ ./scripts/
COPY deploy/staging/origins.ts ./src/wallet-origins.ts
RUN bun build scripts/serve-staging.ts scripts/seed-candidate.ts scripts/provision.ts scripts/provision-staging-wallet.ts --target=bun --outdir=/bundle

FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tzdata ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=gateway /usr/local/bin/bun /usr/local/bin/bun
COPY --from=gateway /bundle/ ./scripts/
COPY --from=rust /build/target/release/point-api ./backend/target/release/point-api
RUN mkdir -m 0700 /data && chown 10001:10001 /data
ENV POINT_API_DB=/data/point.sqlite TZ=America/Mexico_City
USER 10001:10001
EXPOSE 4303
HEALTHCHECK --interval=20s --timeout=5s --start-period=10s --retries=3 CMD ["bun","-e","if (!(await fetch('http://127.0.0.1:4303/readyz')).ok) process.exit(1)"]
CMD ["bun","scripts/serve-staging.js"]
