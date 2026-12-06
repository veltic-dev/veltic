FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9 AS agentd-bundle
ENV COREPACK_HOME=/opt/corepack
WORKDIR /build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared ./packages/shared
COPY packages/sandbox ./packages/sandbox
RUN corepack enable && corepack install && pnpm install --frozen-lockfile --filter @veltic/sandbox...
RUN node --input-type=module -e 'import { AGENTD_FILES } from "./packages/sandbox/src/agentd.ts"; import {mkdirSync,writeFileSync} from "node:fs"; mkdirSync("/agentd"); for (const [name,content] of Object.entries(AGENTD_FILES)) writeFileSync("/agentd/"+name,content);'

# The image every Veltic sandbox starts from: Node with the usual package managers, Python,
# search tools and a browser with Playwright's dependencies, so agents spend their runs on the
# work rather than on installs. Published images include agentd for the isolated runner;
# local Docker and Fly can still inject the current bundle. Build from the repository root.
FROM node:24-bookworm@sha256:8fa96264f302f58bbb13aa7339c541547b56975766ce956c875da149452a3e40

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PUPPETEER_SKIP_DOWNLOAD=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ripgrep fd-find jq sqlite3 postgresql postgresql-client nftables util-linux lsof procps less nano tree zip \
       python3-venv python3-pip fonts-noto-color-emoji fonts-inter \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd \
    && ln -s /usr/lib/postgresql/*/bin/initdb /usr/lib/postgresql/*/bin/pg_ctl /usr/lib/postgresql/*/bin/postgres /usr/local/bin/ \
    && rm -rf /var/lib/apt/lists/*

# One pinned Playwright with its browsers and system libraries: `npx playwright test` works for
# this version, and other versions only download their browser. The headless shell is what
# Veltic's browser tool drives.
RUN npx -y playwright@1.64.0 install --with-deps chromium \
    && ln -s "$(find /ms-playwright -type f -name chrome-headless-shell | head -n 1)" /usr/local/bin/chrome-headless-shell \
    && ln -s "$(find /ms-playwright -type f -name chrome | head -n 1)" /usr/local/bin/chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm/_npx

RUN npm install -g pnpm@12.11.2 bun@1.4.2 \
    && npm cache clean --force
COPY --from=ghcr.io/astral-sh/uv:0.12.24@sha256:3af4716e991d6956a41e573eab705d0ee08500cd829ed30293eb8472f372c65a /uv /uvx /usr/local/bin/

# The official coding CLIs Veltic can run for you, unmodified and pinned: Claude Code, Codex
# and Grok Build, with Muse Code below. Each signs in with your own account; nothing here
# carries a login. Grok's installer downloads one binary, copied out so no ~/.grok is baked in.
RUN npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@2.1.293 @openai/codex@0.159.3 \
    && npm cache clean --force \
    && curl -fsSL https://x.ai/cli/install.sh -o /tmp/grok-install.sh \
    && echo 'bdd23859b10bd0c1492ffc3443e8413b73a9b09966d48d4d3fa32121043956fc  /tmp/grok-install.sh' | sha256sum -c - \
    && GROK_BIN_DIR=/tmp/grok-bin bash /tmp/grok-install.sh 1.0.50 \
    && install -m 755 "$(readlink -f /tmp/grok-bin/grok)" /tmp/grok \
    && rm -rf /usr/local/bin/grok /usr/local/bin/agent /tmp/grok-bin /tmp/grok-install.sh /root/.grok \
    && mv /tmp/grok /usr/local/bin/grok \
    && sed -i '/grok-bin/d' /root/.bashrc \
    && claude --version && codex --version && grok --version

# Muse launcher v3, byte-for-byte verified against the inspected official launcher.
# Its authenticated binary download happens on the workspace volume at first sign-in.
RUN mkdir -p /opt/muse \
    && curl -fsSL https://api.meta.ai/muse-launcher.sh -o /opt/muse/muse-launcher.sh \
    && echo 'c6db294799a190ca380da274beb3b9c0e160e0da9681a3d364ce8b0e5fa3a4bc  /opt/muse/muse-launcher.sh' | sha256sum -c - \
    && bash -n /opt/muse/muse-launcher.sh \
    && chmod 555 /opt/muse/muse-launcher.sh
COPY images/sandbox/muse /usr/local/bin/muse
RUN chmod 755 /usr/local/bin/muse

RUN git config --system init.defaultBranch main \
    && git config --system advice.detachedHead false \
    && git config --system --add safe.directory '*'

ENV PUPPETEER_EXECUTABLE_PATH=/usr/local/bin/chromium \
    CHROME_PATH=/usr/local/bin/chromium \
    VELTIC_BROWSER=/usr/local/bin/chrome-headless-shell \
    DISABLE_AUTOUPDATER=1 \
    IS_SANDBOX=1
COPY --from=agentd-bundle /agentd /opt/veltic
LABEL dev.veltic.image=sandbox
WORKDIR /workspace
