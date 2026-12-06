# Veltic API surface for a React web app plus a native SwiftUI companion

Historical architecture research, dated 2026-10-10. Recommendations and spike instructions below describe proposals at that date; implemented behavior and remaining gates belong to `IMPLEMENTATION_PLAN.md` and the app READMEs. Store-policy summaries are dated interpretations, not a current submission assessment.

Research date: 2026-10-10. Scope: `IMPLEMENTATION_PLAN.md` §2–§4, §9, §12–§14 and `docs/research/2026-10-10/stack-app.md` §4–§6 and §12, re-examined after the founder chose a **native SwiftUI iOS companion** in place of Expo.

Method: npm registry (`registry.npmjs.org`, `api.npmjs.org/downloads`) and the GitHub REST API were queried with `curl -A veltic-research`. Primary documentation was fetched with WebFetch. Apple developer documentation was read as DocC JSON (`developer.apple.com/tutorials/data/documentation/...json`). Three npm tarballs (`better-auth`, `@better-auth/passkey`, `@better-auth/expo`, all 1.7.7) were downloaded into an isolated directory and read with `grep` and `sed`, never executed. No personal identifier was sent in any request. Nothing was installed and the repo was not modified.

Evidence legend:
- **(F):** fetched from a primary source today.
- **(C):** read in published package source today.
- **(S):** secondary source, or a forum post by a vendor's staff.
- **(O):** opinion or recommendation.
- **(U):** unverified.

---

## 0. Recommendations at the research date

| Decision | Lock | Confidence |
|---|---|---|
| Source of truth | The **operation registry** in `packages/shared` + owning packages. Every operation is declared once, with a zod 4 input/output/error schema, `kind` (query/mutation/stream), auth scope, idempotency, expected revision and an HTTP binding (`method`, `path`). | High |
| Web transport | **tRPC 11** generated from the registry: HTTP batching, plus `wsLink` subscriptions with `tracked(seq)`. TanStack Query comes through `@trpc/tanstack-react-query`. It is an internal, unversioned contract for `apps/web` only. | Medium-high |
| Public transport (Swift, CLI, MCP, Rust daemon) | A **Veltic-owned versioned HTTP API at `/v1`**, also generated from the registry as Fastify 5 routes. They use `fastify-type-provider-zod` 7 and `@fastify/swagger` 9.9, and emit an **OpenAPI 3.1** document committed in CI and diffed for breaking changes. The mapping: `Idempotency-Key` header; expected revision as `If-Match`, with a stale revision returning 412; per-scope event streams as `text/event-stream`. | Medium-high |
| Realtime | One event store with per-scope `seq` cursors and one server generator `streamScope(ctx, scope, afterSeq, signal)`, framed two ways: tRPC `wsLink` for browsers, and **SSE with `id:` = seq and `Last-Event-ID` resume** for native and other clients. Both are registered with the same revocation registry. | Medium-high |
| Swift client | `swift-openapi-generator` 1.14 + `swift-openapi-urlsession` 1.3.2, generated into a local SwiftPM package (`VelticKit`). Bearer auth runs as a `ClientMiddleware`. SSE is decoded with `asDecodedServerSentEventsWithJSONData`, and the app owns reconnect. | Medium |
| iOS project | XcodeGen 2.46 `project.yml` with synced folders, plus a local SwiftPM package. **Deployment target iOS 26.0**, built with Xcode 27. No SwiftData in the MVP. | Medium |
| Native auth | Better Auth 1.7.7 with the **bearer** plugin (database session token in the Keychain), the **passkey** plugin via `ASAuthorization` and **email OTP** natively. **ASWebAuthenticationSession** with a Veltic PKCE-bound one-time-token handoff covers web-only methods (GitHub). Sign in with Apple only if a social login is offered inside the iOS app. No JWT sessions, and no OAuth-provider plugin for the first-party app. | Medium |
| APNs | **Direct HTTP/2 from Node** (`node:http2` + ES256 JWT via `node:crypto`) for alerts and `liveactivity` pushes. No library. | Medium-high |
| Postgres | **PlanetScale Postgres 18 (HA) in AWS eu-central-1 (Frankfurt)**, with the Fly app in `fra`. PgBouncer (port 6432) carries requests; a direct connection (5432) per API instance carries `LISTEN`. Neon PG 18 or Docker PG 18 serve CI branches. | Medium (latency to be measured) |

**Rationale in one paragraph (O).**
- **Why a public HTTP surface:** every non-browser client (Swift now; CLI, MCP and the Rust daemon later) needs a stable, documented, language-neutral contract. tRPC's wire protocol is not that. Its HTTP envelope and `?input=` JSON are only partly specified, its WebSocket protocol is documented only as TypeScript shapes, and its own OpenAPI generator is alpha and skips subscriptions.
- **Why not oRPC 2:** it would give both surfaces from one router, but today it is a 43-build beta with API removals as late as 2026-09-19, wire incompatibility between betas and no announced GA date.
- **Why tRPC stays for the web:** it remains the most proven and best-known way to give the web inferred types, TanStack Query and resumable WebSocket subscriptions.
- **Why the cost stays small:** generating both adapters from the registry keeps the duplication to framing code. It also makes an oRPC 2 switch at GA an adapter swap, not a rewrite.

---

## 1. API candidates

### 1.1 Verified status (registry and GitHub, 2026-10-10)

| Package | Latest | Notes | Weekly downloads (2026-10-02..08) |
|---|---|---|---|
| `@trpc/server` / `@trpc/tanstack-react-query` | 11.19.0 (2026-09-16) | 11.0.0 on 2025-03-21; 45 stable 11.x releases; peer `typescript >=5.7.2`; repo 40.7k stars, pushed 2026-10-09 (F) | 5,469,439 |
| `@trpc/openapi` (official) | **11.19.0-alpha** (2026-09-16), first published 2026-03-15 | Peer deps `typescript >=5.7.2 <7` (**excludes TypeScript 7**), `@hey-api/openapi-ts >=0.94.5`, `zod >=4` (F) | 23,560 |
| `trpc-to-openapi` | 3.3.0 (2026-05-22) | Community "fork of a fork"; peer `@trpc/server ^11.1.0`, `zod ^3.25 \|\| ^4`, `zod-openapi ^5.4.4`; 290 stars (F) | 319,026 |
| `@orpc/server` | **1.15.5 `latest` (2026-10-07)**; **2.0.0-beta.43 `beta` (2026-10-09)** | 1.0.0-beta.1 2025-03-15; 2.0 betas since 2026-06-21 (43 betas in under 4 months); v2 peer `fastify >=5.6.1`; 5.7k stars (F) | 1,562,012 |
| `@orpc/openapi` | 1.15.5 / 2.0.0-beta.43 | v2 depends on `@openapi-spec/downgrader` (F) | 1,122,667 |
| `fastify-type-provider-zod` | 7.0.0 (2026-06-24) | Peer `fastify ^5.5`, `zod >=4.1.5`, `@fastify/swagger >=9.5.1` (F); README says v7 needs Zod ≥ 4.2 for `.encode()/.decode()` (F) | 1,285,146 |
| `@fastify/swagger` | 9.9.2 (2026-10-09) | Emits 3.1 or 3.2 when `openapi.openapi` is set (F) | 2,929,821 |
| `@fastify/sse` | 0.6.1 (2026-10-08) | Fastify-org SSE plugin, pre-1.0; `reply.sse.lastEventId`, `replay()`, heartbeat default 30 s (F) | 339,941 |
| `openapi-fetch` / `openapi-react-query` | 0.17.0 (2026-02-11) / 0.5.4 (2026-02-11) | No SSE in docs (F) | 10,628,780 / 507,317 |
| `@hey-api/openapi-ts` | 0.99.0 (2026-06-22), pre-1.0 | SSE client since 0.81; the TanStack plugin skips SSE operations (S/F) | 5,185,274 |
| `@connectrpc/connect` / `-fastify` / `-query`; `connect-swift` | 2.2.0 (2026-09-07) / 2.2.0 / 2.3.1; connect-swift 1.2.3 (2026-05-21) | Protobuf IDL; browsers get server streaming only (F) | 5,677,409 |
| `@ts-rest/core` | 3.52.1 (2025-03-04) | No stable release in about 19 months (F) | 773,596 |
| `@modelcontextprotocol/server` / `@modelcontextprotocol/fastify` | 2.3.1 (2026-10-05) / 2.0.1 (2026-10-02) | v2 is the "stable release line, implementing the 2026-07-28 MCP spec"; tools take Standard Schema (zod 4) (F) | n/a |

Security record (GitHub advisories, F):
- **oRPC:**
  - Critical: prototype pollution in RPCLink/RPCHandler serializer (2026-03-02).
  - High: stored XSS in the OpenAPI Reference Plugin (2026-03-20).
  - High: DoS in RPCHandler deserialization (2026-09-19).
  - Medium: several prototype-injection advisories in zod/json-schema coercion (2026-07-25).
- **tRPC:**
  - High: WebSocket DoS (2025-04-24).
  - High: `experimental_nextAppDirCaller` pollution (2025-12-15).
- **Hey API:** one medium advisory (2026-05-31).

### 1.2 Candidate A: tRPC 11 for web plus thin OpenAPI/REST adapters

**A1. `@trpc/openapi` (official, alpha).**
- The docs warn: "This package is in alpha. APIs may change without notice."
- It generates OpenAPI 3.1, with queries as GET and mutations as POST at the procedure path.
- "GET requests encode input as `?input=<JSON>`."
- "Subscriptions are ignored (SSE coming soon)."
- Other-language generators must match tRPC's transformer and `?input=` conventions (F, trpc.io/docs/openapi).
- Peer `typescript <7` conflicts with the plan's TypeScript 7.
- Verdict (O): not usable for Swift today. The result types are wrapped in the tRPC envelope (`result.data`), inputs are JSON strings in a query parameter, there are no streams, and it does not support TS 7.

**A2. `trpc-to-openapi`.**
- Maps procedures to REST via `meta.openapi { method, path }`.
- Adapters: Express, Next, Fastify, Nuxt and Node HTTP.
- Requires output parsers and ignores transformers.
- The README says the original author "abandoned the project"; this is a fork of a fork (F).
- It does not mention subscriptions.
- Verdict (O): workable but thinly maintained, and it couples REST paths to tRPC metadata.

**A3. Fastify routes from the registry (`fastify-type-provider-zod` + `@fastify/swagger`), recommended.**
- `jsonSchemaTransform` plus `jsonSchemaTransformObject` produce components from `z.globalRegistry` ids.
- The JSON Schema target follows the document's `openapi` field (`draft-2020-12` for 3.1).
- Serialization is based on `z.output` since v7 (F).
- `@fastify/swagger` generates 3.1 or 3.2 and leaves 3.1 schemas untouched (`type: 'null'` valid) (F).
- Because routes are generated from the registry, REST shape, auth, idempotency and errors are designed by Veltic, not inherited from tRPC.
- SSE routes use `@fastify/sse` (pre-1.0) or hand-written framing on `reply.raw`.

### 1.3 Candidate B: oRPC

**Status.**
- 1.15.5 is `latest`; 2.0.0-beta.43 is `beta` (F).
- The maintainer opened the "road to v2" discussion on 2025-12-12 and announced the open beta on 2026-06-22.
- No target date or GA criteria are stated (F, github.com/middleapi/orpc/discussions/1293).
- The releases page marks every 2.0 build pre-release. Recent 2.0 changes:
  - beta.37 (2026-09-19) removed adapter interceptors and plugins, and RegExp serialization.
  - beta.41 changed Redis pub/sub ordering (F).
  - A secondary source reports beta.42 removed `RPCLink` `fetchInterceptors`, and beta.34 changed error bodies so older clients misread errors (S).
- **Expected GA: unknown (U).** (O) Don't plan on it before 2027.
- `orpc.dev` now serves v2 docs; `v1.orpc.dev` still serves v1 (F, HTTP probe).

**What the v1 → v2 migration breaks (F, orpc.dev/docs/migrations/from-v1).**
- The wire format changed: v1 RPC and OpenAPI clients can't talk to a v2 server, so upgrade both together.
- Error bodies drop `status`.
- Event iterators were renamed to `AsyncIteratorObject`.
- `.route()` became `openapi()` metadata.
- `@orpc/openapi-client` merged into `@orpc/openapi`.
- Documents default to OpenAPI 3.2.0.
- `@orpc/server/ws` was replaced by `@orpc/server/websocket`, with built-in client reconnect.
- The per-framework query packages became `@orpc/tanstack-query`.
- GET is rejected by default, and CORS `origin` now defaults to `*`.

**OpenAPI.**
- `OpenAPIGenerator` "is always built as OpenAPI 3.2" and downgraded to 3.0.x or 3.1.x via `@openapi-spec/downgrader`, which "converts what the older version can still express and removes the rest" (F).
- The docs don't show how event streams appear in the spec. The downgrader's test fixture includes event streams (S). (U) Generate one and inspect it in the spike.

**TanStack Query.**
- `@orpc/tanstack-query` provides `queryOptions`, `mutationOptions` and `infiniteOptions`.
- `streamedOptions` accumulates events and `liveOptions` keeps the latest event (F).

**Realtime.**
- Handlers are async generators sent as SSE.
- `withEventMeta(data, { id, retry })`; on reconnect "the last received event ID is sent back to the server in `lastEventId`."
- "When used with the Retry Plugin or EventSource, reconnection with the last event ID is handled automatically" (F).
- The client page says iterators "do not retry automatically after an error" without the Retry Plugin (F).
- WebSocket adapter: `RPCHandler` from `@orpc/server/websocket`; client `RPCLink` from `@orpc/client/websocket` with a `reconnect` option (off by default). The page does not describe `lastEventId` resume over WebSocket (F).

**Fastify.**
- `@orpc/server/fastify` and `@orpc/openapi/fastify` mount inside `app.all('/rpc/*')`.
- The docs suggest `removeAllContentTypeParsers()` plus a catch-all parser, which skips Fastify `bodyLimit`.
- Keep-alive pings default to 15 s (F).
- The docs do not mention `@fastify/websocket` (F).

**Interop.** `@orpc/trpc` `toORPCRouter` converts a tRPC router into an oRPC router that can be served as OpenAPI. It doesn't support tRPC error formatting, and its install tag is `@beta` (F).

**Verdict (O).** Technically the best single-framework fit for "typed web + OpenAPI for Swift + SSE resume". Adopting it now means either:
- 1.x, followed by a wire-breaking migration while the docs are already v2-only; or
- a churning beta pinned exactly, with weaker coding-agent knowledge of the v2 API names.

Re-evaluate at 2.0 GA. The registry design makes the switch an adapter swap.

### 1.4 Candidate C: OpenAPI-first REST with a generated TS client

- **`openapi-fetch` + `openapi-react-query`:** tiny and widely used (10.6M/week). Their docs mention no SSE (F).
- **Hey API 0.99 (pre-1.0):**
  - Generates SSE streams since 0.81.
  - Its TanStack plugin generates no query or mutation options for SSE operations (S, PR #4378).
  - An open issue reports quadratic SSE parsing for very large events (S).
- **Realtime:** a separate WebSocket protocol for the web would be Veltic's to design, implement and resume, with no off-the-shelf typed client.
- **Verdict (O):** symmetric for Swift and TypeScript. The web loses inference and gains a codegen step. Veltic would also have to build its own subscription client, the part tRPC already does well.

### 1.5 Newer or other options

- **ConnectRPC.**
  - Mature Swift (`connect-swift` 1.2.3) and TypeScript (`@connectrpc/connect` 2.2.0, `connect-fastify`, `connect-query` for TanStack Query) implementations.
  - Browsers get server streaming only (F).
  - Rejected (O): Protobuf becomes a second schema source, against "validation authored once in `packages/shared` (zod)". It fits only if Veltic later prefers an IDL-first contract.
- **TypeSpec** (`@typespec/compiler` 1.17.0, 2026-10-08) (F): an IDL that emits OpenAPI. Same objection (second schema language).
- **Effect HttpApi** (`@effect/platform` 0.97.2, pre-1.0) (F): rejected for maturity and learning curve.
- **ts-rest** (last stable 2025-03) (F): rejected as stale.
- **Hono + `@hono/zod-openapi`** (Hono 5.0.0-rc.0 on 2026-10-08) (F): the prior rejection stands.
- **MCP:** use `@modelcontextprotocol/server` 2.x + `@modelcontextprotocol/fastify` 2.0.1 later, with tools generated from the same registry (F for versions).

### 1.6 Comparison (O, grounded in the facts above)

| Criterion | A3: tRPC web + registry `/v1` | B: oRPC 2 | C: OpenAPI-first + Hey API/openapi-fetch |
|---|---|---|---|
| Web type safety | Inferred, no codegen | Inferred (or contract-first) | Codegen; types lag until regenerated |
| OpenAPI quality for Swift | Hand-shaped REST paths, named components, 3.1; Veltic controls everything | Good REST; 3.2 by default, downgrade to 3.1 for Swift; stream representation (U) | Best by definition, but the spec must be authored or generated anyway |
| Realtime, web | tRPC `wsLink` + `tracked()` resume (proven) | SSE with lastEventId (Retry Plugin) or WS (resume undocumented) | Build your own |
| Realtime, Swift | SSE + `Last-Event-ID`, documented in OpenAPI | SSE from OpenAPIHandler | SSE (build your own) |
| Maturity | High (tRPC 11, Fastify swagger) | Beta (v2), stable v1 about to be superseded | openapi-fetch 0.x, Hey API 0.x |
| Coding-agent familiarity | Highest (tRPC 5.5M/wk, 40k stars; Fastify swagger) | v1 moderate; v2 renamed APIs are new | High (openapi-fetch) |
| Migration risk | Low now; two adapters to keep aligned | High until GA, then low | Medium (web DX change) |

---

## 2. Swift side

### 2.1 `swift-openapi-generator`

**Versions (F, GitHub releases):**
- Generator 1.14.0 (2026-10-06) raises the minimum Swift tools version to 6.2. 1.13.0 (2026-07-06) "Moved to Swift 6 language mode".
- Runtime 1.13.0 (2026-10-06).
- URLSession transport 1.3.2 (2026-09-30).

**OpenAPI versions:** "Works with OpenAPI Specification versions 3.0 and 3.1 and has preliminary support for version 3.2" (F, README). 1.10.4 (2026-01-13) began accepting `3.1.2`/`3.2.0` documents (F). (O) Emit 3.1 for Swift.

**Streaming (SOAR-0010, generator 1.2.0 / 2024-01):**
- Covers JSON Lines (`application/jsonl`), JSON Sequence (`application/json-seq`) and SSE (`text/event-stream`).
- "No extra code would be generated": the generated client returns an `HTTPBody` async byte sequence.
- The app chains `asDecodedServerSentEvents()` or `asDecodedServerSentEventsWithJSONData(of:)`, or the JSON Lines/Sequence equivalents.
- `ServerSentEvent.id` "can be used to resume an interrupted stream" by sending `Last-Event-ID` on a new request.
- **The runtime does not reconnect for you** (F).
- Runtime 1.12.1 (2026-09-02) fixed newline stripping in event parsing (F).

**Transport (`swift-openapi-urlsession`):** "Streaming support only available on macOS 12+, iOS 15+ …" (F).

**Auth and other middleware:**
- `ClientMiddleware` intercepts each request.
- Apple's `auth-client-middleware-example` sets `request.headerFields[.authorization] = value` (C).
- There are official examples for retrying, logging and tracing middleware, plus manual CLI generation versus the build plugin (F, repo `Examples/`).

**Generation mode (O).** Run the generator CLI into committed sources inside `VelticKit` instead of using the Xcode build plugin, for three reasons:
- generated code is visible to agents and reviewable in diffs;
- there is no plugin-trust step;
- `openapi.json` changes show up as Swift diffs.

The generator also runs on Linux (F, README), so agents on the Linux machine can regenerate the client and type-check `VelticKit`.

### 2.2 Realtime on iOS

**Apple's guidance (F, TN3151, read 2026-10-10).** The note compared URLSession and Network framework WebSocket APIs and favored Network framework for new code unless URLSession was specifically needed. The Swift-concurrency `NetworkConnection` and its `WebSocket` protocol are iOS 26.0+ (F, DocC metadata). `URLSessionWebSocketTask` is iOS 13+ (F).

**Background behaviour.**
- Apple DTS (Quinn) wrote in Sep 2022: "The key factor here is not foreground/background but running/suspended … iOS will usually suspend the app shortly after moving it to the background" (F, forums thread 716118).
- For a short grace period he recommends a `UIApplication` background task (F).
- TN2277 (2011, archived) says that while an app is suspended "the system may choose to reclaim resources out from underneath a network socket … thereby closing the network connection" (F).
- TN3151 notes that background `URLSession` sessions are for HTTP transfers (F). The original poster in thread 716118 reported "WebSocket tasks are not supported in background sessions" (S).

**Recommendation (O).**
1. **Use SSE over URLSession (HTTP/2) for native.** The phone only needs server→client streams; mutations are ordinary POSTs.
   - SSE is described in the OpenAPI document and decoded by the runtime helpers.
   - It resumes with the standard `Last-Event-ID`, and curl, the CLI, MCP and Rust can consume it too.
   - On HTTP/2 the browser six-connection limit is irrelevant. A phone holds one or two streams: the owner attention feed and the open agent.
2. **Reconnect policy owned by `VelticKit`.**
   - Connect on `scenePhase == .active`.
   - Reconnect on `NWPathMonitor` changes.
   - Back off exponentially with jitter, and honour `retry:`.
   - On reconnect, send `Last-Event-ID = lastSeq` for each scope. If the server answers `reset`, refetch the snapshot.
   - Cancel streams on `.background`.
   - Use `beginBackgroundTask` only to flush pending answers.
3. **APNs is the wake-up** (alerts, background, `liveactivity`), never the event log (plan §9). The app re-queries on open.
4. **Keep WebSocket (`NetworkConnection`) in reserve** for interactive PTY on the phone, where bidirectional low latency matters. That is a separate capability socket per the plan.
5. **Heartbeat ≤ 25 s.** Fly staff describe a 60 s idle close on the proxy (S). `fly.toml` exposes `http_options.idle_timeout` (F), and a 2026-10 forum thread reports ~30 s resets of *backpressured* streams regardless of that setting (S).

### 2.3 Project generation

- **XcodeGen** 2.46.0 (2026-07-16), MIT, 8.8k stars (F).
  - Synchronized folders since 2.44.0: `TargetSource.type: syncedFolder` supports adding and removing source files without regenerating the project.
  - Further synced-folder fixes landed in 2.45.x (F).
- **Tuist:** latest stable tag 4.207.1 (2026-10-09), dozens of canaries per day (F). The README positions it as a build-system platform (cache, selective tests, previews, a server written in Elixir) as well as project generation (F).
- **Plain `.xcodeproj` with buildable folders** (Xcode 16+).
  - Apple: "Minimize project file changes and avoid conflicts with buildable folder references" (S, search summary of Apple's Xcode updates page).
  - Apple engineer at WWDC26: converting to folders means "you generally get zero diffs in the project file" (F, transcript).
  - Adding targets, entitlements and capabilities still edits the pbxproj.
- **Recommendation (O).**
  - Use XcodeGen `project.yml` with `syncedFolder` sources, and gitignore the generated project.
  - Targets: App, Widget extension (Live Activity, widgets, controls, App Intents) and Notification Service extension; Watch later.
  - Entitlements: App Group, Keychain sharing, Associated Domains (`webcredentials:` and `applinks:`) and Push.
  - Put nearly all logic in local SwiftPM packages (`VelticKit`: generated client, models, stores, event-stream reducer; `VelticUI`).
  - Why: agents edit YAML and Swift, never the pbxproj. XcodeGen is a small dependency that can be dropped by committing its output. Tuist adds more platform than a one-person, one-app repo needs.
  - Place it at `apps/ios/` in the pnpm monorepo, outside the pnpm workspace globs.

### 2.4 Minimum iOS version (October 2026)

**Facts (F):**
- iOS 27 shipped on 2026-09-14 (prior research, S/F).
- Apple, measured 2026-06-07: "86 [%] of all devices introduced in the last four years use iOS 26"; 79% of all devices.
- App Store uploads must be built with the iOS 26 SDK or later since 2026-04-28 (S, Apple news via search; Apple's upcoming-requirements page).

**API availability (F, DocC):**
- Observation: iOS 17.0.
- SwiftData: 17.0.
- `ASWebAuthenticationSession.Callback` / `.https(host:path:)`: 17.4.
- `Activity.pushToStartTokenUpdates`: 17.2.
- `pushTokenUpdates`: 16.1.
- `PushType.channel(_:)`: 18.0.
- `NetworkConnection` / `WebSocket`: 26.0.
- `ASAuthorizationPlatformPublicKeyCredentialProvider`: 15.0.

**Recommendation (O).** Set the deployment target to **iOS 26.0** and build with Xcode 27 / the iOS 27 SDK.
- **Reasons:**
  - It covers every API above, including the Liquid Glass design language and `NetworkConnection`.
  - The proposed baseline favors newer APIs over compatibility with older iOS releases.
  - It avoids availability branches in a one-person codebase.
- **Observation:** use it (`@Observable` stores).
- **SwiftData:** none for the MVP, because the server is authoritative with cursors. Use Codable files in the App Group container for unsent drafts, last cursors and a small snapshot cache. Add GRDB/SQLite only if offline reading grows.
- **Live Activities with push:** yes.
  - Push-to-start token from `pushToStartTokenUpdates`; send the start payload with `input-push-token: 1` (iOS 18+) to get an update token.
  - Priority 5 for progress and 10 only for "needs you".
  - Apple warns that exceeding the hourly budget throttles updates (F).

---

## 3. Native auth with Better Auth

**Versions:** `better-auth` 1.7.7 (2026-09-30); `@better-auth/passkey`, `@better-auth/oauth-provider` and `@better-auth/expo` are also 1.7.7 (F).

**2026 advisory record (F, GitHub API).**
- Critical (2026-09-30): "OAuth state can be used as a Magic Link to sign in as another user".
- High (2026-09-30): OAuth Proxy takeover.
- High (2026-09-28): device-login approval UI.
- High (2026-05-31): several in `@better-auth/oauth-provider` (authorization-code reuse, extra refresh tokens) and the OIDC provider (plain PKCE).
- Many more in SSO and SCIM.
- All are fixed by 1.7.7.

### 3.1 Bearer plugin (use) and JWT plugin (don't use for sessions)

**Bearer (C, `plugins/bearer/index.mjs` 1.7.7).**
- `Authorization: Bearer <token>` is HMAC-verified and **rewritten into the session cookie**. The token *is* the signed database session token.
- Deleting or revoking the session row kills it.
- After sign-in the token is returned in `set-auth-token` (F docs, C).
- Docs: "intended only for APIs that don't support cookies or require Bearer tokens … Improper implementation could easily lead to security vulnerabilities" (F).
- (O) Set `requireSignature: true`. Store the token in the Keychain (`AfterFirstUnlockThisDeviceOnly`, shared access group for extensions).

**JWT plugin (F).**
- "This plugin is not meant as a replacement for the session."
- Default EdDSA/Ed25519, expiry 15 minutes, JWKS at `/api/auth/jwks`.
- Verifiable "without the need for an additional verify call or database check", so revocation is not immediate.
- (O) Use it only for short-lived service-to-service tokens (for example, a Rust preview edge), never for the app session.

### 3.2 Passkeys from Swift

**Apple (F).**
- `ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier:)`.
- Registration and assertion requests require an associated domain using the `webcredentials` service type.
- The AASA file must list the App ID under `webcredentials`.

**Better Auth server (C, `@better-auth/passkey` 1.7.7).**
- Routes: `/passkey/generate-register-options`, `/passkey/verify-registration`, `/passkey/generate-authenticate-options` and `/passkey/verify-authentication`.
- The challenge is kept in a signed cookie (`better-auth-passkey`).
- The `origin` option accepts `string | string[]`.
- It uses `@simplewebauthn/server ^13.3.1`.

**Origin check (C, `api/middlewares/origin-check.mjs`).**
- A non-GET request that carries a `Cookie` header but no `Origin`/`Referer` is rejected with `MISSING_OR_NULL_ORIGIN`.
- So the Swift client must keep the challenge cookie between the options call and the verify call (URLSession's cookie storage does), **and** send an `Origin` header listed in `trustedOrigins`.

**Native origin.** On iOS the WebAuthn `clientDataJSON.origin` is `"https://" + rpID` (S: Apple forum and SimpleWebAuthn discussion #411; no Apple doc page found). Use RP ID `veltic.dev` and include `https://veltic.dev` in `origin[]`, alongside the web app origin.

**Community client.** There is no official Swift SDK; Better Auth issue #3220 was closed as not planned (S). Community `ouwargui/BetterAuthSwift` v2.1.1 supports passkey, email OTP and other plugins (S). (O) Write Veltic's own five-endpoint client rather than add a community dependency to the auth path.

### 3.3 Sign in with Apple and App Store guidelines (summary of 2026-10-10 reading)

The [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) reviewed on 2026-10-10 described a privacy-preserving equivalent login option for apps using third-party primary-account sign-in, with exceptions including an app's own account system (4.8). They also tied in-app account creation to an in-app deletion requirement (5.1.1(v)). These are research summaries; confirm the applicable requirements before distribution.

**Implications (O).**
- The dated reading suggested that Veltic-only passkey and email OTP methods could fit the own-account-system exception in 4.8.
- For a proposed "Continue with GitHub" option, evaluate Sign in with Apple as the equivalent privacy-preserving method before submission.
- Better Auth's Apple provider supports native ID-token sign-in with no redirect, using `appBundleIdentifier` as the audience. The client-secret JWT must expire within six months (F).
- The proposed MVP was sign-in only, with account creation on the web. Whether this permits web-only deletion was not verified; do not treat this note as an exemption. Re-check before external TestFlight or App Store submission.

### 3.4 ASWebAuthenticationSession + PKCE

**Apple (F).**
- `ASWebAuthenticationSession` "ensures that only the calling app's session receives the authentication callback".
- `Callback.https(host:path:)` is iOS 17.4+, so callbacks can use a Veltic HTTPS path rather than a custom scheme.

**What the Expo plugin does.** `@better-auth/expo` 1.7.7 copies the full `Set-Cookie` into the redirect URL (`redirectURL.searchParams.set("cookie", cookie)`) (C). (O) Don't copy that pattern.

**Recommended first-party handoff (O).**
1. The app creates a `code_verifier` and opens `https://veltic.dev/auth/native/start?code_challenge=S256(...)&state=...`.
2. The user signs in on the web with any method, including GitHub.
3. The server mints a Better Auth **one-time token** (F: 3-minute default, single use, `storeToken: 'hashed'` option), binds it to the challenge and redirects to `https://veltic.dev/auth/native/callback?code=…`.
4. The app POSTs `code + code_verifier` and receives a bearer session token.

Don't enable `@better-auth/oauth-provider` just for the first-party app.
- Its docs: JWT access tokens are "never stored, so there is nothing to delete", so they can't be revoked server-side.
- Its advisory history (above).

Add it later for MCP and third-party clients.

### 3.5 Session revocation closing sockets

**Source (C, `db/with-hooks.mjs`).**
- Session deletes (`deleteSession`, `deleteSessions`, `deleteUserSessions`) run `databaseHooks.session.delete.before/after` per row.
- The after hooks are queued until after the transaction.

**Design (O).**
- In `session.delete.after`, write a revocation row and `NOTIFY revocations`. Every API instance closes matching tRPC WebSockets, SSE responses and PTY sockets.
- Hooks are best-effort, and natural expiry fires no delete, so also re-validate each live socket's session on a timer of ≤ 60 s and on every heartbeat.
- Don't use secondary-storage-only sessions (a 2026-05-31 low advisory: deleted users stayed signed in with secondary storage).

---

## 4. APNs from Node

**Apple token auth (F, "Establishing a token-based connection to APNs").**
- JWT header `{alg: "ES256", kid}`, claims `{iss: teamId, iat}`.
- "Refresh your token no more than once every 20 minutes and no less than once every 60 minutes."
- A token older than one hour gets `ExpiredProviderToken (403)`.
- Apple now recommends **environment-specific** team-scoped keys (Sandbox or Production, up to two each) or topic-specific keys.
- A connection maps to one team.

**Live Activities (F, "Starting and updating Live Activities with ActivityKit push notifications").**
- Headers: `apns-push-type: liveactivity`, `apns-topic: <bundleID>.push-type.liveactivity`, `apns-priority: 5|10`.
- `aps`: `timestamp`, `event: start|update|end`, `content-state` (default JSON encoding only), optional `stale-date`, `dismissal-date` and `relevance-score`.
- A start payload needs `alert`, `attributes-type` and `attributes`. On iOS 18+ add `input-push-token: 1` (or `input-push-channel`) to receive an update token.
- Tokens:
  - `pushToStartTokenUpdates` (17.2+) can deliver a start token before the app starts a local activity.
  - Per-activity `pushTokenUpdates` (16.1+); invalidate superseded server-side tokens.
- Broadcast notifications update activities but cannot start them.
- Unset priority defaults to 10 and counts toward the hourly budget.
- `NSSupportsLiveActivitiesFrequentUpdates` exists for high-frequency cases.

**Libraries (F).**
- `@parse/node-apn` 8.1.0 (2026-04-12):
  - Supports `pushType = "liveactivity"`, channel management and broadcast.
  - `engines.node` is `20 || 22 || 24`, which does not include Node 26.
  - Depends on `node-forge` and `jsonwebtoken`.
- `apns2` 12.2.0 (2025-05-21): undici + fast-jwt, no Live Activity docs.

**Recommendation (O).** A ~150-line `packages/push` APNs client.
- One `node:http2` session per environment.
- ES256 JWT signed with `crypto.sign('sha256', …, { dsaEncoding: 'ieee-p1363' })`, cached for about 30 minutes.
- Headers: `apns-push-type`, `apns-topic`, `apns-priority`, `apns-expiration`, `apns-collapse-id = decision_id`.
- Map `410 Unregistered`/`BadDeviceToken` to revoking the device or activity token.
- Retry 429/5xx with backoff.
- Feed it from the existing outbox (plan §9).
- Tables:
  - `push_devices`: account, owner, platform, APNs token, environment, app version, revoked_at.
  - `live_activity_tokens`: device, kind start|update, activity id, token, superseded_at.
- Test with Apple's Push Notifications Console and the documented `curl --http2` recipe.

---

## 5. Postgres 18 at managed providers (EU deployment on Fly.io)

| Provider | Postgres 18 today | Pooler and `LISTEN/NOTIFY` | EU | Notes |
|---|---|---|---|---|
| **PlanetScale Postgres** | **Yes: 17.11 and 18.6; new databases default to latest** (F) | Local PgBouncer on 6432 is **transaction mode only**; "LISTEN/NOTIFY, temporary tables, session-level advisory locks … use a direct connection" on 5432 (S, PlanetScale docs via search; compatibility page F: LISTEN/NOTIFY "Full support") | AWS eu-central-1 Frankfurt, eu-west-1, eu-west-2; GCP europe-west1/4 (S) | No in-place major upgrades (F). PITR default 2 days, backups every 12 h (S). No superuser (F). Logical replication as source or target (F). PS-5 $5, $15 HA; PS-10 arm $10, $30 HA (us-east-1 prices) (F) |
| **Neon** | **Yes, GA** ("Postgres 18 is now generally available on Neon", changelog 2026-05-01) (F) | PgBouncer `pool_mode=transaction`; `LISTEN/NOTIFY` "Not supported with pooled connections"; use the non-`-pooler` host (F) | aws eu-central-1 etc. (U) | Scale-to-zero conflicts with an always-on listener; great for CI branches |
| **Fly Managed Postgres** | **No: `--pg-major-version` "Supported versions are 16 and 17. (default 16)"** (F) | PgBouncer **session mode by default**, where LISTEN works. In transaction mode "LISTEN/NOTIFY doesn't work"; the direct URL `direct.<cluster>.flympg.net` "bypasses PgBouncer. Use this for … LISTEN/NOTIFY" (F) | MPG in ams, fra, lhr; not arn or cdg (F) | Basic $38/mo with HA; "Security patches and version upgrades" are still listed as under development (F). MPGv2 GA announced 2026-07-20 (F) |
| **Supabase** | **No evidence of PG 18 on hosted**; upgrade docs mention 15 and 17 only. The PG 18 tracking discussion's latest maintainer word (2026-05-04): "not very soon, but eventually in 2026" (F) | Supavisor session mode (5432) supports LISTEN; transaction mode (6543) does not (S) | Yes | Would not use its auth or realtime layers |

**Default recommendation (O).** Use **PlanetScale Postgres 18, HA (PS-10 arm64 or larger), in AWS `eu-central-1`**, with `apps/api` on Fly in **`fra`**. It is the only option that is PG 18 GA, always-on with HA replicas, PITR-capable, in Frankfurt next to Fly `fra`, and cheap at the start.
- Route request traffic through PgBouncer (6432; `SET LOCAL` is fine for RLS).
- Give each API instance one **direct 5432 connection for `LISTEN`**. Treat NOTIFY as a hint: on reconnect, re-`LISTEN` and catch up from cursors, because PlanetScale restarts drop direct connections.
- Run Docker PG 18 locally, and Neon PG 18 branches or Docker in CI.
- **Fallback:** Fly MPG in `fra` (private network, session-mode pooler), if measured cross-provider latency or egress is bad and PG 17 is acceptable. That means losing `uuidv7()` and `RETURNING OLD/NEW`, or shimming them.

---

## 6. Architecture sketch (O)

```text
packages/shared/ops/*.ts   defineOperation({ name, kind, input, output, errors, scope,
                                             http: { method, path }, idempotent, revisioned })
packages/<owner>/          implementations: (ctx: AuthContext, input) => Result
apps/api
  adapters/trpc.ts         registry -> tRPC router (web only; cookie session)
  adapters/http.ts         registry -> Fastify /v1 routes (zod type provider; bearer or cookie)
                           Idempotency-Key header; If-Match: "<revision>" -> 412 on stale
  adapters/streams.ts      streamScope(ctx, scope, afterSeq, signal) -> AsyncIterable<{seq, event}>
                           tRPC subscription: yield tracked(String(seq), event)
                           GET /v1/streams/{scope}/{id} (text/event-stream): id: seq, event: <kind>,
                           data: <json>, ": hb" every 20 s; Last-Event-ID or ?after= ; 409 "reset"
  openapi.json (3.1)       generated in CI; breaking-change diff gate; Swift client regenerated from it
apps/ios (XcodeGen)        VelticKit (generated client + middleware + SSE reconnect + stores)
```

Contract tests:
- Enumerate every registry operation and assert it is exposed on both adapters with identical auth.
- Run the plan's foreign-user negative test on **both** transports and on both stream transports.

---

## 7. Risks

1. **Adapter drift** between tRPC and `/v1`. Mitigation: both are generated from the registry, plus enumeration contract tests and foreign-user tests per transport.
2. **Two stream transports** (WebSocket for the web, SSE for native). Mitigation: one generator with transport-only framing, and a single revocation registry covering both.
3. **Swift codegen quality from zod 4 JSON Schema (U).**
   - Discriminated unions may come out as `oneOf` without a `discriminator`; nullable `anyOf` and `$defs` may also cause trouble.
   - If so, post-process the document (add discriminator mappings) or hand-write a few Swift event enums.
4. **OpenAPI version skew.** Swift wants 3.1 (3.2 is preliminary). Oxide's Progenitor for Rust is "OpenAPI 3.0.x" only (F). Emit 3.1, plus a 3.0.3 variant if the Rust daemon uses Progenitor, or hand-write its few calls.
5. **Better Auth security trajectory.** Pin exact versions and enable only these plugins: bearer, passkey, email-OTP, one-time-token, device-authorization (CLI), and Apple if needed. Keep the DIY fallback (SimpleWebAuthn + own sessions).
6. **Native passkey edge cases:**
   - the Origin header and cookie requirement;
   - RP ID and AASA set up correctly;
   - base64url encoding of the ASAuthorization fields (S: SimpleWebAuthn #411).
7. **iOS suspension.** No live socket in the background, so delivery relies on APNs. Live Activity pushes at priority 10 are budgeted and can be throttled.
8. **PlanetScale:**
   - no in-place major upgrade;
   - direct LISTEN connections drop on restarts;
   - transaction pooling and prepared statements (U: whether PlanetScale's PgBouncer enables `max_prepared_statements`);
   - cross-provider latency and egress from Fly (U: measure).
9. **Opportunity cost if oRPC 2 GA lands soon** and the two-adapter glue looks redundant. Mitigation: an adapter swap behind the registry.
10. **`@trpc/openapi` may mature**, but its TS < 7 peer and lack of streams make it irrelevant for now.
11. **App Store rules (4.8, 5.1.1(v))** if GitHub sign-in or sign-up appears in the iOS app.
12. **Fly proxy** idle timeout and backpressure resets: heartbeat ≤ 25 s, and clients always resume.

---

## 8. Proposed Phase 0 spike to evaluate the recommendations (about 3–4 focused days)

**Build.**
1. Registry with three operations: `task.move` (mutation, idempotency key + `If-Match`), `agent.answerQuestion` (mutation) and `workspace.get` (query).
2. Two streams: project board events and owner agent events.
3. Both adapters on one Fastify 5 server.
4. `openapi.json` 3.1 generated in CI, with a breaking-change diff check (for example `oasdiff`).
5. iOS: `VelticKit` generated by swift-openapi-generator 1.14 (CLI mode) and a SwiftUI screen that does the following:
   - signs in with a **passkey** (Better Auth 1.7.7 + bearer) and with **GitHub via ASWebAuthenticationSession** (one-time token + PKCE);
   - lists tasks;
   - answers a question;
   - follows the agent stream over **SSE** with `Last-Event-ID` resume across backgrounding and airplane mode.
6. Revocation: delete the session from the web settings page. Measure that the iOS SSE stream and the web WebSocket both close in under 1 s, and that a later request returns 401.
7. Direct APNs sender, as a token-based client: an alert with a text-reply action, then a Live Activity **push-to-start** and update on a provisioned test device, including a 410 path.
8. Fly `fra` to PlanetScale `eu-central-1`:
   - p50/p99 for a three-statement transaction through PgBouncer;
   - `LISTEN` on the direct connection surviving a forced restart (re-LISTEN + cursor catch-up);
   - outbound transfer cost per GB.

**Reconsider the recommendation if any of these happens:**
- The generated Swift types for the event union or error envelope are unusable, and a small document post-processor can't fix them. Then hand-write the Swift models, or switch the public adapter to oRPC if it has reached GA.
- Adding one operation requires touching more than the registry entry, its implementation and tests (that is, the adapter glue isn't truly generic). Then evaluate oRPC 2 (or 1.x with a planned migration) as the single adapter.
- tRPC 11 on TypeScript 7 with registry-generated routers has unacceptable type-check time or inference failures. Then oRPC contract-first, or a registry-derived typed client over `/v1` for the web too.
- The native passkey flow can't pass Better Auth's origin/CSRF checks without disabling them globally. Then own passkey endpoints with SimpleWebAuthn under Veltic sessions.
- Fly to PlanetScale p99 per query exceeds roughly 10 ms, or egress is material. Then Fly MPG `fra` (accepting PG 17), or move the API next to the database.
- SSE through Fly's proxy over HTTP/2 to iOS is unreliable (unexplained resets with heartbeats in place). Then use a `NetworkConnection` WebSocket for native, speaking a small Veltic stream protocol (documented separately, for example in AsyncAPI).

---

## 9. Suggested plan edits (not applied; the repo was not modified)

- **§3:** replace the `apps/mobile` row with `apps/ios`: "SwiftUI companion (iOS 26+): Needs you, agents, phone review, notifications with actions, Live Activities; generated `/v1` client in `VelticKit`".
- **§3:** amend `apps/api` to "Fastify 5 with tRPC 11 for the web app and a versioned `/v1` HTTP API with an OpenAPI 3.1 document for native, CLI and MCP clients, both generated from the operation registry".
- **§9:** replace "The companion ships as an Expo (React Native) app … shares … tRPC types" with the native app, `/v1` + SSE, the APNs direct sender and the Live Activity token tables. Note that "One WebSocket per tab" applies to browsers; native clients use resumable SSE streams.
- **§12 Companion track:** replace "Scaffold `apps/mobile` with Expo" with "Scaffold `apps/ios` with XcodeGen + VelticKit against the mock `/v1` server".
- **§13:** add the spike items above. Replace "Expo notification actions when the app has been terminated" with the native equivalent.
- **§14:** close "EAS cloud builds and EAS Update versus local builds" (no longer applicable). Add "oRPC 2 at GA: re-evaluate as the single adapter".

---

## 10. Unverified or to confirm

- oRPC 2.0 GA date (none published); how oRPC represents event streams in a 3.1 (downgraded) document; whether oRPC WebSocket event iterators resume with `lastEventId`.
- Swift generator output for zod 4 `draft-2020-12` schemas (discriminated unions, nullable, `$defs`, `const`).
- Fly proxy default ALPN/HTTP/2 to clients for `http_service` (the docs show `alpn = ["h2","http/1.1"]` as an option, with no stated default); the 60 s idle default (staff forum posts only).
- iOS native WebAuthn origin `https://<rpID>` (forums and vendor blogs, no Apple doc page).
- PlanetScale PgBouncer prepared-statement support; eu-central-1 pricing; PITR details (search summary of PlanetScale docs, not fetched directly).
- Neon EU region list.
- Fly to PlanetScale latency and egress cost.
- Whether external TestFlight (Beta App Review) applies 4.8 strictly to a sign-in-only app.
- `@fastify/sse` maturity (0.6.1); hand-written SSE framing is the fallback.

---

## 11. Sources (all accessed 2026-10-10)

Registries and APIs:
- https://registry.npmjs.org/ : `@trpc/server`, `@trpc/tanstack-react-query`, `@trpc/openapi`, `trpc-to-openapi`, `@orpc/server`, `@orpc/openapi`, `@orpc/tanstack-query`, `@orpc/contract`, `fastify`, `fastify-type-provider-zod`, `@fastify/swagger`, `@fastify/websocket`, `@fastify/sse`, `fastify-sse-v2`, `openapi-fetch`, `openapi-react-query`, `@hey-api/openapi-ts`, `@connectrpc/connect`, `@connectrpc/connect-fastify`, `@connectrpc/connect-query`, `@ts-rest/core`, `@hono/zod-openapi`, `hono`, `@typespec/compiler`, `@effect/platform`, `zod`, `better-auth`, `@better-auth/passkey`, `@better-auth/expo`, `@better-auth/oauth-provider`, `@better-auth/core`, `@parse/node-apn`, `apns2`, `@modelcontextprotocol/server`, `@modelcontextprotocol/fastify`, `@modelcontextprotocol/sdk`
- https://api.npmjs.org/downloads/point/last-week/<pkg> (window 2026-10-02..2026-10-08)
- https://api.github.com/repos/<repo>/releases and /security-advisories: apple/swift-openapi-generator, apple/swift-openapi-runtime, apple/swift-openapi-urlsession, yonaskolb/XcodeGen, tuist/tuist, middleapi/orpc, trpc/trpc, connectrpc/connect-swift, better-auth/better-auth, hey-api/hey-api
- Package source read from tarballs: better-auth 1.7.7 (`dist/api/middlewares/origin-check.mjs`, `dist/plugins/bearer/index.mjs`, `dist/db/with-hooks.mjs`, `dist/db/internal-adapter.mjs`), @better-auth/passkey 1.7.7, @better-auth/expo 1.7.7

tRPC and oRPC:
- https://trpc.io/docs/openapi ; https://trpc.io/docs/rpc ; https://trpc.io/docs/server/subscriptions ; https://trpc.io/docs/server/websockets ; https://github.com/trpc/trpc/discussions/7239
- https://github.com/mcampa/trpc-to-openapi
- https://github.com/middleapi/orpc/releases ; https://github.com/middleapi/orpc/discussions/1293 ; https://orpc.dev/docs/migrations/from-v1 ; https://orpc.dev/docs/event-iterator ; https://orpc.dev/docs/client/event-iterator ; https://orpc.dev/docs/openapi/getting-started ; https://orpc.dev/docs/openapi/specification ; https://orpc.dev/docs/adapters/websocket ; https://orpc.dev/docs/adapters/fastify ; https://orpc.dev/docs/integrations/tanstack-query ; https://orpc.dev/docs/openapi/integrations/trpc ; https://v1.orpc.dev/ (HTTP 200 probe)

OpenAPI tooling:
- https://github.com/turkerdev/fastify-type-provider-zod ; https://github.com/fastify/fastify-swagger ; https://github.com/fastify/sse
- https://openapi-ts.dev/openapi-react-query/ ; https://heyapi.dev/openapi-ts/plugins/tanstack-query (via search) ; https://github.com/hey-api/hey-api/pull/4378 (via search)
- https://connectrpc.com/docs/web/getting-started/ ; https://github.com/connectrpc/connect-swift
- https://github.com/oxidecomputer/progenitor ; https://github.com/modelcontextprotocol/typescript-sdk
- https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/

Swift and Apple:
- https://github.com/apple/swift-openapi-generator (README, Examples/) ; https://github.com/apple/swift-openapi-generator/blob/main/Sources/swift-openapi-generator/Documentation.docc/Proposals/SOAR-0010.md ; https://github.com/apple/swift-openapi-urlsession ; raw Examples/auth-client-middleware-example/.../AuthenticationClientMiddleware.swift
- https://developer.apple.com/documentation/technotes/tn3151-choosing-the-right-networking-api ; https://developer.apple.com/library/archive/technotes/tn2277/_index.html ; https://developer.apple.com/forums/thread/716118
- https://developer.apple.com/documentation/network/networkconnection ; .../network/websocket ; .../foundation/urlsessionwebsockettask
- https://developer.apple.com/documentation/authenticationservices/aswebauthenticationsession ; .../callback ; .../callback/https(host:path:) ; .../asauthorizationplatformpublickeycredentialprovider ; .../supporting-passkeys ; .../connecting-to-a-service-with-passkeys
- https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns ; https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications ; .../activitykit/activity/pushtostarttokenupdates ; .../pushtokenupdates-swift.property ; .../activitykit/pushtype/channel(_:) ; .../observation ; .../swiftdata
- https://developer.apple.com/support/app-store/ ; https://developer.apple.com/app-store/review/guidelines/ ; https://developer.apple.com/news/upcoming-requirements/ (via search)
- https://developer.apple.com/videos/play/wwdc2026/8013/ ; https://developer.apple.com/xcode/whats-new/
- https://github.com/yonaskolb/XcodeGen (releases) ; https://github.com/tuist/tuist
- https://github.com/MasterKale/SimpleWebAuthn/discussions/411 and https://www.corbado.com/blog/webauthn-origin-validation-native-apps (secondary, via search)

Auth:
- https://www.better-auth.com/docs/plugins/bearer ; /plugins/jwt ; /plugins/passkey ; /plugins/oauth-provider ; /plugins/one-time-token ; /authentication/apple ; /integrations/expo
- https://github.com/better-auth/better-auth/issues/3220 ; https://github.com/ouwargui/BetterAuthSwift (via search)

Postgres and hosting:
- https://planetscale.com/docs/postgres/postgres-compatibility ; https://planetscale.com/docs/postgres/cluster-configuration/versions ; https://planetscale.com/pricing ; https://planetscale.com/docs/postgres/connecting/pgbouncer, /docs/plans/regions, /docs/postgres/backups/point-in-time-recovery (via search)
- https://neon.com/docs/connect/connection-pooling ; https://neon.com/docs/changelog/2026-05-01 ; https://neon.com/docs/postgresql/postgres-version-policy (via search)
- https://docs.fly.io/mpg ; https://docs.fly.io/flyctl/cmd/fly_mpg_create ; https://docs.fly.io/mpg/client-configuration ; https://docs.fly.io/mpg/cluster-configuration ; https://docs.fly.io/reference/regions ; https://docs.fly.io/reference/configuration ; https://community.fly.io/t/mpgv2-new-regions-and-ga/28321 ; Fly community idle-timeout threads (via search)
- https://github.com/orgs/supabase/discussions/42681 ; https://supabase.com/docs/guides/platform/upgrading ; Supavisor docs (via search)
