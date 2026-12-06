FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9 AS build
ENV COREPACK_HOME=/opt/corepack
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared ./packages/shared
COPY packages/sandbox ./packages/sandbox
COPY apps/runner ./apps/runner
RUN corepack install && pnpm install --frozen-lockfile --filter @veltic/runner...

FROM docker:28-cli@sha256:625d9431a9f54c5a2bc90f24f0e1c3d55b1349fd857dd85035f98c2c9acbdd4d AS docker-cli
FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tini && rm -rf /var/lib/apt/lists/*
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build /opt/corepack /opt/corepack
COPY --from=build /app /app
# The image/version hash reads these build inputs. No host path is mounted in a workspace.
COPY images/sandbox /app/images/sandbox
ENV NODE_ENV=production COREPACK_ENABLE_NETWORK=0 COREPACK_HOME=/opt/corepack
WORKDIR /app
VOLUME ["/runner-data"]
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["node", "--import", "/app/apps/runner/node_modules/tsx/dist/loader.mjs", "/app/apps/runner/src/main.ts"]
