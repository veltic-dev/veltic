# Mobile app, customisation, polish skills and the implementation stack

Researched 2026-10-10 for five founder requests:
- revisit the mobile app and match the desktop's features;
- find the best way to dogfood it without the App Store;
- deepen customisation, with Ask Veltic able to customise Veltic;
- find UI skills worth using for final polish passes;
- analyse in depth which stack to implement with.

This note is the summary. The full reports, with every source and its check date, are in [`2026-10-10/`](2026-10-10/):
- [mobile-app.md](2026-10-10/mobile-app.md): dogfooding, mobile technology and competitor apps.
- [customisation.md](2026-10-10/customisation.md): what makes a tool feel like yours, and AI-assisted customisation.
- [ui-skills.md](2026-10-10/ui-skills.md): agent skills for polish passes.
- [stack-app.md](2026-10-10/stack-app.md): the product application stack, layer by layer.
- [stack-infra.md](2026-10-10/stack-infra.md): execution infrastructure.

All provider, store, price and version observations below are the research snapshot of 2026-10-10, not current guarantees. Each report marks what it could not verify. A shared web-search budget ran out during the research, so some late items rest on directly fetched primary pages only. This is evidence, not direction: the decisions taken from it live in `PRODUCT.md`, `DESIGN.md` and `IMPLEMENTATION_PLAN.md`.

## 1. Dogfooding the mobile app

> **Superseded the same day:** the native SwiftUI direction replaced the Expo recommendation. Its API analysis is in [api-native-ios.md](2026-10-10/api-native-ios.md). The distribution comparisons below remain dated evidence and require rechecking before use.

This research compared Xcode Personal Team development signing with the paid Apple Developer Program for testing notification and distribution capabilities.

**Free Apple ID (Xcode Personal Team)**
- Limits: 10 App IDs and 3 devices per 7 days, and 3 apps per device.
- Every install expires after 7 days, so you rebuild and reinstall weekly.
- Apple's capability table excludes Push Notifications, Time Sensitive notifications, Associated Domains, Sign in with Apple, Siri, App Attest and iCloud.
- The companion's core loop (a question arrives, you answer it) therefore can't be tested. A free account shows how the UI feels and nothing more.

**Paid program**
- TestFlight internal testing: up to 100 team members, no Beta App Review, and a build is usable once Apple finishes processing it. Builds expire after 90 days.
- Ad hoc and development builds: 100 devices per device type per year.
- Ad hoc profile lifetime is disputed. It has traditionally been 12 months, but an Apple engineer wrote "90 days" in August 2025. Check the expiry date on your own profile.

**From Linux, with no Mac at all**
- Expo's EAS Build compiles iOS apps in the cloud. The free tier gives 15 iOS builds a month; Starter is $19 a month.
- `eas device:create` registers a phone, and a development build installs from a QR code.
- Metro, the JavaScript server for the app, runs on Arch.
- `npx testflight` uploads a build to TestFlight.
- A Mac is needed only to debug the Swift parts: widgets, Live Activities and App Intents.

**Sideloading** (AltStore, SideStore, AltStore PAL, EU web distribution) isn't worth it:
- The free-certificate stores share the 7-day, 3-app, no-push limits.
- PAL still needs the paid account and Apple notarization.

**Android** is easy: install the APK with `adb`, or use Play internal testing.

**A home-screen web app (PWA) on iOS** is the zero-install fallback, with limits:
- Web Push works only once the page is added to the Home Screen.
- Notifications can't carry action buttons in iOS Safari through 27.2, so you can't answer from the notification.

**Superseded recommendation:** build the app with Expo (React Native).
1. Use TestFlight internal testing as the daily install.
2. Ship JavaScript updates over the air with EAS Update.
3. Use Xcode only for the Swift extensions.

The superseded Expo proposal used a registered development device and a local Metro server on Linux. Account and distribution prerequisites depend on which capabilities the test needs.

## 2. Mobile technology and features

**Original Expo / React Native comparison (superseded by native SwiftUI; SDK versions as researched):**
- **Shared code:** the zod schemas and tRPC types come straight from the pnpm monorepo.
- **Notifications:** they can carry a text reply.
- **Live Activities and widgets:** `expo-widgets` has been stable since SDK 56. Its buttons can't call the API, so those actions need a small Swift App Intent.
- **Android:** Live Updates need a small Kotlin module.
- **Reused web views:** the terminal and diff views can run the web components inside a web view.

**Alternatives:**
- Capacitor and Tauri lose on native features; Tauri has no remote push.
- Native Swift plus Kotlin means two codebases and needs a Mac.

**Competitors in October 2026:**
- Codex has a priority view, a Live Activity and Lock Screen widgets showing remaining usage.
- Cursor on iOS has Live Activities, voice and PR merge.
- GitHub Mobile has Live Activities and Android 16 Live Updates.
- Linear lets you tap a diff line to steer an agent.
- No major vendor documents answering or approving from the notification itself. Doing that safely is a differentiator: the action must check the question's revision, and an out-of-date one sends you into the app.
- The common complaint across these apps is a dropped laptop-hosted connection and stale state, which Veltic's cloud workspaces avoid.

**Desktop only:** large reviews, discarding or deleting data, and terminal write access.

**What the companion mockup now shows:**
- Tabs for Home, Agents, Projects and You, with a centre button to ask or start.
- Starting an agent from the phone.
- Four agent views: progress, changes with diff-line steering, preview, and read-only terminals.
- Reviewing on the phone, where merge requires passing checks, an unchanged head and Face ID or a passcode.
- Light boards per project.
- Notification rules, and the native concepts: the answer-from-notification lock screen, a Live Activity, widgets and Control Center.

## 3. Customisation and Ask Veltic

**What makes a tool feel like yours,** roughly in order of evidence:
1. **Attention:** what interrupts you, where and when.
2. **Identity:** your colours and fonts, and telling projects apart.
3. **Personal views over shared structure.**
4. **Keys and quick actions.**
5. **Defaults.**
6. **The assistant's voice,** kept as editable text rather than a persona.

Fewer than 5% of users change any setting, but programmers and designers change 40–80%, so depth suits Veltic's builders. Loved tools take a few inputs and generate the rest: Linear builds a theme from 3 inputs, Telegram from one accent. They also share setups as a link or code.

**AI-assisted customisation is trusted when:**
- The assistant fills values in a typed schema and never writes free-form config.
- Preview has no side effects, and Apply is a separate explicit step.
- Scope is stated plainly, with one-click undo and a history.
- The assistant never touches permissions, spending, sharing or its own approval rules.

The 2025 incidents were all assistants rewriting their own configuration after reading injected text: the Copilot "YOLO mode" CVE, Cursor's CurXecute and MCPoison, Claude Code's project-settings CVEs, and Amp. Even a manipulated Ask Veltic must only be able to produce a card the user approves, within the user's own permissions.

**Built into the mockup:**
- **One typed settings list.** Settings, the six setups, Ask Veltic and the change history all use it.
- **Appearance:**
  - your own colour, with lightness pinned in OKLCH per theme and the contrast shown;
  - Neutral, Warm, Cool and Pure backgrounds;
  - interface and code fonts, corners and text size.
- **Layout:**
  - Home sections can be shown, hidden and ordered; Needs you always stays.
  - Sidebar items can be hidden; hidden pages stay one ⌘K away.
- **Keys and commands:** G then a letter, and saved ⌘K commands.
- **Notifications:** one set of rules for the browser and phone, plus a daily brief and a weekly recap that show their cost.
- **Ask Veltic:**
  - It proposes a "Change your setup" card with each value's before and after, a live preview, Apply, and Undo.
  - It refuses or hands off anything touching teammates, organization settings, spending, approvals, hidden cost or privacy signals, or lock-screen detail.
  - It asks whether you mean Veltic or the app you're building.

**Deliberately not built:**
- custom CSS, scripts or plugins;
- token-level theme editors;
- paid cosmetics, or renaming Ask Veltic;
- hidden "learned" personalisation;
- anything that hides cost, attention or privacy signals.

**Later candidates:**
- profiles that switch on a schedule;
- saved board views;
- named workspace layouts;
- exporting your setup, never including keys, limits or other people's data;
- project setup kits that members adopt item by item;
- an editable "what Ask knows about you" page.

## 4. UI polish skills

**Adopt for final polish passes, after founder approval and pinned to an exact commit:**
- **Jakub Krehel's interface skills** (`jakubkrehel/skills`, MIT, commit `d574cc8a`):
  - Use `better-interface` and its six domain skills, plus `interface-review` as the reviewer.
  - It defers to the project's own design documents on taste.
  - Every finding needs a file:line or a screenshot, or it is marked "Not verified".
  - It is read-only by default.
- **Emil Kowalski's `review-animations`** (`emilkowalski/skills`, MIT, commit `e8a175de`) as the motion check.
- **`@axe-core/playwright`** inside the screenshot script for accessibility. It is a dev dependency and needs install approval.
- **impeccable `polish`** stays the fixer, with `DESIGN.md` deciding any conflict.

**Skip:**
- Anthropic's `frontend-design`, `taste-skill` and `ui-ux-pro-max`: they push a new look.
- OneRedOak's design-review agent: stale.
- Rams: commercial, and installs via `curl | bash`.
- The Figma MCP: there are no Figma files.

**Later, once `apps/web` exists:** the shadcn skill and Vercel's interface guidelines, both pinned. Don't use `npx skills add`: it sends usage data unless disabled.

**Repo observations on 2026-10-10, not a current status report:**
- **Claude Code sees no repo skill.** `.claude/skills/` has never existed in git, although `CLAUDE.md` describes it.
- **The vendored impeccable is old.** It matches upstream `d0c934c03b` from 2026-06-08; the current release is v4.5.2 (`d631a882`), which cuts false positives sharply. Update it as its own reviewed change:
  - set `stalenessCheck: false`;
  - don't set `OPENAI_API_KEY`;
  - never let it rewrite `PRODUCT.md` or `DESIGN.md`.

**Polish procedure:**
1. Capture screenshots at 320, 390, 768, 1024, 1280 and 1440 px in both themes, running axe and an overflow check on each.
2. Review with `better-interface` and `review-animations`, read-only.
3. Check every finding against `DESIGN.md`, and turn real taste conflicts into one-line questions for the founder.
4. Fix in one batch.
5. Re-capture and re-review once, then run the suite.

## 5. Implementation stack

**The plan's shape holds:**
- pnpm, strict TypeScript;
- React with Vite, TanStack Router and Query;
- Tailwind with shadcn/ui;
- Fastify with tRPC;
- Drizzle on Postgres;
- a Postgres operation ledger.

**Recommended changes and additions, with versions checked on 2026-10-10:**
- **Versions:** Node 26 LTS (from 28 October), TypeScript 7, Vite 8, React 19.3 with React Compiler, **Postgres 18 instead of 16**, Vitest 5, Playwright 1.64. Pin pnpm 11 exactly, with supply-chain settings.
- **Linting and formatting:** Oxlint (type-aware) for linting and Prettier for formatting. No task runner yet.
- **Components:** shadcn/ui on **Base UI**, its default since July 2026. Build the ⌘K palette on Base UI Autocomplete, because `cmdk` has had no release since March 2025.
- **Workspace pieces:** xterm.js 6 for terminals, @pierre/diffs for diffs and code, Streamdown for streamed markdown, vite-plugin-pwa, and React's `<ViewTransition>` for most motion.
- **No client sync engine for the MVP:**
  - Electric Cloud is winding down after joining Databricks, and Instant Cloud is shutting down.
  - LiveStore and Jazz are not yet stable.
  - Zero is the candidate to revisit for the shared board later.
- **One operation registry under the API:**
  - Each product operation is written once with shared zod schemas, the caller's authorization context, an idempotency key, an expected revision and a ledger entry.
  - tRPC, Ask Veltic's tools and any later MCP or REST surface call into it.
  - Ask Veltic runs on AI SDK 7 against Veltic's gateway, with approval as a Veltic operation.
- **Realtime:**
  - One WebSocket per tab, with per-scope sequence cursors so a reconnect resumes where it left off.
  - A revocation registry closes live sockets and terminals within a second of access ending.
  - Server-sent events aren't the default: without HTTP/2, browsers allow only six such connections per site across all tabs.
- **Authorization:** in application code, with row-level security as a second layer on owner-private tables, and a generated "foreign user" test for every operation.
- **Auth:** Better Auth core with only the plugins in use.
  - It is the only candidate that also works for full self-host.
  - It had about ten advisories between June and September 2026, several High or Critical in plugins Veltic won't use.
  - Pin versions and track advisories.
- **Billing:** Veltic's own ledger is the cap and the live balance; Stripe Checkout only collects payment. Stripe now sends usage billing to Metronome, and its basic credits can be overspent within a billing cycle.
- **Sandboxes:** keep Fly Machines first, and compare against Fly Sprites and E2B. Drop Daytona: its core went closed-source in June 2026.
  - Fly filters egress only by port and protocol, so default-deny egress must be enforced inside each workspace VM by a Rust `veltic-agent`. The same agent runs everywhere, including Veltic Host.
  - Fly volumes are single-host and their snapshots aren't backups. Durability comes from WIP commits, database WAL and transcripts in object storage: the same mechanism as Veltic Host's cloud copy.
- **Private Git:**
  - Reproduced locally with git 2.55: Git protocol v2 serves any stored object by its hash even when its ref is hidden, and a shared alternates pool leaks objects.
  - So use one published repository per repository, plus one private repository per workspace and repository that borrows only from the published one.
  - Serve it over Smart HTTP behind Veltic's own authorization, with review snapshots built on the server.
- **Durable work:** keep the Postgres ledger with reconcilers and pg-boss. If that's outgrown, evaluate DBOS Transact first, then Temporal. Restate is BSL-licensed and adds a second store.
- **Harnesses:**
  - Native adapters for Codex app-server, Claude Code and the Copilot SDK.
  - Agent Client Protocol (ACP) for Cursor and the other tools.
  - One `veltic-mcp` server whose `ask_user` never blocks.
- **Gateway:** pin each model's route with `provider.only` and `allow_fallbacks: false`. `provider.order` turns off sticky cache routing.
- **Previews:** move off `*.preview.veltic.dev`, which is same-site with the app.
  - Use a separate registrable domain on the Public Suffix List, behind a Rust edge.
  - A one-time token is exchanged for a host-only cookie.
  - Revocation is live, by generation number.
- **Host daemon:** keep Rust, Tauri and iroh.
  - iroh is 1.x and licensed MIT OR Apache-2.0.
  - Run Veltic's own relays from day one.
  - On Windows, spike WSL containers (generally available since 2026-09-29).

**Historical policy questions** (sources and dated analysis in `stack-infra.md` §4.4):
- The Anthropic documentation reviewed on 2026-10-10 was read as requiring the official binary’s own authentication and inference path, with no platform-funded or intermediated end-user usage. The accepted boundary is now in `AGENTS.md` invariant 6 and `IMPLEMENTATION_PLAN.md` §6.1: official harnesses call their provider directly; Veltic’s own agent calls use the gateway. This resolves the gateway conflict identified in this earlier note.
- The research flagged uncertainty around headless subscription use and OpenRouter API resale. Those were integration review questions at that date, not legal conclusions or evidence that a provider approved Veltic’s deployment.
