# Veltic MVP mockups

The active interactive design. Shared projects, repositories and Kanban; private agent workspaces.

From the repository root:

```sh
pnpm preview:mockups
```

To try the surfaces that can call real models, put `FIREWORKS_API_KEY` (DeepSeek V4.1 Flash) and `TYPESAFE_API_KEY` (Jev) in a gitignored `.env.local` at the repository root and run:

```sh
pnpm preview:mockups:live
```

The keys stay in that local server process. Without keys, without the server or under test automation, everything stays scripted. **Prototype → About** shows which mode is on and can switch back to scripted replies.

Start page: `mockups-mvp/index.html` in this repository. With the server running, open **http://localhost:4180/mockups-mvp/**. No build step or external assets are required.

| View                          | Path                                    |
| ----------------------------- | --------------------------------------- |
| Projects and Needs you        | `index.html`                            |
| Mobile companion (phone app)  | `companion.html`                        |
| Companion agents / boards / you | `companion.html?view=agents`, `?view=projects`, `?view=you` |
| Companion agent and question  | `companion.html?id=csv-import`           |
| Companion native concepts     | `companion.html?view=device`             |
| Veltic Host (desktop app)    | `host.html`, `host.html?os=windows`      |
| Aldera project workspace      | `project.html?project=aldera`           |
| BugNest project workspace     | `project.html?project=bugnest`          |
| Native iOS / Android concept  | `agent.html?id=mobile-reader`           |
| Shared board                  | `project.html?project=lumen`            |
| Review dialog (deep link)     | `project.html?project=lumen&task=LUM-19` |
| Repositories                  | `repositories.html?project=lumen`       |
| Shared repository files       | `repository.html?repo=lumen-web`        |
| My agents                     | `agents.html`                           |
| Multi-repository agent        | `agent.html?id=email-signin`            |
| API agent near its limit      | `agent.html?id=auth-api`                |
| Agent waiting for an answer   | `agent.html?id=csv-import`              |

## New project · 2026-09-26

Click **New project** on the launcher or in the project switcher and describe what you want to build.

- Try "A booking page for a yoga studio": Full-stack app stays selected and the name becomes Yoga Studio. Create lands in the workspace, which sets itself up step by step and then offers suggested tasks and next steps in the chat.
- Try "Mockups for a habit tracker": Explore is suggested. The preview is a labelled static mockup, and the board shows an Explore stage chip.
- Paste `https://github.com/acme/storefront`: Bring a repository fills in the repository, imports it and asks one setup question about its missing database.
- Open **Change** in the summary line to pick where it runs, the agent and the spending limit.

The icon button beside the name, or **Project settings → General**, sets an icon or logo and a colour. They appear in the breadcrumb and as the browser-tab favicon. The task prefix there changes new task IDs. **Organization settings** set the organization logo, colour and URL.

With live AI on, Jev picks the starting point and icon, and DeepSeek suggests the name and description, drafts the tasks and writes the Explore mockup.

## Ask Veltic and Today · 2026-09-26

Type into **Ask Veltic** on the launcher, press **Tab** in ⌘K, or type a full sentence into ⌘K and press Enter.

- "What needs me?", "What did my agents do overnight?", "How is Auth API going?" or "What is Sarah working on?" (her agents stay private; you see her shared tasks).
- "Start an agent on LUM-24", "Tell email sign-in to add a loading state", "Answer CSV validation: ignore unknown columns", "Pause Auth API" or "Move LUM-25 to in progress" prepare a plan card. Approve it and watch it go from Pending to Done.
- "Merge LUM-19", "Raise the Auth API limit" or "Discard the email sign-in changes" take you to the existing dialog instead.
- In a project tab, answers are scoped to that project; click the scope chip to widen.

**Today** on the launcher shows the pinned projects (Lumen and Ferryman to start). Pin or unpin from a project row, and try **Open all in tabs**. The companion has an ask field at the top of Needs you.

With live AI on, Jev works out what you mean and DeepSeek writes the answers, so phrasing can be loose ("kick off something for the Kava reading list", "ship the Lumen filters thing").

## Instructions · 2026-09-26

- **Workspace (⋯) → Instructions → View** on Email sign-in shows every layer the agent receives. The organization's Required pnpm rule overrides lumen-web's stale `npm install` line, and Lumen's commit style overrides the organization default. Switch Claude Code, Codex or API model, and export as Markdown.
- **Project settings → Instructions** edits Lumen's shared rules. Add "Install packages with yarn." to see the conflict warning, save, then open History and restore an earlier version.
- **Account menu → Your instructions** shows two suggestions learned from your own work. Accept one, pick where it applies, or say never. Try adding a rule with a token such as `token=ghp_…` to see saving refused.
- In any agent chat, write a standing preference ("From now on, always add a loading state to async buttons.") and watch Veltic notice it.
- As Sarah, your personal rules are hidden and organization rules are read-only.

## Compute · 2026-09-26

- **Organization settings → Compute** shows which kinds of compute are allowed and your own targets.
- **A server you have:** copy the one-line install, try Simulate expiry and Get a new code, then Simulate running it and watch the checklist.
- **Fly.io:** pasting anything but the sample token is refused. Use sample token, pick a region and the A10 GPU size, then Check token.
- **Hetzner** creates a server with nothing inbound and can forget its token. **Your laptop** uses the `veltic` CLI.
- **Start agent → Where should this run?** Describe GPU work ("fine-tune an embedding model") to see a suggestion, or press Connect on an empty kind and come back to your draft.
- As the owner, untick Your machine and save to see it become Not allowed.

## Explore → Build · 2026-09-26

1. Create a project from "Mockups for a habit tracker with streaks and reminders". Explore drafts three screens.
2. On its board, press **Start building** (on a phone, it's in the strip under the tabs).
3. Choose a stack, publish the mockups, pick the screens and open questions, then review the brief. With live AI, DeepSeek writes the brief.
4. **Start building** creates habit-tracker-app with `docs/brief.md`, one task per screen with its exact mockup version, and Decision tasks.
5. The header now links to the pinned mockups. If a mockup changes later, its task shows Mockup changed and a side-by-side comparison.

## Mobile companion

Open **Mobile companion** from the launcher navigation, or go directly to **http://localhost:4180/mockups-mvp/companion.html** (best at phone width). It is the phone app concept, separate from Kava's native-app preview, and shares the same demo projects, private agents, spending and lifecycle state as the full mockups.

- **Home:** answer CSV validation's question inline or open Sarah's shared review. Filter by project; only your private decisions and authorized shared reviews appear.
- **Centre button:** ask Veltic, or start an agent with a prompt (the mic simulates dictation), model, target and limit.
- **Agents:** swipe a row to pause or answer. An agent has Progress, Changes (tap a changed line to ask about it), Preview and read-only Terminals. Queued instructions wait for an explicit run; Stop workspace confirms that compute stops while files and app data remain.
- **Review:** open Sarah's review, approve it, and merge once checks pass, after a simulated Face ID check. A moved base merges nothing.
- **Projects:** a light board per project; tap a task to move it or start your agent on it.
- **You:** notification rules, recaps, Face ID, haptics, Home layout, Get the app, and **On your iPhone** for the native concepts: answer from the lock screen, Live Activity, widgets and Control Center.
- **Bell:** choose notification categories, project subscriptions, quiet hours and lock-screen privacy. Preview notifications locally; no OS push or browser permission is connected.
- **Companion options → Demo scenarios:** try a question, limit, interrupted worker or completion on one of your agents. These change local demo state while keeping files/data.
- **Companion options → Simulate disconnection:** save an unsent draft, reload, reconnect and explicitly send it. Reconnect never automatically submits the draft. An outdated answer cannot answer a replacement question.

The full workspace remains the handoff for files, terminals, setup and detailed review. Preferences are per demo user; identity switching from the companion stays in the companion. Prototype data and drafts are local to this browser, with no actual cloud synchronization, installed PWA or native binary.

The technical research behind this direction is in [the October 2026 mobile app research](../docs/research/2026-10-10/mobile-app.md).

## Explore the expanded workflows

Start with **Try a workflow** on the launcher. Each example creates a separate private workspace and task, so you can repeat it with a different choice. The same entry is available from the **Prototype** label’s About dialog.

| Feature | Where to try it | Useful variations |
| --- | --- | --- |
| Complete change loop | Try a workflow → sign-in, import or filters | Choose an approach, build, inspect a failed check, fix, test the changed app and share for review |
| Repository setup and repair | Try setup, or Repository → Setup | Existing full-stack app, frontend starter or static site; missing config, missing database and build failure |
| Agent steering | Chat composer | Discuss without file changes, Plan before building, Build, Steer now, queue/run/cancel a later instruction |
| Instructions and context | Chat → Context; Project settings → Instructions | Personal notes, shared instructions, selected file references, screenshot/text attachments and captured context |
| Checkpoints and recovery | Workspace → Checkpoints | Compare and restore, keep current attempt, separately restore saved app data, lose connection or restart a worker |
| Review iterations | Share changes → task review | Named candidate checks, comments, request changes, selected feedback to the author, revised snapshot and reviewer resolution |
| Conflicts and partial merge | Task review; repository GitHub dialog | Newer main, private reconciliation, interrupted multi-repository merge and retry only remaining repositories |
| Preview feedback | Preview → Feedback; Share app → reports | Select an element, attach a screenshot, send to the owner’s agent or create a shared task |
| Stable tester versions | Share app → What will testers see? | Live changes or pinned version, separate tester data, explicit update, expiry, revoke and stop source workspace |
| Task collaboration | Board → task; Members | Discussion and attachments, repository scope, priority, dependency, invitation acceptance and removal |
| Selected patch handoffs | Working with… → Send handoff | Note-only or selected files, immutable comparison, accept, keep recipient edits or apply an overlapping patch |
| Costs and idle policy | Launcher → Account usage; workspace Usage | Model/compute/storage estimates, spending limit, active-work guard, idle simulation and separate tester hosting |
| Connections and export | Project settings → Connections; Repository → Export | Scoped sample connections, expired access, issue import, documentation handoff and a real download of published demo source |

Three longer walkthroughs:

1. **Sign-in and review:** Try sign-in → Email link or Email and password → Build this approach → inspect the failed validation → Fix and recheck. Try invalid and valid input in Preview. Share selected files to the task, switch to Sarah, request a correction, then return as Pawel and send that feedback to the agent. Publish a new snapshot; Sarah resolves the addressed thread and merges.
2. **Import and recovery:** Try import → Ignore extra columns or Reject the file. Build and test the wrong initial policy, then fix it. Preview sample or uploaded CSV rows and save valid customers. Save a checkpoint, add more records, stop/start or recover the worker, then compare restoring code alone with restoring saved app data too.
3. **Filters and testers:** Try filters → Across visits or This session only. Build, reproduce reset restoring the old filter, then fix. Share a pinned tester version and submit element feedback as a guest. Plan a new revision while the existing app stays available. Update the tester version explicitly; revoke its link to end access.

The previews respond to the selected scripted workflow; arbitrary chat text does not generate an arbitrary app. A focused file correction is available for review feedback outside the scripted corrections. Checks are simulated and belong to the selected snapshot; a new plan does not make failed code pass. File browsing itself remains read-only.

## Settings by scope

Open the account menu in the sidebar footer or topbar for **Organization settings**, **Personal preferences**, **Your usage** and **Demo tools**. The footer shows your name and organization; email and demo maintenance controls stay inside the menu.

- Organization settings: name, agent defaults, people/invitations and owner-only billing contact/usage alert.
- Project settings: use the gear in the project header for shared details/instructions, agent-default overrides, preview-sharing defaults, members and scoped setup/connections.
- Repository settings: use the gear beside the repository actions for metadata, your app setup and optional GitHub sync.
- Agent settings: **Workspace → Settings** for name, model, spending limit, mode, private context and runtime policy.
- Personal preferences: display name, code text size and reduced motion.

Try changing organization defaults, overriding one value for Lumen, then opening Start agent in Lumen and Ferryman. New agents use the resolved defaults; existing workspaces stay as they are. Project preview defaults similarly prefill only new links. Sarah can view organization defaults but only the owner can change them; her private preferences and workspaces stay separate. Unsaved settings drafts survive moving between sections during the current page session.

## Existing navigation and workspace controls

The launcher’s **Needs you** list contains questions, spending-limit pauses and teammate reviews. Board cards and project header chips open those same actions in context. Change task status through drag-and-drop or the task dialog.

In a workspace, switch Preview / Files / Changes and the named Agent / Web / API terminals. Pause the agent, stop an app service or stop the whole workspace independently. Discard saves a checkpoint before resetting working files; Delete removes the workspace and its app data and revokes its links. Previously shared snapshots stay on their tasks. Reaching the model spending limit pauses the agent while its app processes keep running.

Drag the conversation or terminal divider, or focus it and use arrow keys. Hide Chat, expand Terminals or reset the layout; preferences persist per developer and workspace. On a phone, use Chat / Preview / Files / Changes / Terminals. Share changes and usage remain in the Workspace menu. Forms, setup errors and review details use focused dialogs and expandable sections.

Open Aldera and BugNest in separate tabs to explore independent project context. Project/repository names, activity and file contents are fictional. Open **account menu → Demo tools** and switch to Sarah to see shared tasks without Pawel’s private agent workspace, transcript or direct preview. Connections and handoffs are same-owner and same-project.

Open **Kava → My agents → Native reader** for the retained native concept. Switch iOS / SwiftUI and Android / Kotlin Compose, read an article and save it. Native build controls are unconnected; no Swift/Kotlin compilation or device stream exists. Agents with native and web repositories expose both target types. Native device sharing is planned.

## Refinement pass · 2026-09-23

- Press **Enter** to send a chat message (**Shift+Enter** for a new line). New replies think, then stream in.
- Drag a board card: the target column highlights and the toast offers **Undo**. Click anywhere on a card to open it. Filters and search stay in the URL; press **/** to search.
- Open **Review LUM-19** from the launcher: the snapshot, checks and merge lead the dialog.
- **Start agent** puts the work on the left and how it runs on the right: the model, where it runs, the spending limit and what it costs. The model picker searches every model and groups it by how it is paid: your subscriptions (Pawel’s Claude Code is connected), Veltic AI with per-model prices, and your API keys. Connect Codex or add a sample OpenRouter key inside the picker without losing the draft. Connect SuperGrok and pick Grok 4.7 to see a plan that runs only on your own compute. Type “fix the typo in the sign-in label” to see a suggested model. Organization settings → Models turns labs and ways of paying on or off.
- Stop and start a workspace to see its start steps. Open **Workspace** (⋯) for the grouped menu.
- On the companion, answer CSV validation’s question straight from **Needs you**.
- The **Prototype** label next to the Veltic mark lists what is simulated.
- Press **⌘K** or **Ctrl+K** (or use **Search** in the sidebar) to jump to agents, tasks, projects and actions.
- **Account menu → Models and subscriptions** lists eight companies’ plans, each connected in place, and the default model for new agents. **API keys** accepts only sample keys, including one OpenRouter key for the whole catalog.
- The launcher's **Pick up where you left off** cards show each agent's live app or terminal. Pages glide between each other in a normal browser (not under test automation or reduced motion).

## Make it yours, roles and automations · 2026-10-09

- **Make it yours:** account menu → Light / Dark / System, or Personal preferences → **Appearance** for accent, contrast, density, project tints and a live preview. **Copy theme link** and open it in another browser profile to see the “Use this theme?” offer.
- **Where Veltic opens:** Personal preferences → Layout → Open Veltic to “The last project you used”, visit a project, then open `index.html` in a new tab. **Go to Home** in the notice returns to Home. **Show pinned projects** puts Today pins in the sidebar on Home and All my agents.
- **Agent roles:** Start agent → pick **Reviewer** under Start from. The model, limit and summary change; open Details or Clear. Start it, then use the role chip in the workspace header and View instructions to see the Role layer. Personal preferences → **Agent roles** → Customize a starter, or Import a sample Claude Code or Copilot file; Export shows each harness’s file.
- **Automations:** Start agent → When should it run? → On a schedule or When something happens. The template, Sample run and What this costs update, and the agent waits for its first run. On **Auth API**, the clock chip opens Schedule and triggers: Run now, Pause automation, Edit, Demo · simulate. View jumps to the run in the conversation.

## Make it yours with Ask Veltic · 2026-10-10

- **Describe it:** account menu → **Make it yours**, then try a chip such as “Make Veltic calmer at night”. Ask Veltic shows each setting's current and new value. **Preview** re-themes the page behind it, **Apply changes** keeps it, and **Undo** puts it back.
- **More to try:**
  - “Make a theme from my brand colour #FF5A1F”, which shows the contrast per theme;
  - “Only buzz my phone for blockers”, which replays the last 7 days;
  - “Hide the things I never use”;
  - “Add a command called Morning check”, then press Ctrl K;
  - “I want vim keys”, then press G then A;
  - “Create a reviewer role that’s strict about tests”.
- **Guardrails:** try “Change Sarah's theme to light”, “Turn off the org model policy”, “Stop asking me and just apply things” or “Make the sign-in page darker”.
- **By hand:** Make it yours has six setups and the change history. Appearance adds your own colour, backgrounds, fonts, corners and text size. Layout orders Home and trims the sidebar. Shortcuts holds G-key navigation and your ⌘K commands. Notifications holds quiet hours and recaps.

## Veltic Host · 2026-10-09

Open **http://localhost:4180/mockups-mvp/host.html**, the desktop app that turns your own computer into one of your hosts.

- **Connect this Mac** and keep “Move 3 of my running workspaces here”. The window shows CPU, memory, disk and network for Veltic beside other apps, each workspace with its processes, and the menu bar icon’s popover.
- Open **Email sign-in** in another tab, then **Pause hosting → Move 3 workspaces to Veltic Cloud** in the app. The workspace shows the move and then “Running on Veltic Cloud”; **Resume hosting** offers to move them back.
- **Simulate → Unplug power, Start a game, Make other apps busy, Close the lid** to see the rules in **When to pause** act: pause here, throttle, or ask before moving. **Reach the monthly limit** pauses moved workspaces on Veltic Cloud.
- Switch **Platform** to Windows, Linux or Server; each is its own device. **Devices** shows phone simulators on a Mac.
- In Veltic, **Organization settings → Compute** shows the host’s state; **Connect compute → Your laptop** now installs Veltic Host.

## Prototype limits and validation

Model names, capabilities, subscription availability and token prices are illustrative fixtures based on research dated 2026-10-09. They are not a current provider catalog or a Veltic pricing offer.

All agent work, checks, shell output, cloud operations, Git, GitHub, authentication, email, integrations and costs are local simulations. Connections accept sample values rather than real credentials. Export creates a real archive of the published demo files, excluding private working changes. Working previews, records, tasks and pending operations persist in this browser’s localStorage; session-only filters use sessionStorage. A pinned preview has its own copied tester data. Demo links require the same browser storage context and are not publicly hosted.

Confirmed **Demo tools → Reset demo** clears `veltic.mvp.v1` and `veltic.mvp.layouts.v1`. Existing saved demos upgrade without resetting prior work. The old suite retains its own state. Server-side privacy, real execution, durable cloud storage, metering and public hosting remain implementation work in the plan.

Run **`pnpm test:mockups`** for the baseline and workflow suites, including desktop/phone overflow and reload/recovery checks. `pnpm test:mockups:strict` runs the same suite. Canonical direction: `../PRODUCT.md`, `../DESIGN.md`, `../IMPLEMENTATION_PLAN.md`.

September 2026 additions: Infrastructure in organization/project/agent settings demonstrates managed, customer-cloud and connected-machine targets, enrollment, revocation/recovery, deployment topology and full self-hosted installation responsibilities. Personal preferences → Subscriptions and API keys separate official subscription coding tools from API accounts; Workspace → AI access & billing demonstrates source changes, quota pauses and explicitly capped paid fallback. Workspace → Explore delegation compares single-agent and bounded specialist scenarios with researched API prices, cold/warm context, compact/full transfer and immutable context receipts. Workspace → Catch up adds private retained decisions and readiness/recovery links. The companion surfaces AI/runner blockers. All connections, installations, migration, model work and prices in the product remain simulations; no credential entry or real provider calls.
