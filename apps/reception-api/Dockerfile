# Recepcja AI (reception-api) on the clinic server, next to Horarium. Started by Horarium's deploy/install.sh
# when deploy/.env has RECEPTION=on (docker-compose.reception.yml). Build from the repository root:
#   docker build -f apps/reception-api/Dockerfile -t reception-api .
FROM node:24.24.0-slim

WORKDIR /repo
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Manifests first: the install layer is reused until a dependency changes.
COPY apps/reception-api/package.json ./apps/reception-api/
# Secrets come from the compose file (.env files are left out by .dockerignore).
# A slow registry (20-50 s a request) must not abort the install: longer timeouts, more retries.
ENV pnpm_config_fetch_timeout=300000 \
    pnpm_config_fetch_retries=5 \
    pnpm_config_network_concurrency=8

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter reception-api... --store-dir /pnpm/store

COPY apps/reception-api ./apps/reception-api

ENV NODE_ENV=production \
    TZ=Europe/Warsaw \
    HOST=0.0.0.0 \
    PORT=8788 \
    TRANSCRIPTS_DIR=/data/transcripts
EXPOSE 8788

WORKDIR /repo/apps/reception-api
CMD ["node_modules/.bin/tsx", "src/index.ts"]
