# Contributing to Veltic

Read [AGENTS.md](AGENTS.md) before making changes. [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md) and [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) own product direction, interaction and architecture respectively. Discuss changes to those contracts before implementing them.

## Set up and check

Use Node.js 24 or later, the pinned pnpm version from `package.json`, and Docker. From a fresh checkout:

```sh
pnpm install
pnpm db:up
pnpm -F @veltic/db migrate && pnpm -F @veltic/db seed
pnpm dev
```

Open <http://localhost:5180>. Local defaults use deterministic mock agents; live credentials are unnecessary. `.env.example` documents optional configuration. Seeds are for development only. Never commit `.env.local`, credentials or captured private data.

Before submitting, run:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm -F @veltic/web build
```

Keep Postgres running for API tests. They migrate and seed an isolated template database per checkout and clone it per test file. Never point tests at a database containing real projects. For web or browser-flow changes, also run `pnpm test:app`; use `APP_BROWSER_PATH=/usr/bin/chromium` if necessary. Mockup changes use `pnpm test:mockups`. Host Rust checks are documented in [apps/host/README.md](apps/host/README.md).

With gitleaks 8.30.1 installed, check history and working files:

```sh
gitleaks git --log-opts="--all" --redact
gitleaks dir --redact .
```

Keep fixture exceptions in `.gitleaks.toml` limited to an exact path and value regex. Do not disable detection rules.

## Commits and sign-off

Use conventional commits such as `feat:`, `fix:`, `refactor:`, `docs:` or `chore:`. Keep changes focused and preserve unrelated work.

Every contribution commit must include a Developer Certificate of Origin sign-off. Read the [DCO 1.1 text](https://developercertificate.org/); signing certifies your right to submit the contribution under the applicable license. Use your own name and email:

```sh
git commit -s -m "fix: describe the change"
```

This adds a `Signed-off-by: Your Name <you@example.com>` trailer. Sign-off is a certification, not a cryptographic signature. CI checks new pull-request commits for sign-off. Keep pull requests to at most 250 commits so the pinned DCO action checks every commit.

AI-assisted contributions are welcome; you are responsible for what you submit.

## Agent workflows

Codex and Claude Code automatically receive the repository instructions through `AGENTS.md` and the harness configuration, including pointers to the relevant skills. Consult [.agents/skills/](.agents/skills/) for area-specific instructions. Human contributors should follow the same ownership, privacy, migration and testing rules. Report vulnerabilities through [SECURITY.md](SECURITY.md).
