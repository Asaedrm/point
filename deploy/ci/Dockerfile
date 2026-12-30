# The Linux binary is built and tested once on ubuntu-24.04.
FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS bun
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS base
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates tzdata && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ARG REVISION
ARG PROFILE
LABEL org.opencontainers.image.revision=$REVISION com.cobrario.environment=$PROFILE
ENV SOURCE_COMMIT=$REVISION

FROM base AS api
COPY api/scripts/ scripts/
COPY --chmod=0555 point-api backend/target/release/point-api
RUN mkdir -m 0700 /data && chown 10001:10001 /data
ENV POINT_API_DB=/data/point.sqlite TZ=America/Mexico_City
USER 10001:10001
EXPOSE 4303
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 CMD ["bun","-e","if (!(await fetch('http://127.0.0.1:4303/readyz')).ok) process.exit(1)"]
CMD ["bun","scripts/api.js"]

FROM base AS web
ARG DOMAIN
ENV PUBLIC_DOMAIN=$DOMAIN
COPY web/ ./
USER 10002:10002
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=5s --start-period=5s --retries=3 CMD ["bun","-e","for (const sub of ['app.','caja.','wallet.','admin.','']) if (!(await fetch('http://127.0.0.1:8080/', {headers:{Host:sub+process.env.PUBLIC_DOMAIN}})).ok) process.exit(1)"]
CMD ["bun","web.js"]
