---
name: web-app
description: React/Vite web app architecture for veltic. Use when creating or changing apps/web routes, TanStack Router/Query usage, tRPC clients, React components, forms, porting mockup screens, PWA inbox/approval surfaces, or frontend tests.
---

# Web app architecture

Use this for `apps/web` work. It is not a React tutorial; it is the veltic-specific contract for keeping the SPA consistent with the plan and backend.

## Read first

- `IMPLEMENTATION_PLAN.md` sections 2, 3, 8, and 12 for app shape, realtime, and phase gates.
- `DESIGN.md` before visual work. For layout, styling, or UX changes, also use `design-iteration` and `impeccable`.
- `trpc-endpoint` when adding or consuming new API surface.
- `e2e-playwright` when verifying user flows or realtime behavior.

## Architecture

- Build as a React SPA with Vite and TanStack Router. Route files define route boundaries, loaders, search params, and route-level pending/error states; keep business rules out of route modules.
- Use TanStack Query as the server-state cache. All internal API reads/writes go through the tRPC client; do not add ad hoc `fetch` wrappers for Veltic API calls.
- Treat query keys and invalidation as API surface. Prefer colocated query option helpers or a small domain query module over stringly typed keys scattered through components.
- Realtime board updates come from tRPC subscriptions fed by Postgres `NOTIFY` fanout. Patch or invalidate TanStack Query cache from subscription events; do not poll board/session data.
- Forms use `react-hook-form` with zod schemas from `packages/shared`. Never duplicate validation schemas in `apps/web`.
- `account_id` comes from authenticated context on the server. Never accept or submit it from client forms.

## Component Boundaries

- Domain components live in `src/areas/<area>/` (see AGENTS.md, Code layout by area). An area exposes entry points other areas call (start agent, new task, open settings) from its `open.tsx`.
- `src/shell/` holds the layout, navigation and command palette; `src/lib/` holds generic pieces (dialog, toasts, icons, avatars, tRPC client) with no domain logic.
- Prefer explicit loading, empty, optimistic, error, and disabled states for every mutation-heavy workflow. Approval and intervention flows must make pending and failure states visible.
- Use accessible semantics first: buttons for commands, links for navigation, labels for inputs, dialogs for modal workflows, and role/data-testid selectors for tests.

## Styling

- The app uses `mockups-mvp/`'s stylesheets verbatim (`src/styles/mockup/`, imported in the suite's order by `src/styles/index.css`). Port a screen by reproducing the mockup's rendered markup and class names in JSX, so the existing CSS applies unchanged; compare screenshots of the app and the mockup at the same viewport.
- Icons come from `src/lib/icons.tsx`, generated from `mockups-mvp/icons.js`. App-only styles go in `src/styles/app.css`; don't fork the copied stylesheets.
- Preserve Veltic's dashboard/product register: dense, calm, scan-friendly operational UI. Avoid marketing-page patterns unless the product plan explicitly asks for them.

## Data and Realtime Patterns

- Queries should be resilient to seeded-demo data and empty real accounts. The UI must not assume only the Lumen seed exists.
- Use optimistic updates only when rollback behavior is clear. Board state transitions should usually wait for the authoritative server response because `packages/board` owns the state machine.
- Session PTY bytes use the raw WS endpoint, not tRPC. Stopped workspaces should render authorized recordings without waking compute; waiting agents may still have running app processes.
- Cost and proof artifact surfaces read from server state; do not compute billing, retry caps, or task transition legality in the client.
- Release, deployment, runtime health, persistent-data status, and share-link permissions also read from server state. Client actions use idempotency and expected-revision inputs; the client never declares a release promoted or a deployment healthy from optimistic local state.

## Tests and Verification

- Component/unit tests cover reusable UI logic and form behavior when introduced.
- Playwright covers board realtime, inbox/approval flows, session view, and intervention workflows. Use `data-testid` or accessible roles, never CSS class selectors.
- Before declaring frontend work done, run the narrow relevant checks, then the phase-appropriate workspace checks. For visual work, inspect screenshots.

## External Docs

When unsure about framework behavior, use current primary docs rather than memory:

- React: https://react.dev/reference/react
- TanStack Router: https://tanstack.com/router/latest/docs/framework/react/overview
- TanStack Query: https://tanstack.com/query/latest/docs/framework/react/overview
