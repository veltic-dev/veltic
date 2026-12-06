# Veltic

**Run Claude Code and Codex for your whole team on your own server.** Each developer gets private, sandboxed agent workspaces where the app they're building keeps running with a live preview. The team shares projects, a board and code reviews, never one another's agents. Check in and steer from your phone.

Veltic is pre-release. Everything below runs from this repository today, but the self-host installer has not yet been proven on a fresh server, no release images are published yet, and hosted durability and restore gates are still open (see [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) section 12).

## What works today

- **Official coding agents, on your own accounts.** An agent can run Claude Code, Codex, Grok Build or Muse Code inside its sandbox; each developer signs in with their own plan. Veltic's own agent uses API models through a metered gateway with spending limits.
- **Sandboxed and private per developer.** Every workspace is its own container with default-deny network egress. Teammates share tasks, repositories and published reviews; prompts, files, terminals and previews stay with their owner.
- **The app keeps running.** Each workspace runs its app processes and shows them in a preview, which can be shared without opening the workspace.
- **A shared project loop.** Kanban board, Veltic-hosted Git with isolated private refs, explicit reviews and exact-revision merges, optional GitHub sync per repository.
- **Steer from a phone.** The phone web app at `/m` (installable, with Web Push) shows your questions, agents and boards, and signs in with a code from another device.

## Not available yet

- `npx veltic` local mode, with Veltic managing worktrees on your own computer: roadmap.
- Native iOS and Android apps: roadmap. The phone companion is the web app above.
- A supported self-host release: the installer and Compose kit exist, but their fresh-server, restore and isolation checks have not passed yet.

## Three ways to run it

| You want to | Mode | Start with |
| --- | --- | --- |
| Look around in a few minutes | Demo (mock mode): scripted agents, simulated checks, no keys, no model calls | [Try the demo](#try-the-demo) |
| Run it for a team | Self-hosted server with Docker sandboxes and a guided `/setup` | [SELF_HOST.md](SELF_HOST.md) |
| Work on Veltic with real agents | Live mode on your computer, with Docker sandboxes | [Develop against live mode](#develop-against-live-mode) |

The demo and live development need Node.js 24 or later, the pnpm version pinned in `package.json` (`corepack enable` provides it) and Docker. The server install needs only the server.

### Try the demo

```sh
pnpm install
pnpm db:up
pnpm -F @veltic/db migrate && pnpm -F @veltic/db seed
pnpm dev
```

Open <http://localhost:5180> and choose a **Sign in as** button. This is a demo: the seed creates sample people, projects and agents, and every agent run, sandbox, check and Git sync is scripted and deterministic. Nothing calls a model or costs money, and a new project plays a simulated first run rather than building your idea. The seeded accounts and their password (`veltic-dev-password`) are for this computer only.

`pnpm db:up` starts Postgres in a Docker container named `veltic-postgres` on `127.0.0.1:54329`. `pnpm db:reset` deletes everything in that database and seeds it again.

### Self-host for a team

[SELF_HOST.md](SELF_HOST.md) installs PostgreSQL, the app, a Docker runner and Caddy on a dedicated Ubuntu or Debian server with your domain. `install.sh` checks DNS, starts the stack and waits until it is ready; the server then prints a one-time setup code in its logs. Open `https://<your domain>/setup` to create the owner and organization and add a model key, or choose to use only official CLIs. An existing Coolify server uses `deploy/coolify/docker-compose.yml` instead. A server runs live with sandboxes by default and contains no demo data.

### Develop against live mode

Live mode runs real agents in real Docker sandboxes on your computer, against the same local database as the demo:

```sh
cp .env.example .env.local
# In .env.local, set MODEL_MODE=live (and FIREWORKS_API_KEY for Veltic's own agent).
pnpm dev
```

`.env.example` explains each setting. An agent needs one way to reach a model: `FIREWORKS_API_KEY` for Veltic's own agent, your own provider key under Personal → API keys, or an official CLI such as Claude Code or Codex that you sign in to from the agent's conversation. The first live agent builds the sandbox image from `images/sandbox`, which takes several minutes. New projects run live; seeded demo projects stay scripted. Previews open on `http://<workspace>.preview.localhost:8788`.

Live mode makes real, billed model calls. On a laptop it is for one developer: the sandboxes protect your machine from agents, not teammates from each other.

## Develop

Run `pnpm typecheck`, `pnpm lint` and `pnpm test` before submitting changes; API tests use the Postgres from `pnpm db:up` but create their own databases. `pnpm test:app` runs the browser tests against a fresh database. See [CONTRIBUTING.md](CONTRIBUTING.md) for browser tests and DCO sign-off.

## Repository layout

- `apps/web`, `apps/api`: React/Vite client and Fastify control plane.
- `apps/runner`: the self-host Docker runner. `apps/host`: the Veltic Host daemon and tray app for a connected machine. `apps/ios`: paused native iOS work.
- `packages/`: shared contracts, database, board, agent execution, sandbox, Git and model gateway.
- `install.sh`, `deploy/`: the self-host installer, Compose kit and backup CLI. `infra/`: local and hosted infrastructure.
- `e2e/`, `images/`: browser tests and container images.
- `mockups-mvp/`, `docs/research/`: interactive design reference and dated research.

[AGENTS.md](AGENTS.md) describes repository workflow and skills. The canonical documents are [PRODUCT.md](PRODUCT.md) for product direction, [DESIGN.md](DESIGN.md) for interaction and visual design, and [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) for architecture, progress and release gates. Dated research and mockups may describe future work.

## License

Copyright 2026 Pawel Lisowski. Veltic's code is licensed under [Apache-2.0](LICENSE). Bundled third-party material retains its own licenses; see [NOTICE](NOTICE). The Veltic name and logo are covered by [TRADEMARKS.md](TRADEMARKS.md).
