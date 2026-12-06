# Veltic product application stack: layer-by-layer analysis

Prepared 2026-10-10 for `IMPLEMENTATION_PLAN.md` §3 (stack and package ownership), with knock-on notes for §2, §4, §9, §10, §13 and §14. Scope is the product application stack only; execution infrastructure (sandboxes, Git hosting, terminals on the runner side, durable workflow engines, harnesses, model gateway, host daemon) is covered separately.

**Historical scope.** This is an architecture comparison from 2026-10-10. Recommendations and proposed plan edits are evidence for decisions, not a description of everything implemented. `IMPLEMENTATION_PLAN.md` owns the current stack and gates. Prices and provider terms below are dated observations; compare current primary documentation before choosing a service.

**Method and evidence legend.** Versions and dates come from the npm registry (`registry.npmjs.org/<pkg>`, queried 2026-10-10), the GitHub REST API (`api.github.com/repos/...`, queried 2026-10-10) and primary documentation/blog pages fetched on 2026-10-10. Third-party articles are used only where marked. Claims marked **(U)** are from prior knowledge or secondary sources and were not re-verified against a primary source in this session; treat them as hypotheses for the Phase 0 spike. A shared web-search quota ran out midway, so later checks used direct fetches of primary pages and registries instead.

## Summary

The plan's stack holds up: pnpm, strict TypeScript, React + Vite, TanStack Router/Query, Tailwind + shadcn, Fastify + tRPC and Drizzle + Postgres all remain the right shape for an authenticated, realtime, server-authoritative product built by a tiny team. No local-first sync engine is mature *and* compatible with Veltic's revocation and privacy invariants today, and the 2026 shake-out (Electric Cloud winding down, Instant Cloud closing) argues for owning the realtime protocol.

What should change or be made explicit:

1. **Versions.** Node 26 LTS, TypeScript 7, Vite 8, React 19.3 with React Compiler, Postgres 18 (not 16), Drizzle v1 line, Vitest 5, Playwright 1.64.
2. **Primitive layer.** shadcn/ui on Base UI (shadcn's default since 2026-07-03), and a ⌘K palette built on Base UI Autocomplete instead of the unmaintained `cmdk`.
3. **Named workspace components.** xterm.js 6 for terminals, @pierre/diffs for diffs and code, Streamdown for streaming markdown, vite-plugin-pwa with direct Web Push.
4. **One operation registry under the RPC layer.** Each product operation is implemented once, with shared zod schemas, `AuthContext`, idempotency key, expected revision and ledger entry. tRPC procedures, Ask Veltic tools and any later MCP/OpenAPI surface are adapters over it.
5. **A concrete realtime protocol.** Per-scope sequence cursors, tRPC subscriptions over one WebSocket per tab, a revocation registry that closes live sockets, and LISTEN/NOTIFY only as a wake-up hint.
6. **Authorization.** In application code first, with RLS as defence in depth on owner-private tables, and a generated foreign-user test for every procedure.
7. **Auth.** Better Auth core with a minimal plugin set, because it is the only option compatible with full self-host. The 2026 advisory record (several High/Critical account-takeover bugs in plugins) makes the plugin diet and an advisory watch mandatory.
8. **Billing.** Veltic's own ledger is the real-time balance and cap; Stripe only collects money. Stripe now routes new usage billing to Metronome, and its basic credits can overshoot within a cycle.
9. **Assistant.** AI SDK 7 against Veltic's own gateway, with Veltic's plan/approve operations as the security boundary and a deterministic gateway mock for `MODEL_MODE=mock`.
10. **Tooling.** Oxlint (type-aware) + Prettier, no task runner yet, pnpm 11 pinned with supply-chain settings.

Lowest-confidence calls: the control-plane host and managed Postgres provider (depend on the execution-infrastructure decision and measured latency), Oxlint as the sole linter, and Better Auth's security trajectory.


## 0. What changed in the ecosystem since the plan was written (2025-2026)

| Date | Event | Why it matters to Veltic | Source |
|---|---|---|---|
| 2025-08-26 / 2025-09-23 / 2026-05-18 | Nx "s1ngularity" compromise, Shai-Hulud npm worm, Nx Console compromise (root cause: an old pnpm silently ignored `minimum-release-age` in `.npmrc`) | Agents run `pnpm install` in credentialed sandboxes; install-time defences are a requirement | Appendix A (nx.dev postmortems, CISA) |
| 2025-10-01 / 2025-10-07 | React 19.2 (Activity, `useEffectEvent`); React Compiler 1.0 | Compiler is production-ready; Activity keeps hidden panes alive without remounting | react.dev/blog |
| 2025-12-03 / 2025-12-11 | Critical RCE then DoS/source-exposure CVEs in React Server Components | SSR/RSC adds an attack surface a pure SPA does not have | react.dev/blog |
| 2025-12-02 | Bun acquired by Anthropic; Bun 1.4 (2026-08-20) is a Rust rewrite | Not a stable base for the control plane today | Appendix A (bun.com blog) |
| 2025-12-11 | Base UI 1.0.0 (MUI) | Second mature headless primitive layer for shadcn | npm `@base-ui/react` |
| 2025-12-22 | xterm.js 6.0.0 (synchronized output, canvas renderer removed) | Current terminal baseline; 6.1 beta adds kitty keyboard | npm `@xterm/xterm`, release notes |
| 2025-12-22 / 2026-06-25 | AI SDK 6 then AI SDK 7 (`ToolLoopAgent`, `toolApproval`, `MockLanguageModelV4`) | Assistant SDK moved two majors in a year | npm `ai`, vercel.com/blog/ai-sdk-7 |
| 2026-01-06 | Tailwind Labs laid off 75% of engineers | Maintenance-capacity risk; releases continued (4.2 Feb, 4.3 mid-2026) | devclass.com 2026-01-08; GitHub releases |
| 2026-01-16 | Langfuse joins ClickHouse; stays OSS and self-hostable | LLM-trace option still viable | langfuse.com/blog/joining-clickhouse |
| 2026-02-24 | React Foundation launched under the Linux Foundation | Governance risk for React reduced | react.dev/blog |
| 2026-03-12 | Vite 8.0.0 (Rolldown default bundler) | Build baseline is Vite 8, not 7 | npm `vite`; voidzero.dev |
| 2026-03-24 (npm) / 2026-06 (InfoQ) | Rocicorp Zero 1.0; latest 1.10.0 on 2026-10-09 | First stable server-authoritative sync engine on Postgres | npm; infoq.com/news/2026/06/zero-version-1 |
| 2026-06-04 | VoidZero (Vite, Vitest, Rolldown, Oxc) acquired by Cloudflare; projects stay MIT | Concentration risk across build, test and lint tools; no licence change | Appendix A (voidzero.dev) |
| 2026-07-03 | shadcn/ui makes Base UI the default primitive library; Radix still supported | New projects should start on Base UI | ui.shadcn.com/docs/changelog/2026-07-base-ui-default |
| 2026-07-08 | TypeScript 7.0.2 (native compiler) is the `latest` npm tag; 6.0.2 shipped 2026-03-23 | Type checking of heavy tRPC/Drizzle inference gets much faster | npm `typescript` |
| 2026-07-28 | MCP specification revision 2026-07-28 is current (per-request version in `_meta`, `server/discover`) | Shapes any future Veltic MCP server | modelcontextprotocol.io/specification/versioning |
| 2026-06 to 2026-09 | Ten-plus Better Auth security advisories, several High/Critical account-takeover bugs in plugins (SSO, SCIM, OAuth proxy, magic link) | Use Better Auth only with a minimal plugin set and an advisory watch | github.com/better-auth/better-auth/security/advisories |
| 2026-08-11 | Electric joins Databricks; Electric Cloud is winding down | ElectricSQL/TanStack DB sync path loses its hosted backer | electric.ax/blog/2026/08/11/electric-joining-databricks |
| ~2026-08 | Instant (InstantDB) team joins OpenAI; Instant Cloud closed to signups, shuts down 2027-08-31 | Removes InstantDB from consideration | instantdb.com/essays/instant_team_joins_openai |
| 2026 (undated in page) | Stripe documentation reviewed at the research date positioned Metronome for new usage billing; basic meters remained for existing users and basic credits reconciled only at invoice time | Billing provider cannot be the cap; prepaid drawdown requires Metronome or your own ledger | docs.stripe.com/billing/subscriptions/usage-based/compare-metronome |
| 2026-07-22 / 2026-08-18 | Oxlint type-aware linting stable (built on TS 7); native React Compiler rules | A single fast linter now works with TS 7, which typescript-eslint does not yet support | Appendix A (oxc.rs) |
| 2026-08-26 | pnpm 12.0 (Rust rewrite) becomes npm `latest`; 11.x still patched | Pin exactly; move to 12 after it settles | Appendix A (pnpm.io) |
| 2026-09-09 | React 19.3: stable `<ViewTransition>`, Fragment refs, Trusted Types pass-through | Motion and XSS hardening can lean on the platform | react.dev/blog/2026/09/09/react-19-3 |
| 2026-09-24 | PostgreSQL 19 Beta 4; 18.6 is the newest supported minor | Target Postgres 18, not 16 | postgresql.org/support/versioning |
| 2026-10-09 | Deno joins Cloudflare; runtime development ends after one year of maintenance releases | Removes Deno as a runtime option | Appendix A (deno.com/blog/cloudflare) |
| 2026-10-20 / 2026-10-28 | Node 24 enters maintenance; Node 26 becomes LTS; from Node 27 every annual release is LTS | Start on Node 26 LTS | nodejs.org release schedule announcement |

## 1. Runtime and tooling

Condensed from the full layer report reproduced as **Appendix A** (all sources, dates and the per-item spike lists are there).

| Concern | Recommendation | Confidence | Key evidence |
|---|---|---|---|
| Server runtime | **Node 26** (LTS from 2026-10-28, EOL 2029-04-30); Node 24.21 as fallback | Medium-high (26 over 24); high (Node over Bun/Deno) | Node 24 goes to maintenance 2026-10-20. Bun (Anthropic since 2025-12-02) shipped a Rust rewrite in 1.4 on 2026-08-20 and fixed AsyncLocalStorage regressions in 1.4.2; it says it is "not 100% compatible with Node.js yet". Deno joined Cloudflare 2026-10-09 and its runtime development ends after a year of maintenance. Fastify, tRPC, Drizzle, `ws` are Node-first. |
| TS execution | Node's built-in type stripping in dev (`node --watch`, stable since 24.12); bundle `apps/api` with tsdown for production | Medium | Node refuses to strip `.ts` under `node_modules`, so `pnpm deploy` images need a bundle (inference, verify). Node 25+ no longer ships Corepack. |
| node-pty | Keep out of `apps/api`; only the sandbox/local driver may need it (1.2.0 beta has Linux prebuilds; 1.1.0 builds from source) | Medium | The API only proxies PTY bytes. |
| Package manager | **pnpm 11.x pinned exactly** with catalogs and supply-chain settings in `pnpm-workspace.yaml` (`minimumReleaseAge`, `trustPolicy: no-downgrade`, `blockExoticSubdeps`, `strictDepBuilds` + `allowBuilds`); move to pnpm 12 after it settles | High (pnpm); medium (11 vs 12) | pnpm 11 stopped reading non-auth settings from `.npmrc`; pnpm 12.0 (2026-08-26) is a six-week-old Rust rewrite, though already npm `latest` (12.10.1). |
| Task runner | **None at start** (`pnpm -r --parallel`, `--filter ...[origin/main]`); Turborepo if CI exceeds ~5-8 min | Medium-high | Just-in-time internal packages leave little to orchestrate; Nx had supply-chain incidents in 2025-08 and 2026-05. |
| TypeScript | **TypeScript 7.0.x** only (2026-07-08; full builds ~8-12x faster); `strict`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `noUncheckedIndexedAccess`, `module: nodenext` (Node) / `preserve` + `bundler` (web); no `paths`; internal packages export `src/index.ts` | Medium-high | TS 7 has no programmatic API until 7.1; typescript-eslint 8.71 supports only TS < 6.1. |
| Lint | **Oxlint + oxlint-tsgolint** (type-aware) as the only linter; native react, react-hooks/compiler, import, jsx-a11y, vitest, promise plugins | Medium | Type-aware mode stable 2026-07-22 (59 of 61 typescript-eslint type-aware rules, built on TS 7.0.2); 22 native React Compiler rules (2026-08-18); JS-plugin support still alpha. Fallback: ESLint 10 + typescript-eslint with the TS 6 alias. |
| Format | **Prettier 3** + `prettier-plugin-tailwindcss`; switch to oxfmt at 1.0; no Biome | Medium | oxfmt is 0.72 with weekly minors. Note: the PostToolUse Prettier hook described in `CLAUDE.md` is not present in the repo or user settings, so Phase 0 must create it. |
| Unit/integration | **Vitest 5** (2026-09-03) with `test.projects`; real Postgres 18 from docker compose, migrated template DB cloned per worker, isolation by unique `account_id` | High | PGlite allows only one connection, so it cannot test races, locks or authorization. |
| E2E | **Playwright 1.64** (repo pins ^1.55); one browser context per seeded user, `routeWebSocket` and offline mode for reconnect, clock API for expiries | High | 1.57 switched to Chrome for Testing, which may break the local system-Chromium wrapper (verify). PTY upgrade authorization belongs in API integration tests. |
| Extras | Knip by Phase 1; tsdown (tsup is unmaintained); Vite+ 1.0 as a watch item; skip syncpack/changesets | Medium | |


## 2. Frontend

### 2.1 React

- **Status.** `react`/`react-dom` 19.3.0 published 2026-09-09 (npm). 19.3 makes `<ViewTransition>` stable ("in 19.3 it's stable and ready to use"), adds Fragment refs, a `browser()` opt-out for SSR, and passes Trusted Types objects through to DOM sinks instead of coercing them to strings (react.dev/blog/2026/09/09/react-19-3). React Compiler 1.0 shipped 2025-10-07. React is now governed by the React Foundation (Linux Foundation, launched 2026-02-24).
- **Fit.** `<Activity mode="hidden">` matches the design requirement that hiding the conversation or terminal must not unload the preview or drop a draft. Trusted Types support lets Veltic enforce `require-trusted-types-for 'script'` in CSP, which is cheap insurance for an app that renders agent output, terminal text and file content.
- **Compiler.** Enable React Compiler from day one (fewer manual memo hooks in agent-written code). Known friction: libraries with interior mutability. React Hook Form v7's `watch()` is flagged by the compiler's incompatible-library lint **(U)**; RHF v8 (beta since 2026-01-11) advertises first-class compiler support (react-hook-form.com/migrate-v7-to-v8 via search summary).
- **Recommendation.** Keep React 19, pin 19.3.x, enable React Compiler, CSP with Trusted Types. **Confidence: high.**
- **Phase 0 spike.** Compiler on with the Vite 8 React plugin; measure dev-server and build cost of the Babel compiler pass; confirm Trusted Types CSP does not break Streamdown, xterm.js or @pierre/diffs (Shadow DOM, worker loading).

### 2.2 Vite

- **Status.** Vite 8.0.0 on 2026-03-12, latest 8.3.4 on 2026-10-08 (npm). Rolldown is the default bundler; Rolldown 1.0 stable 2026-05-07 (voidzero.dev). Tailwind's Vite plugin supports Vite 8 since v4.2.2.
- **Recommendation.** Plan says "Vite"; pin Vite 8. **Confidence: high.** Risk: plugin behaviour differences under Rolldown (PWA plugin, compiler plugin); verify in the scaffold.

### 2.3 Router and framework: SPA with TanStack Router (keep)

| Option | Status (2026-10-10) | Assessment for Veltic |
|---|---|---|
| **TanStack Router** (SPA) | 1.170.41 (npm, 2026-09-30); stable since 1.0 (2023-12) | Type-safe path and search params, route context for auth/project scope, loaders that call `queryClient.ensureQueryData`. Fits route-scoped project identity per tab. |
| TanStack Start | 1.168.60 on npm, but docs still say Release Candidate; no 1.0 announcement found; the TanStack blog lists a reflected-XSS fix for Start (date not captured) | Its value is server functions and SSR, which duplicate the Fastify/tRPC API. Not needed; revisit only if an SSR surface appears. |
| React Router v8 (framework/data mode) | v8 shipped 2026-06-17; yearly majors; Remix 3 is a separate non-React framework | Viable, but weaker type-safe search params than TanStack Router and pulls toward its own loader/action server model. |
| Next.js 16 | Cache Components, `proxy.ts`; Build Adapters API stable in 16.2 | Adds a second server tier and RSC attack surface (CVE wave Dec 2025) for no SEO benefit; self-host story improved but still heavier. Reject for the app. |

- **SPA vs SSR.** The product is authenticated, realtime and WebSocket-heavy, with many tabs per user. SSR helps SEO and first paint for anonymous pages; neither matters here. Phone first load is better served by a precached PWA shell plus route-level code splitting. Keep the marketing site separate (any static generator) so the app stays a pure SPA served as static assets behind the API's origin.
- **Recommendation.** Keep TanStack Router as an SPA (file-based routes generated by the Vite plugin). Put `projectId` (and `workspaceId`) in the path, never in global state; route `beforeLoad` resolves the session and project membership through tRPC and fails closed. **Confidence: high.**
- **Phase 0 spike.** Two tabs on different projects with independent caches, drafts and subscriptions; deep link from a push notification resolving through an authorization check.

### 2.4 Server state: TanStack Query v5 (keep); TanStack DB (defer)

- **Status.** `@tanstack/react-query` 5.104.1 (2026-10-02); no v6 tag. `@trpc/tanstack-react-query` 11.19.0 provides the `queryOptions`/`mutationOptions` integration. `@tanstack/db` 0.12.3 (0.6 on 2026-03-25 added persistence; the November 2025 post targeted 1.0 for December 2025, which has not happened).
- **Pattern for "pending is never success".** Mutations carry an idempotency key and expected revision. `onMutate` writes a *pending overlay* (a separate `pending` field or list keyed by idempotency key), never the confirmed fields; the confirmed value changes only from the server response or a subscription event carrying the new revision. On reconnect, the client asks for the status of its outstanding idempotency keys before clearing overlays.
- **TanStack DB** offers transactional optimistic state with automatic rollback, which is attractive, but it is pre-1.0 and its main sync partner (Electric) lost its hosted service in August 2026. Revisit at 1.0. **Confidence: high (Query), medium (defer DB).**

### 2.5 Forms: React Hook Form v7 (keep, with care)

- **Status.** `react-hook-form` 7.89.0 (2026-09-26); v8 in beta (beta.1 2026-01-11, beta.4 2026-09-26). `@hookform/resolvers` 5.9.1 supports zod 4 / Standard Schema. `@tanstack/react-form` 1.33.5 is stable.
- **Assessment.** Veltic has few, small forms (new project, limits, share dialog, settings, instruction editors). RHF has far more ecosystem and agent familiarity, and shadcn's form components target it. TanStack Form is stricter on types and naturally compiler-friendly.
- **Recommendation.** Keep RHF v7 with zod resolvers; use `useWatch`/`useFormState` rather than `watch()`; migrate to v8 when stable. If compiler friction shows up in the spike, switch to TanStack Form (small blast radius). **Confidence: medium.**

### 2.6 Styling and components: Tailwind 4 (keep); shadcn/ui on Base UI (change)

- **Tailwind.** 4.3.3 (2026-07-16). Tailwind Labs cut 75% of engineering in January 2026 but kept shipping (4.2 on 2026-02-18, 4.3 line mid-2026, partly via a partners programme). The design tokens in `mockups-mvp/styles.css` map directly to `@theme`. **Keep. Confidence: high.** Risk is slower fixes, mitigated because the output is static CSS.
- **shadcn/ui primitive layer.** shadcn added Base UI as a choice in December 2025, documented every component for both in January 2026, and made Base UI the default on 2026-07-03 ("Base UI is stable ... 1.6.0 with 6M+ weekly downloads"; new projects pick Base UI over Radix 2 to 1). Radix is "not being deprecated" and `shadcn init -b radix` remains (ui.shadcn.com changelog). Base UI is now 1.9.0 (2026-10-09); Radix primitives repo is active (pushed 2026-10-09).
- **Recommendation.** Scaffold shadcn/ui with **Base UI** (`npx shadcn init`, default). Avoid mixing the two libraries. **Confidence: medium-high.** Risk: fewer third-party shadcn blocks target Base UI; behavioural differences (manual tab activation, `render` prop instead of `asChild`).

### 2.7 Command palette: build on Base UI Autocomplete (change from cmdk)

- **Status.** `cmdk` 1.1.1 (last release 2025-03-14); repo moved to `dip/cmdk`, last push 2025-10-29 (GitHub API); open accessibility issues; a WordPress Gutenberg issue (April 2026) proposes moving off it because "it doesn't seem to be actively maintained"; it depends on four Radix packages. Base UI Autocomplete (free-text input) inside Dialog has an official Command Palette example; known gap is Ctrl+N/P navigation (mui/base-ui #5146).
- **Fit.** Veltic's palette is not a plain filter list: sentence detection decides whether "Ask Veltic" goes first, Tab asks from anywhere, results are scoped to the tab's project with a widen chip. That custom logic is easier on a controlled Autocomplete with `mode="none"` (own filtering) than inside cmdk's internal scoring.
- **Recommendation.** Base UI `Dialog` + `Autocomplete` with Veltic's own ranking. **Confidence: medium.** Spike: screen-reader announcements, `aria-expanded`, keyboard parity with the mockup.

### 2.8 Motion: CSS tokens + React `<ViewTransition>`; Motion only for list/layout (refine)

- **Status.** `motion` 14.1.0 (2026-10-09), MIT; 13.0 → 14.0 within weeks, and 13.5.0 removed an API and broke designs (GitHub issue #3886). Bundle: `motion` component ~34 kB, `LazyMotion` + `m` ~4.6 kB initial (motion.dev docs). React 19.3 `<ViewTransition>` is stable and animates Transition, Suspense-reveal and `useDeferredValue` updates.
- **Recommendation.** Implement the 120/180/260/300 ms token system in CSS; use `<ViewTransition>` for route/pane/state changes (it respects `prefers-reduced-motion` via CSS); add Motion (`LazyMotion`) only for board card reordering and layout animations; pin exact versions. Keep the mockup's rule that headless test browsers skip cross-document transitions. **Confidence: medium.**

### 2.9 Virtualisation

- **Status.** `@tanstack/react-virtual` 3.14.14; `virtua` 0.53.3 (MIT, small, reverse/chat-friendly); `react-virtuoso` 4.18.16 (its chat-oriented Message List is a commercial component **(U)**).
- **Recommendation.** TanStack Virtual for file trees, long task lists and logs; evaluate Virtua for the streaming transcript (stick-to-bottom, prepend history, variable heights). Avoid the commercial Virtuoso component. **Confidence: medium-low (spike needed).** Most transcripts may not need virtualisation at all if history pages load on scroll.

### 2.10 Code view and diffs: @pierre/diffs (new); CodeMirror 6 only for editing later

- **Status.** `@pierre/diffs` 1.5.2 (2026-10-05), Apache-2.0, v1.0 in December 2025, ~4.2M weekly downloads per npm page; Shiki-based, split/stacked layouts, Shadow DOM + CSS grid, SSR helpers, worker-pool highlighting, now with an editor and a sibling `@pierre/trees` file tree. `codemirror` 6.0.2 + `@codemirror/merge` 6.12.2 are stable. `monaco-editor` 0.57.0 (still 0.x, heavy, poor on mobile).
- **Fit.** The product must compute diffs server-side from the published snapshot and current head. @pierre/diffs renders parsed patches as well as old/new pairs, folds unchanged runs, shows old/new line numbers, and works on phones. Read-only file viewing can use the same renderer (Shiki highlighting with the design's syntax palette).
- **Recommendation.** @pierre/diffs (+ optionally @pierre/trees) for Changes, Review and Files; server returns unified patches with hunk metadata. Keep CodeMirror 6 as the path if an editor is ever approved. Reject Monaco. **Confidence: medium.** Spike: 5,000-line diff performance on a mid-range phone; theming with tokens; Trusted Types/CSP with its workers.

### 2.11 Terminal: xterm.js 6 (keep); watch ghostty-web

- **Status.** `@xterm/xterm` 6.0.0 (2025-12-22), repo active (pushed 2026-09-13), 6.1 beta adds kitty keyboard protocol. `ghostty-web` 0.4.0 (2025-12-09; `next` tag mid-2026), MIT, ~3k stars, aims at xterm.js API compatibility using Ghostty's WASM VT parser (~400 KB WASM); README addons, mobile support and browser coverage are not documented.
- **Recommendation.** xterm.js 6 with `addon-webgl` (DOM fallback), `addon-fit`, `addon-serialize`; observe-only sessions via `disableStdin` plus server-side write rejection; reconnect replays a server-side ring buffer (bounded bytes) then live frames. Wrap behind a small `TerminalView` interface so ghostty-web can be swapped in once it reaches 1.0. JetBrains Mono with ligatures off as DESIGN requires. **Confidence: high.**
- **Phase 0 spike.** Four live PTYs in one workspace view at 60 fps output; phone soft keyboard input; reconnect after 2 minutes offline with no duplicated output.

### 2.12 Streaming markdown: Streamdown (new)

- **Status.** `streamdown` 2.7.0 (2026-09-30), Apache-2.0, Vercel; drop-in react-markdown replacement for streaming with "remend" repair of unterminated syntax, Shiki code blocks, plugin architecture, Tailwind v4 `prefix` prop.
- **Recommendation.** Streamdown for agent replies and Ask answers; custom renderer that turns `[agent:id]`, `[task:ID]`, `[project:id]` tokens into links only when the server-provided entity map for that message contains the ID; raw HTML disabled; link/image origins allowlisted. **Confidence: medium.** Spike: confirm default HTML handling and link hardening options in 2.7; Trusted Types compatibility.

### 2.13 PWA and Web Push client

- **Status.** `vite-plugin-pwa` 2.0.0 (2026-10-03), Workbox-based; Serwist (`@serwist/vite` 9.5.13) is the Workbox fork alternative. iOS/iPadOS: Web Push only in Home Screen web apps after a user gesture (since 16.4); Declarative Web Push (no service worker needed to display; payload `web_push: 8030`, `notification.title`, `navigate`) on iOS/iPadOS 18.4+ and Safari 18.5 macOS; since iOS 26 every site added to the Home Screen opens as a web app by default, manifest optional (webkit.org).
- **Recommendation.** vite-plugin-pwa in `injectManifest` mode with a hand-written service worker (precache shell, push + `notificationclick` that opens the authorized route, no caching of API data as truth). Send declarative payloads with a SW fallback handler. **Confidence: medium-high.**

### 2.14 Smaller pieces

| Concern | Choice | Notes |
|---|---|---|
| Kanban drag | `@atlaskit/pragmatic-drag-and-drop` 4.0.0 (Atlassian, native HTML5 DnD) plus an explicit "Move to…" menu for keyboard and phone | `@dnd-kit/react` is 0.5.0 (pre-1.0) and its maintenance has been questioned in 2026; the legacy `@dnd-kit/core` needs a rewrite anyway. Confidence medium-low; small surface either way. |
| Resizable panes | `react-resizable-panels` 4.14.3 (shadcn Resizable) | Confirm keyboard resize, double-click reset and saved layouts per owner/workspace. |
| Toasts | `sonner` 2.0.8 | shadcn default. |
| Icons | lucide | Matches mockups. |
| Fonts | Geist + JetBrains Mono, self-hosted | As DESIGN.md. |

## 3. Client data sync: server-authoritative Query + cursor subscriptions (keep); no sync engine now

### 3.1 Requirements that decide this

Server-side authorization on every stream with revocation that closes open connections; private agent events never fanned to the client for filtering; idempotent expected-revision mutations; visibly pending optimistic state; independent tabs; offline drafts that stay unsent; a later self-host install; a tiny team.

### 3.2 Options as of October 2026

| Engine | Status | Licence / self-host | Authorization model | Fit |
|---|---|---|---|---|
| **Rocicorp Zero** | 1.0 (npm 2026-03-24; InfoQ June 2026), 1.10.0 on 2026-10-09 | Apache-2.0 client and zero-cache (npm/GitHub) | Your own query and mutate endpoints receive a server-verified `ctx`; reads are server-defined filters; "Zero does not have (or need) a first-class permission system like RLS"; 401/403 disconnects to `needs-auth`; tabs of one user share a client group; local data persists per user in IndexedDB until `zero.delete()` | Closest to Veltic's model (custom mutators are server-authoritative). Costs: an extra stateful service (zero-cache) with Postgres 15+, logical replication and event triggers (Fly Managed Postgres lacks superuser, so no event triggers, meaning a full reset on schema change); 232 KB gzipped client; the client "cannot react to errors or rejected updates" (Marmelab review via InfoQ); mid-session revocation semantics for already-synced rows undocumented. |
| ElectricSQL + TanStack DB | Electric joined Databricks 2026-08-11; **Electric Cloud is winding down**; OSS stays open. TanStack DB 0.12 | Apache-2.0; self-host only from now on | Shapes proxied through your API, which sets the `where` per session; writes go through your API with txid matching | Read-path sync only; hosted backer gone; DB still 0.x. Defer. |
| LiveStore | 0.4.0 (2026-06-02), beta, "not yet ready for all production scenarios" | Apache-2.0 | Event-sourced client SQLite; sync backends pluggable | Too early; event-sourcing model clashes with server-authoritative revisions. |
| Convex | Cloud + self-host (FSL → Apache after 2 years, single node) | Replaces Postgres/Drizzle as the data layer | Functions-as-API | Rewrites the data layer; self-host single-node; reject. |
| InstantDB | 1.0, then team joined OpenAI; cloud closed to signups, shutdown 2027-08-31 | Apache-2.0 SDKs, self-host guide | | Reject. |
| Jazz | Classic 0.20.x; Jazz 2.0 alpha (April 2026, alpha.57) | MIT | Server as permission authority in v2 | Reject (alpha). |
| PowerSync | Cloud, Open Edition (FSL service), Enterprise | Client Apache/MIT, service FSL | Sync rules for reads; your backend owns writes | Good for offline-first native apps; Veltic is online-first. Possible later for a native phone app only. |
| Replicache | Superseded by Zero **(U)** | | | Reject. |

### 3.3 Recommendation

Keep TanStack Query + tRPC subscriptions with durable per-scope cursors. **Confidence: high** for the MVP.

- Board data is small per project; a cursor-subscription per project plus Query invalidation/patching gives instant-feeling updates without a second stateful service.
- Private agent streams are append-only logs. A cursor subscription is the natural shape, and the plan forbids client-side filtering.
- Revocation is simple to prove: one server-side registry closes every socket, subscription and PTY for the revoked (user, scope).
- Keep the door open for Zero on the shared board later: every board write already goes through one server-side operation function (which can become a Zero custom mutator), and choose a Postgres provider with logical replication and event triggers if Zero is a real candidate.

**Phase 0 spike.** Implement the protocol in §3.4 for the board and one agent stream; prove (a) membership removal closes a live subscription within 1 s, (b) reconnect after 10 minutes replays exactly the missed events, (c) a duplicate mutation with the same idempotency key returns the first result, (d) a stale expected revision is rejected and the pending overlay resolves to "not applied, here is why".

### 3.4 Recommended realtime and mutation protocol (sketch)

```text
Tables
  task_events(project_id, seq bigint, account_id, kind, payload_sanitized, created_at)  PK(project_id, seq)
  agent_events(workspace_id, seq bigint, account_id, owner_user_id, kind, payload, created_at)  PK(workspace_id, seq)
  operations(id, account_id, actor_user_id, scope, idempotency_key UNIQUE(actor_user_id, idempotency_key),
             kind, input_hash, expected_revision, status pending|running|succeeded|failed|rejected,
             result, error_code, created_at, updated_at)
  outbox(id, account_id, recipient_user_id, dedupe_key UNIQUE, kind, payload_ref, available_at, attempts)

Sequencing
  seq allocated inside the same transaction as the state change (per-scope counter row, SELECT ... FOR UPDATE),
  so cursor order equals commit order per scope.

Subscribe (tRPC subscription over WS)
  input {scope: project|workspace, id, afterSeq}
  1. authorize (session -> account -> membership -> owner); fail closed
  2. register in SubscriptionRegistry[(userId, scopeKey)] BEFORE reading backlog
  3. replay rows with seq > afterSeq (bounded page; client pages if far behind; "reset" if beyond retention)
  4. tail: wake on in-process bus fed by LISTEN/NOTIFY (payload = scopeKey + seq only), re-read rows
  5. yield tracked(seq, event) so the client resumes from the last seq
Revocation
  membership/share/session revocation writes a revocation row + NOTIFY 'revocations';
  every API instance closes matching subscriptions, PTY sockets and preview sockets.
Mutation envelope (every hosted mutation)
  {idempotencyKey, expectedRevision, input} -> {operationId, status, revision?, errorCode?}
  Long-running ones return status=pending and finish via an agent/task event carrying operationId.
Client
  one WebSocket per tab (lazy, keep-alive) for all subscriptions; HTTP batch for queries/mutations;
  separate short-lived-capability WebSocket per attached PTY; on reconnect: resubscribe with last seq,
  then reconcile outstanding idempotency keys before clearing pending overlays.
```

## 4. API layer: Fastify 5 + tRPC 11 (keep), behind a transport-agnostic operation registry (add)

### 4.1 Status

| Package | Latest (npm, 2026-10-10) | Notes |
|---|---|---|
| `fastify` | 5.12.5 (2026-09-16); 6.0.0-alpha.4 (2026-09-16) | v6 in alpha since 2026-08-11; plan for one major upgrade |
| `@fastify/websocket` | 11.3.4 | Wraps `ws` 8.22.0 |
| `@trpc/server` / client / tanstack-react-query | 11.19.0 (2026-09-16); v11.0.0 2025-03-21; no v12 tag | Repo active (pushed 2026-10-09) |
| `@orpc/server` | 1.15.5 (2026-10-07); **2.0.0-beta.43** (betas since 2026-06-21) | Native OpenAPI, contract-first, SSE event iterators; site moved to orpc.dev |
| `hono` | 4.13.13; **5.0.0-rc.0 (2026-10-08)** | Multi-runtime, Web-standard |
| `trpc-to-openapi` | 3.3.0 (2026-05-22) | Community OpenAPI adapter for tRPC |
| `@modelcontextprotocol/sdk` | 1.32.1 (2026-10-05) | Spec revision 2026-07-28 current |

tRPC v11 subscriptions are async generators; `tracked(id, data)` attaches an event id so a reconnecting client resumes from `lastEventId` (SSE) or automatically (wsLink); the docs recommend registering the listener before reading backlog, `opts.signal` for cleanup, and say "we recommend using SSE for subscriptions as it's easier to setup and doesn't require setting up a WebSocket server" (trpc.io/docs/server/subscriptions).

### 4.2 Assessment

- **Fastify vs Hono.** Fastify is a mature Node server with first-party WebSocket, rate-limit, cookie, CORS, helmet, swagger and raw-body support, and `@fastify/otel` instrumentation. Hono's advantage (edge/multi-runtime) is irrelevant for a long-lived WebSocket control plane, and Hono 5 is at RC today. Keep Fastify. **Confidence: high.**
- **tRPC vs oRPC.** oRPC's real advantage is first-class OpenAPI from the same router. Veltic's non-browser clients are: the Rust host daemon (its own command protocol over the tunnel, owned by the infrastructure track), a CLI, a possible native phone app later, an MCP server, and inbound webhooks. None needs a public REST API in the MVP. oRPC is mid-way to a 2.0 major (beta since June 2026), so adopting it now means either 1.x then a migration or a beta. tRPC 11 is stable, widely known by coding agents and integrates with TanStack Query. Keep tRPC. **Confidence: medium-high.**
- **The important design decision is below the RPC layer.** Implement every product operation once as a function in its owning package (`board`, `agents`, `runtime`, `gitsvc`, ...) with: a zod input/output schema from `packages/shared`, a required `AuthContext`, an authorization check, the idempotency/expected-revision envelope, and an operation-ledger write. tRPC procedures, Ask Veltic tools, a future MCP server and any future REST/OpenAPI routes are thin adapters over that registry. This keeps an oRPC/OpenAPI switch cheap and makes "the assistant uses the same authorized operations" literally true.
- **Transport.** Use tRPC `wsLink` (one socket per tab, lazy, keep-alive) for subscriptions via `splitLink`, and HTTP batching for queries/mutations. SSE is simpler but a page with a board plus several agent streams opens one EventSource per subscription, and MDN warns that without HTTP/2 the limit is "per browser + domain ... (6)" across all tabs, marked "Won't fix" in Chrome and Firefox (developer.mozilla.org EventSource). That breaks "many tabs" unless HTTP/2 is guaranteed end to end through every proxy, including self-host installs. WebSocket upgrade requests carry the session cookie; do not accept tokens in query strings except short-lived PTY capabilities.
- **Raw PTY WebSocket.** Separate Fastify route with `@fastify/websocket`; authorize in `preValidation` before the upgrade completes (session cookie + short-lived capability minted by a tRPC mutation that encodes terminal id, mode observe/write, expiry, revocation generation); binary frames; apply backpressure on `bufferedAmount`; register in the same revocation registry.
- **Webhooks.** GitHub and later Sentry webhooks on dedicated Fastify routes with raw-body signature verification and an idempotency table keyed by delivery id.
- **MCP.** When a Veltic MCP server is built, serve Streamable HTTP from Fastify with the official SDK and OAuth (authorization server in the auth layer); expose only read and prepare tools from the registry, never approve.

**Phase 0 spike.** Fastify + tRPC wsLink + PTY route on one port behind the chosen host's proxy; idle and deploy-time socket behaviour (draining, reconnect storm); TypeScript 7 type-check time with 200 procedures.

## 5. Data layer

### 5.1 Postgres version: target 18 (change from 16)

PostgreSQL 18.6 is current (first release 2025-09-25, supported to 2030-11-14); 16 is supported only to 2028-11-09; 19 is at Beta 4 (2026-09-24) (postgresql.org/support/versioning). Useful 18 features, confirmed in the 2025-09-25 release announcement: native `uuidv7()`, `RETURNING` with `OLD`/`NEW` (handy for expected-revision updates and audit rows), virtual generated columns (now the default), asynchronous I/O, temporal `WITHOUT OVERLAPS`/`PERIOD` constraints, skip scan on multicolumn B-tree indexes, and `oauth` authentication (postgresql.org/about/news/postgresql-18-released-3142). **Recommendation: Postgres 18 in production, dev and self-host images. Confidence: high** (subject to the chosen managed provider offering 18; verify).

### 5.2 Managed Postgres

| Provider | Verified facts (2026-10-10) | Notes |
|---|---|---|
| PlanetScale Postgres | PS-5 $5/mo single node, $15 HA; PS-10 arm64 $10 / $30 HA; Metal from $50 HA (pricing page, us-east-1) | Strong ops record; HA by default option; PG versions not stated on pricing page. Zero lists it as supported. |
| Neon (Databricks) | Free plan; Launch $0.106/CU-hour, Scale $0.222/CU-hour, storage $0.35/GB-month; branching on all plans (pricing page) | Branch per PR/test is attractive; LISTEN/NOTIFY and session advisory locks need the direct (non-pooled) endpoint **(U)**; scale-to-zero conflicts with always-on listeners. |
| Fly Managed Postgres | Basic $38/mo (shared-2x, 1 GB) to Performance $1,922; storage $0.28/GB; HA, backups, pooling on all plans; **security patches, version upgrades and customer alerting listed as under development**; no superuser (no event triggers) (docs.fly.io/mpg; Zero docs) | Co-located with Fly sandboxes on the private network; feature gaps matter for a system of record. |
| Supabase | Full Postgres + extras, self-hostable **(U pricing)** | Fine, but we would not use its auth/realtime layers. |
| AWS RDS/Aurora, Crunchy Bridge | RDS: mature PITR; Crunchy Data was acquired by Snowflake in 2025 **(U)** | RDS is the conservative choice if the control plane lands on AWS. |

**Recommendation.** Choose after the hosting decision, by measured latency from the API region. Default proposal: PlanetScale Postgres (HA) in the AWS region nearest the API, or Fly Managed Postgres only if its upgrade/patching gaps are closed. Use Neon branches (or Docker PG 18) for CI and preview databases. Require PITR, a direct session connection for listeners, and logical replication available. **Confidence: low-medium.**

### 5.3 ORM: Drizzle (keep), start on the v1 line

- **Status.** `drizzle-orm` latest stable is 0.45.4 (2026-10-08); v1 has been in beta since 2025-03 and in RC (`1.0.0-rc.4`, rc.5 builds through 2026-09-09); upgrade guide installs `@rc`; roadmap shows v1.0 at 98%. v1 changes: Relational Queries v2 (mandatory for RQ users), migrations folder v3 (per-migration folders, no `journal.json`), DDL snapshots and commutativity checks for branch migrations, RLS and down-migration work in drizzle-kit (orm.drizzle.team/roadmap, /docs/upgrade-v1). `drizzle-zod` 0.8.3 stable, 1.0 beta **(U whether validators fold into `drizzle-orm/zod`)**.
- **Alternatives.** Prisma 7 (2025-11-19; Rust-free TS client; `@prisma/client` 7.10.0) with Prisma 8 already at RC.22: separate schema DSL, generated client, two majors in a year. Kysely 0.29.6: excellent SQL builder but no schema-to-migration diffing. Raw `postgres`/`pg`: maximum control, no type-safe schema.
- **Recommendation.** Keep Drizzle. Because nothing is in production, start on the **v1 RC pinned to an exact version** to avoid a later RQB v1→v2 and migration-folder conversion, and upgrade to 1.0 when it ships; fall back to 0.45 if the RC blocks the scaffold. Hand-write SQL for the few concurrency-critical statements (seq allocation, budget reservation, `SKIP LOCKED` claims). **Confidence: medium.**
- **Schema direction.** Author boundary schemas (operation inputs/outputs, events) by hand in `packages/shared`; derive row types from Drizzle. Do not expose table-derived insert schemas as API inputs: they would let clients set `account_id`, `owner_user_id` or status columns.

### 5.4 Authorization enforcement: application layer first, RLS as defence in depth on private tables

- Application layer (primary): every operation takes an `AuthContext {accountId, userId, sessionId, revocationGeneration}`; data access goes through scoped helpers (`forMember(projectId)`, `forOwner(workspaceId)`) that add `account_id` and membership/owner predicates; composite foreign keys `(account_id, project_id)`, `(account_id, project_id, owner_user_id, workspace_id)` stop cross-tenant bindings.
- RLS (secondary, private tables only: `agent_events`, `terminals`, `recordings`, `workspace_*`, `operations` details, `cost_ledger` rows): the app connects as a role without `BYPASSRLS`; each request transaction runs `SET LOCAL app.user_id/app.account_id`; policies check owner and account. `SET LOCAL` works with transaction pooling. Workers use a separate role with explicit grants. Drizzle has `pgPolicy` support **(U for exact v1 API)**.
- Tests: enumerate every tRPC procedure and subscription from the router at test time and generate a foreign-user negative test for each (two developers in one project plus a foreign project, per plan §11); add SQL-level tests that a raw query under user B returns zero private rows.
- Policy engines (Cerbos, OpenFGA, SpiceDB, Oso) are overkill for "member or owner" rules; revisit with granular roles. **Confidence: medium-high.**

### 5.5 Migrations

drizzle-kit `generate` to reviewed SQL files committed with the code; `migrate` at deploy under an advisory lock; expand/contract for zero-downtime; roll forward instead of relying on down migrations; the self-host image runs the same migrator. **Confidence: medium-high.**

### 5.6 Operation ledger, outbox and queues (brief)

- Keep the plan's Postgres ledger/outbox. Claim work with `SELECT ... FOR UPDATE SKIP LOCKED`; use `pg-boss` 12 (12.0.0 2025-11-09; 12.37.1 2026-10-08; MIT) for timers, cron (automations, idle policies), retries with backoff; `graphile-worker` 0.18.0 (2026-09-08) is the lower-latency alternative.
- LISTEN/NOTIFY only as a wake-up hint carrying a scope key and seq (payload limit 8000 bytes; needs a dedicated session connection, not a transaction pooler). High NOTIFY volume serializes commits on a global lock **(U: reported by Recall.ai in 2025)**; move fan-out to Redis/NATS or logical decoding when instance count or event rate grows.
- Durable workflow engines (Temporal/Restate) are the infrastructure track's call. **Confidence: medium-high.**

### 5.7 Object storage

S3-compatible interface only (presigned URLs, per-owner prefixes, server-side encryption); Tigris if on Fly, R2 or S3 otherwise; for self-host document an S3-compatible target rather than bundling one (MinIO community edition licensing/distribution changed in 2025 **(U)**). **Confidence: medium.**

## 6. Auth and organizations

### 6.1 Options

| Option | Verified facts | Fit |
|---|---|---|
| **Better Auth** 1.7.7 (MIT; 1.5 2026-03-01, 1.6 2026-04-06, 1.7 2026-08-18) | Runs in-process with a Drizzle adapter; plugins for passkeys, magic link/OTP, organizations, device authorization (RFC 8628: `/device/code`, `/device/token`, approve/deny, default code expiry 30 min, 5 s min poll) and an OAuth/JWT provider for MCP-style clients. **Advisories 2026:** Critical "OAuth state can be used as a Magic Link to sign in as another user" (2026-09-30), High "OAuth Proxy lets an attacker sign in as another user" (2026-09-30), High device-login approval not showing client/permissions (2026-09-28), High/Critical SSO and SCIM takeovers (2026-06-26, 2026-08-11), High "attacker's password keeps working after magic link or email OTP sign-in" (2026-06-26) | Only option that satisfies full self-host without a second product. Security posture of plugins is the risk. |
| WorkOS AuthKit | Free to 1M MAU, then $2,500 per extra 1M; SSO/Directory Sync $125 per connection (1-15); custom domain $99/mo; passkeys, MFA, magic auth included; no self-host | Excellent for enterprise SSO later; blocks the self-host topology unless a second auth path exists. |
| Clerk | Hobby free 50k MRU; Pro $25/mo; B2B orgs basic free (100 MROs), Enhanced $100/mo; SSO 1 included then $75 each | Same self-host problem; per-org pricing grows with Veltic's many-small-orgs shape. |
| DIY (Lucia-style) | Arctic 3.7.0 (OAuth), `@simplewebauthn/server` 14.0.3 (passkeys); Lucia itself became a learning resource in 2025 **(U date)** | Smallest attack surface, but every flow is ours to get right. |

### 6.2 Recommendation

**Better Auth core, minimal plugin set, behind Veltic's own `AuthContext` interface.** **Confidence: medium.**

- Enable only: GitHub social sign-in (identity only; repository access stays in the GitHub App track), email magic link or OTP, passkeys, device authorization. Do not enable OAuth proxy, SSO, SCIM or the Stripe plugin; do not use the organization plugin for Veltic's account/project memberships (model them in Veltic tables where the board and privacy invariants live). Add the OAuth provider plugin only when the MCP server is built.
- Database sessions (no long cookie cache) so revocation is immediate; on revoke, publish to the revocation registry so WebSockets and PTYs close.
- CLI: device authorization with expiry shortened to 10-15 minutes and an approval page that names the client and scopes (the 2026-09-28 advisory). Host daemon enrollment (single-use code → device key in Secure Enclave/TPM → ~24 h certificate) is Veltic-specific; reuse only the user-approval step.
- Pin exact versions, subscribe to the advisory feed, and keep a regression suite for sign-in, account linking, magic link and device flow. Keep the DIY path (Arctic + SimpleWebAuthn + own sessions) as the fallback if the advisory rate continues.
- Native app later: bearer sessions or OAuth PKCE against the same server. Enterprise SSO later: OIDC/SAML via Better Auth SSO after it stabilizes, or WorkOS for hosted only.

**Phase 0 spike.** Two seeded users; session revocation closes a live tRPC socket and a PTY in under 1 s; device flow for the CLI; passkey on iOS Safari Home Screen app; account linking GitHub + email cannot merge into another user's account.

## 7. Billing and metering

### 7.1 Provider findings as of 2026-10-10

- The Stripe comparison page reviewed on 2026-10-10 directed new usage-billing integrations toward **Metronome**. It described basic meters and credits as supported for existing users, with invoice-time credit reconciliation that could allow an account to exceed its balance during the cycle (docs.stripe.com compare page). Metronome Startup tier: 0.8% of billing volume + $0.04 per 1k events; supports prepaid commits with real-time burn-down, auto-recharge thresholds and payment-gated credits; invoices are pushed into Stripe.
- Stripe's "Bill for LLM tokens" (public preview) is built on Metronome and syncs OpenAI/Anthropic/Google token prices with a configurable markup; OpenRouter-routed long-tail models would still need Veltic's own price table.
- **Stripe Managed Payments** (merchant of record for digital products/SaaS, tax in 80+ countries) works through Checkout and Payment Links; it does not support Connect, invoice items on customers or subscriptions created outside Checkout (docs.stripe.com/payments/managed-payments). Fee **(U)**.
- Polar (MoR): Starter 5% + 50¢, Pro $20/mo 3.8% + 40¢, +1.5% international cards; usage meters/credits not confirmed on the fees page **(U)**. Lago is AGPL-3.0; OpenMeter's Node SDK is still `1.0.0-beta.*` (Kong acquisition 2025 **(U)**); Orb and Autumn not re-verified.

### 7.2 Technical metering recommendation

**Veltic's Postgres `cost_ledger` is the authoritative real-time balance and cap; Stripe only collects money.** **Confidence: medium-high.**

- The gateway reserves before dispatch and reconciles after, against Veltic's ledger (plan §6, §10). No billing provider can be the hard cap.
- Payment collection and any balance display must use the same idempotent ledger path. Merchant-of-record and tax-provider comparisons remain implementation inputs, separate from product packaging.
- Add Metronome only when postpaid usage invoicing, enterprise commits or token-price sync justify 0.8% of volume. Keep a provider-neutral usage export (daily aggregates per account/category) so the choice stays reversible.

**Phase 0 spike.** Concurrency test: 50 parallel reservations against a $1 cap never overshoot; Checkout top-up webhook credits the ledger idempotently; refund path.

## 8. Notifications and email

- **Push.** Keep the plan: Postgres outbox, dedupe by recipient + event/decision, categories/quiet hours applied before send, generic lock-screen text, detail fetched after authentication. Send Web Push directly with VAPID; `web-push` 3.6.7 was last published 2024-01-16 (protocol is stable; repo active 2026-10-05), and `@block65/webcrypto-web-push` 2.0.0 (2026-09-03) is a maintained WebCrypto alternative. Add Declarative Web Push payloads for iOS 18.4+. If a native app arrives: Expo push (`expo-server-sdk` 7.2.0) for an Expo app, or APNs/FCM direct. Novu/Knock/OneSignal are not needed while Veltic owns the outbox and preferences; Novu pricing could not be fetched (rate-limited) **(U)**. **Confidence: medium-high.**
- **Email.** Resend for transactional mail (Free 3,000/month capped at 100/day; Pro $20/mo for 50,000, $35 for 100,000; overage $0.90/1,000; dedicated IP only on Scale) with React Email templates (`react-email` 6.11.1); keep an SMTP transport (Nodemailer 10) for self-host. Postmark is the deliverability-focused alternative **(U pricing)**. **Confidence: medium.**

## 9. Observability

- **Tracing/metrics/logs.** OpenTelemetry Node SDK (`@opentelemetry/sdk-trace-node` 2.12.0; `@opentelemetry/sdk-node` 0.223.0) with `@fastify/otel` 0.21.2, `pg` and `undici` instrumentation, exported over OTLP so the backend is swappable (Grafana Cloud, Honeycomb, Axiom or SigNoz **(U pricing)**). Propagate operation id, account id and a hashed user id; never put prompts, terminal output or file content in span attributes.
- **Errors.** Sentry 11 (`@sentry/node`/`@sentry/react` 11.0.0 on 2026-09-23, 11.6.0 latest). Developer free: 1 user, 5k errors, 5M spans, 5 GB logs; Team $26/mo (annual). Disable or fully mask session replay on workspace, terminal, file and preview routes; scrub request bodies.
- **Product analytics.** PostHog (`posthog-js` 1.438.7) for funnels and feature flags, with autocapture off on private surfaces and replay masked **(U pricing; page did not render)**. Measure the plan's validation metrics (decisions resolved on phone, blocked time).
- **LLM traces (Ask Veltic, gateway).** Langfuse (joined ClickHouse 2026-01-16; "stays open source and self-hostable"; `@langfuse/otel` 5.13.1); AI SDK 7 registers telemetry once at startup and lists Langfuse among integrations. Store trace content under the same owner scoping as the conversation, with redaction on by default; Veltic staff access audited. Helicone's site now announces "Helicone Joins Mintlify" (status unclear); reject. **Confidence: medium.**

## 10. Control-plane hosting

- **Constraints.** Long-lived WebSockets (subscriptions, PTYs), co-location with managed sandboxes and Postgres, drain-and-reconnect on deploy, low ops for one founder, and parity with self-host (one OCI image + compose).
- **Fly.io.** Natural if managed execution is on Fly Machines (private 6PN network to sandboxes, same regions); its proxy handles WebSockets; Managed Postgres exists but lists version upgrades and patching as under development. Deploy draining and maximum kill timeout for WebSocket apps **(U)**.
- **Railway / Render.** Simple PaaS with WebSockets; pricing pages could not be fetched (rate-limited) **(U)**; Render's Postgres needs a support ticket for `wal_level` (Zero docs). Weak co-location with Fly sandboxes.
- **AWS (ECS Fargate/App Runner + RDS) / GCP (Cloud Run + Cloud SQL).** Most robust data tier; more ops; Cloud Run WebSockets bounded by request timeout **(U)**.
- **Hetzner + Kamal 2.** Cheapest and closest to self-host parity, but Veltic would operate Postgres HA, backups and edge itself; Hetzner adjusted prices on 2026-04-01 and 2026-06-15 (press releases; percentages not stated).
- **Recommendation.** Run `apps/api` (also serving the SPA's static assets, or a CDN in front) on **Fly.io in the same region as the managed sandboxes**, Postgres on a managed provider chosen by measured latency (§5.2), object storage S3-compatible. Ship the same image + compose file as the self-host artefact from Phase 0. Revisit if the infrastructure track moves execution off Fly. **Confidence: low-medium** (depends on the execution-infrastructure decision).

## 11. In-app assistant (Ask Veltic)

### 11.1 Findings

- **AI SDK 7** (2026-06-25; `ai` 7.0.137, Apache-2.0; v6 still patched): `ToolLoopAgent` with typed tool and runtime context; `toolApproval` on `generateText`/`streamText`/`ToolLoopAgent` (per-tool statuses; returns `tool-approval-request` parts; app appends `tool-approval-response`; the older `needsApproval` is deprecated); `strict: true` tool schemas where providers support it; `activeTools` allowlists; durable `WorkflowAgent` in `@ai-sdk/workflow`; telemetry registered once (Langfuse, Sentry, Datadog, Braintrust). Testing: `MockLanguageModelV4` and `mockValues` from `ai/test`, `simulateReadableStream` for scripted streams and tool calls (ai-sdk.dev docs). Providers: `@ai-sdk/openai-compatible` 3.0.67 (point at Veltic's gateway), `@openrouter/ai-sdk-provider` 3.1.0. `resumable-stream` 2.2.13 exists for resuming streams **(U: its storage requirements)**.
- **Frameworks.** Mastra 1.0 (2026-01-20; 1.75.0, Apache-2.0), LangGraph.js 1.4.21, TanStack AI 0.68.0 (pre-1.0, very fast-moving). They add agent memory, workflows and graphs Veltic does not need for a bounded, approval-gated assistant whose durability already lives in the operation ledger.
- **MCP.** Spec 2026-07-28; TS SDK 1.32.1; AI SDK 7 supports MCP clients and MCP Apps.

### 11.2 Recommendation

**AI SDK 7 core + `@ai-sdk/react`, calling Veltic's own gateway via `@ai-sdk/openai-compatible`, with tools generated from the operation registry.** **Confidence: medium-high.**

```text
Browser (⌘K / launcher / companion)
  useChat (custom transport) -> POST /api/ask (Fastify, SSE UI message stream)
Fastify /api/ask
  AuthContext from session; scope = route project (or widened by explicit chip)
  streamText({ model: gateway("veltic-ask-<model>"), tools: askTools(ctx, scope), activeTools: tierAllowlist })
  read tools      -> registry.read ops via in-process caller with ctx (no HTTP, no elevated creds)
  prepare tools   -> registry.propose(op, input, expectedRevisions) => operations row status=proposed,
                     returns PlanCard {project, task, agent, billing source, target, limit, expiresAt}
  never tools     -> not exposed; model can only return an "open dialog" navigation intent
Approve (user click, not model)
  tRPC mutation approvePlan(planId, idempotencyKey) -> normal operation path; expected-revision check;
  card shows Pending until the operation event confirms; mismatch => "not applied because ..."
Rendering
  Streamdown + entity tokens validated against the server-sent entity map for that turn
Persistence
  ask_threads / ask_messages owner-scoped (account_id, owner_user_id); RLS like other private tables
```

- Use Veltic's own plan/approve operation as the security boundary rather than AI SDK `toolApproval`; prepare tools have no side effects beyond creating a proposal, so approval does not depend on resuming the model loop and stays idempotent.
- Prompt-injection posture: tool results are wrapped as data with provenance; transcripts and task text never become instructions; the tool set is fixed per tier; no tool can merge, discard, delete, raise limits, share, stop compute or sync.
- **Mock mode.** Unit tests use `MockLanguageModelV4` with scripted `doStream` chunks and tool calls. Under `MODEL_MODE=mock` the gateway serves a deterministic OpenAI-compatible mock (fixtures keyed by scenario id + normalized prompt hash, fixed token usage) so e2e exercises metering, budgets and the real streaming path. Real-model regression lives in a separate eval suite (promptfoo or Evalite **(U versions)**), never in CI gating.

**Phase 0 spike.** "Pause my BugNest agent" end to end in mock mode: plan card, approve twice (one operation), concurrent state change (expected revision rejects), widened scope chip, foreign-user agent absent from read tools.

## 12. Consolidated recommended stack

| Layer | Choice (versions as of 2026-10-10) | vs plan | Confidence |
|---|---|---|---|
| Runtime | Node 26 LTS (24.21 fallback); type stripping in dev, tsdown bundle for prod | Pin version | Medium-high |
| Package manager | pnpm 11.x exact pin, catalogs, supply-chain settings in `pnpm-workspace.yaml` | Keep + settings | High / medium (11 vs 12) |
| Task runner | None; Turborepo later if CI is slow | Keep (unnamed) | Medium-high |
| Language | TypeScript 7.0 strict, erasable syntax only, just-in-time internal packages | Keep + version | Medium-high |
| Lint / format | Oxlint + oxlint-tsgolint; Prettier 3 + Tailwind plugin | Add | Medium |
| Unit / integration tests | Vitest 5, real Postgres 18 template DB per worker | Add | High |
| E2E | Playwright 1.64, multi-context fixtures, `routeWebSocket`, clock | Keep, upgrade | High |
| UI | React 19.3 + React Compiler; CSP with Trusted Types | Keep + add | High |
| Build | Vite 8 (Rolldown) | Keep + version | High |
| Routing | TanStack Router SPA; project/workspace ids in the path; no TanStack Start, React Router or Next.js | Keep | High |
| Server state | TanStack Query 5 + `@trpc/tanstack-react-query`; pending overlays keyed by idempotency key | Keep + pattern | High |
| Client sync engine | None for MVP; Zero 1.x is the candidate for the shared board later | Make explicit | High (now) / medium (later) |
| Forms | React Hook Form 7 + `@hookform/resolvers` + zod 4 (TanStack Form if compiler friction) | Keep | Medium |
| Styling | Tailwind 4.3, tokens from `mockups-mvp/styles.css` in `@theme` | Keep | High |
| Components | shadcn/ui on **Base UI** 1.9 | Change (primitive) | Medium-high |
| Command palette | Base UI Dialog + Autocomplete with Veltic ranking (no cmdk) | Change | Medium |
| Motion | CSS tokens + React `<ViewTransition>`; Motion (`LazyMotion`) for board reorder only, exact pin | Add | Medium |
| Virtualisation | TanStack Virtual; Virtua for the transcript if needed | Add | Medium-low |
| Code/diff view | @pierre/diffs (+ @pierre/trees); CodeMirror 6 only if editing is approved | Add | Medium |
| Terminal | xterm.js 6 + webgl/fit/serialize behind `TerminalView`; ghostty-web as watch item | Add | High |
| Markdown | Streamdown 2.7, raw HTML off, validated entity tokens | Add | Medium |
| PWA / push client | vite-plugin-pwa 2 (`injectManifest`), Declarative Web Push payloads + SW fallback | Add | Medium-high |
| Kanban drag | pragmatic-drag-and-drop + "Move to…" menu | Add | Medium-low |
| HTTP server | Fastify 5 + `@fastify/websocket`, `@fastify/otel` | Keep | High |
| RPC | tRPC 11 adapters over a transport-agnostic operation registry; `wsLink` subscriptions + HTTP batch | Keep + registry | Medium-high |
| Realtime | Per-scope `seq` cursors, `tracked()` resume, revocation registry, NOTIFY wake-ups | Add (§9 detail) | Medium-high |
| PTY transport | Raw WebSocket; capability verified before upgrade; observe/write | Keep | High |
| External API / MCP | Deferred; registry adapters; MCP spec 2026-07-28 over Streamable HTTP when built | Add note | Medium |
| Database | **Postgres 18** | Change (16 → 18) | High |
| Managed Postgres | Decide by measured latency; default PlanetScale Postgres HA; Neon or Docker for CI branches | Add | Low-medium |
| ORM | Drizzle v1 RC pinned exactly → 1.0; hand-written SQL for seq, reservations, `SKIP LOCKED` | Keep + version | Medium |
| Authorization | App-layer scoped helpers + composite FKs; RLS on private tables; generated negative tests | Add | Medium-high |
| Migrations | drizzle-kit SQL in PR, roll forward, advisory-locked migrator shared with self-host | Add | Medium-high |
| Jobs / outbox | Postgres ledger + outbox with `SKIP LOCKED`; pg-boss 12 for timers/cron/retries | Keep + name | Medium-high |
| Object storage | S3-compatible interface (Tigris/R2/S3; self-host any S3 target) | Add | Medium |
| Auth | Better Auth core: GitHub sign-in, magic link/OTP, passkeys, device authorization; Veltic-owned memberships | Add | Medium |
| Billing | Own `cost_ledger` authoritative; payment-provider adapter; evaluate Managed Payments (MoR) and optional usage invoicing | Add | Medium-high |
| Push | Own outbox → direct VAPID Web Push; Expo/APNs/FCM only with a native app | Keep + name | Medium-high |
| Email | Resend + React Email; SMTP transport for self-host | Add | Medium |
| Observability | OpenTelemetry → OTLP backend; Sentry 11; PostHog with masking; Langfuse for LLM traces | Add | Medium |
| Control-plane hosting | Fly.io co-located with managed sandboxes; one OCI image + compose for self-host | Add | Low-medium |
| Assistant | AI SDK 7 + `@ai-sdk/react` + `@ai-sdk/openai-compatible` → Veltic gateway; registry tools; Veltic plan/approve | Add | Medium-high |
| Mock mode | `MockLanguageModelV4` in unit tests; deterministic OpenAI-compatible mock inside the gateway for e2e | Add | High |

## 13. Concrete diffs to `IMPLEMENTATION_PLAN.md`

### §3 Stack and package ownership

Replace the opening paragraph ("The intended stack remains ... Verify exact supported library versions during scaffolding.") with:

> The stack is pnpm 11 workspaces (exact pin, catalogs, release-age and build-script controls in `pnpm-workspace.yaml`) on Node 26 LTS, with TypeScript 7 in strict mode and erasable syntax only. `apps/web` is a React 19 single-page app with React Compiler, Vite 8, TanStack Router and Query, Tailwind 4 and shadcn/ui on Base UI; the workspace uses xterm.js for terminals, @pierre/diffs for diffs and code, Streamdown for streamed markdown and vite-plugin-pwa for the companion. `apps/api` is Fastify 5 with tRPC 11 (subscriptions over one WebSocket per tab, HTTP batching for calls), a raw PTY WebSocket and Better Auth sessions. `packages/db` is Drizzle on Postgres 18. Every product operation is implemented once in its owning package with schemas from `packages/shared`, an `AuthContext`, an idempotency key and an expected revision; tRPC procedures, Ask Veltic tools and any later MCP or REST surface are adapters over that registry. Vitest 5 on real Postgres and Playwright test it; Oxlint and Prettier check it. Versions were verified on 2026-10-10; re-check at scaffold.

Table changes:

| Row | Change |
|---|---|
| `apps/web` | Add: "Ask Veltic UI, ⌘K palette, PWA service worker and push registration". |
| `apps/api` | Add: "operation adapters (tRPC; later MCP/REST), revocation registry for sockets and PTYs, Ask Veltic orchestration, outbox delivery (push, email)". |
| `packages/shared` | Add: "operation contracts (input, output, event and error schemas) and the mutation envelope (idempotency key, expected revision)". Note that boundary schemas are authored here, not derived from tables. |
| `packages/db` | Add: "per-scope event sequences, RLS policies for owner-private tables, migrator used by hosted and self-host installs". |
| `packages/gateway` | Add: "authoritative `cost_ledger` balances and reservations; billing providers only collect payment". |

Add a sentence: "Do not adopt a client sync engine for the MVP; keep board writes behind single server-side operations so a sync engine (for example Zero) can be added for the shared board later."

### §4 Data model

- `operations`: add a `proposed` status (Ask Veltic plans awaiting approval) and an `expires_at`.
- `task_events` / `agent_events`: specify a per-scope monotonically increasing `seq` allocated in the writing transaction; cursors are `(scope, seq)`.
- Add `ask_threads` / `ask_messages` (account + owner scoped) and `revocations` (user/scope/generation) to the entity table.

### §9 Realtime, previews and phone access

Add: "Subscriptions resume from a per-scope sequence (`tracked` events). One WebSocket per tab carries all subscriptions; SSE is not the default because without HTTP/2 browsers allow six connections per origin across tabs. A revocation registry closes subscriptions, PTY and preview sockets on every API instance within one second of a membership, share or session revocation."

### §10 Cost, limits and recovery

Add: "Veltic's ledger is the real-time balance and the only enforcement point. Stripe collects payments; usage-billing providers (Metronome) are optional reporting and invoicing layers, never caps."

### §11 Security and development parity

Add to tests: "Generate a foreign-user negative test for every registered operation and subscription; run RLS-level checks for owner-private tables." Add: "Pin auth-library versions and track its security advisories; enable only the plugins in use."

### §13 Verify before implementation

Add items: TypeScript 7 type-check time on the tRPC/Drizzle scaffold; Node 26 type stripping with pnpm symlinks and the production bundle; WebSocket behaviour through the chosen host's proxy during deploys; managed Postgres latency, PITR, logical replication and version 18 availability; Better Auth flows (session revocation closing sockets, device flow, passkeys in an iOS Home Screen app); @pierre/diffs and xterm.js performance on a mid-range phone; Playwright 1.64 with the local browser wrapper.

### §14 Open decisions

Add: control-plane host and managed Postgres provider; merchant-of-record (Stripe Managed Payments vs Stripe Tax as merchant vs Polar); whether Zero is adopted for the shared board after Phase 1; auth fallback (DIY with Arctic + SimpleWebAuthn) if Better Auth advisories continue.

## 14. Rejected options

| Option | One-line reason |
|---|---|
| Bun as runtime | Rust rewrite shipped 2026-08 with AsyncLocalStorage regressions; not 100% Node-compatible. |
| Deno | Runtime development ends about a year after the 2026-10-09 Cloudflare deal. |
| Nx | Heavy for ~11 packages; two supply-chain incidents (2025-08, 2026-05). |
| Biome | Tailwind sorting still nursery; no React Compiler rules found; Oxlint covers type-aware rules on TS 7. |
| ESLint + typescript-eslint (as default) | Cannot run on TS 7 yet (peer range < 6.1); kept only as fallback. |
| TanStack Start | Still RC; its server functions and SSR duplicate the Fastify/tRPC API. |
| Next.js 16 | Second server tier, RSC attack surface and Vercel-shaped features for an authenticated SPA. |
| React Router v8 framework mode | Viable, but weaker type-safe search params and a competing loader/action server model. |
| TanStack DB (now) | Pre-1.0, 1.0 target missed; main sync partner lost its hosted service. |
| ElectricSQL | Electric Cloud winding down after the Databricks deal; read-path only. |
| InstantDB | Cloud closed to signups; shuts down 2027-08-31. |
| LiveStore | Beta, "not yet ready for all production scenarios"; event-sourced model clashes with server revisions. |
| Convex | Replaces Postgres/Drizzle; self-host is single-node FSL. |
| Jazz | 2.0 is alpha. |
| PowerSync (now) | Offline-first native fit; FSL service; Veltic is online-first. |
| Hono (+ oRPC) now | Hono 5 is RC and its edge strengths are unused; oRPC is mid-way to 2.0. Revisit oRPC 2 if OpenAPI becomes central. |
| uWebSockets.js | Not on npm, separate server model; `ws` via `@fastify/websocket` suffices. |
| SSE as default subscription transport | Six-connection-per-origin limit across tabs without guaranteed HTTP/2. |
| Postgres 16 | Supported only to 2028-11; misses `uuidv7()`, `RETURNING OLD/NEW`, AIO. |
| Postgres 19 (now) | Beta 4 on 2026-09-24; providers will lag. |
| Prisma 7/8 | Separate schema DSL and generated client; Prisma 8 RC right after 7. |
| Kysely alone | No schema-to-migration diffing. |
| PGlite for integration tests | Single connection cannot test races, locks or authorization. |
| WorkOS AuthKit / Clerk (as primary) | No self-host path; fine as hosted-only SSO add-ons later. |
| Better Auth organization/SSO/SCIM/OAuth-proxy/Stripe plugins | Source of the 2026 High/Critical advisories; Veltic models memberships itself. |
| Stripe basic usage billing as the cap | Credits reconcile only at invoice time; customers can exceed balance. |
| Metronome / Lago / OpenMeter / Orb (MVP) | Unneeded until postpaid or enterprise invoicing; Lago is AGPL. |
| Novu / Knock / OneSignal | Veltic owns the outbox, preferences and privacy rules; a third party adds a data path. |
| Helicone | Joined Mintlify; product future unclear. |
| Monaco | Heavy, weak on phones, editing is out of MVP scope. |
| cmdk | No release since 2025-03; unaddressed accessibility issues; pulls Radix. |
| react-virtuoso Message List | Commercial component (U). |
| @dnd-kit/react (now) | Pre-1.0 with maintenance questions. |
| Mastra / LangGraph / TanStack AI for Ask | Workflow/graph frameworks the bounded assistant does not need; TanStack AI is pre-1.0. |
| AI SDK `toolApproval` as the security boundary | Approval must be a server-side, idempotent, revision-checked Veltic operation. |

## 15. Unverified or to confirm in Phase 0

- Runtime/tooling items listed at the end of Appendix A (TS 7.1 timing and API, TS 7 timings on tRPC/Drizzle, Node type stripping across pnpm symlinks and in `pnpm deploy`, `node:26` images, pnpm 11 support window, Oxlint JS-plugin compatibility, Playwright with the local wrapper).
- React Compiler's incompatible-library diagnostic for React Hook Form `watch()`.
- Streamdown 2.7 default raw-HTML handling and link-hardening options.
- ghostty-web browser, addon and mobile support.
- react-virtuoso Message List licensing.
- Zero mid-session revocation semantics for already-synced rows; Zero's custom mutator error surfacing in 1.10.
- oRPC event-iterator resume semantics (not re-checked).
- Postgres 18 availability on PlanetScale, Neon, Fly Managed Postgres and Supabase; Neon behaviour of LISTEN/NOTIFY on pooled vs direct endpoints.
- LISTEN/NOTIFY commit-lock contention magnitude.
- Drizzle v1 validator packaging (`drizzle-orm/zod` vs `drizzle-zod`) and `pgPolicy` API.
- Lucia deprecation date; Crunchy Data acquisition; OpenMeter/Kong; MinIO community edition changes.
- Stripe Managed Payments fee and eligibility for the intended payment flow; Polar usage-billing features; Postmark, PostHog, Railway, Render, Novu pricing (pages not fetched or rate-limited).
- Fly.io deploy-time WebSocket draining and maximum kill timeout; Cloud Run WebSocket limits.
- `resumable-stream` storage requirements; promptfoo/Evalite versions.

## 16. Sources (fetched or queried 2026-10-10 unless stated)

Registries: `https://registry.npmjs.org/<package>` (versions, dist-tags, publish times for every package named above); `https://api.github.com/repos/<owner>/<repo>` (last push, archive state, licence for cmdk, ghostty-web, xterm.js, drizzle-orm, trpc, rocicorp/mono, better-auth, base-ui, radix primitives, streamdown, pierre, dnd-kit, pragmatic-drag-and-drop, web-push, pg-boss, graphile-worker, lucia, lago, openmeter, helicone, langfuse, novu, TanStack db/router, livestore, convex-backend, powersync-service).

Frontend:
- https://react.dev/blog ; https://react.dev/blog/2026/09/09/react-19-3
- https://voidzero.dev/posts/announcing-rolldown-1-0 (via search summary); npm `vite`
- https://tanstack.com/blog/announcing-tanstack-start-v1 ; https://tanstack.com/start/latest/docs/framework/react/overview
- https://tanstack.com/blog/tanstack-db-0.5-query-driven-sync ; https://electric.ax/blog/2026/03/25/tanstack-db-0.6-app-ready-with-persistence-and-includes
- https://nextjs.org/blog/next-16 ; https://reactrouter.com/changelog ; https://www.infoq.com/news/2026/08/react-route-v8/
- https://react-hook-form.com/migrate-v7-to-v8 ; https://github.com/react-hook-form/react-hook-form/releases
- https://github.com/tailwindlabs/tailwindcss/releases ; https://tailwindcss.com/blog/tailwindcss-v4-3 ; https://devclass.com/2026/01/08/tailwind-labs-lays-off-75-percent-of-its-engineers-thanks-to-brutal-impact-of-ai/
- https://ui.shadcn.com/docs/changelog/2026-07-base-ui-default ; https://ui.shadcn.com/docs/changelog/2026-01-base-ui
- https://base-ui.com/react/components/autocomplete ; https://github.com/mui/base-ui/issues/5146 ; https://github.com/WordPress/gutenberg/issues/76950
- https://motion.dev/changelog ; https://motion.dev/docs/react-reduce-bundle-size ; https://github.com/motiondivision/motion/issues/3886
- https://diffs.com/ ; https://github.com/pierrecomputer/pierre
- https://github.com/xtermjs/xterm.js/releases ; https://github.com/coder/ghostty-web
- https://vercel.com/changelog/streamdown-v2 ; https://vercel.com/changelog/streamdown-2-5 ; https://github.com/vercel/streamdown
- https://webkit.org/blog/16535/meet-declarative-web-push/ ; https://webkit.org/blog/16574/webkit-features-in-safari-18-4/ ; https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ ; https://webkit.org/blog/17333/webkit-features-in-safari-26-0/
- https://dndkit.com/changelog/ ; https://github.com/atlassian/pragmatic-drag-and-drop

Sync and API:
- https://zero.rocicorp.dev/docs/auth ; https://zero.rocicorp.dev/docs/connecting-to-postgres ; https://www.infoq.com/news/2026/06/zero-version-1/
- https://electric.ax/blog/2026/08/11/electric-joining-databricks
- https://www.instantdb.com/essays/instant_team_joins_openai
- https://docs.livestore.dev/misc/state-of-the-project/ ; https://docs.livestore.dev/changelog/
- https://news.convex.dev/self-hosting/ ; https://github.com/garden-co/jazz/releases ; https://powersync.com/blog/powersync-open-edition-release
- https://trpc.io/docs/server/subscriptions ; https://orpc.dev/docs/getting-started
- https://developer.mozilla.org/en-US/docs/Web/API/EventSource
- https://modelcontextprotocol.io/specification/versioning

Data and auth:
- https://www.postgresql.org/support/versioning/ ; https://www.postgresql.org/about/news/postgresql-18-released-3142/
- https://orm.drizzle.team/roadmap ; https://orm.drizzle.team/docs/upgrade-v1
- https://docs.fly.io/mpg ; https://neon.com/pricing ; https://planetscale.com/pricing
- https://www.better-auth.com/docs/plugins/device-authorization ; https://github.com/better-auth/better-auth/security/advisories
- https://workos.com/pricing ; https://clerk.com/pricing

Billing, notifications, observability, hosting:
- https://docs.stripe.com/billing/usage-based ; https://docs.stripe.com/billing/subscriptions/usage-based/compare-metronome ; https://docs.stripe.com/billing/subscriptions/usage-based/migrate-to-metronome ; https://docs.stripe.com/billing/how-metronome-works-with-stripe ; https://docs.stripe.com/billing/token-billing ; https://docs.stripe.com/payments/managed-payments
- https://metronome.com/pricing ; https://polar.sh/docs/merchant-of-record/fees
- https://resend.com/pricing ; https://sentry.io/pricing/
- https://langfuse.com/blog/joining-clickhouse ; https://www.helicone.ai/
- https://www.hetzner.com/pressroom/

Assistant:
- https://vercel.com/blog/ai-sdk-7 ; https://ai-sdk.dev/docs/ai-sdk-core/testing ; https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling

Runtime and tooling: see the source lists in Appendix A (nodejs.org release and API pages, bun.com, deno.com, pnpm.io, turborepo.dev, nx.dev, devblogs.microsoft.com/typescript, typescript-eslint #10940, oxc.rs, biomejs.dev, eslint.org, vitest.dev, playwright.dev, pglite.dev, voidzero.dev).

---

# Appendix A: runtime and tooling layer report (full)

Produced by a parallel research pass on 2026-10-10 and reproduced unchanged below.

## Layer A: runtime, package management, TypeScript, lint/format and tests

Researched 2026-10-10 against primary sources (official blogs, docs, GitHub, npm registry metadata fetched 2026-10-10). Items not confirmed against a primary source in this session are marked **UNVERIFIED**. Web search budget ran out mid-session; the remaining checks used direct fetches of primary URLs and the npm registry.

### Ownership changes that affect this layer (2025–2026)

| Date | Event | Source |
|---|---|---|
| 2025-08-26 | "s1ngularity": malicious `nx` packages published with a stolen npm token; the post-install payload used local AI CLIs (Claude, Gemini) to look for secrets | https://nx.dev/blog/s1ngularity-postmortem |
| 2025-09-23 | CISA alert: Shai-Hulud self-replicating npm worm, 500+ packages | https://www.cisa.gov/news-events/alerts/2025/09/23/widespread-supply-chain-compromise-impacting-npm-ecosystem |
| 2025-12-02 | Bun acquired by Anthropic. Bun stays MIT, same team, roadmap still "replacing Node.js" | https://bun.com/blog/bun-joins-anthropic |
| 2026-05-18 | Nx Console 18.95.0 compromised. Root cause: pnpm 10.14 silently ignored `minimum-release-age` in `.npmrc` | https://nx.dev/blog/nx-console-v18-95-0-postmortem |
| 2026-06-04 | VoidZero (Vite, Vitest, Rolldown, Oxc, Vite+) acquired by Cloudflare. Projects stay MIT, Evan You still leads | https://voidzero.dev/posts/voidzero-cloudflare |
| 2026-07-08 | TypeScript 7.0, the native Go port, released with no programmatic API | https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/ |
| 2026-08-20 / 2026-08-26 | Bun 1.4 and pnpm 12.0 both ship as Rust rewrites | https://bun.com/blog/bun-v1.4 , https://pnpm.io/blog/releases/12.0 |
| 2026-10-09 | Deno joins Cloudflare. The runtime gets one more year of monthly bug-fix and security releases, then development ends. Deno Deploy shuts down in 6 months | https://deno.com/blog/cloudflare |

---

### 1. Server runtime

#### Current status (verified)
- **Node 24 "Krypton"**: LTS, latest v24.21.0. Moves to maintenance on 2026-10-20 and reaches EOL on 2028-04-30 (verified earlier). Source: https://nodejs.org/en/about/previous-releases (fetched 2026-10-10).
- **Node 26**: released 2026-05-05, latest v26.11.1 (2026-10-07). It becomes LTS on 2026-10-28 and reaches EOL on 2029-04-30 (verified earlier). Notable changes: V8 14.6, Temporal enabled by default, undici 8.0.2, `NODE_MODULE_VERSION` 147, `--experimental-transform-types` removed, `module.register()` runtime-deprecated, and some stream/http removals. Source: https://nodejs.org/en/blog/release/v26.0.0.
- **Node 25+ no longer ships Corepack** ("build: stop distributing Corepack", #57617). The same release added the permission model's `--allow-net` and enabled Web Storage by default. Source: https://nodejs.org/en/blog/release/v25.0.0.
- **TypeScript type stripping** (https://nodejs.org/api/typescript.html, v26.11.1 docs):
  - Stability 2 (Stable) since v24.12.0 and v25.2.0. Enabled by default since v22.18.0 and v23.6.0. No warning since v22.18.0 and v24.3.0. `--experimental-transform-types` was removed in v26.0.0.
  - Limits:
    - Only erasable syntax works. Enums, namespaces with runtime code, parameter properties, import aliases and decorators fail.
    - `.tsx` is not supported, and `tsconfig.json` is ignored, so `paths` doesn't work.
    - File extensions are mandatory, and type-only imports must use `import type`.
    - **Node refuses to strip `.ts` files under `node_modules`.**
- **`require(esm)`**: unflagged in v22.12/v20.19/v23.0. No warning since v22.13/v23.5. "No longer experimental" since v25.4.0. It only works for modules without top-level await. Source: https://nodejs.org/api/modules.html.
- **Built-in WebSocket client**: stable since v22.4.0. There is no built-in WebSocket server, so the API still needs `ws` or `@fastify/websocket`. Source: https://nodejs.org/api/globals.html.
- **Permission model**: stable since v22.13/v23.5. It covers fs, net (`--allow-net`, added in Node 25), child_process, workers, addons, WASI and FFI. It has an audit mode (`--permission-audit`). The docs explicitly say it is **"not a security boundary"**, only a seat belt for trusted code. Source: https://nodejs.org/api/permissions.html.
- **node-pty** (npm metadata and tarball listings, 2026-10-10):
  - 1.1.0 (2025-12-22) ships prebuilds only for darwin and win32. **Linux builds from source with node-gyp**, which needs python3, make and g++ in the image.
  - 1.2.0-beta.15 (2026-08-03) adds `linux-x64` and `linux-arm64` prebuilds.
  - It uses `node-addon-api` (N-API), so Node majors are ABI-stable and no rebuild is needed when moving from 24 to 26.
  - It has an `install` script, so pnpm's `allowBuilds` must allow it.
- **Bun**:
  - Acquired by Anthropic on 2025-12-02. Bun 1.3 shipped 2025-10-10.
  - **Bun 1.4 (2026-08-20) is the first release of the Rust rewrite.** It targets Node 26.3 compatibility and says "Bun is not 100% compatible with Node.js yet". It adds `Bun.Terminal` as a built-in PTY (no node-pty) and adds `bun test --parallel/--isolate/--shard`.
  - 1.4.2 (2026-09-05) fixed regressions in **AsyncLocalStorage** and Elysia. No stable release has shipped since then, only daily canaries.
  - Sources: https://bun.com/blog/bun-v1.4 , https://bun.com/blog , https://github.com/oven-sh/bun/releases.
- **Deno**: 2.9 shipped 2026-06-25. On 2026-10-09 Deno announced it is joining Cloudflare: the runtime gets one year of maintenance releases, then development ends. Source: https://deno.com/blog/cloudflare.

#### Fit for Veltic
- **Node vs Bun/Deno**:
  - Fastify, tRPC, Drizzle, `ws` and node-pty are all Node-first.
  - The planned self-host option and customer-controlled targets want the most boring runtime available.
  - Request context in the API will lean on AsyncLocalStorage (authorization scope per request, stream or PTY upgrade). Bun's ALS regressions in 1.4.x are exactly the wrong risk for invariant 4.
  - Deno's runtime now has an end date.
- **Node 26 vs 24**:
  - Phase 0 starts now, and Node 26 becomes LTS in 18 days with 12 more months of support than 24. Node 24 drops to maintenance-only on 2026-10-20.
  - Every tool chosen below already supports Node 26:
    - Vitest 5 requires `^22.12 || ^24 || >=26`.
    - tsdown requires `^22.18 || ^24.11 || >=26`.
    - ESLint 10 requires `>=24`.
    - Playwright 1.64 requires `>=20`.
    - Vite 8 requires `^20.19 || >=22.12`.
  - Node 26 also forces the cleaner TypeScript discipline (no transform-types escape hatch).
  - The local machine currently runs Node v24.21.0.
- **Type stripping in dev**: run `node --watch apps/api/src/main.ts` with no tsx and no build step. For production, `pnpm deploy` / injected workspace packages put internal `.ts` sources under `node_modules`, which Node refuses to strip. This is an inference from the docs and needs verifying. So **bundle `apps/api` with tsdown for production** and keep native deps external, or ship the workspace layout as-is.
- **PTY placement**: the plan puts PTYs inside sandboxes/runners, and the API only proxies the WebSocket. Keep `node-pty` out of `apps/api`. If the local/mock `SandboxDriver` needs a PTY, either attach through the Docker API exec stream (no native addon) or isolate node-pty in the local driver of `packages/sandbox`.
- **Permission model**: Node's own docs rule it out as tenant isolation. At most, use `--permission-audit` as defense-in-depth on the API process.

#### Summary
- **Recommendation:** Node 26 (LTS from 2026-10-28) for API, tools and CI. Pin it via `engines` / `devEngines` and `.node-version`. Node 24.21+ is the fallback if a Phase 0 blocker appears. Don't use Bun or Deno as runtimes. Use Bun only incidentally (Claude Code ships as a Bun binary inside sandboxes, which doesn't concern the app stack).
- **Confidence:** high for Node over Bun/Deno; medium-high for 26 over 24.
- **Risks:**
  - Node 26 has only been a "Current" line until 10-28.
  - The `module.register()` deprecation may make loader-based tools (tsx, some APM agents) print warnings. That is **UNVERIFIED** for tsx 4.23.
  - Official `node:26` Docker/Fly base images are **UNVERIFIED**.
  - The node-pty Linux prebuilds are still beta.
- **Phase 0 spike:**
  1. Run `apps/api` with `node --watch` on 26 using only erasable syntax and cross-package `.ts` imports through pnpm symlinks. Confirm Node resolves realpaths outside `node_modules` (**UNVERIFIED**).
  2. Bundle the API with tsdown and run it in the worker image.
  3. If any process needs node-pty, `pnpm install` it on a Linux image with and without build tools (1.1.0 vs 1.2.0-beta).
  4. Measure Fastify WebSocket upgrade with ALS-propagated auth context on 26.
- **Sources:** nodejs.org previous-releases, v26.0.0, v25.0.0, api/typescript, api/modules, api/globals, api/permissions (all fetched 2026-10-10). Also bun.com/blog/bun-joins-anthropic (2025-12-02), bun.com/blog/bun-v1.4 (2026-08-20), deno.com/blog/cloudflare (2026-10-09), and registry.npmjs.org/node-pty (tarballs inspected).

---

### 2. Package manager and monorepo

#### Current status (verified)
- **pnpm 10 (2025-01-07)**: dependency lifecycle scripts are off by default.
  - `minimumReleaseAge` added in v10.16.0 (2025-09-12).
  - `trustPolicy: no-downgrade` added in v10.21.0 (default off).
  - `blockExoticSubdeps` and `allowBuilds` added in v10.26.0.
  - `strictDepBuilds` defaults to true, so unreviewed build scripts make install exit non-zero.
  - Sources: https://pnpm.io/settings/dependency-resolution , https://pnpm.io/settings/build.
- **pnpm 11.0 (npm 2026-04-28)**:
  - Requires Node 22+ and is pure ESM.
  - **`minimumReleaseAge` defaults to 1440 (1 day)** and `blockExoticSubdeps` defaults to true.
  - **`allowBuilds` replaces `onlyBuiltDependencies`/`neverBuiltDependencies`/`ignoredBuiltDependencies`.**
  - **Non-auth settings are no longer read from `.npmrc`**; they go in `pnpm-workspace.yaml` or `~/.config/pnpm/config.yaml`.
  - The store index is now SQLite.
  - New commands include `pnpm ci`, `pnpm sbom` and `pnpm runtime set`.
  - The 11.x line is still patched: 11.28.5 shipped 2026-10-06 and fixed credential leaks.
  - Sources: https://pnpm.io/blog/releases/11.0 , https://pnpm.io/blog.
- **pnpm 12.0 (npm 2026-08-26)**:
  - **Rust rewrite.**
  - Unknown `pnpm-workspace.yaml` keys produce a warning, or an error when a version is pinned. That addresses the Nx-incident failure mode.
  - Cyclic peer resolution is deterministic.
  - When hard links aren't possible, the store falls back to `<project>/node_modules/.pnpm-store`, which matters in sandboxes and containers.
  - Project-aware `node`/`bun`/`deno` shims are added.
  - npm `latest` now points to 12.10.1, and the blog lists 12.11.2 on 2026-10-09: four point releases in about 10 days.
  - Source: https://pnpm.io/blog/releases/12.0.
- **Catalogs** (`catalog:` protocol in `pnpm-workspace.yaml`) are the standard way to share versions. They were introduced in pnpm 9.5 (**UNVERIFIED** version, from training).
- **Turborepo**: MIT, owned by Vercel. Latest 2.11.7 (2.11 on 2026-09-18 added native Rust/Python/Go support and production pruning).
  - 2.10 (2026-06-24) added graceful shutdown and composable `--affected`.
  - 2.9 (2026-03-25) made `turbo query` stable and deprecated features ahead of 3.0.
  - 2.8 (2026-01-26) added worktrees and an Agent Skill.
  - 2.5 (2025-04) added sidecar tasks.
  - Remote cache: free on Vercel, or self-hosted against the published Remote Caching API spec, with HMAC-SHA256 artifact signing.
  - Sources: https://turborepo.dev/blog , https://turborepo.dev/docs/core-concepts/remote-caching.
- **Nx**: MIT core, latest 23.3.0 (Nx 23 on 2026-06-16). Nx Cloud is commercial.
  - Self-hosted cache is "free for everyone" through official plugins that need CLI activation (2025-03-31).
  - Heavy AI-agent product push in 2026 (Polygraph, agentic migrate, etc.).
  - **Two supply-chain incidents** (2025-08 and 2026-05).
  - Sources: https://nx.dev/blog , https://nx.dev/blog/custom-runners-and-self-hosted-caching.
- **Vite+ 1.0 (2026-09-28, MIT)**: the `vp` CLI bundles Vite 8, Vitest 5, Oxlint, Oxfmt, tsdown and Vite Task (local task caching; **no remote cache yet**). It also manages Node and the package manager. It describes itself as "far from feature-complete". Source: https://voidzero.dev/posts/announcing-vite-plus-1-0 and https://viteplus.dev/.
- Repo today: `pnpm-workspace.yaml` (apps/*, packages/*, e2e) and lockfile v9. `pnpm` is not on PATH locally.

#### Fit for Veltic
- **Supply chain**:
  - The repo will be edited by AI agents that run `pnpm install` inside credentialed sandboxes. That is the exact Shai-Hulud / Nx Console attack path.
  - pnpm's defaults (release-age gate, build-script allowlist, exotic-subdep block, trust-downgrade check) are the strongest of any JS package manager. The Nx postmortem shows they only work when the pinned pnpm version actually understands the keys.
- **pnpm 11 vs 12**:
  - Lockfile v9 is shared and the 12.0 post says existing lockfiles still work, so switching later is cheap.
  - 12 is six weeks old and a full rewrite with a fast patch cadence.
  - Recommendation: start on pinned **pnpm 11.x** and schedule a 12.x move once its cadence settles. This is a judgment call; adopting 12 now is defensible because it is `latest` and errors on unknown settings.
- **Task runner**:
  - With ~11 packages using just-in-time internal packages (no package build graph), TS 7 typechecks and oxlint, the remaining tasks are a handful of parallel scripts.
  - `pnpm -r --parallel <script>` and `pnpm --filter "...[origin/main]"` (affected-only) cover this.
  - A task runner adds config that agents must keep consistent and buys little until CI time hurts.
  - When it does: Turborepo is a single `turbo.json`, MIT, with a self-hostable cache. Nx is heavier and has a worse supply-chain track record. Vite+ is too new and also wraps lint, format and test.

#### Summary
- **Recommendation:**
  - Use **pnpm 11.x pinned exactly** via `packageManager` (with hash). Note that Corepack no longer ships with Node 25+, so install pnpm via its standalone installer or `npm i -g pnpm@<exact>` in images.
  - Add a CI guard that fails on any other version.
  - All settings go in `pnpm-workspace.yaml`:
    - `minimumReleaseAge: 4320` (3 days) with `minimumReleaseAgeExclude` for urgent security patches.
    - `trustPolicy: no-downgrade`.
    - `blockExoticSubdeps: true`.
    - `strictDepBuilds: true` and an explicit `allowBuilds` map.
    - `catalog:` versions for react, typescript, zod, vitest, drizzle, @trpc/*.
    - `engineStrict: true`.
    - `supportedArchitectures` (already in the plan).
  - **No task runner at start.** Add Turborepo later only if CI takes more than ~5–8 minutes or cached image/web builds are needed. Re-evaluate pnpm 12 and Vite+ around Phase 1–2.
- **Confidence:** high for pnpm with these settings; medium for 11 over 12; medium-high for "no task runner yet".
- **Risks:**
  - The pnpm 11 support window after 12 is **UNVERIFIED**.
  - Release-age gating delays urgent security fixes, so an exclude workflow is needed.
  - pnpm 12's store-location change may surprise sandbox images.
- **Phase 0 spike:**
  1. In a sandbox image, run `pnpm install --frozen-lockfile` with pnpm 11 and then pnpm 12. Compare install time, store location and lockfile diff.
  2. Confirm a deliberately misspelled setting errors (12) or warns (11).
  3. Verify `pnpm deploy` output for `apps/api`.
- **Sources:** pnpm.io/blog/releases/11.0, /12.0, /blog, /settings/build, /settings/dependency-resolution, /supply-chain-security. Also registry.npmjs.org/pnpm (times: 10.0.0 2025-01-07, 10.16.0 2025-09-12, 11.0.0 2026-04-28, 12.0.0 2026-08-26), nx.dev postmortems, turborepo.dev blog and docs, voidzero.dev Vite+ 1.0.

---

### 3. TypeScript

#### Current status (verified)
- **TS 6.0 (2026-03-23)** is the last JavaScript-based release.
  - New defaults:
    - `strict: true`.
    - `module: esnext`.
    - `target` follows the latest ES (es2025).
    - `types: []`, so `"types": ["node"]` is now needed.
    - `rootDir` is the directory containing the tsconfig.
    - `noUncheckedSideEffectImports: true` and `libReplacement: false`.
  - Deprecated or removed:
    - `target: es5` and `downlevelIteration`.
    - `moduleResolution: node`/`node10` and `classic`.
    - `baseUrl`.
    - `--outFile` (removed).
    - AMD/UMD/System modules.
    - `esModuleInterop` and `allowSyntheticDefaultImports` set to false.
    - `alwaysStrict: false`.
    - The `module` keyword for namespaces, and import `asserts`.
  - Also adds the `#/` subpath imports and Temporal types.
  - Source: https://devblogs.microsoft.com/typescript/announcing-typescript-6-0/.
- **TS 7.0 (2026-07-08; npm `latest` = 7.0.2)**:
  - The native compiler is now the plain `tsc` in the `typescript` package. Full builds are about 8–12x faster (VS Code: 125.7 s to 10.6 s) with less memory.
  - Parallelism comes through `--checkers` and `--builders`. Watch mode is rebuilt, and build mode with project references is supported.
  - Editor support comes through an LSP-based VS Code extension, with built-in VS Code support announced as "coming weeks".
  - **TS 7 has no programmatic API.** 7.1 is expected to ship a new, different API.
  - `@typescript/typescript6` provides `tsc6` and the 6.0 API for tools. Microsoft recommends npm aliases for tools such as typescript-eslint.
  - Options deprecated in 6.0 are hard errors.
  - `typescript@next` is 7.1.0-dev.20261009. **No 7.1 beta tag exists on npm as of 2026-10-09**, and the claimed 7.1 schedule (beta 10-06, stable 11-24) is **UNVERIFIED**.
  - Sources: https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/ , https://devblogs.microsoft.com/typescript/ , https://github.com/microsoft/typescript-go (README: API "not ready"; repo archived Sept 2026, work moved to microsoft/TypeScript).
- **typescript-eslint 8.71.1** has the peer range `typescript >=4.8.4 <6.1.0`. TS 7 support is tracked in #10940 and draft PR #12803. A maintainer wrote on 2026-09-11: "I don't know how long it will take". The initial IPC version is expected to be no faster than TS 6. Source: https://github.com/typescript-eslint/typescript-eslint/issues/10940 and npm metadata.
- **Knip 6** parses with oxc-parser and resolves with oxc-resolver, so it doesn't depend on the TS API. tsdown accepts TS `^5 || ^6 || ^7` as a peer.

#### Fit for Veltic
- tRPC routers, Drizzle schemas and zod are the heaviest inference workloads in TypeScript land. Agents run `pnpm typecheck` in every loop, so TS 7's speed pays off directly.
- The only TS-API consumer in the planned toolchain would be typescript-eslint. Choosing oxlint plus tsgolint (section 4), which is built on TS 7.0.2, avoids carrying TS 6 at all.
- **tRPC/Drizzle type-performance numbers under TS 7 are UNVERIFIED.**

#### Recommended tsconfig baseline (`tsconfig.base.json`, extended per package)
```jsonc
{
  "compilerOptions": {
    "strict": true,                      // explicit even though default since 6.0
    "target": "es2025", "lib": ["es2025"],          // web adds "dom"
    "module": "nodenext",                // Node packages; web uses "module": "preserve" + "moduleResolution": "bundler"
    "verbatimModuleSyntax": true,        // forces `import type`, required for Node type stripping
    "erasableSyntaxOnly": true,          // no enums/namespaces/param properties (Node 26 has no transform flag)
    "allowImportingTsExtensions": true, "noEmit": true,  // Node needs explicit .ts specifiers
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "isolatedModules": true,
    "moduleDetection": "force",
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "types": ["node"]                    // 6.0+ default is []
  }
}
```
- **Internal packages:** use the just-in-time pattern. `exports` points at `./src/index.ts` and no package builds. Vite consumes the source, Node strips types in dev, and tsdown bundles `apps/api` for production.
- **No `paths`/`baseUrl`.** Use workspace package names, or `package.json#imports` (`#/…`) inside a package.
- **Typecheck:** run per-package `tsc --noEmit` through `pnpm -r --parallel typecheck`. Move to `tsc -b` project references only if a repo-wide check exceeds ~30 s. References need `composite` and declaration output, which adds friction for agents.
- **`isolatedDeclarations`:** not needed, since nothing is published.
- **`exactOptionalPropertyTypes`:** leave off at start. It causes friction with zod and react-hook-form types (**UNVERIFIED** for current versions).

#### Summary
- **Recommendation:**
  - Use TypeScript 7.0.x as the single `typescript` dependency, pinned in a catalog together with `oxlint-tsgolint`.
  - Add `@typescript/typescript6` only if a tool truly needs the API.
  - If ESLint is chosen instead, use Microsoft's alias setup: `typescript` → `npm:@typescript/typescript6`, plus `@typescript/native` → `npm:typescript@^7` for `tsc`.
- **Confidence:** medium-high.
- **Risks:**
  - Until 7.1, there is no API for the ecosystem.
  - The editor needs the TS 7 extension until VS Code bundles it.
  - When 7.1 lands, oxlint-tsgolint must be bumped in lockstep.
  - A few tools may still import `typescript`, for example drizzle-kit (**UNVERIFIED**).
- **Phase 0 spike:**
  1. Scaffold `shared`, `db`, `api` and `web` with a ~40-procedure tRPC router and a ~25-table Drizzle schema.
  2. Measure `tsc --noEmit` time and editor hover/completion latency on TS 7.
  3. Confirm drizzle-kit, Vitest `--typecheck` (if used), tsdown and Knip run with only TS 7 installed.
- **Sources:** TypeScript devblogs posts for 6.0 (2026-03-23) and 7.0 (2026-07-08), the devblogs index, the microsoft/typescript-go README, typescript-eslint issue #10940, and npm metadata for typescript, typescript-eslint, knip and tsdown.

---

### 4. Lint and format

#### Current status (verified)
- **ESLint**:
  - 10.0.0 (2026-02-06); latest 10.12.0 (2026-10-02).
  - eslintrc is fully removed, and the config is now looked up from each linted file's directory, which helps monorepos.
  - Requires Node `^20.19 || ^22.13 || >=24`.
  - **ESLint 9 reached EOL on 2026-08-06.**
  - typescript-eslint 8.71.1 is capped at TS < 6.1 (section 3).
  - eslint-plugin-react-hooks 7.x (7.0.0 on 2025-10-08; latest 7.1.1) ships the **React Compiler-powered rules** in its `recommended` flat preset (React Compiler 1.0 post, 2025-10-07).
  - Sources: https://eslint.org/blog/ , https://react.dev/blog/2025/10/07/react-compiler-1 , npm.
- **Biome**:
  - v2.0 (2025-06-17) introduced type-aware rules without tsc. At launch, `noFloatingPromises` caught about 75% of what typescript-eslint catches.
  - v2.5 (blog 2026-06-05; npm latest 2.5.15 on 2026-09-30) has 500+ rules and GritQL plugins with code fixes.
  - **Tailwind sorting (`useSortedClasses`) is still nursery.** It is an unsafe fix, can't read Tailwind config or custom utilities, and doesn't sort screen variants.
  - It is volunteer-led (2026 roadmap). React Compiler rules are absent from the v2.5 notes (absence **UNVERIFIED**).
  - Sources: https://biomejs.dev/blog/ , https://biomejs.dev/blog/biome-v2-5/ , https://biomejs.dev/blog/roadmap-2026/ , https://biomejs.dev/linter/rules/use-sorted-classes/.
- **Oxlint**:
  - 1.0 shipped 2025-06-10; latest 1.87.0 (2026-10-05). VoidZero, now part of Cloudflare, MIT.
  - **Type-aware linting is stable** (2026-07-22) through `oxlint-tsgolint` 7.0.2003. It covers 59 of typescript-eslint's 61 type-aware rules, is built on TS 7.0.2, and is 12–18x faster than ESLint with typescript-eslint. `--type-check` can also report tsc errors.
  - **JS plugins are alpha** (2026-03-11). They run most ESLint plugins; react-hooks, playwright and testing-library are conformance-tested. Type information isn't available to JS plugins, and custom parsers aren't supported.
  - **22 React Compiler rules are native** (2026-08-18).
  - Sources: https://oxc.rs/blog/2026-07-22-type-aware-linting-stable , https://oxc.rs/docs/guide/usage/linter/js-plugins.html , https://oxc.rs/blog/2026-08-18-react-compiler-support.
- **Oxfmt**:
  - Alpha 2025-12-01, beta 2026-02-24. The beta "passes 100% of Prettier's JavaScript and TypeScript conformance tests" and has built-in Tailwind class sorting and import sorting.
  - Migration is one command: `oxfmt --migrate prettier`.
  - Still **0.x (0.72.0, 2026-10-05) with weekly minors**. Before stable it still needs Prettier plugin support and better embedded-language formatting.
  - Sources: https://oxc.rs/blog/2026-02-24-oxfmt-beta , npm.
- **Prettier** 3.9.9 (2026-09-23) is stable, prettier-plugin-tailwindcss is at 0.8.1, and Prettier 4 is still alpha.
- **Repo note:** `CLAUDE.md` describes a PostToolUse hook that runs Prettier on edited files, but **no hook config is tracked**. There is no `.claude/settings.json` in the repo, and the user's `~/.claude/settings.json` has no hooks. The hook has to be (re)created in Phase 0 anyway, so the formatter choice costs one command line.

#### Fit for Veltic
- Agents need fast, deterministic per-file feedback, plus a few type-aware rules that protect server invariants:
  - `no-floating-promises` and `no-misused-promises` for durable and idempotent mutations.
  - `switch-exhaustiveness-check` for event and status unions.
- Oxlint plus tsgolint delivers these on the same TS 7 that `tsc` uses, with no TS 6 sidecar.
- React hooks and Compiler rules are native.
- The main gap is a few framework plugins that would run through alpha JS plugins: `@tanstack/eslint-plugin-query`, `@tanstack/eslint-plugin-router`, `eslint-plugin-drizzle`. All three are **UNVERIFIED** under oxlint. They are nice-to-have, not invariant-critical.
- For formatting, Prettier is stable and already what the docs and hook assume. Oxfmt is near drop-in but still changes output weekly, which would create formatting churn across agent PRs.

#### Summary
- **Recommendation:**
  - **Lint with Oxlint and oxlint-tsgolint (`--type-aware`) as the only linter.**
  - Enable these native plugins: typescript, react, react-hooks/compiler, import (`no-cycle`), jsx-a11y, vitest and promise.
  - Use JS plugins only for the TanStack/Drizzle extras, and drop them if they misbehave rather than adding ESLint.
  - **Format with Prettier 3 and prettier-plugin-tailwindcss now.** Switch to oxfmt when it reaches 1.0 (one migration command, and the hook changes one line).
  - Don't use Biome.
  - The fallback, if oxlint gaps hurt, is ESLint 10, typescript-eslint and react-hooks 7 with the TS 6 alias.
- **Confidence:** medium. Lint is the most volatile part of this layer.
- **Risks:**
  - tsgolint versions are coupled to TS versions.
  - JS plugins are alpha.
  - The autofix correctness issue reported for tsgolint is **UNVERIFIED** in its details.
  - Oxfmt may produce the reformat diff later.
- **Phase 0 spike:**
  1. Run `oxlint --type-aware --type-check` on the scaffold and compare its findings with `tsc`.
  2. Load `@tanstack/eslint-plugin-query` through oxlint JS plugins.
  3. Wire the PostToolUse hook (formatter) plus a pre-commit or CI `oxlint && prettier --check`.
  4. Time a full lint run.
- **Sources:** as listed per tool above; npm metadata fetched 2026-10-10.

---

### 5. Unit and integration tests

#### Current status (verified)
- **Vitest 4.0** (2025-10-22): Browser Mode marked stable, plus visual regression (`toMatchScreenshot`) and Playwright traces. **4.1** followed on 2026-03-12.
- **Vitest 5.0** (2026-09-03; latest 5.0.3 on 2026-09-30):
  - Requires Node >=22.12 and Vite >=6.4; Vite 8.3.4 is current.
  - Inline `projects` now inherit the root config, nested projects are supported, and `-p` filters by project.
  - `clearMocks` defaults to true, unawaited async assertions fail, and `expect.poll` rejects on timeout.
  - Also adds a Browser Mode Trace View, `vi.when`, Temporal fake timers and `vitest doctor`.
  - Sources: https://vitest.dev/blog/ , https://vitest.dev/blog/vitest-4 , https://vitest.dev/blog/vitest-5.
- **node:test**: stable and built in, but has no Vite transform pipeline, DOM/browser mode or snapshot ecosystem. **bun test** (1.4) gained parallel, isolate and shard modes, but it executes under Bun semantics.
- **Postgres in tests**:
  - testcontainers-node: `@testcontainers/postgresql` 12.2.0 (v12 on 2026-05-19, MIT).
  - PGlite 0.5.8 (2026-08-26, Apache-2.0, still 0.x) "only has a single exclusive connection" (https://pglite.dev/docs/). The embedded Postgres major version is **UNVERIFIED**.

#### Fit for Veltic
- The tests that matter most need **real Postgres with multiple connections**:
  - Authorization on every path.
  - Expected-revision conflicts and idempotency races.
  - Outbox and ledger behavior.
  - Advisory locks and LISTEN/NOTIFY fan-out, if used.
  - Reconnect cursors.
- That rules out PGlite for integration tests.
- Vitest shares Vite config and transforms with `apps/web` and runs Node packages fine. One runner across the repo, with `projects`, is agent-friendly.

#### Summary
- **Recommendation:**
  - **Vitest 5** across all packages, with a root `vitest.config.ts` using `test.projects`.
  - Use **real Postgres from the existing docker compose** locally.
  - Run migrations once into a template DB, then `CREATE DATABASE … TEMPLATE` per Vitest worker.
  - Isolate tests by unique `account_id` per test rather than by truncation, so concurrency tests can commit.
  - Use the same image as a CI service container. testcontainers is optional, for hermetic CI.
  - Use Vitest Browser Mode sparingly, only for complex web components. Playwright stays the e2e tool.
  - `MODEL_MODE=mock` determinism relies on fake timers (including Temporal) and seeded fixtures.
- **Confidence:** high for Vitest and real Postgres; medium for template-DB-per-worker over testcontainers (preference).
- **Risks:**
  - Vitest 5 is five weeks old.
  - The migration from 4 is irrelevant here, since this is greenfield.
  - Template DB cloning needs no active connections on the template.
- **Phase 0 spike:**
  1. Write a Vitest global setup that migrates the template and clones it per worker.
  2. Write one authorization test with two seeded users plus a foreign project.
  3. Write one concurrent expected-revision conflict test with two connections.
  4. Measure suite startup time.
- **Sources:** vitest.dev blog posts, npm metadata for vitest, @vitest/browser, vite, testcontainers, @testcontainers/postgresql and @electric-sql/pglite, plus pglite.dev/docs.

---

### 6. E2E: Playwright

#### Current status (verified)
- **Latest is 1.64.0 (2026-10-07)**, on a roughly 5–7 week cadence. Apache-2.0, requires Node >=20. The repo's `e2e/package.json` pins `^1.55.0`.
- Notable releases in 2025–26 (https://playwright.dev/docs/release-notes):
  - 1.52: `failOnFlakyTests`.
  - 1.53: `locator.describe()`.
  - **1.56 (2025-10-06): Playwright Test Agents** (planner, generator, healer).
  - **1.57: Chrome for Testing replaces the Chromium builds**, and `webServer.wait` was added.
  - 1.59: `browser.bind()` for multi-client connections, `page.ariaSnapshot()` and `await using`.
  - 1.60: `expect(page).toMatchAriaSnapshot()` and HAR via tracing.
  - 1.61: WebSocket traffic in HAR and traces, and the WebStorage API.
  - **1.62: MCP and playwright-cli bundled**, plus isolated retries.
  - 1.63: test locks and aria snapshots in traces; the experimental component-testing packages are no longer updated.
  - 1.64: WebMCP, `--shuffle` and `getByRef`.
  - Older but relevant: `routeWebSocket` (WebSocketRoute methods "Added in v1.48") supports a mock mode, a proxy mode via `connectToServer()`, `onMessage` interception and `close()` (https://playwright.dev/docs/api/class-websocketroute). The clock API dates from 1.45.

#### Fit for Veltic
- **Multi-user:** one `BrowserContext` per seeded user, with separate `storageState`: two developers in one project plus a foreign-project user.
- **Multi-tab with independent route-scoped project context:** several `context.newPage()` calls sharing cookies.
- **Reconnect and catch-up:** `routeWebSocket` with `close()`, or `context.setOffline(true)` and back, then assert no pending→success flash.
- **Preview grant expiry:** clock API.
- **Direct-URL authorization:** the `request` fixture.
- Raw PTY WebSocket upgrade authorization and stream subscription checks belong in API integration tests (Vitest plus a `ws` client) as server guarantees. The plan already says browser checks demonstrate UX, not server guarantees.
- Test Agents and MCP fit the AI-agent workflow for authoring and healing specs.

#### Summary
- **Recommendation:** keep Playwright and upgrade to 1.64 at Phase 0. Standardize multi-context fixtures for "two devs plus a foreign user". Use aria snapshots for structural UI assertions. Try Test Agents and MCP for test authoring.
- **Confidence:** high.
- **Risks:**
  - The 1.57 switch to Chrome for Testing may break the local system-Chromium wrapper and seatbelt browser-server setup described in repo memory and AGENTS.md (**verify**).
  - Arch Linux isn't an officially supported Playwright host (**UNVERIFIED**).
- **Phase 0 spike:**
  1. Bump `e2e` to 1.64 and rerun `pnpm test:mockups` with the existing browser-server.
  2. Write one two-user authorization spec and one WebSocket drop/reconnect spec against the scaffolded API.
- **Sources:** playwright.dev release notes and the WebSocketRoute API page, plus npm metadata for @playwright/test (release dates 1.52 through 1.64).

---

### 7. Other notable items in this layer
- **tsx 4.23.15** (2026-09-20): not needed with Node 26 type stripping. Use `node --watch file.ts`. Keep tsx only for scripts that need tsconfig `paths` or non-erasable syntax.
- **tsdown 0.23.0** (2026-09-03, Rolldown-based; Rolldown 1.0 shipped 2026-05-07 per voidzero.dev): use it only to bundle `apps/api` and any worker entrypoints for production images. It is still 0.x. **tsup's README says "not actively maintained anymore" and recommends tsdown** (https://github.com/egoist/tsup).
- **Knip 6.41.0** (ISC, oxc-based, TS-7-safe): add it by Phase 1 to catch dead exports, files and deps produced by agents.
- **syncpack:** unnecessary with pnpm catalogs.
- **changesets:** unnecessary for a private app.
- **Vite+ 1.0:** a watch item. The components chosen above (Vite 8, Vitest 5, Oxlint, tsdown, possibly Oxfmt) are the ones Vite+ wraps, so `vp migrate` stays possible later without re-platforming.
- **Node version management:** Corepack is gone in Node 25+. Pin Node through `.node-version` / `devEngines.runtime`. pnpm 11 has `pnpm runtime set`, and pnpm 12 has project-aware `node` shims; exact behavior is **UNVERIFIED**. Use the same pin in Dockerfiles and CI.
- **Vendor concentration:**
  - Anthropic: Bun.
  - Cloudflare: Vite, Vitest, Oxc, Rolldown, Vite+, Deno.
  - Vercel: Turborepo.
  - Microsoft: TypeScript, Playwright, node-pty.
  - OpenJS: Node, ESLint.
  - All the recommended pieces are MIT or Apache-2.0, so ownership churn is a maintenance-continuity risk, not a licensing one.

---

### Layer A recommendation

| Choice | Keep/Change vs plan | Confidence | One-line reason |
|---|---|---|---|
| Node 26 LTS (from 2026-10-28), 24.21 fallback | Keep (plan says Node; pins version) | Medium-high | 12 more months of support than 24; all chosen tools support it; forces erasable-only TypeScript |
| No Bun or Deno runtime | Keep | High | Bun 1.4 is a 7-week-old Rust rewrite with ALS regressions; Deno development ends ~Oct 2027 |
| Native type stripping in dev (`node --watch`), tsdown bundle for prod API | Add | Medium | Removes tsx/build steps; Node refuses `.ts` under node_modules, so production needs a bundle |
| node-pty kept out of `apps/api` (sandbox/local driver only; 1.2 beta for Linux prebuilds) | Clarify | Medium | API only proxies PTY WebSocket bytes; 1.1.0 has no Linux prebuilds |
| pnpm 11.x pinned exactly, supply-chain settings in `pnpm-workspace.yaml`, catalogs | Keep (adds settings) | High (pnpm) / Medium (11 vs 12) | Strongest install-time defenses; pnpm 12 Rust rewrite only 6 weeks old |
| No task runner at start; Turborepo later if CI is slow | Keep (plan names none) | Medium-high | Just-in-time internal packages and fast TS 7/oxlint leave little to orchestrate; Turborepo is lighter and safer than Nx |
| TypeScript 7.0.x only; strict + verbatimModuleSyntax + erasableSyntaxOnly + nodenext/bundler | Keep (strict TS) | Medium-high | About 10x faster checks on tRPC/Drizzle inference; no TS 6 needed if lint avoids typescript-eslint |
| Just-in-time internal packages, per-package `tsc --noEmit` (no project references yet) | Add | Medium | Least config for agents; references only when checks get slow |
| Oxlint + oxlint-tsgolint (type-aware) as sole linter | Add (plan silent) | Medium | Stable type-aware rules on TS 7, native React Compiler rules, 12–18x faster than ESLint |
| Prettier 3 + prettier-plugin-tailwindcss; oxfmt at 1.0 | Keep (CLAUDE.md hook) | Medium | Stable output now; oxfmt is still weekly 0.x |
| Vitest 5 with `projects`, real Postgres (template DB per worker) | Add | High | One Vite-aligned runner; PGlite's single connection can't test races or authorization |
| Playwright 1.64 with multi-context fixtures, routeWebSocket, clock | Keep (upgrade from ^1.55) | High | Native multi-user, multi-tab and WebSocket-drop testing, plus agent tooling (Test Agents/MCP) |
| Knip by Phase 1; skip syncpack, changesets, tsup, Biome, Nx, Vite+ (watch) | Add/skip | Medium | Dead-code control for agent-written code; others redundant or immature |

#### Still UNVERIFIED
- TS 7.1 schedule and API shape.
- tRPC/Drizzle type-check timings on TS 7.
- Whether drizzle-kit imports `typescript`.
- Whether Node type stripping follows pnpm symlinks to realpaths outside `node_modules`.
- The `pnpm deploy` + `.ts` behavior.
- tsx warnings under Node 26's `module.register()` deprecation.
- Official `node:26` images.
- Support window for pnpm 11.
- Version that introduced pnpm catalogs.
- Exact pnpm runtime-pinning behavior.
- Oxlint JS-plugin compatibility for the TanStack and Drizzle plugins.
- Biome's lack of React Compiler rules.
- Postgres version embedded in PGlite.
- Playwright on Arch and the Chrome-for-Testing interaction with the local wrapper.
- `exactOptionalPropertyTypes` friction.
