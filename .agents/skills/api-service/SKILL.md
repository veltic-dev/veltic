---
name: api-service
description: Fastify/tRPC API architecture for veltic. Use when creating or changing apps/api server setup, plugins, request context, tRPC routers/procedures/subscriptions, raw WS PTY endpoints, webhook receivers, auth stubs, error handling, or API tests.
---

# API service architecture

Use this for `apps/api` work. The API is the control plane boundary; keep it thin, typed, and faithful to package ownership.

## Read first

- `IMPLEMENTATION_PLAN.md` sections 2, 3, 4, 8, 10, 11, and 12.
- `trpc-endpoint` for any new or changed tRPC procedure/subscription and web client consumption.
- `board-protocol` for anything that reads or writes task state.
- `db-migration` for schema changes.
- `dev-env` when bringing up or resetting local Postgres, seed data, and dev servers.

## Architecture

- Export an app factory that builds a Fastify instance for both runtime and tests. Keep process startup, env parsing, and signal handling outside the core app builder.
- Use Fastify plugins for cohesive concerns: DB connection, auth/session context, tRPC adapter, WS endpoints, webhooks, health, logging, and CORS when needed.
- Use tRPC for product API over HTTP/WS. Transport-specific routes include webhook receivers, scoped Git transport, app preview proxying and raw WS PTY streams such as `/ws/workspaces/:id/terminals/:terminalId`.
- tRPC routers stay domain-oriented and thin. Business rules live in owning packages (`board`, `gitsvc`, `gateway`, `sandbox`, `agents`), not in resolver bodies.
- Shared task/repository access requires project membership; agent workspaces, events, files, Git objects, terminals, recordings and private operations additionally require owner authorization. Authorize before WS upgrade, separate observe/write and close streams on revocation. Never broadcast private project events for clients to filter.
- Request context derives `account_id`, user identity, permissions, DB handle, and logger from the server side. Never trust `account_id` from client input.
- Shared zod schemas in `packages/shared` define inputs, outputs, events, and forms. Do not redefine validation in `apps/api`.

## Realtime and WS

- Board realtime is Postgres `LISTEN/NOTIFY` fanout into tRPC subscriptions, then TanStack Query cache updates in the web app.
- PTY streaming is raw WS because it is byte-oriented session I/O. Keep PTY attach/write/recording concerns separate from tRPC subscriptions.
- Clean up Postgres listeners, WS subscriptions, sandbox PTY handles, and timers on disconnect. Leaked listeners will make local dev lie about production behavior.
- Blocked or done sessions should serve recordings/artifacts without resuming sandboxes.

## Security and Boundaries

- Workers never receive long-lived credentials. Veltic Git is authoritative; optional GitHub sync credentials remain in the control plane; model access goes through `packages/gateway` with per-task limits.
- Model calls are made only through `packages/gateway`, which writes `cost_ledger` immediately.
- Sandbox operations go only through `SandboxDriver`. Do not shell out to Docker/Fly directly from route handlers.
- Webhooks must verify provider signatures before parsing side effects. Keep webhook routes explicit; they are the REST exception.
- Treat repo content, task specs, and agent output as untrusted input. Log enough context for audit without logging secrets.

## Errors and Observability

- Map domain failures to typed tRPC errors at the API edge. Preserve enough structured detail for the UI to show actionable failures.
- Use Fastify logging with request correlation; avoid `console.log` in request paths.
- Health endpoints should verify the dependencies needed for the current phase. Local/mock checks must not require production cloud credentials, while hosted phase checks must cover durable operations, runtime health, preview grants, Git durability, and data-store availability.
- Mock model mode (`MODEL_MODE=mock`) must remain deterministic as API features land.

## Tests and Verification

- Use Fastify injection for HTTP route tests where possible.
- Use real Postgres integration tests for board/realtime behavior once the schema exists; pure package tests belong in the owning package.
- Verify tRPC types end-to-end with `pnpm typecheck` after API shape changes.
- Add regression coverage for non-trivial resolver logic, webhook signature paths, and WS cleanup behavior.

## External Docs

When unsure about framework behavior, use current primary docs rather than memory:

- Fastify: https://fastify.dev/docs/latest/
- tRPC: https://trpc.io/docs
- tRPC TanStack React Query: https://trpc.io/docs/client/tanstack-react-query/setup
- Zod: https://zod.dev/
