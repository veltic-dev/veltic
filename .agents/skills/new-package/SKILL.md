---
name: new-package
description: Scaffold a new workspace package or app in the Veltic pnpm monorepo. Use when creating anything under packages/ or apps/.
---

# New workspace package

1. Check the planned layout in IMPLEMENTATION_PLAN.md §3 first — most packages are already designed (`db`, `shared`, `board`, `agents`, `sandbox`, `runtime`, `gitsvc`, `gateway`). Don't invent a new package if the responsibility belongs to one of those.
2. Name: `@veltic/<dir-name>`. Location: `packages/<name>` for libraries, `apps/<name>` for deployables.
3. `tsconfig.json` extends the root base config; TypeScript strict mode is non-negotiable. No per-package strictness opt-outs.
4. `package.json`: `"type": "module"`, explicit `exports` map, scripts for `dev`, `test` (vitest), `typecheck`, `lint`.
5. Workspace deps use `"workspace:*"`. Anything validated at a boundary imports its zod schema from `@veltic/shared` — never redefine a schema locally.
6. Style: functional over classes, early returns, small focused functions.
7. Verify: `pnpm install`, then `pnpm -F @veltic/<name> typecheck && pnpm -F @veltic/<name> test`.
8. If the package has conventions that diverge from the root AGENTS.md, add a short `AGENTS.md` inside it.
