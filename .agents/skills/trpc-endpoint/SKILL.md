---
name: trpc-endpoint
description: Add or change a tRPC procedure, router, or subscription in apps/api and consume it from the web app. Use when exposing new API surface.
---

# tRPC endpoint workflow

1. **Schema first**: define input/output zod schemas in `packages/shared`, or reuse existing ones. The chain is Drizzle types ↔ zod ↔ tRPC ↔ react-hook-form — validation is written exactly once, in shared.
2. Add the procedure to the domain router in `apps/api` (one router per domain: projects, repositories, board, agents, terminals, previews…). Queries/mutations stay thin — business rules live in the owning package (`board`, `gitsvc`, `gateway`), not in resolvers.
3. Board mutations never touch `tasks.status` directly — call into `packages/board`.
4. **Realtime**: live updates are tRPC subscriptions fed by Postgres `NOTIFY` fanout, patching the TanStack Query cache. Don't add polling. Transport exceptions include raw WS at `/ws/workspaces/:id/terminals/:terminalId` for PTY byte streams, Git transport, app preview proxying and webhook receivers — never tunnel PTY data through tRPC.
5. Client side: TanStack Query hooks via the tRPC client; forms validate with the same shared zod schema through react-hook-form.
6. Auth: derive `account_id` and user identity from server session context. Enforce project membership for shared objects and owner authorization for private workspaces, files, events and streams. Do not broadcast private data to project subscribers or accept the owner scope from client input.
   Deployment, migration, release promotion, rollback, wake/stop, and share-link revocation mutations must also be idempotent and server-authoritative, with durable pending/succeeded/failed state and expected-revision checks.
7. Verify: `pnpm typecheck` (end-to-end types are the point of tRPC — a type error here is a real bug), plus a test for any non-trivial procedure.
