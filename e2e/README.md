# Veltic browser tests

The active suite tests the interactive `mockups-mvp/` prototype. It needs Python 3, Node, pnpm and Playwright Chromium. No production backend, model keys, Docker or cloud account is required.

```sh
pnpm install
pnpm -F e2e exec playwright install chromium
pnpm test:mockups
```

`playwright.mvp.config.ts` serves the repository root on port 4180 and opens `/mockups-mvp/`. Set `MVP_PORT` to use another port, or `MVP_BROWSER_PATH` to use an installed Chromium executable. `pnpm preview:mockups` starts the same local preview server. `pnpm test:mockups:strict` runs the same suite: viewport overflow checks are always enabled.

Tests cover routes at 320/390/760/1024/1440 pixels, shared task edits, two demo identities, private workspace denial, multi-repository files, named terminals and independent processes, snapshot review/merge, stale bases, preview grant/revocation, pending start/sync after reload and phone navigation. The refinement coverage adds pointer/keyboard resizing, persisted per-agent layouts, preview/draft preservation, editable connections, scoped handoff acknowledgement/cancellation, public-audience guest simulation, clipboard copy, full-stack sharing readiness and expiry/revocation in an open preview. The attention and lifecycle coverage adds answerable agent questions, spending limits that pause and resume the agent without stopping the app, stop/restart/discard/delete as distinct operations, a teammate’s seeded snapshot with a line diff and revision-bound checks, disabled stale merges, GitHub import, the phone Changes panel, member invitations and the Since you were away marker. The `*.flows.spec.ts` suites cover the expanded scripted workflows: planning/building and queues, contextual attachments, setup repair, checkpoints and interrupted-worker recovery, review feedback and candidate checks, private reconciliation and partial merge, element feedback, stable tester versions and separate data, patch conflicts, membership changes, scoped integrations and published-source archives. Each test has fresh browser storage. These validate UI behavior, not production authorization or cloud reliability.

Failure artifacts go to `e2e/test-results-mvp/`, with screenshots, traces and video. Use `pnpm -F e2e test --ui` or `--trace on` to debug. Video needs Playwright’s ffmpeg download; on a machine without it, or with only a system Chromium, extend the config with `use: { video: "off", launchOptions: { executablePath } }`.

`settings.flows.spec.ts` and `account.flows.spec.ts` cover scoped defaults, account navigation, private preferences and confirmed demo reset. `companion.flows.spec.ts` covers the focused phone companion: shared-state answers, stale decision rejection, queued instructions, offline drafts, owner-only access, spending limits, retained work after stop/recovery, notification preferences and 320–1440px layouts. Notification delivery and disconnected states are local simulations, not OS push or a production offline protocol.

The repo-local browser server (`pnpm browser:mockups`) is retained for environments that need a separately launched browser; it writes its endpoint to `e2e/.playwright-runtime/ws-endpoint`.

Future product tests use seeded server identities and `MODEL_MODE=mock`, including actual server authorization, isolated Git object access, PTY revocation, durable operations and runtime recovery. LocalStorage fixture isolation must never substitute for those tests.

September 2026 additions: Infrastructure in organization/project/agent settings demonstrates managed, customer-cloud and connected-machine targets, enrollment, revocation/recovery, deployment topology and full self-hosted installation responsibilities. Personal preferences → Your AI connections separates official subscription coding tools from API accounts; Workspace → AI access & billing demonstrates source changes, quota pauses and explicitly capped paid fallback. Workspace → Explore delegation compares single-agent and bounded specialist scenarios with researched API prices, cold/warm context, compact/full transfer and immutable context receipts. Workspace → Catch up adds private retained decisions and readiness/recovery links. The companion surfaces AI/runner blockers. All connections, installations, migration, model work and prices in the product remain simulations; no credential entry or real provider calls.

Focused suites: `infrastructure.flows.spec.ts`, `providers.flows.spec.ts`, `delegation.flows.spec.ts`, `continuity.flows.spec.ts`. They verify scoped defaults/targets, enrollment expiry and revocation, source/model compatibility, quota/fallback billing separation, exact illustrative cost calculations, stale handoff rejection, persisted private notes and narrow-screen layouts.

`refinement.flows.spec.ts` covers the 2026-09-23 interaction pass: thinking and streamed replies (and their reduced-motion fallback), Enter versus Shift+Enter, whole-card open, drag feedback with undo, URL-persisted board filters and the / shortcut, card agent state, the review-first task dialog, workspace start steps, the no-frontend default view and the single Prototype label. `providers.flows.spec.ts` also covers the visible Who runs this agent? choice with Pawel’s seeded Claude Code subscription.

`palette.flows.spec.ts` covers the ⌘K command palette: search, keyboard navigation, actions, focus restoration, phone layout and its absence from the companion. Page-to-page view transitions are disabled for automated browsers by `mockups-mvp/motion.js` because headless Chromium stalls rendering after cross-document transitions; same-page transitions stay active under test.
