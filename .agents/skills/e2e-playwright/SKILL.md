---
name: e2e-playwright
description: Write or run Playwright e2e tests for Veltic itself (the e2e/ workspace). Use when verifying UI flows, board realtime behavior, or adding regression coverage for a feature.
---

# Playwright e2e for Veltic

These are Veltic's own tests in `e2e/` — distinct from repository checks that run inside user products (plan §5).

## Rules

- For the future production app, **always run against `MODEL_MODE=mock`** — scripted agent outputs make runs deterministic and free. A test that needs a real model is a bake-off script, not an e2e test.
- Current static-suite tests serve `mockups-mvp/` automatically and need no application stack, Docker or model credentials. For future product tests, start the seeded backend with the `dev-env` skill; the primary fixture is Lumen.
- Keep traces, screenshots and video on failure for debugging.
- Selectors: roles and `data-testid`, never CSS classes (they follow the mockups and change with design passes).
- Realtime assertions (board updates via NOTIFY→WS) use Playwright's auto-waiting `expect(locator)` — no manual sleeps.
- Tests must not depend on each other or on residual DB state; reset/seed in fixtures where needed.
- Add deterministic hosted-like coverage with test doubles for laptop disconnect/reconnect, durable pending operations, private owner isolation, explicit code sharing/merge, named app processes, persistent data reset/restore, and share-link expiry/revocation. These tests must not require the production cloud stack.

## Run

- `pnpm -F e2e test` — active MVP suite headless.
- `pnpm -F e2e test --ui` for debugging; `--trace on` when hunting flake.
- `pnpm test:app` runs on one worker because every spec shares one seeded database; the config refuses `--workers` above 1. A spec that adds rows to a shared project (Kava, Lumen) removes them in `afterEach`.
- A rerun wipes `e2e/test-results-app`. Before rerunning an app failure, copy it or rerun with `--output <dir>`, so the trace and error context survive. A blank page whose module requests stay pending in the trace (status -1, never reaching Vite) is a page-load stall, not app state.
