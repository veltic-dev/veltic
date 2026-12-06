FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9 AS base
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack install
COPY . .
# tsx and Vite are development dependencies; keep the workspace symlink layout intact.
RUN pnpm install --frozen-lockfile
RUN pnpm -F @veltic/web build

FROM base AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends git gh ca-certificates curl openssl tini \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data/git /data/backups /data/instance/runner \
    && chown -R node:node /data
COPY --from=build --chown=node:node /opt/corepack /opt/corepack
COPY --from=build --chown=node:node /app /app
ENV NODE_ENV=production \
    COREPACK_ENABLE_NETWORK=0 \
    API_HOST=0.0.0.0 \
    API_PORT=8787 \
    PREVIEW_HOST=0.0.0.0 \
    PREVIEW_PORT=8788 \
    WEB_DIST=/app/apps/web/dist \
    VELTIC_GIT_DIR=/data/git \
    VELTIC_BACKUP_DIR=/data/backups
USER node
EXPOSE 8787 8788
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD node -e 'fetch("http://127.0.0.1:" + (process.env.API_PORT || 8787) + "/health/ready").then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/app/infra/hosting-entrypoint.sh"]
