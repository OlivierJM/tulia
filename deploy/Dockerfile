# syntax=docker/dockerfile:1.7
# Tulia: API, worker and web in one image. Build from the repository root:
#   docker build -f deploy/Dockerfile -t tulia .

ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN corepack enable && corepack prepare pnpm@10.12.4 --activate
WORKDIR /src

FROM base AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY apps/cli/package.json apps/cli/
COPY packages packages
COPY kits kits
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @tulia/web build && pnpm --filter @tulia/api build
# Production dependencies only, flat node_modules so the bundles resolve them from /app/api.
RUN pnpm --filter @tulia/api deploy --prod --legacy --config.node-linker=hoisted /out/api \
    && rm -rf /out/api/src \
    && cp -r apps/api/dist /out/api/dist \
    && mkdir -p /out/web && cp -r apps/web/dist /out/web/dist

FROM ${NODE_IMAGE} AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends tini ca-certificates openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 tulia \
    && useradd --system --uid 10001 --gid tulia --home-dir /app --shell /usr/sbin/nologin tulia \
    && mkdir -p /data && chown tulia:tulia /data && chmod 700 /data
WORKDIR /app
COPY --from=build --chown=tulia:tulia /out/api /app/api
COPY --from=build --chown=tulia:tulia /out/web /app/web
COPY --chmod=755 deploy/as-tulia.sh /usr/local/bin/as-tulia
RUN printf '#!/bin/sh\nexec as-tulia node /app/api/dist/cli.js "$@"\n' > /usr/local/bin/tulia && chmod 755 /usr/local/bin/tulia
ENV NODE_ENV=production PORT=8080 TULIA_DATA_DIR=/data TULIA_WEB_DIR=/app/web/dist
USER tulia
EXPOSE 8080
# No VOLUME line: Railway rejects it. Compose mounts the tulia-data volume at /data itself.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["as-tulia", "node", "/app/api/dist/supervisor.js"]
