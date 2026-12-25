# Horarium preview image: API + built reception UI in one process, filled with made-up demo data.
# Build from the repository root:
#   docker build -f apps/horarium/Dockerfile -t horarium-preview .
# Run (needs a PostgreSQL 16 database, empty or with demo data only):
#   docker run -p 8790:8790 -e DATABASE_URL=postgres://... horarium-preview
FROM node:24.24.0-slim

WORKDIR /repo
RUN corepack enable

# Manifests first: the install layer is reused until a dependency changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/dentaplus-ui/package.json ./packages/dentaplus-ui/
COPY apps/horarium/package.json ./apps/horarium/

# A slow registry (20-50 s a request) must not abort the install: longer timeouts, more retries.
ENV pnpm_config_fetch_timeout=300000 \
    pnpm_config_fetch_retries=5 \
    pnpm_config_network_concurrency=8

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter horarium... --store-dir /pnpm/store

COPY packages/dentaplus-ui ./packages/dentaplus-ui
COPY apps/horarium ./apps/horarium
RUN pnpm --filter horarium build

ENV NODE_ENV=production \
    TZ=Europe/Warsaw \
    HOST=0.0.0.0 \
    PORT=8790
EXPOSE 8790

WORKDIR /repo/apps/horarium
CMD ["sh", "preview/start.sh"]
