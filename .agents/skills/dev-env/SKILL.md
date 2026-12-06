---
name: dev-env
description: Bring up, verify, or reset the local Veltic development environment (Postgres, egress proxy, seed data, dev servers). Use when starting work, when the app won't run, or when the database needs a clean slate.
---

# Local dev environment

Local development is deterministic and local, while customer work is cloud-first: hosted execution and durable project state must continue when the laptop is offline. Fly is the intended first hosted substrate, measured in Phase 0 and introduced behind the early hosted-project gates; do not assume its capabilities before measurement.

## Bring up

1. `pnpm db:up` starts Postgres 18 (`veltic-postgres`, `127.0.0.1:54329`) with plain `docker run`, because Compose may not be installed. `infra/docker-compose.yml` is the equivalent where it is. The egress proxy and sandboxes arrive with the workspace spikes.
2. `pnpm install` if `node_modules` is missing or the lockfile changed.
3. On a fresh database: `pnpm -F @veltic/db migrate && pnpm -F @veltic/db seed`, or `pnpm db:reset` to wipe and do both. The seed gives Pawel and Sarah sharing Lumen, Ferryman private to Pawel, separate private workspaces and Olga in another account. Every password is `veltic-dev-password`. Private ownership is real even in development.
4. `pnpm dev` runs `apps/api` (tsx watch, `:8787`) and `apps/web` (Vite, `:5180`, proxying `/api`, `/trpc` and `/v1`). Sign in at `http://localhost:5180` with the seeded buttons.

The mockups still work: `pnpm preview:mockups` and `pnpm test:mockups`.

## Model modes

- Default to `MODEL_MODE=mock` — scripted agent outputs and handoffs, zero token spend, deterministic. Use it for all UI/board/PTY work and for e2e.
- `OPENROUTER_KEY` + real mode only when explicitly testing model behavior.

## Reset

- DB only: `docker compose -f infra/docker-compose.yml down -v && docker compose -f infra/docker-compose.yml up -d`, then migrate + seed.
- Internal repos are durable product data. Only reset explicitly disposable local fixtures under the configured data directory; do not treat all Git data as safe to delete.

## Verify it's healthy

- `curl localhost:8787/health` returns `{"ok":true}`; the web app shows the seeded projects, the shared Lumen board and the signed-in developer's private agents.
- `pnpm test` passes, including `apps/api/test/privacy.test.ts`, the Phase 0 privacy gate.
- Worker containers must attach to the `veltic-internal` compose network and reach only the API and the egress proxy — if a sandbox can reach the open internet directly, the local security parity is broken (plan §7). Local/mock checks do not prove hosted durability or data-store behavior.
