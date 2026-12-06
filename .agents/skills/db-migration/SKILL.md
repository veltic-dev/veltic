---
name: db-migration
description: Drizzle schema change and migration workflow for packages/db. Use when adding or altering tables, columns, enums, or indexes in the Postgres schema.
---

# Drizzle schema changes

Schema lives in `packages/db`; the data model is specified in IMPLEMENTATION_PLAN.md §4 — check it before adding tables.

## Rules

- **Every table carries `account_id`** (tenant) from day one. No exceptions; the schema must never need a multi-tenant retrofit.
- Private workspace resources carry or inherit `owner_user_id` in addition to tenant/project scope. Enforce same-project/owner bindings for worktrees, terminals and agent handoffs; membership never grants all private work.
- Append-only tables (`task_events`, `cost_ledger`) get no UPDATE/DELETE paths — inserts only.
- `tasks.status` transitions are owned by `packages/board`; the db package defines the column and enum but no transition logic.
- Keep the matching zod schema in `packages/shared` in sync in the same change — it is the single source for tRPC inputs and forms. A Drizzle change without its shared-schema counterpart is incomplete.
- Treat application data stores as separate durable resources from disposable worker workspaces. App migrations record environment, candidate revision, migration state, backup/restore and compatibility policy.
- Environment, release, deployment, app-data, and share-link tables remain account-scoped. A tester link cannot grant database-admin, worker, GitHub, or account access.

## Workflow

1. Edit the schema files in `packages/db`.
2. `pnpm -F @veltic/db generate` (drizzle-kit). **Never hand-edit generated migration SQL**; if a migration is wrong, fix the schema and regenerate before it's committed.
3. `drizzle-kit push` is for throwaway local experiments only — anything that lands in a commit goes through generated migrations.
4. `pnpm -F @veltic/db migrate` against local compose Postgres.
5. Update the seed script if the shape changed (the seeded demo board must keep working), then `pnpm -F @veltic/db seed` on a fresh DB to verify.
6. `pnpm typecheck` across the workspace — schema changes ripple through shared/board/api types.
