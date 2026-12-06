# Veltic design

Updated 2026-11-13. This is the current interaction and visual contract for `mockups-mvp/` and the app (`apps/web`). Product scope lives in `PRODUCT.md`, implementation in `IMPLEMENTATION_PLAN.md`.

## Direction

A calm place to manage projects and work with your agents. The user should understand the project, current task and next action without learning an agent control system first. Familiar repository, Kanban and IDE patterns handle the complexity.

The user explicitly confirmed **shared project + private workspaces**. A project shares tasks and published repositories. Agent workspaces belong to a developer. Cooperation between agents is explicit and normally within that owner’s project.

## Navigation and routes

**One project is one focused product workspace.** The account/company level is a launcher and membership/billing boundary. Inside a project, show its identity, **Board / Repositories / My agents**, and only the current developer’s agents in that project. Other project names, counts and activity stay out of the workspace until the user opens Switch project. The project name in the breadcrumb is the switcher: a small menu lists each project with its description, marks the current one, offers Open in a new tab, All projects and New project. The sidebar carries no project switcher, so it is identical on the launcher and inside a project: the Veltic mark and Prototype label, Search, then navigation. Each piece of information has one home: the sidebar navigates, the breadcrumb shows where the page lives (ancestors only: the organisation at the launcher level, `Lumen ⌄` on project pages, `Lumen ⌄ / Repositories` or `Lumen ⌄ / My agents` on detail pages) and switches the project, and the page header carries only the page (its title such as Board, one line of context such as "Shared with you and Sarah" or "Private to Pawel", and its actions). On desktop there is no in-page view tab row; on phones, where the sidebar is a hidden drawer, Board / Repositories / My agents tabs return as the view switcher and the breadcrumb shows only the project. Middle breadcrumb segments link to their list pages; on phones the breadcrumb shows only the switcher and the current page. All my agents is optional navigation at the launcher level.

The URL determines each tab’s project, repository and agent context. Opening BugNest must not retarget an Aldera tab. Include the project and current view in the browser title. New-agent forms opened inside a project keep that project fixed. A project can contain several repositories, apps and private agent workspaces without adding another mandatory grouping level. The board remains the default project view.

| Route in `mockups-mvp/`                     | Purpose                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| `index.html`                                | Needs you (questions, limits, reviews), all projects, continue your work   |
| `companion.html`                            | Phone app Home: Needs you first, ask, working now, Today pins              |
| `companion.html?view=agents\|projects\|you` | Agents, light shared boards, and You (notifications, Face ID, layout)      |
| `companion.html?id=csv-import`              | Agent: progress, changes with line steering, preview, read-only terminals  |
| `companion.html?view=device`                | Native-app concepts: answer from a notification, Live Activity, widgets    |
| `project.html?project=lumen`                | Shared Kanban, task details, status/assignee and review                    |
| `project.html?…&task=LUM-19`                | Opens that task’s dialog directly; used by review links                    |
| `repositories.html?project=lumen`           | Repositories and independent GitHub sync state                             |
| `repository.html?repo=lumen-web`            | Shared main branch, read-only files, GitHub connection                     |
| `agents.html` or `?project=lumen`           | Only the current developer’s agents                                        |
| `agent.html?id=email-signin`                | Agent conversation, files, working changes, preview and terminals          |
| `preview.html?agent=email-signin`           | Owner’s app preview; a `share` token grants the chosen app audience access |
| `host.html` or `?os=windows\|linux\|server` | Veltic Host desktop app concept for your own device                        |

`project.html?project=aldera` and `project.html?project=bugnest` demonstrate independent product contexts with three repository fixtures each. `agent.html?id=mobile-reader` demonstrates Kava’s native app concept.

The app (`apps/web`) leaves out the prototype's own affordances: the Prototype tag, Try a workflow, demo tools and demo-user switching (real sign-in replaces them). Ask Veltic and the launcher Ask box are in the app; the Mobile companion link waits for the companion. When a prompt matches none of the scripted demo tasks, the app's mock agent follows a general feature script instead of defaulting to the sign-in one.

The app (`apps/web`) keeps the same contexts in its own routes: `/` (home), `/projects/$projectId` with `?task=<taskId>`, `/projects/$projectId/repositories` with `?do=connections|configure|export|usage`, `/repositories/$repoId` with `?file=`, `?setup=1` and `?do=sync|export`, `/agents`, `/projects/$projectId/agents`, `/agents/$agentId`, and `/settings/$scope/$section?id=<id>`, which opens the settings dialog at that scope and section. Ids are server ids, not mockup slugs.

A live agent's plan sits under the status line for the current request: one step in progress, finished steps ticked, dropped steps struck through with their reason. A new request starts a new plan, and the finished plan's outcome is recorded in the conversation. Veltic's own notices (a run stopped, an interruption, a reminder to finish open steps) are labelled as Veltic. Starting an app on a port replaces whatever ran there; the preview follows the running app, and Close stops a terminal's process and removes its tab.

In live mode a workspace's terminals show the agent's real steps and its app processes' real output, and a terminal command runs in the sandbox. Agent messages render a small markdown subset. The header names the model that actually serves the agent next to the one chosen ("Claude Opus 5.5 · via DeepSeek V4.1 Flash"). The preview loads the app from its own origin, switching to Preview when an app first starts.

Blocked network requests share one conversation receipt per hostname, retaining its position and updating the count and latest reason. The existing Allow action refreshes settings before applying. Allowed-host connection and DNS failures appear as network errors with their reason. App processes killed by memory pressure report “Stopped: out of memory” in their state and a private workspace event. App ports and loopback binding follow the repository's configuration.

In the app, the workspace message box grows with its text, and an expand button (or Esc to leave it) turns it into a wide editor floating over the workspace for long messages, where Enter adds a line and ⌘/Ctrl+Enter sends. On phones it expands within the conversation.

Project members and common actions use focused dialogs, not another permanent page. A task can span repositories. A task shared with Sarah must never expose Pawel’s agent state or transcript; a “Your workspace” link appears only for its owner.

**Attention is surfaced, not dashboarded.** The launcher opens with a Needs you list: your agents waiting for an answer, agents paused at their spending limit, and snapshots other members shared for your review. Inside a project the top bar shows the same items as small chips scoped to that project. The sidebar tags a waiting agent with Input and a stopped one with Off. Nothing about other projects appears inside a project.

Board cards carry only meaningful state: repository chips (project prefix stripped), a High flag when set, the owner’s own agent state (Working · 3 changes, Needs your answer, Limit reached, A check needs a fix) linking to their private workspace, and a review line such as “Review · 2 files from Sarah” when a snapshot awaits merge. The whole card opens its task; the title stays the keyboard target. Dragging highlights the target column, cleans up on cancel and offers Undo in the toast. Filters and search live in the URL, and / focuses search. When a snapshot awaits review, its task dialog opens on the snapshot: checks, files and merge first, then Task details without stealing focus. The repositories list shows each repository’s branch and revision, its GitHub connection and sync state, and a per-row GitHub action. Add repository offers New repository or Import from GitHub; both are hosted in Veltic. Empty projects get a teaching empty state instead of blank columns. Members dialog lists members with email and supports invitations by email; an invitation always waits for the invitee to accept on their home page, even for someone already in the organization. In the app, checks and merges run on the server and show Checks running and Merging… until they finish, and task attachments are limited to 500 KB each.

## Agent workspace

The app frame stays within the dynamic viewport. Conversations, inspection panes and page content scroll inside their own regions, including on phones; hidden accessibility labels belong to those scrolling regions. Sign-in remains a content-sized page outside the app frame.

A stopped workspace keeps files, working changes and app data without running compute. Sending an owner message or saving keys that answer the open keys question starts it through the same checked start operation as Start workspace; queued work reaches the agent when it is ready. Spend limits, unavailable compute and project deletion leave the work queued with one plain Veltic line explaining why and the existing next action. Skip for now never starts compute. An owner-paused agent stays paused until Resume. The composer footer says “Sending starts the workspace” when stopped, “Starting the workspace · your message is queued” while starting, and “Queued until you resume” when paused.

Running now overlays saved reports with the current app-process state: Stopped for every service when compute is stopped, Starting while it starts, and the present process status otherwise. Preview links remain available only for current running services. When live facts differ, a quiet “As of 15:10 · now stopped” caption identifies the report time and present state. Missing keys uses the current effective secret names and keys request; once complete, it reads “All requested keys added”. Stored report text stays unchanged.

Desktop: one conversation with the current agent on the left. On the right, Preview / Files / Changes sits above a terminal tray. Preserve context when switching views. The workspace header is one row: agent name; state, model and a task chip that opens the task dialog; then a usage meter (spent against the agent’s spending limit), the lifecycle control (Pause / Resume / Raise limit / Start workspace), Share changes, Share app and a Workspace menu. The conversation header repeats the agent name and model on desktop to make the message recipient unambiguous when collaborators are involved; on a phone the workspace title already sits directly above, so it is hidden there.

The conversation divider and terminal divider support pointer drag and arrow keys. Double-click or Home resets a divider; Reset workspace layout restores both panes. The conversation opens at 420px and can widen to 760px (at most 60% of the workspace). Full-width chat, from the conversation header, fills the workspace like a chat app: messages, plan and composer sit in a centred reading column of about 780px, and the same button brings the preview back beside it. Hide/show conversation, full-width chat and expand/restore terminals never unload the preview or lose a message draft. Save sizing, collapsed conversation, full-width chat and terminal expansion per developer/workspace in `veltic.mvp.layouts.v1`. Clamp layouts to the available viewport; phone panel navigation remains independent of desktop collapse settings.

- **Chat:** agent identity, one short status line, a collapsed Working with… disclosure, then a conversation labeled You / agent name. The composer says Message [agent] and Only to [agent]. Collaborators expose name, model, responsibility and a workspace link only when expanded; connection management remains same-owner/same-project. Checks and handoffs are compact expandable entries in the transcript, not separate repeated cards. Render one receipt per handoff, updated to Review / Pending / Accepted / Cancelled. Expanding a received handoff shows the note and repository scope. Note-only handoffs record acknowledgement; selected patch handoffs expose a file comparison and require explicit overlap resolution before applying. Disconnect cancels pending handoffs. No role diagrams or required manager chat. An agent question is a message marked Needs your answer with the agent’s proposed options as quick replies; choosing one or replying in the composer records the answer on that message and the agent continues. On devices with a keyboard, Enter sends and Shift+Enter adds a line; a hint appears while the composer has focus. Images can be pasted, dropped or attached (the image button), up to four per message. Each shows as a removable thumbnail before sending, and under the message after; a click opens it full size. A message may be images alone. New agent output shows a brief thinking state, then streams in; history, reloads and reduced-motion users see complete text at once. When you return after activity you did not see, a Since you were away divider marks where the new entries begin and the conversation opens there; otherwise it opens at the latest message. An agent running an official coding CLI (Claude Code, Codex, Grok Build) reads like any other agent: its replies, activity rows, plan and screenshots. Its model line names the tool, and for Claude Code how much of the plan's 5-hour and weekly limits is used. When the CLI needs a sign-in, the conversation shows a sign-in card from Veltic: the provider's page as a button, the CLI's one-time code with a copy button (Codex, Grok Build), or a box for the code Anthropic's page gives back (Claude Code). The card says the sign-in stays in the workspace's sandbox, and the state reads Sign-in needed. Once it ends, the card stays as a plain note.
- **Preview:** the running app, an address/port, a desktop/phone width toggle and small refresh and open controls. A labeled Share app button stays in the workspace header, including while viewing files or terminals. It appears when the frontend is ready. Multiple app services appear as visible segmented chips above the address bar: status dot, repository and service name. The recommended running service has a small star and opens first; an explicit selection persists while switching panels. Ports remain in the chip title and the selected service's address bar. Each chip has a close button named "Close siftly · mockups", visible on hover or focus within and always visible on touch. Delete or Backspace on a focused chip closes it. Closing only hides its preview chip; the process keeps running, with Start and Close remaining in the terminal tray. Closing the selected chip selects and focuses the next neighbour, or else the previous one. Closed service IDs are saved per developer/workspace beside the layout in `veltic.mvp.layouts.v1`; a restart keeps them closed, while newly started services the owner never closed appear as usual. One + button, "Open a service", at the row's end combines the overflow menu with closed services (Reopen) and repositories with nothing running ("siftly · not running", with Start when app setup knows how). More than four open chips use this same menu; selecting an overflow service brings its chip into view. Closing the last chip shows "No preview open" and an "Open a service" button opening the same menu. Arrow keys, Home and End move between open chips, whose accessible names include status. On phones the chip row scrolls horizontally within the preview, with 44px targets and the close buttons always visible. A stopped web process shows Start frontend; an API failure is distinct; a stopped workspace shows Start workspace and says what is retained. A starting workspace lists its steps (workspace, worktrees or retained data, named services, frontend readiness) instead of a blank wait. Agents without a frontend open on Changes or Files rather than an empty Preview.
- **Native app concept:** Preview selects iOS / SwiftUI or Android / Kotlin Compose, with a Web app option when the agent also has a frontend. Show an interactive device view, separate iOS build / Android build / API terminals and repository-specific source files. The prototype labels the device Interactive concept and the native builds Runner not connected. It must never report a successful native build or imply its HTML screen was compiled from Swift/Kotlin. The initial native layout gives Preview more height; dividers remain adjustable. Native app sharing is planned, not simulated as a working tester link. When the workspace runs on a Mac with Xcode (Veltic Host), Preview instead shows the real simulator: project, scheme and device pickers, Build and run, the live screen (serve-sim, or screenshots up to twice a second, labelled), taps, swipes, typing and Home, with the real build output in the iOS build terminal.
- **Files:** a repository selector, familiar folder tree, line numbers and read-only content. A multi-repository agent switches worktrees here. Shared repository files clearly say Project main; agent files say Your workspace.
- **Changes:** changed files listed with repository and path, an added/modified marker and +/− counts. The viewer renders a line-level comparison of the working snapshot against project main with old/new line numbers and folded unchanged runs. It is computed in the browser from file snapshots, not a production Git diff. Share changes selects a project task and files; teammates review that fixed snapshot before merge. The review section in a task dialog names the author, file count and base revision per repository, shows named check results tied to the selected candidate content and base, expands each file to the same diff, and displays review, check and per-repository merge outcomes. When the base moved, merging stays disabled until the author reconciles privately and shares an updated snapshot. Requested changes need reviewer resolution before merge.
- **Terminals:** individually named tabs such as Agent, Web :3000, API :4000 and Database. Show each tab’s process status, repository and command; add a shell without hiding existing services. Agent pause and process stop have different effects.
- **Workspace menu and usage:** the header meter shows model plus compute spend against the limit chosen when the agent started; opening it lists the breakdown and lets the developer change the limit. Reaching the limit pauses the agent, keeps app processes running and offers Raise limit. The Workspace menu is grouped by intent: **Work** (catch up, context and checkpoints, usage and AI access), **Workspace settings** (environment, delegation) and **Stop, discard or delete**, with irreversible operations last. The lifecycle group holds the distinct operations: Stop workspace (no workspace compute, files and app data retained, Start workspace to return; pinned tester hosting is separate), Discard working changes (reset to project main after a confirm that lists the files) and Delete workspace (removes the workspace, its data and app links; shared and merged snapshots stay on their tasks). Each row says what is retained and what stops costing.

A header action shares changes, not the whole private workspace. Preview sharing is separate and clearly identifies its audience. Share app lists the selected frontend and its API services with readiness, then asks for audience (Project members / Anyone with the link) and expiry (24 hours / 7 days / 30 days). The resulting view exposes Copy link, Open app and Revoke link. Anyone links also offer Try as a tester, which opens the link as a guest without the owner's session. Stop creation while declared services are offline; live links react to stopped services, revocation and expiry. Choose a live app or a pinned tester version. The latter freezes the currently rendered app and has separate copied data, explicit version updates and an estimated hosting cost that continues if the source workspace stops.

In the app, a live workspace's link opens its real running frontend through the preview server, and Share app says so: "The link opens the app running in this workspace. While it is stopped the link shows it offline, unless the link may wake it.", adding "Veltic runs on this computer, so the link opens only here." when the app is served from localhost. Live workspaces offer no tester-version choice; the form explains "Testers see your running app as it changes. Kept tester versions need separate hosting, which live workspaces don't have yet." Preview reports appear there only once some exist. A scripted demo workspace keeps the version choice and says "Demo workspace: the link opens Veltic's sample app, not your code."; its kept version's hosting is labelled simulated. A refused or ended link shows a plain page on the preview origin: "This preview is private", "This app is offline" or "This tester version is not available", each with one sentence on what to do.

**Keep running and wake on visit (2026-11-14).** Below a live link's audience and expiry, a "While the link is active" group holds two checkboxes with a one-sentence explanation each: **Visits keep this app running** (checked by default; page loads through the link count as use for the idle policy) and **Wake when someone opens the link** (checked by default for Project members, unchecked for Anyone with the link, which adds "Anyone with the link can start it."). Both end with the cost of running longer, from the compute profile: "it uses this server's memory" on self-hosted compute, "{compute name} may charge for its compute" on billed compute, "{device}'s memory and power" on a Veltic Host device. A line under them reads "Last opened {time}" or "Not opened yet", plus "started by a visit {time}" after a wake; the capacity dialog's "last opened" reads the same value. The visitor of a link that wakes the app sees a plain "Starting this app" page that refreshes itself every three seconds, saying it usually takes a few seconds (Fly resume) or can take a minute or two (a cold start on Docker, the runner or a device), and then the app; "This app can't start right now" with "Try again in a few minutes, or ask its owner to start it." when limits or capacity refuse; no internal detail on either. The owner's transcript says who woke it ("A project member" or "Someone with your public app link") and that the agent stays idle; a refused wake adds one note with the reason, and a capacity refusal is the existing "Not enough memory to start" state.

## Phone behavior

Use a navigation drawer and full-width views. In an agent workspace, switch between **Chat / Preview / Files / Changes / Terminals**, showing one working panel at a time. The terminal panel still exposes all process tabs; do not squeeze the whole desktop IDE onto a phone. The phone workspace header is a single row: name and state, an icon-only Pause, Share app and the Workspace menu, which also holds Share changes and usage there. Answering a waiting agent works from the Chat panel with the same quick replies.

The Kanban board scrolls horizontally inside its own region. Every task has a dialog with a status selector as the keyboard/touch alternative to dragging. File/code regions scroll internally. Top-level pages must not overflow horizontally at 320, 390, 760, 1024 or 1440 pixels.

### Focused mobile companion

**Phone refinement · 2026-11-05.** The installed `/m` app fills the screen with a fixed, centred shell; the shell and its sheets use inset or percentage sizing. The document and shell share `--bg`. The four tab roots keep a bar with 49px of content plus the bottom safe area, five equal slots, 24px icons and 10px labels. Ask or start occupies the middle slot as a 40px accent square with a 12px radius. Pushed agent and board screens hide the tabs and use a compact Back bar. Root titles are 28px bold, collapsing to 17px in the sticky bar; the logo row and refresh icon are removed. Pull to refresh remains.

The agent has one sticky block: a 52px bar plus the top safe area, with Back, a 15px title, one 12px project/status/spend line and an action sheet; the 32px segmented track sits directly beneath it. Spend turns amber at 80%. Pause, Resume, workspace start/stop and the full-workspace handoff live in the action sheet, with the safe-first stop confirmation. The bottom composer is one growing 40px field with a 32px up-arrow send button, disabled until there is text. Its bottom padding is the larger of 8px and the safe area, or 8px above the keyboard. Consecutive messages group their author; the owner's replies align right. The pending question follows the timeline, with a 3px amber leading edge and wrapping answer pills. Pills are at least 36px with 44px hit areas.

Home uses 14px card padding, 10px card gaps and 20px section gaps. Needs you headers open the agent or task and show project, kind and relative time; questions clamp to three lines with inline More. Question/limit, failure and review use amber, red and accent leading edges. Working cards are 220px wide with title, step and spend. Agents use three-line rows, with a chevron and actions on swipe, pointer/touch hold, right click, Shift+F10 or the menu key. Projects and You use grouped inset lists; board chips are 32px and task rows have two lines. Sheets have centred 17px titles and 16px content padding. This phone direction permits accent-filled Ask/start and send controls, 3px attention edges, and the specified title sizes, superseding the older companion concept and general action-color rule. Colours use existing theme tokens (`--panel` for the selected segment and `--bubble` for owner replies). Development captures can use `?insets=1` to simulate 59px top and 34px bottom safe areas; production ignores it.

**Phone web app · 2026-11-04.** The working web companion lives at `/m` (Home), `/m/agents`, `/m/agents/$workspaceId`, `/m/projects`, `/m/projects/$projectId` and `/m/you`. Ask and Start open as URL-backed sheets, and a task link restores its sheet. It uses the app's light and dark tokens, a centred column no wider than 560px, large collapsing titles, 44px targets, safe-area padding and four bottom tabs with Ask or start in the centre. Home prioritises questions, failures, limits and reviews, then Ask, Working now, the Morning brief and Today pins; You can hide every section except Needs you. Owners can answer revision-checked questions, read the shared conversation steps and tool activity, send messages (waking stopped workspaces), pause or resume agents, start or stop workspace compute, inspect read-only changes and previews, move tasks with a five-second Undo, start an agent and use Ask with explicit plan approval. Review, merging, terminals, keys, raising limits, sharing and discarding changes stay on a computer in this build, superseding the broader concept below. You also holds Web Push registration, shared notification rules, appearance and the owner's signed-in devices. Its install card gives Safari's Share then Add to Home Screen instructions, offers Chromium's install prompt when available and hides in standalone mode; a full browser session can open the full app. Phone code authentication, installation metadata, offline launch and resume handling are integrated with these routes. Large titles stand alone without taglines. Programmatic heading focus has no outline; interactive controls show rings only with `:focus-visible`, including selected board chips. Launch images use a centred 96pt glyph.

**Native sign-in · 2026-10-25.** `/device` is a focused page using the sign-in page's existing layout and tokens, full width on phones. Signed-out users sign in first and return with their code. Signed in, show “Sign in on your iPhone”, an editable monospace `XXXX-XXXX` code, “Veltic for iPhone will see what you can see and act as you.”, Approve and Deny. Success says “Your iPhone is signed in. You can go back to the app.” Invalid, expired and used codes get plain errors. Personal → Sessions sits immediately before Access tokens in the settings sidebar, listing This browser and Veltic for iPhone with sign-in and activity times, Sign out on each row and Sign out other sessions. Actions save immediately; the footer has Done only.

**Phone web sign-in · 2026-11-04.** The installable phone app uses `/m` and a `veltic-pwa` device code, ending in an httpOnly session cookie. In standalone mode, Sign in leads with an eight-character monospace code, expiry and Copy link, with email sign-in available below. In a browser tab, "Sign in with a code from another device" is a secondary option. `/device` names the requesting client: iPhone copy stays for `veltic-ios`; `veltic-pwa` says "Sign in on your phone", "Does your phone show this code?", "My phone shows this code", and "Veltic on your phone will see what you can see and act as you." Both keep the trusted IP, age and own-device warning. Sessions label this client "This phone" when current and "Veltic phone app" otherwise. Restricted phone sessions replace desktop routes with their phone equivalent or Home. Narrow standalone windows also map equivalent routes, including notification links. Offline launch retains the static shell without caching API data; resume refreshes queries and reconnects streams without sending drafts. Worker updates reload quietly unless a focused text field contains a draft, when "Update ready · Reload" waits for the user. Install icons and light/dark iPhone launch images derive from the native app icon.

The September 20 request adds a dedicated companion alongside the responsive full workspace. Its physical use is a builder checking work one-handed between meetings or while away from a laptop. Preserve the existing dark neutral palette, system typography and state colors, with larger touch targets and a quieter reading rhythm.

**Companion v2 · 2026-10-10.** The user asked to match the desktop's features with more polish. These decisions replace the earlier two-destination companion.

- **Tabs:** a bottom bar with **Home, Agents, Projects and You**, plus a raised centre button that opens an "Ask or start" sheet.
  - Large titles and a blurred sticky bar.
  - Secondary flows open as sheets with grabbers.
  - Targets are 44px or larger.
  - Switching tabs doesn't reload the page.
- **Home:**
  - Needs you comes first, ordered question, failure, limit, then review. Questions offer quick answers inline.
  - Then the ask field, a "Working now" card strip and Today pins. Each can be hidden in You, except Needs you.
- **Starting an agent:** the start sheet has a project, an optional task, a prompt with dictation (simulated), the shared model picker, a target and a limit. It starts through the same operation as the desktop.
- **Agent detail** has four segments:
  - **Progress:** a chat timeline with the composer pinned to the bottom.
  - **Changes:** a readable unified diff. Tapping a changed line opens "Ask about this line", which sends or queues an instruction with the line attached.
  - **Preview:** the embedded app, with reload and open-full.
  - **Terminals:** read-only, switching between sessions.

  Lifecycle, spend and the handoff to the full workspace stay below. Pause and Stop workspace keep their separate meanings.

- **Phone review:** checks bound to the exact snapshot, the diff, and Approve or Request changes.
  - Merge is enabled only when required checks pass, then needs Face ID or a passcode (simulated).
  - The snapshot and repository head are checked again at confirmation, so a moved base merges nothing.
  - Large reviews hand off to the desktop.
- **Projects:**
  - Each board has column chips.
  - A task sheet moves the task (with undo, and a check that nobody moved it first) or starts the owner's agent on it.
- **You:**
  - notification rules, daily brief and weekly recap (simulated), and lock-screen privacy;
  - Face ID for raising limits and for merging;
  - theme, haptics and Home layout;
  - a "Get the app" card with honest dogfood status.
- **On your iPhone (concept):** answering from a lock-screen notification is the main example, hidden until unlock when privacy is on. It also shows a Live Activity and Dynamic Island, Lock Screen and Home Screen widgets, Control Center "Pause my agents" and Quiet hours, Siri phrases, and an Android 16 Live Updates note. Every surface is labelled as drawn in HTML.
- **Polish:**
  - swipe Pause and Answer on agent rows, also reachable by keyboard;
  - a pull-to-refresh feel and skeleton loading;
  - motion that respects reduced motion, haptics where the browser allows, and both themes.

Questions, drafts, queues and offline behaviour keep their rules. A disconnected banner says state may be stale, and reconnecting never submits a draft silently. Terminal input, discarding or deleting data, repository setup and administration stay on the desktop.

`companion.js`, `companion-native.js` and their CSS own the shell, the sheets and the native concepts. `rvMerge` in `reviews.js` is shared by desktop and phone merges. They reuse existing authorization filters, lifecycle helpers, workflow queues, shared state and CSS tokens. On larger screens, retain a readable centered column instead of expanding into a second dashboard. The launcher links to the companion; the full responsive app remains available.

## Visual contract

**Self-host setup (2026-11-06).** `/setup` reuses the sign-in and `/device` layout, Geist typography and theme tokens, with a content-sized column and 44px phone controls. The ordered flow is setup code, owner, models and optional connections. Code verification precedes owner fields. Models offer a checked encrypted provider key or "Use official CLIs only", with "Claude Code, Codex and others sign in per agent." Connections offer the existing GitHub settings in another tab and optional Resend/SMTP delivery. Completion closes setup permanently. Organization → Instance uses existing settings rows, secret fields and immediate-save controls; only operators see its navigation entry. The runner row shows connection status, last seen, isolation, sandbox digest and workspace count without workspace names or owners. Revoke runner and Rotate enrollment use the shared inline confirmation, focus the safe action first and explain that restart reads enrollment from the shared read-only volume. Password controls disappear from sign-in when disabled. Passkeys are not offered until the plugin is reviewed.

- Secret entry uses the shared `ValueField`, with an in-field eye and Show/Hide button exposing `aria-pressed`. A saved value uses `SavedSecret`: a lock, "Saved · ends ab12" (or "Saved" without a hint), and a quiet Replace action. Replace reveals the same value field and Cancel, never the stored value.
- Test feedback uses `TestResult` beside the test button, with `role="status"`: mint check and "Delivered · 312 ms" or "Key works" on success; amber alert and "Failed · {reason}" on failure.
- Copy uses `CopyButton` or `CopyCode`: copy icon and "Copy", a "Copied" toast after success, and no value in feedback. Read-only URLs use mono code with Copy beside them.
- Destructive inline actions use `button ghost danger small` triggers and `ConfirmInline`. The safe action comes first and receives focus; the explicit confirming action uses `button danger`.

- Dark neutral surfaces with depth: fine borders, surface steps, a faint top highlight and a soft lavender ambient light at the top of the launcher and project header. No gradient hero banners, decorative grids, giant metrics or unnecessary cards.
- A persistent quiet sidebar; stronger page titles, then clear section labels. Keep active tabs and selected files obvious without bright full-screen accent color.
- Soft lavender for selection and review, mint for healthy activity and amber for attention. Always pair state colors with text or accessible labels. Primary actions use the near-white primary, never lavender, so selection and action do not share a color.
- **Geist** for interface text and **JetBrains Mono** for code, terminals, commands and identifiers, both SIL OFL variable fonts bundled in `mockups-mvp/fonts/`. Terminals turn off code ligatures; the code viewer keeps them. Fallbacks never include `system-ui`, which follows the OS UI font and can be anything (it rendered monospace on a Linux desktop).
- Type scale `--text-xs` to `--text-2xl`: 11, 12, 13, 14, 16, 20, 24px. Body 14, core controls 13, metadata 12, and 11 as the floor for timestamps, footers and chips. Weights 400, 500 and 600 only.
- Borders have roles: `--border-soft` and `--border` are decorative structure; `--border-strong` (3:1 on panels) marks form-control boundaries; focus is always the 2px accent ring. Structure also comes from surface steps (`--sunken`, `--bg`, `--pane`, `--panel`, `--raised`).
- Elevation has three levels: resting controls, hovered cards plus menus and toasts, and dialogs, each paired with a faint top highlight. No wide soft shadows on cards.
- Motion makes the product feel alive while explaining state, at 120, 180, 260 or 300ms with an ease-out curve:
  - pages cross-fade and rise into place while the sidebar stays put;
  - task cards glide to their new column; tab, panel and navigation indicators slide;
  - live work shimmers: the working status line, Working cards and Thinking;
  - replies stream; working agents pulse; lists settle in once on first load;
  - dialogs and toasts rise in, and on phones dialogs slide up as bottom sheets;
  - rows and cards carry a soft cursor spotlight.
    `prefers-reduced-motion` and the Personal reduce-motion preference remove all of it. Entry animations never replay on re-render. Page-to-page transitions are enabled by `motion.js`, which also skips automated browsers because headless Chromium stalls rendering after cross-document transitions.
- Phone targets are at least 44px across the full app and the companion.
- A ⌘K / Ctrl+K command palette jumps to project views, agents, tasks and projects and runs common actions. It has a sidebar trigger and a phone topbar icon, and is absent from the companion.
- Code and terminals use editor-like colour: keywords lavender, strings mint, calls sky, tags teal, literals peach, comments muted italic; terminal prompts green, links lavender, errors red and questions amber.
- Tokens live in `:root` of `mockups-mvp/styles.css`. `apps/web/src/styles/mockup/` is a verbatim copy of the suite's stylesheets (only font URLs differ), and the React components reproduce the mockups' markup and class names. Change a style in both places until the app replaces the suite as the design reference.
- Attention uses one pattern everywhere: an amber dot or tag, a short label (Needs your answer, Limit reached, Review waiting) and a link to the exact place to act. Questions from an agent sit in a bordered, faintly warm block inside the conversation; nothing else in the transcript is boxed.
- A light sample app inside the preview distinguishes the user’s product from Veltic’s chrome.
- Shared CSS tokens in `mockups-mvp/styles.css`; page wrappers use the same application renderer. Extend existing vector icons rather than adding raster assets.
- Visible focus, labeled forms and controls, Escape/restore focus for dialogs, reduced-motion support, semantic landmarks and explicit empty/error/starting states.

Pages never sit blank. A slow first session check shows the Veltic mark ("Loading Veltic") in the sign-in layout. The board, workspace, repositories, repository viewer and agent lists show a quiet status line ("Loading the board…", "Opening the workspace…") only after 300 ms, so fast loads don't flash; a failed request replaces it with "This page didn't load", "Check your connection, then try again." and Try again. Home does not say everything is quiet before agents load. A route error uses the sign-in layout with the Veltic mark: "Veltic's server isn't reachable" when the request never reached the server, otherwise "Veltic couldn't load this page". An unknown address shows **Page not found** in the same layout, "This link doesn't match a page in Veltic. Check the address, or start from your projects.", with Open your projects, and the tab title "Page not found · Veltic".

## Prototype behavior and limits

`data.js` provides fictional activity fixtures, two demo users and mixed-model agents. Aldera/BugNest are example project/repository names; their tasks, files and runtime activity are fictional. `workspace.js` owns pane preferences, cooperation and app-sharing interactions. `lifecycle.js` owns usage meters and limits, agent questions, attention lists, the Since you were away marker and the stop/discard/delete operations. `diff.js` computes the line comparison used by Changes and review. `app.js` stores changes under `veltic.mvp.v1` in localStorage; pending start/sync/import operations survive reload. `preview.js` provides scripted sign-in, CSV import, dashboard and starter apps with persisted demo data; proposed work does not replace the running app until the simulated build finishes. `mobile.js` supplies interactive HTML native-screen concepts and upgrades existing saved demos (revision 3 adds usage figures, the CSV question and Sarah’s seeded snapshot) without resetting prior work. Usage figures are demo numbers that grow slightly per message; no provider is billed. No shell, GitHub, cloud or email call is made, and no model is called unless the optional live AI server below is running.

One **Prototype** label beside the Veltic mark opens About this prototype, which states what is simulated. Screens do not repeat demo disclaimers, except where this contract requires visible simulation: native runners, sample credentials, notification previews, pairing and installs, and scripted checks. Demo revision 4 seeds Pawel’s connected Claude Code subscription and runs the CSV agent on it; saved browser state upgrades without losing work.

Switch the demo account to test shared tasks versus private workspaces. This is UI simulation, not authentication: all fixture data is available to the browser. Privacy and Git isolation must be enforced on the server in the actual product. Demo links only work in the same browser storage context.

Reset clears the MVP fixture and layout-preference keys. The earlier reference suite is not part of this repository; the active entry point and commands resolve to `mockups-mvp/`.

### Optional live AI

`pnpm preview:mockups:live` runs `mockups-mvp/dev/server.mjs`, which serves the suite like `preview:mockups` and adds `/ai/status`, `/ai/chat` and `/ai/decide`. Keys come from `FIREWORKS_API_KEY` and `TYPESAFE_API_KEY` or the gitignored `.env.local`; they stay in the server process, and the server refuses dotfiles and key files. DeepSeek V4.1 Flash writes text (names, descriptions, draft tasks, Explore mockups, Ask Veltic replies). Jev makes cheap typed decisions (starting point, icon, intent) where a keyword rule would otherwise guess. `ai.js` wraps both; every caller keeps its scripted path and uses it whenever the server is absent, a call fails or times out. Browser automation always runs scripted unless `localStorage["veltic.ai.mode"]` is `live`, so the test suite stays deterministic. About this prototype states which mode is active and offers **Use scripted replies**. Live output is prototype content for judging the experience; it never bypasses the product rules (private by default, visible simulation labels, no real credentials).

## Workflow expansion

The 2026-09-19 direction keeps the accepted visual style and Board / Repositories / My agents navigation while making all thirteen researched workflows interactive. Discover scripted examples through **Try a workflow** on the launcher or from About this prototype. Sign-in, CSV import and saved-filter examples have different choices, changing previews, checks, correction and review. Keep only the current approach expanded in chat; history remains in the transcript and Checkpoints. Composer controls keep Context, image attach and, once work exists, Steer now / Queue next. There is no per-message work-mode picker. Agents infer how to handle each request: answer questions from what they can read without changing files or starting apps, carry out clear small changes, and write a plan with the plan tool before large, multi-step, ambiguous or risky requests (several repositories, deleting or migrating data, deploying, or about five or more steps). They ask once through `ask_user`, "Ready to go ahead?", with "Go ahead" and "Change the plan" plus free text, and change nothing until the owner answers. "Just plan", "don't change anything" and "only discuss" apply to that request. Roles can still pin a read-only mode and their summary shows Plan mode; API clients may still send an optional mode. Setup, connections and shared instructions live in a focused Project settings dialog. Repository setup and published-code export remain contextual repository actions.

Reviews show immutable versions, named checks tied to candidate content, reviewer discussion, selected feedback to the owner's agent and a replacement snapshot. Previous versions collapse. Base movement has a private reconciliation action. Multi-repository partial success shows each result and retries only remaining repositories. Task scope, priority, dependencies and discussion use progressive disclosure. Invitation acceptance and member removal demonstrate the shared/private boundary without adding role administration.

Preview feedback offers element selection, an optional screenshot and a report tied to the viewed revision. Owners can send selected reports to their agent or publish them as tasks. Share app offers live changes or a kept tester version, clearly states the independent data and hosting implications, and supports explicit version updates and revocation. Patch handoffs remain opt-in selected files with inspection and overlap resolution; note-only handoffs preserve their existing behaviour.

**Not enough memory to start (2026-11-13).** When the instance runner has no room for a start, the workspace reads Stopped with the status line "Couldn't start · not enough memory on this server" and an amber dot, never Done, with no Starting your sandbox row left behind; one transcript note says nothing was lost and the request is kept. A focused dialog, "Not enough memory to start", opens once per refused start and reopens from **See what's using memory** in the status line or the note. It states the shortfall, then What's using this server's memory (free of total, Veltic's own services, your workspaces, other members' workspaces as a count and total only, and what is kept free for Veltic), then Your running workspaces ordered safest to stop first: name and project; working now, or idle with its last activity (page loads through links that keep the app running count); whether an app is running; active share links and when one was last opened ("not recorded" when unknown); your last use; memory used and freed; "Stops on its own in 12 min" or "Keeps running" with the idle policy select. Each row offers **Stop it and start {agent}** (one step) and **Stop compute only**. Other ways forward lists only real paths: your own computer through Veltic Host (start an agent there, or Open Compute to pair one), and for the instance operator the exact setting or memory to add with Open Instance; others read "Ask the instance operator to add memory to this server." Veltic never stops a workspace on its own to make room. Other start failures read "Couldn't start · {reason}" and stay Stopped until the owner starts the workspace or sends a message.

Checkpoints compare working files before restoration, preserve an attempt by default and make persisted app-data restoration a separate choice; browser-session preferences and pinned tester data are separate. Recovery demos expose disconnected, interrupted and pending states. Account usage stays a compact launcher summary and dialog; workspace idle settings explain their effect on app links and separate tester hosting. An idle policy is chosen from presets (15 minutes to 8 hours), a custom time in minutes or hours (5 minutes to 24 hours), or Keep running. Keep running shows an amber note explaining that managed capacity remains subject to the organization’s maximum idle time (two hours by default), while customer-controlled targets may stay running. Available daily and monthly figures are conditional estimates for continuous running. Simulated workspaces use example rates; live ones use the provider's list prices. Sample secrets and connected services must be visibly simulated and never request real credentials.

The expanded modules are `workflows.js` (scenarios, context, queues, checkpoints and recovery), `reviews.js` (shared discussion, review/checks/reconciliation and membership), and `environment.js` (setup, costs, connections and export). They register scoped hooks used by `app.js`; `workspace.js` and `preview.js` own app sharing, patch handoffs and working sample apps. Their CSS uses the existing shared tokens. Existing browser state upgrades without resetting a user's work.

In the app (2026-11-13), these surfaces show recorded facts, never illustrative figures. Catch up summarizes the workspace's events since the owner last looked: agent steps, waiting questions, checks with their revisions, handoffs, metered model calls and the review's merge state. Readiness and the usage dialog read the server's cost figures. Delegation lists connected agents, real handoffs and each agent's recorded model use; the mockup's delegation cost calculator is not in the app. Kept tester versions stay scripted-only (see Share app above).

## Settings hierarchy and account menu

Desktop and tablet settings use the current width and a height of `min(86vh, 880px)`. The title, scope, section tabs and footer stay fixed while the top-aligned section content scrolls. Phones keep the bottom sheet. Focused dialogs size to their content up to `86vh` on desktop, with no tall minimum height.

The user identified the missing organization/project/agent settings hierarchy and rejected the cramped footer with wrapped email and demo links. Settings now use a consistent focused dialog: Organization, current Project, current Repository or private Agent, and Personal preferences. The dialog keeps its size, title, Close and pinned footer. Its body has a 248px sidebar on the sunken surface with a right border, and an independently scrolling content pane. The pane opens with an h2 section title (18px, weight 600) and one muted scope line ("Larkspur · Organization", "Lumen · Project" or "Only you"). The sidebar starts with a 32px Search settings field: it filters section names across scopes, groups matches by scope, Enter opens the first match and Escape clears. Organization, the contextual or chosen Project, and Personal appear in that order; repository and private agent deep links retain their contextual scope. Scope headers are 36px buttons with their mark, name and muted scope label; opening a scope opens its first section and collapses the previous scope. Sections are grouped with thin dividers into logical sets, with consistent 16px icons, 32px rows, 13px text, and an 8px indent plus 12px padding. Active rows use the hover surface and weight 500 with aria-current="page"; keyboard focus uses the inset ring. Only existing counts appear. Permission-limited sections stay hidden. The sidebar is a nav labelled "Settings sections" with lists; Up/Down move focus, Home/End jump and Enter opens. The active row scrolls into view on open. Opening a section focuses its heading without an outline. Under 760px, the full-screen dialog opens on the sidebar list. Choosing a section slides to its content with a Back button labelled by scope, while the footer stays pinned. Reduced motion removes the slide. Routes, deep-link parameters and unsaved drafts are retained.

Organization defaults can be inherited or overridden individually by a project. Inherited selects use a short label with the organization value displayed below, so the effective source remains readable on narrow screens. New-agent creation uses these defaults; current workspaces retain their explicit values. Preview defaults affect new grants only. Agent settings are private, and project settings clearly distinguish shared instructions and metadata from **Your app setup** and **Your connected account**. Unsaved drafts survive switching settings sections or opening related controls during the current page session and remain visibly unsaved until submitted.

The sidebar footer is one compact account row: avatar, name, organization and chevron. Email belongs inside the native account popover. Its entries are Organization settings, Personal preferences, Your instructions, Models and subscriptions, Your usage and Demo tools. Demo tools contains identity switching and a confirmed Reset. The topbar account button opens the same menu; keyboard navigation, focus restoration and light dismissal work on both entry points. No maintenance links wrap beneath the profile row.

`settings.js` owns scoped settings, inheritance and preferences; `account.js` owns the account popover and demo controls. Their styles reuse the current shared tokens. Existing project/repository/agent settings shortcuts open the appropriate scope; the daily Board / Repositories / My agents navigation stays focused on work.

Project deletion (2026-10-19): Project settings → General ends with Delete project for organization Owners/Admins and project Admins. Use the existing danger action and confirmation dialog. Focus Keep project first, require the exact saved project name, and list Veltic Git repositories, tasks, desks, previews, app data and every member’s private workspaces and sandboxes. Say that synced GitHub content and billing records stay. Show durable pending or failed status; close is allowed while cleanup continues. Report success only after the job completes. Review snapshots with undeclared checks show No checks yet with Add a check opening Configure app at its check commands. They remain blocked for merge until a required check passes for that snapshot.

## Accepted refinement

The user requested the next pass focus on adjustable workspaces, clearer agent cooperation and effortless app sharing. Keep those within the existing workspace and focused dialogs; the primary navigation stays Board / Repositories / My agents. The header Share app action replaces the obscure preview link icon.

The subsequent feedback identified the mixed Progress / Your agents / Activity pane as ambiguous. The accepted direction is a conversation with one named agent, with collaborators and operational events disclosed on demand. The user also requested project isolation across browser tabs and mobile-development mockups even before runtime feasibility is settled. The current implementation demonstrates both while preserving the distinction between a clickable concept and native execution.

The 2026-09-18 refinement pass asked for a more refined, easier suite and for crucial gaps to be closed. It added the Needs you / attention pattern, answerable agent questions, per-agent spending limits with automatic pause, the distinct Stop / Discard / Delete operations, a task chip in the workspace header, the browser-computed line diff in Changes and review, base-revision and check display with disabled stale merges, GitHub import, member invitations, teaching empty states, a preview width toggle, the Since you were away marker, and the compact phone header with a Changes panel. It also fixed the priority glyph that read as “low”, the hard-coded `lumen-` chip prefix, indistinguishable same-name change entries and the transcript opening at the top.

## New project and identity · 2026-09-26

**New project** is one focused dialog with one submit. The prompt box "What do you want to build?" leads, with three starter suggestions for the selected starting point that disappear once the user types. Four radio cards follow (Explore, Full-stack app, Bring a repository, Custom); Full-stack carries Recommended, and the card the prompt implies carries Suggested and becomes selected until the user picks one themselves. Pasting a GitHub link selects Bring a repository and fills its GitHub repository field. The name field shows a Suggested hint outside its label; the icon button beside it opens the identity picker. One summary line states target, AI source, spending limit and Private, and **Change** reveals Runs on, Agent and Spending limit selects; an unconnected source says so in a note instead of failing later. The footer says "Only you, until you invite people". Ctrl/Cmd+Enter submits. Invalid input focuses the first problem and creates nothing. On phones the dialog is a full-width sheet.

**Repository import.** Bring a repository accepts up to 10 repositories for one project creation. The heading is "Repositories Veltic can reach on GitHub". The searchable list uses checkboxes with `aria-checked`; each whole row toggles, Space toggles the focused row and Up/Down moves between available rows. A summary above the list reads "2 selected · Clear", followed by removable selected-repository chips. Search never clears selections. At the limit, explain that more repositories can be added from Repositories after creation. Without an installation, accept comma-separated repository names or GitHub links. Suggest the project name from a shared repository-name prefix or the shortest name, title-cased (siftly and siftly-web suggest Siftly); preserve a name the person edited. The footer link reads "Repository not listed? Choose repositories on GitHub" and its tooltip explains that GitHub access and project repository membership are separate.

Create immediately locks the form and shows the existing spinner with "Creating {Project}…". The project and all selected repositories are saved first; Create opens the project board immediately while durable background jobs import history. One progress block per repository shows Connecting to GitHub, Copying history (with its observed commit count), and Preparing the board. Finished steps show checks. A failed step explains the problem and offers Try again for only that repository; successful imports stay ready and retries reuse the project and repository. Realtime events refresh persisted progress, including after leaving and returning. Home and Switch project show "Importing…" until all initial imports complete ("Import needs attention" on failure). Success replaces the card with the usual first-run next steps. The first setup agent binds every selected repository, waits for all initial imports, and receives their names and detected stacks.

**Add repository.** Repositories has a clearly visible primary Add repository button in its header, including on phones, for project Admins and Members. The dialog offers New repository and Import from GitHub. Import uses the same multi-select picker, summary, chips and limit. Repositories already in the project are disabled and read "Already in {Project}". Import repositories closes the dialog once the durable jobs are saved and opens Repositories, where each repository shows its progress and its own retry. Existing project work stays available while imports run. GitHub permission to reach a repository never adds it to a project by itself.

**First run.** Other starting points land in the new agent's workspace. While setup runs, the preview area shows **Setting up {Project}**: a vertical checklist with a connector line, one active step with a skeleton sweep, finished steps ticked and a short result line. A setup question (for example a missing `DATABASE_URL` in an imported repository) is a normal agent question: it appears in the checklist with its quick replies, in the conversation marked Needs your answer, and in the sidebar and top bar attention patterns. When setup finishes, the preview replaces the checklist and the conversation adds two cards, the only boxed transcript entries besides questions: **Suggested tasks** (checkboxes, Add N to board, Not now; it becomes Tasks added with the new IDs) and **Next steps** (share, invite, connect GitHub, add a secret, and spend so far). An Explore project previews its static mockup in a sandboxed frame with no scripts or network, footed "Mockup · not a working app", and its board header shows an Explore stage chip.

**Live first run (2026-11-13).** In live mode no setup is simulated, so there is no scripted checklist. The first agent works on the brief like any agent; when it calls `suggest_tasks`, the conversation shows the same Suggested tasks card, sourced "{agent} suggested these.", and nothing reaches the board until the owner adds them. After the first finished turn, **Next, when you're ready** shows a getting-started list read from real state, refreshed until complete: Repository ready, First agent started ("{agent} replied"), Preview running and First change reviewed and merged, each ticked with a one-line detail, followed by the usual invite, GitHub and secret actions and spend so far.

**Clone (2026-11-13).** The repository viewer's header offers **Clone**. A clone credential is issued through one of your agents on the repository; without one the dialog says "A Git credential belongs to one of your agents on {repo}" and offers Start agent. With several, **Credential from** chooses the agent. The dialog reads "Clone a read-only copy of {repo}'s published {branch}. Changes reach {branch} through a review, so pushing to it is refused." **Create a one-hour credential** reveals a copyable `git clone` command that carries no secret, then "When Git asks for a password, paste this credential:" with a separately copyable read-only clone credential, so it stays out of shell history and `.git/config`, and "It reads only {repo}'s published {branch}, works for one hour and isn't shown again. Create another when it expires." The clone credential never reaches the agent's private work. **Revoke clone credentials** revokes them without affecting the agent's own Git access.

**Identity.** Projects and the organisation have an emoji or uploaded logo (resized to 96px) on one of eight colours; without either they fall back to a coloured monogram. The picker is a small popover with colour and icon radio groups and logo upload. The glyph appears in the breadcrumb switcher, project menu, settings scope rail and launcher; the organisation mark leads the launcher breadcrumb. Each project route sets an SVG favicon from its glyph and the title "Project · View · Veltic", so browser tabs are recognisable. Project settings edit the task key (2 to 5 letters); new tasks use it (`LMN-12`). Organization settings edit the URL slug.

**Frames survive re-renders.** Re-rendering the app moves live preview frames aside and back (`Element.moveBefore`) instead of reloading them, and a preview keeps typed form values when external state changes it. Streams, scroll and input in a preview are not lost to unrelated state changes.

`identity.js` owns glyphs, favicons and the picker; `entry.js` and `entry.css` own New project, first-run setup and the chat cards; `ai.js` owns the optional live AI client.

## Ask Veltic and Today · 2026-09-26

**One panel.** Ask shares the ⌘K panel rather than adding a side panel. A query that reads like a sentence (a question mark, five or more words, or a leading question word or verb) puts **Ask Veltic “…”** first; a short search keeps it last, and Tab asks from anywhere in the palette. In Ask mode the search icon becomes the sparkle, the list becomes the conversation, the dialog is named Ask Veltic, Backspace on an empty input returns to search, and ArrowUp recalls the last question. The launcher ask box (with three or four suggestions drawn from the current state) and the companion's ask field open the same panel in Ask mode; on phones it is a full-height sheet. A scope chip shows the project in a project tab and widens to all projects. The conversation lasts for the browser session, per demo user, with New conversation in the footer beside "Sees only what you can see. Actions wait for your approval."

**Answers.** Each turn shows the question, then a short answer that thinks, then streams. Agents, tasks and projects appear as small inline links with their status dot, ID or glyph, written by both the scripted and live paths as tokens (`[agent:id]`, `[task:ID]`, `[project:id]`) that render only if the viewer may see them. Follow-up chips offer the likely next step, for example an agent's quick answers. Missing references become a clarifying question with choice chips, not a guess. Live answers carry a faint "Live AI · 1.4s" line.

**Plan cards** are the only way Ask changes anything. The header names the action with an amber Needs your approval tag; rows state project, task, agent and billing, target, repository and limit (or the instruction, editable in place, or the question's options as radios with the best match selected). The primary button names the action, with Edit details (opens the full Start agent form) and Cancel. States: Needs your approval → Pending (Waiting for Veltic to confirm…) → Starting (for workspaces) → Done with Open workspace or Open task; Not applied with the reason; Cancelled. Focus returns to the input after approving.

**Handoff cards** for decisions Ask never makes carry a shield icon, a Your decision tag, one sentence on why it happens elsewhere, and one button that opens the existing dialog (the task review, or `agent.html?…&do=discard|delete|usage|share-app|share-changes|workspace`, `repository.html?…&do=sync`). The `do` parameter opens the dialog once and is removed from the URL. When there is nothing to decide (no working changes, no app), Ask says so instead.

**Today** sits between Needs you and Pick up where you left off: two to four cards with the project glyph, name and description, a filled pin to unpin, facts (needs you in amber, agents working, app running, open tasks) and a New tab link. The whole card opens the board. Open all in tabs opens what the browser allows and lists the rest as one-click buttons. Project rows show a pin on hover or focus (always on touch and when pinned).

`ask.js` owns Ask; `today.js` owns Today; `conductor.css` styles both. Live mode uses one Jev call to resolve intent, agent and task, DeepSeek for read answers and instruction wording, and falls back to the scripted parser and templates on any failure.

**In the app (2026-10-25).** `POST /ask/chat` streams AG-UI events through TanStack AI 1.0, from the same owner- and membership-scoped operations the interface uses, so a teammate's agents are simply absent. The browser session owns one conversation thread; New conversation starts another. An answer thinks, then streams into the existing text element, without a second typewriter animation. Tokens appear as plain labels while streaming; the final payload supplies authorized links, follow-ups, plan cards, handoffs and navigation once. Stop is a quiet footer action while an answer is streaming, aborts the provider request, and keeps the partial answer. The faint "Live AI · 1.4s" timing line stays. Live classifier and writer calls share a $0.02 turn cap and the gateway's member and project-team monthly room; their usage is recorded for the asking member and included in Organization Billing. Questions about one project use its team room even from All projects; aggregate questions have no project attribution, matching the existing team budget rule. No separate cost UI is added. `ask.ask` remains available through the same metered pipeline. A plan carries what it was made against (a task's or workspace's revision, a question's event), and approving it runs the interface's own operation with an idempotency key derived from the plan, so a changed situation comes back as Not applied with the reason. Telling a waiting agent one of its own options prepares the answer instead of a queued instruction. Mock mode is scripted and deterministic through `fakeText`; live mode uses typed structured output to refine intent and streams read answers through Veltic's gateway, falling back to the scripted path before any answer text on failure. The app's `apps/web/src/areas/ask/` owns the panel, plan cards and launcher box; a workspace opens `?do=` handoffs once its changes have loaded. Not yet in the app: setup-change plans from Make it yours, saved commands, recaps, and the companion's ask field.

## Instructions · 2026-09-26

Instructions live in the existing settings dialog, not a new page: an **Instructions** section for Organization, Project and Personal, and **AGENTS.md** for a repository (read-only, with View file and Propose a change, which asks Veltic to prepare an agent). The account menu gains **Your instructions** with a suggestion count; the agent's Context section and the Workspace menu (Work group) open **Instructions for {agent}**.

**Editors** show a layer as a list of one-line rules in auto-growing fields, with the audience ("Shared with Lumen members", "Only you"), version and token estimate in the header. Organization rules carry a Required pill that turns amber when set. Lint appears under the rule as you type: red for credentials and hidden characters (with Remove them), amber for conflicts that name the other layer and who wins, muted for duplicates and long rules. Saving is blocked while an error remains. History lists versions with author, age and a summary; Restore creates a new version. Personal instructions show Everywhere, then a project picker and Only in {project}.

**Effective instructions** is one dialog: a sentence on precedence and enforcement, a harness switch (Claude Code, Codex, API model) with where the text is compiled, a rules count and a token budget bar, then one card per layer in order (Organization, Project, each repository's AGENTS.md, Personal, Personal in this project, This agent) with Edit or View file. Required lines lead with an amber lock; overridden and ignored lines are struck through with the reason. A footnote says whether the current run used these versions. Export as Markdown downloads the compiled file.

**Suggestions** sit at the top of Personal → Instructions as tinted cards: why (the evidence in one sentence), the suggested rule (editable), Add to (Personal everywhere, Personal in the project, or the project itself), Accept, Dismiss, Never suggest this, and a disclosure listing each signal with a link. When a message to an agent reads like a standing preference, the conversation shows one quiet tinted line, "Veltic noticed a preference: “…”", with Review; it becomes "Added to your instructions" once accepted. Live AI decides whether a message is a lasting preference and where it applies (Jev), words the rule (DeepSeek) and double-checks conflicts between layers (Jev); the scripted keyword rules remain the fallback.

`memory.js` and `memory.css` own layers, lint, the effective view and suggestions. Seeded data adds AGENTS.md to lumen-web, lumen-api and ferryman-core, including one stale `npm install` line that the Required pnpm rule overrides.

## Compute · 2026-09-26

**Organization → Compute** has the allowed kinds as three checkbox cards (Veltic Cloud, Your cloud, Your machine; read-only for members), then **Your compute** (private to you): each target with its provider glyph, name, OS, architecture, GPU and rate, its state and Details (the existing target dialog with connection recovery). With no targets, a dashed panel offers each provider directly. **Connect compute** opens a chooser grouped by kind, with Another machine or cloud (manual pairing) last; the Infrastructure dialog's Add target opens the same chooser.

**Connect flows** share one layout: a provider header, numbered steps, commands in dark blocks with Copy, and then a live checklist whose steps tick in turn (spinner, green check, connector line) before a Name field and detected labels appear with Add target. Tokens take only the visible sample value; anything else is cleared with a notice and never stored. The server install shows its one-time code's rules ("Works once, for you, for 15 minutes") with Simulate expiry and Get a new code. Costs sit beside the choice that causes them, and state who bills them.

**Where should this run?** replaces the target select in Start agent with three radio cards: the kind, its best target in one line, and Online, a target select when there are several, Connect when there are none, or Not allowed. A Suggested tag and a one-line reason appear when the brief implies GPU work or hours of unattended running; the selection never changes on its own. Connect from a card returns to the draft with the new target selected.

`compute.js` and `compute.css` own the policy, flows and picker, extending `infrastructure.js` targets with provider, labels and rate.

**In the app (2026-11-13).** Compute, Where should this run?, New project's summary, the workspace footer and the Infrastructure dialog read the server's compute profile, so each says what really runs work. Built-in target naming:

- **Veltic Cloud** only in mock mode (the demo of the managed product) or on Veltic's own managed service (`VELTIC_MANAGED_CLOUD=on`). Only these quote Veltic compute prices; mock rates say "Illustrative mock-mode rate; nothing runs or is billed".
- Otherwise the target is named for its driver: **This server's runner**, **Docker on this server** or **Fly.io Machines**, with "Operated by this server's administrator". Cost reads "No Veltic charge" (runs on this server's own hardware) or, for Fly, "Billed by Fly.io" with the approximate list price per running workspace.
- Every target states its isolation in words: "Container per workspace, sharing the host kernel", "gVisor container per workspace", "Virtual machine per workspace", or for a Veltic Host device "No isolation: runs as you on the device".

The Infrastructure dialog shows the control plane, the runner's health (connected, offline, not enrolled or revoked), the person's own paired devices and only their own workspaces by placement ("Only your own workspaces are counted."). **Add your own machine** offers Pair a device with Veltic Host and Run Veltic on your own server, which leads to the self-host installer and runner enrollment. The simulated Fly.io, Hetzner and server connection flows, manual pairing and concept targets appear only in mock mode, grouped as cloud and server concepts.

## Explore → Build · 2026-09-26

An Explore project's board header shows the Explore stage chip beside a lavender **Start building** pill; on phones, where the title block is hidden, a stage strip under the view tabs carries it, and Project settings → General has a Stage row. Explore first runs now draft three screens (home plus two from the brief's features), so there is something to choose.

**Start building {project}** is a three-step dialog with a progress rail (numbered, green when done, lavender when current). **Stack:** radio cards (Full-stack web app, recommended; Frontend only; iOS and Android, disabled with the reason), each naming the repository it creates. **Screens:** an amber notice first if mockups are still only in a workspace, with Publish N files; then a grid of live, sandboxed thumbnails of each published mockup (scripts off, no network) with a checkbox, title and `file @ version`; unchecked screens dim. Open questions from DECISIONS.md follow as checkboxes, and one line says conversations stay private. **Brief:** the generated `docs/brief.md` in an editable monospace field (drafted by DeepSeek in live mode, kept only if every exact reference survives), then a summary of what will be created. Start building lands on the board with the new tasks settling in.

After conversion the header chip reads **Built from {repo} @ {version}** and links to the pinned repository, whose header notes it is the build's reference and whether main has moved. Screen tasks carry a Mockup chip that turns amber (Mockup changed or removed) when the file differs from the converted version; their dialog shows the pinned thumbnail, or converted and current side by side. Decision tasks carry a lavender Decision chip and a note to record the answer in DECISIONS.md.

`stage.js` and `stage.css` own the wizard and the build-stage links.

## Models and Start agent · 2026-09-29

The user asked for many more models, subscriptions from every major company in their own settings, and a Start agent dialog that no longer feels narrow. This replaces the four source cards (Claude Code, Codex, Your API key, Veltic AI).

**Start agent** is a wide two-column dialog (1000px). The left column holds the work: a project chip (or Project select outside a project), Name, a tall "What should it work on?", repositories as a two-up grid of cards, and the optional connected agent and interactive example. The right column, labelled How it runs on a slightly sunken panel, holds Model, Where should this run?, Spending limit as one inline row, and a **What this costs** card that restates the model, compute and limit in plain terms, for example "Included in your plan" or "$3 · $15 per M tokens", "$0.08/h while active" and "Pauses at $10". The footer says "Only you can see this agent and its workspace". Ctrl/Cmd+Enter starts. Under 860px the columns stack and on phones the dialog is the usual bottom sheet.

**Model picker.** The Model field is a trigger showing the lab mark, the model and how it is reached ("Claude Code · Pawel’s Claude Max", "Veltic AI · $3 · $15 per M tokens"). It opens a 460px popover anchored to the trigger's right edge, or a bottom sheet on phones: a search box (models, labs or plans), filter chips (All, Subscriptions, Veltic AI, API keys), then options grouped as Your subscriptions, Veltic AI · pay as you go and Your API keys. The real app enables only source/model pairs supported by its installed pi catalog. Unsupported options stay disabled with a plain reason. API-key options remain discoverable before connecting and say “Needs your Anthropic key” (or the matching provider). Each option shows the lab mark, name, the tool or lab with a one-line note, and Included, Your key or the mono price. Below the list, Connect a subscription or key offers every unconnected one with Connect or Add key; connecting happens in the popover and its models appear at once. Arrow keys move, Enter chooses, Escape closes only the popover, and focus stays in the search box. Lab marks are tinted letter tiles, not company logos.

Problems sit directly under the trigger in amber with the fix beside them: not connected (Connect or Add key), allowance reached, and **Your compute only**: plans whose company hasn't confirmed hosted use cannot run on Veltic Cloud, whose card then says "Not with Grok Build", and starting there is refused with the reason. "Your default for new agents" or a "Make this my default" checkbox follows.

**Personal settings → Subscriptions** starts with the default model for new agents (the same picker, saved with Save changes), then one row per company plan: a lab mark, the plan and tier, "Runs in {tool}" with its models, a Your compute only tag where it applies, and either the connection's name in green with Manage or Connect, which signs in in place. A note says Kimi, Z.ai, MiniMax and Qwen coding plans allow only interactive use. **API keys** lists Anthropic, OpenAI, Google AI Studio and OpenRouter. Add key opens the existing focused key dialog with a labelled password field. Keys are write-only: saving clears the field, and rows show only the last four characters. Check shows pending, OK or the provider's plain error inline. API keys carry their own actions; the footer shows Done. Owners and Admins can disclose Organization keys, whose “Members' agents may use the organization's key” control is off by default. Members see their own keys only. Personal keys are used only for their owner's agents; permitted organization keys can serve members without exposing values. Phones retain 44px actions, 16px field text, wrapped notes and pinned dialog controls. Start agent states “Add your Anthropic key in Personal → API keys” for a missing key and offers Use Veltic AI as an explicit choice of DeepSeek V4.1 Flash. It never substitutes a provider or model on submit. Both themes use the existing settings rows, lab marks and semantic tokens. Mock mode accepts fake keys and Check is deterministic. xAI's direct key route remains unavailable; its supported models are reachable through OpenRouter. The account menu has **Models and subscriptions**. The AI access & billing dialog uses the same picker.

**Suggested model.** As "What should it work on?" is typed, a keyword rule (or Jev in live mode) classifies the work as a small change, multi-file work or mostly reading. When the chosen model doesn't fit, a tinted row under the model problems shows the lab mark, a Suggested tag, the model, one sentence of why ("This reads like a small, contained change. Claude Haiku is quicker and about 3× cheaper.") with how it is billed, and **Use**. It draws only on connected and allowed sources, prefers the current source and lab, and disappears once the choice fits. It never changes the selection itself.

**Organization → Models** has two groups of checkbox cards: the ways to reach a model (Subscriptions, Veltic AI, API keys) and the labs, each listing its models, with a live "Members can choose 11 of 14 models." line. Members see it read-only. Turned-off models leave the picker (its filters drop a turned-off way; its footer says "Larkspur allows 11 of 14 models."), subscription rows say "Off in Larkspur" instead of Connect, and a saved default that is no longer allowed shows "Your default … isn’t allowed in Larkspur. Choose a model to continue." Nothing switches by itself; existing agents keep their model.

**New project** uses the same picker as "Model for the first agent" above Runs on and Spending limit, and its summary line reads "Claude Sonnet 5.5 · Claude Code".

`models.js` and `models.css` own the catalog, lab marks, policy checks, the picker and the Start agent layout; `providers.js` owns connections, defaults, suggestions, the status and cost lines, and the settings sections.

## Veltic Host · 2026-10-09

The user asked for an app that turns their own computer, or a VPS, into one of their Veltic hosts, shows what it is doing, and lets them pause at any time while Veltic moves the work to the cloud.

**The concept page.** `host.html` is a desktop app shown on a quiet desktop:

- A concept bar holds the Platform switch (macOS, Windows, Linux, Server), a **Simulate** menu (power, game, busy, lid, monthly limit, UDP) and Open Veltic.
- Each platform is its own enrolled device with matching chrome: traffic lights and a menu bar on macOS, a title bar and taskbar tray on Windows, a header bar on Linux, an ssh terminal running `veltic-runner status` for the server.
- The tray or menu bar icon opens a popover with the status line, CPU and memory, the workspaces, and Pause or Resume hosting.

**First run.** "Run your agents on this Mac": signed in as the demo user, a name, cores and memory, and "Move 3 of my running workspaces here". Connecting shows a checklist: device key, pairing, VM, checks, tunnel.

**The window** has a device card and navigation: Overview, Workspaces, When to pause, Network, Devices, Activity and Settings.

- **Overview** opens with one status line, for example "Hosting · 3 workspaces · Veltic using 22% CPU, 6.0 GB of 36 GB".
- Four meters follow (CPU, Memory, Disk, Network). Each has Veltic in the accent beside other apps in grey, plus a sparkline, refreshing in place each second.
- Then the limits line, the workspaces list and "When hosting pauses": the cloud copy ("a few seconds behind · last sent 14:02:31"), the rules and the move budget.
- Each workspace row shows the project glyph, the name linking to the workspace, model, app chips, state, CPU, memory and one action. A disclosure reveals its processes.

**Pausing** opens "Pause hosting on {device}" with two choices and a duration:

- **Move N workspaces to Veltic Cloud**, with the hourly cost and the monthly limit used. It says that apps and any running command start again, because Veltic moves the work, not the running machine.
- **Pause them here**, where nothing is billed.

Plans that run only on your compute are named and pause here. Moves show their steps in the row, the status line, the tray and the workspace banner. In the web app, an agent shows a banner under its header:

- "Moving to Veltic Cloud · Letting the agent finish its step";
- "Running on Veltic Cloud · moved from Pawel’s MacBook Pro at 14:02 · $0.08/hour within your $10.00 monthly limit", with Move back;
- "Pawel’s MacBook Pro paused hosting", with Resume hosting and Move to Veltic Cloud;
- "… is asleep · paused there. Veltic Cloud has a copy from 14:02.", with Start on Veltic Cloud….

Resume asks whether to move workspaces back.

**When to pause** is a list of rules, each a switch plus an action: Limit Veltic to N cores, Pause here, or Move to Veltic Cloud. They cover battery, a game or full-screen app, busy apps, calls, working hours and Low Power Mode. Under it:

- the monthly limit for moved workspaces (Off disables moving);
- Ask before a rule moves workspaces, which becomes an in-window question with Move and Pause here instead;
- Move back when plugged in and idle;
- the sleep explanation, with Keep awake while plugged in.

**The other views.**

- **Network:** direct or relay connection, transport, no inbound ports, device key, the app links and where each points, egress rules and the Ollama allowance.
- **Devices:** iOS Simulators, an Android emulator and a USB iPhone on a Mac, with Stream to workspace or Install latest build.
- **Activity:** a timestamped log.
- **Settings:** name, cores, memory, active cores and disk, app options and the privacy statement with Remove.

**In the web app.** Compute and Start agent show host states ("Hosting · 3 workspaces", "Hosting paused · 3 on Veltic Cloud") in amber where they need attention. Target details gain a Veltic Host section with Open Veltic Host and Pause or Resume. Connect compute → Your laptop is now Install Veltic Host, with downloads that open the concept, a pairing code and the CLI as a disclosure.

**Built (2026-10-13).** Settings → Compute lists your real devices (status, platform, tools such as "Xcode 27.0 · 4 iOS simulators", CPU and memory, the workspaces placed there) with Refresh devices, Rename, Pause or Resume and Remove; Install Veltic Host shows a real pairing code ("Works once, for you") and points to `apps/host`. Start agent lists paired devices under Where should this run?, disabling offline ones with the reason. A workspace on a device says "on <device>" in its header. The tray window implements only that v0 slice: pairing, connection, readings, each workspace by name and project with Open folder, Open in Xcode and Open in Terminal, Pause or Resume, devices found, settings, and the plain statement that workspaces run as you. Moves, rules, budgets and presence throttling appear only under Coming later.

`host.js` and `host.css` own the concept, its simulated readings, moves and rules, and the web traces. Moves run on the shared tick and persist in browser state, so a second tab sees them live.

Hosted device pairing (2026-10-26) keeps the existing Compute and Install Veltic Host surfaces. Pair your device shows a labelled, copyable Server address from the instance API origin beside the single-use code. An instance with devices disabled explains that state in Your devices and in the install dialog, and generates no code. Existing loading, request-error, light/dark theme and phone sheet behavior apply.

## Appearance · 2026-10-09

The user asked for deeper customisation so people can make Veltic theirs. **Personal preferences → Appearance** opens on a live preview (sidebar, review chip, primary button, agent rows and code) that follows every change before saving. It offers:

- **Theme:** three cards (Dark, Light, System), with tiny previews drawn from that theme's own tokens. System follows the device as it changes.
- **Accent:** the eight identity colours (Lavender default, Sky, Teal, Sage, Amber, Clay, Rose, Slate). Accents mark selection, focus and review. Primary actions stay the neutral near-white (dark) or near-black (light).
- **Contrast:** Standard or Higher. Higher strengthens borders and quiet text and widens the focus ring to 3px.
- **Density:** Comfortable or Compact. Compact tightens navigation, rows, cards, settings rows and picker options on screens wider than 760px; phones keep 44px targets.
- **Tint each project with its colour:** a project's identity colour becomes its accent inside that project only, so tabs are easy to tell apart.
- Code text size and Motion.
- **Copy theme link:** produces `index.html?theme=light.teal.standard.compact`. Opening it shows a small "Use this theme?" card with a preview and Not now / Use theme. It removes the parameter and changes nothing until chosen.

The account menu starts with a Dark / Light / System switch (menu item radios; switching keeps the menu open). Each page's head applies the saved theme, accent, contrast and density from `veltic.mvp.appearance.v1` before first paint, so nothing flashes.

Since 2026-10-10, Appearance also offers:

- **Your colour:** any hex or a picker, with lightness pinned in OKLCH per theme and washes mixed from it.
- **Background:** Neutral, Warm, Cool or Pure (near black, or white).
- **Interface font:** Geist, System or Mono.
- **Code font:** JetBrains Mono or system mono.
- **Corners:** Sharp, Default or Round.
- **Text size:** Larger zooms the main area by 8% on screens over 760px; the sidebar, dialogs and phones keep their size.

Theme links carry these extra parts only when they differ from the defaults. Behaviour moved from Preferences to **Layout** (Open Veltic to, Home sections, sidebar items, pinned projects) and **Shortcuts** (navigation keys, the shortcut list, your ⌘K commands); see Make it yours below. **Open Veltic to** still redirects only a fresh open of Home, never a deep link, reload or in-app navigation.

**Light theme.** `[data-theme="light"]` re-declares every colour token:

- surfaces from a `#f7f7f9` page to white cards;
- borders, with `--border-strong` at 3:1;
- text and state colours at WCAG AA;
- lighter shadows, and light diff and syntax colours.

Terminals and command blocks stay dark islands. The user's app preview keeps its own light styling in both themes. Overlays, the sidebar highlight, the primary button finish, glows and backdrops all come from tokens, so new components inherit both themes. The Veltic Host window follows the theme on a dark desktop.

`appearance.js` and `appearance.css` own the settings, account switch, theme links, the open-to redirect, sidebar pins and the few light-theme component adjustments. Theme tokens live in `styles.css`.

## Make it yours · 2026-10-10

The user asked for deeper customisation and for Ask Veltic to show it off ([research](docs/research/2026-10-10/customisation.md)).

**Personal preferences** now has these sections:

- **Make it yours** (the hub);
- Profile;
- Appearance;
- **Layout**;
- **Shortcuts**;
- **Notifications**;
- Subscriptions, API keys, Instructions and Agent roles.

Sections use the settings sidebar and the phone master-detail layout. The account menu has a Make it yours item, and ⌘K has a Make it yours action.

**The hub** has three parts:

1. **Describe it:** an ask field with eight showcase chips, which opens Ask Veltic with that sentence.
2. **Start from a setup:** six cards with a mini preview, each applying a bundle of settings at once.
   - **Calm evening:** system theme, Sage, Warm, reduced motion, quiet hours 22:00–08:00.
   - **Focus:** compact, Slate, Home without Today or Pick up, no review or completion pings.
   - **Crisp:** cool, compact, sharp corners, G-then-a-letter keys.
   - **Terminal:** Pure, Teal, Mono font, sharp corners, 14px code.
   - **Paper:** light, Warm, Clay, round corners, larger text.
   - **High legibility:** higher contrast, larger text and code, reduced motion.
3. **Recent changes:** who changed what (you or Ask Veltic), when, a summary, and Undo.

Undo restores only the settings that haven't changed since. Every change, from Settings, a setup or Ask, lands in this history.

**The other sections:**

- **Layout:** Home sections can be shown, hidden and reordered with up and down buttons. Needs you is marked "Always shown", and Your projects stays last. Sidebar items (All my agents, Mobile companion, Repositories) can be hidden; a hidden page stays one ⌘K away. Pinned projects can be shown in the sidebar.
- **Shortcuts:**
  - Navigation keys: Standard, or G then H, A, B, R, C or S, with ? listing every shortcut.
  - Your commands: saved questions that appear in a "Your commands" group at the top of ⌘K and run in Ask Veltic.
- **Notifications:** the phone's rules, edited from the desktop: categories, quiet hours, lock-screen privacy, and a daily brief and weekly recap marked as simulated delivery.

**Ask Veltic's setup plan card.** "Change your setup" groups rows by area and shows each value's before (struck through) and after, with colour swatches.

- An explanation box sits under the rows when there is something to say, for example:
  - a brand colour's per-theme contrast, and whether it sits near the attention or error colours;
  - a notification change replayed over the demo's last 7 days ("4 instead of 21");
  - a recap's cost;
  - the usage behind "hide the things I never use".
- The scope line reads "Only you. Teammates and organization owners keep and see their own setup."
- **Preview** applies the look to the whole page without saving. The palette backdrop clears so the app shows through. Preview ends on Apply, Cancel or closing Ask.
- **Apply changes** goes through the same pending, then confirmed path as other plans. The done card offers **Undo** and Open Make it yours.
- The card can also add a ⌘K command or draft a personal agent role, such as Strict reviewer.

Ask refuses or hands off:

- a teammate's setup (offering a theme link instead);
- organization settings (handoff to Organization settings);
- spending (handoff to Usage);
- turning off approvals;
- hiding costs, decisions or privacy labels;
- showing lock-screen details (handoff to Notifications).

It asks "Veltic itself, or the app you're building?" when a request names a page or component. Scripted rules are the default. With the live server, DeepSeek proposes values that are validated against the same typed list, and scripted guardrails run first.

`customise.js` and `customise.css` own the typed settings list, setups, history, the four sections, the plan kind (registered through `ASK_BUILDERS`, `ASK_PREPARE` and `ASK_KINDS` in `ask.js`), G-key navigation and the ⌘K entries. Backgrounds, fonts, corners and your colour are tokens in `styles.css`.

## Agent roles · 2026-10-09

A role is a reusable agent setup:

- name, colour and icon, and a one-line purpose;
- a model choice: your default for new agents, Strongest available, Fastest available, Best for long reading, or a specific model from the picker;
- one-line rules, sample tools and skills;
- a work mode, a spending limit and an optional place to run.

Roles are data. The six starters (Builder, Reviewer, Bug fixer, Test writer, Docs writer, UI polisher) are roles nobody edits. Customize makes a personal copy that takes the starter's place.

**Start agent** opens the left column with **Start from**, a row of role chips: Builder (or your customized Builder), your roles, the project's shared roles with a people icon, the other starters, then a dashed **New role…**. On phones the chips scroll in one row.

- Choosing a role fills the model through the picker, the limit and the place to run. It shows a summary line ("Reviewer role · 6 rules · GitHub, Sentry · Plan mode") with Details and Clear.
- A tier model resolves when the agent starts, from connected and allowed sources, preferring your default's source and lab.
- A role model the organization turned off clears the picker with an amber line, and starting waits for an explicit choice.
- New role… opens the editor and returns to the same draft, including on Escape.

**The agent** records the role and a snapshot of it (version, rules, tools, skills, mode, limit, model choice). The workspace header shows a small role chip that opens "{Role} role · as {agent} started". Later edits apply to new agents only. In **Effective instructions** the role's rules are the layer **Role · {name}**, after personal rules and before This agent, with the same precedence, Required overrides and lint.

**Settings.**

- Personal → Agent roles lists Your roles (Import, New role) and Starters (Export, Customize).
- Project settings → Agent roles holds roles shared with members. Agents started from them stay private to whoever starts them.
- The editor is a focused dialog. Its rules reuse the instruction editor and lint against organization, project and personal rules.
- **Import a role** reads a pasted Claude Code subagent, Copilot `.agent.md` or OpenCode file. It offers two visibly sample files and previews what was understood before saving.
- **Export** writes the file each harness reads, with Copy and Download: a Claude Code subagent, a Codex AGENTS.md section with skill outlines, a Copilot `.agent.md` or an OpenCode agent.

`roles.js` and `roles.css` own roles, the Start from row, the editor, import and export. `memory.js` adds the role layer.

## Automations · 2026-10-09

GitHub issue/PR triggers default to organization collaborators and exclude forks. The editor's explicit "Anyone who can open issues or PRs" option carries a warning about untrusted prompts and task creation. PR branch filters name the target branch. Creating 20 tasks in one hour pauses the automation and displays its reason.

Automations let one of your private agents run on a schedule or when something happens. They live in Start agent, the Workspace menu and the existing attention pattern; there is no new navigation.

**Start agent** adds "When should it run?" to How it runs: a segmented Now (default) / On a schedule / When something happens.

- **A schedule** shows Repeat (every weekday, every day, every Monday, every hour) and At, with "Times in Europe/Warsaw · first run Mon 9:00".
- **A trigger** shows Event and only the fields it needs: a repository (synced only; otherwise an amber line says to turn on sync) and a label for GitHub, or a sample webhook URL with Copy.
- Both show variable chips that insert `{{issue.title}}`-style variables into the brief, a Sample run preview, Each run stops at / Each month pauses at, and Tell me (When it needs me or has changes / Only when it needs an answer).
- An empty brief gets a template; going back to Now clears an untouched one. What this costs adds Each run and Each month.
- A new automated agent prepares its workspace once, then waits paused.

**Schedule and triggers** (Workspace menu → Work, or the header clock chip) shows:

- the when line with its state (Active, Paused by you, Paused · monthly cap reached);
- the template with variables marked, and a month budget bar;
- Run now / Pause automation / Edit;
- Runs, newest first: Run N · cause, time, outcome tag, Veltic-billed cost, and View, which opens that run in the conversation.

Missed runs (an offline machine, or a device that paused hosting or sleeps) offer Run on Veltic Cloud… / Skip. Demo · simulate fires the trigger or fast-forwards. Delete automation sits apart in the footer and confirms; it keeps the agent, its workspace and past runs.

**Elsewhere.**

- Runs are compact expandable transcript entries followed by the agent's result. Questions use the normal question entry, and answering continues the run.
- My agents rows add a quiet line ("Every weekday at 9:00 · next in 3 h"); the sidebar shows a faint clock.
- **Needs you** gains automation items: a finished run with changes in lavender ("Nightly dependency check · 2 updates ready to review"), and in amber a missed run, a run waiting for AI access or blocked by policy, and an automation paused at its cap. Opening one marks finished runs seen.

`automations.js` and `automations.css` own the fields, runs, dialog, transcript entries and attention items.

Live triggers (2026-10-25): Project settings → Automations lists only your automations. **Add from a template** reveals three starters: Sentry investigation, a CI fix on the default branch, and creating a task for a GitHub issue labelled `veltic`. Each shows its trigger, action, limits or zero model spend, and prompt. Choose your own agent, then **Use template** opens the existing editor with an editable prompt and limits. Only **Create automation** saves it. Opening the picker or editor creates nothing. The task starter creates one shared task assigned to the automation owner per delivery and uses the prompt as its description; it never starts a model. Agent starters use the owner's existing private workspace and normal spending limits. Each agent still has one automation. The CI starter says main in its name and follows the repository's actual default branch.

The event editor includes verified GitHub push, pull request, failed check and issue events, plus Sentry issue and alert events. GitHub events choose a synced repository; issues can filter by label, and failed checks choose the default branch or default branch plus linked reviews. Sentry points to Project Integrations for setup. Demo · simulate remains an explicit sample event in mock mode only; live mode hides it and the server refuses it.

In the app (2026-11-13), Start agent's When should it run? uses the same fields as the automation editor and offers only events something really sends: the GitHub push, pull request, failed check and issue events and the Sentry issue and alert events. Review and webhook events are not offered; older definitions keep theirs. Submitting creates the agent and its automation in one operation, and the toast reads "Automation created · {when}. No runs until then." The agent waits stopped, with no model work or compute, until the first run. Other demo controls (simulated GitHub pushes, idle timeouts and merge interruptions) likewise appear only in mock mode; live repositories offer **Check for changes**, shown as "Checking GitHub…" while it reads GitHub without pushing.

## Desks implementation · 2026-10-19

Desks is the user-facing name for persistent personal, project and organization business agents. `apps/web/src/areas/desks/` implements the three settings sections, scope and template chooser, focused desk dialog, Setup and its summary, immutable History and line comparisons, draft trials, brief reader, memory and scorecard. Project settings' old `/agents` link opens Desks. Account-menu, command-palette and board-origin links open the same dialog; `/desks/:deskId/briefs/:runId` opens a linked brief. Phones use a full-height sheet with pinned views and actions.

Organization members receive a safe About response and filtered briefs, headline, checked products, source metadata and counts. They receive no instructions, full coverage, spend or History. Project readers inspect disabled Setup and History. Personal desks stay owner-only. Notify me edits the recipient's `deskOverrides` in personal delivery preferences, using the same values as Personal Notifications: default, urgent, high, every and nothing. Desk versions hold default severities only; channels belong to recipients. Drafts never publish to boards or notifications.

Brief-only project findings can be explicitly sent to the board or Suggested lane. The resulting task or suggestion is recorded on the brief item and links back to it. External and private-activity findings remain brief-only. Billing's Desks view names shared desks only; personal spend remains in its owner's total. Home’s Morning brief and Personal Notifications use the same desk dialog and recipient preferences. The configured gateway is currently the available model access for desks; personal subscriptions and personal API-key connections are excluded from their picker.

## Teams, project agents and integrations · 2026-10-16

These surfaces follow the existing patterns: focused dialogs, the settings dialog's scopes and sections, the board, Needs you and the conversation. There are no new pages or navigation. A solo builder sees none of it until they invite someone, create a team or add a project agent.

### Suggested lane (board)

- **Placement.** Project agents' suggestions sit in a **Suggested** lane, left of To do.
  - With no suggestions, the lane doesn't render.
  - On desktop it starts **collapsed** to a 44px sunken strip with the column's radius and no border. Count and expand chevron sit at the top, above the vertical label "Suggested". A lavender dot beside the count marks anything new since the person last expanded it. Hover and focus use the card hover. Clicking the strip, or pressing `S` when the board has focus, expands it to a normal column width. The expanded or collapsed state is remembered per person and project.
  - On phones it's the first board tab, "Suggested 4", and only when it's non-empty.
  - Expanding, collapsing and focusing the board preserve the page position and header layout. The toolbar keeps its height; taller lanes scroll inside the board below it.
- **Cards** use the task-card shape:
  - a severity tag: P0 amber "Urgent", P1 "High", others none;
  - the title (2 lines max);
  - one line of problem text in the muted colour;
  - an evidence row: up to two 40px screenshot thumbnails, or "3 sources" with a link icon, or a compact metric chip ("First event 0 → 1"); prediction and fixture wording belong in the dialog;
  - a single-line footer: kind icon, the short name ("Walkthrough", "Competitors", "Market"), "· high" (high / medium / low from the confidence), and age ("2 h") right-aligned.

  New cards settle in once. A card never moves to another column by drag: suggestions aren't tasks.

- **The suggestion dialog** is a focused dialog, like the task dialog.
  - The header: the title, then the severity tag and "From Preview Walkthrough · Tue 9:02".
  - Sections, in order:
    1. **What's wrong**: the problem.
    2. **Evidence**:
       - screenshots as a horizontal strip, captioned with the journey step and the viewport ("Sign up · step 3 · 390 px"), each opening at full size;
       - quotes as blockquotes with the source domain and link;
       - URLs as rows;
       - metrics as `name: before → after`;
       - code as `path:line` in mono.
    3. **Suggested change.**
    4. **How we'll know**: the predicted metric and check date, in one line.
  - The footer actions, in order:
    - **Accept**: primary. It creates the task in To do and toasts "LUM-24 created · Open".
    - **Prototype it**: secondary. It accepts, then opens Start agent prefilled with the suggestion as the brief, the task linked, and the person's own defaults.
    - **Snooze**: a menu with 1 week, 1 month and "Until it comes up again".
    - **Reject**: ghost. It replaces the footer actions with an inline form: "Why not?" (required, one line), "Bring it back if…" (Never, It's reported 3 more times, After a date…), with a date input for the last choice. Cancel is ghost and restores the actions; Reject suggestion uses the destructive style. The toast says "Rejected · Walkthrough won't suggest this again unless …", with Undo only when the backend supports it.
  - Viewers see everything, with no actions and the line "Members can accept or reject suggestions."
- **Accepted suggestions** become ordinary tasks. The task dialog shows a quiet "From a suggestion by Preview Walkthrough" line, linking to the evidence.
- **After a merge,** the impact check adds a tag to the task card and dialog:
  - mint "Fixed · checked after 7 days";
  - amber "Still happening";
  - neutral "Unclear".
- **Top bar.** A P0 suggestion appears among the project's top-bar attention chips as "Urgent suggestion". On phones it shares the existing two-chip budget; further items use the overflow count. Others never interrupt.

### Project agents (Project settings → Agents)

- A new **Agents** section in the project scope, between Agent roles and Agent defaults.
- **The list.** One row per project agent:
  - kind icon and name, with the whole row as the target, a hover state and chevron; the name is not underlined;
  - the cadence line ("Weekly on Monday · next in 2 days"), with the state right-aligned on that same line;
  - state: Active (mint dot), Paused (with the reason), Slowed down (amber, "few suggestions were used, so it runs every 2 weeks");
  - this month's spend against its cap as a thin bar;
  - "12 suggestions · 5 used".
- **Add agent** opens three radio cards. Each carries one sentence and what it needs:
  - **Preview Walkthrough**: "Uses your published app like a person would and reports what's broken or confusing." Needs nothing.
  - **Competitor Watch**: "Follows competitors' pages and says what changed and what it means for you." Needs URLs.
  - **Market Scout**: "Looks for gaps and opportunities in your market every week." Needs topics.
- **Agent detail** opens inline, replacing the list, with a Back link. It has:
  - name;
  - cadence (Weekly or Daily, with day and time, plus "On each release tag" for the walkthrough); new agents follow the person's automation time zone default, with read-only "Times in Europe/Warsaw" under the time field;
  - each run's limit and the monthly cap, using the automation limit choices;
  - kind settings:
    - **Journeys** as small cards, with a name input, mono starting path and remove × in one row, then numbered single-line step inputs and "+ Add step". Use placeholders and accessible names rather than numbered field labels. "+ Add journey" sits below; "Propose from my app" and persona toggle chips (Phone 390 px, Keyboard only) sit above the journeys;
    - **Pages to watch** as URL rows;
    - **Topics** as chips.
  - a **Memory** disclosure: rejected ideas with their reasons, each with Forget, so the owner can see what it has learned;
  - **Recent runs**: time, outcome, suggestions made, cost, and View suggestions;
  - in the footer: Run now, Pause, and Delete apart, which confirms and says suggestions and tasks stay.
- **Permissions.** Only project Admins edit. Everyone else sees the same content read-only, with "Admins manage project agents."

Review refinement (2026-10-16): keep section descriptions, control heights, button sizes, spacing and dividers aligned with Agent defaults. Snooze uses a button-like menu trigger. Journey steps use the plain numbered list without a new drag interaction. Saved schedules keep their time zone; new schedules reuse the automation default.

### People, roles and teams

- **Organization → People:**
  - Members: avatar, name, email and a **role select** (Owner, Admin, Billing, Member, Viewer). Viewer is labelled "free"; Owner is shown, never selectable.
  - **Invite** opens an inline row: emails (several, comma-separated), role, and optional projects as chips. Pending invitations list below with "Sent 2 h ago · Resend · Revoke".
  - **Teams** appears as a subsection only after "Create a team" is used. A team row shows its name, member avatars, its projects as chips, and its budget if set. Opening a team edits its members, projects (with the role it grants) and an optional monthly budget.
- **Project → People:** each member gets a project role select (Admin, Member, Viewer, Guest). People who are there through a team show "via Design team" and their role isn't editable here. Guest shows the hint "Only sees this project".
- **Joining.**
  - A link opens a centred card: organization mark, "Pawel invited you to Acme as Member", the projects, and **Join**. It ends on Home.
  - The code path is on the sign-in screen.
  - A pending invitation for someone already signed in shows on Home above Needs you as one row: "Acme invited you · Join · Decline".

Implementation in `apps/web`: invitations and team editing open inline inside the existing settings dialog. Project roles show their effective team source and inherited roles stay read-only. Invitation links and codes open `/join` for review before acceptance. Home accepts or declines only invitations addressed to the signed-in verified email.

Review refinement (2026-10-16): invite project choices and team members use one lavender toggle chip with `aria-pressed` and a selected check icon. The team editor replaces the People section, with a back link, team title and quiet confirmed deletion. Each completed field saves immediately, including name and budget on blur; there is no middle-of-form save action. Project roles are muted and disabled until selected. Monthly budget has an in-field dollar prefix and the hint "Optional. Agents stop at this limit." Home invitations reuse the Needs you row rhythm, with organization mark, role, project names, Join and Decline.

### Spend, network and audit (organization)

- **Organization → Billing** adds **This month by member**:
  - rows of avatar, name, spend, limit and a thin bar;
  - a segmented control above: Members / Projects / Teams;
  - totals only, never agent names.

  The Owner sees the switch "Billing admins can see each member's total spend". Every member sees one line in Personal → Profile: "Your organization's billing admins can see your monthly total, not what it was spent on."

- **Organization → Network** (a new section) has:
  - **Always allowed**: package registries and model providers, shown as read-only chips grouped by kind;
  - **Also allowed**: host rows the Owner or Admin adds;
  - the line: "Agents can reach only these hosts and Veltic. People can allow more for their own agents."
- **Organization → Audit log** (a new section, for Owner and Admin):
  - a dense list: time, person (avatar), action in plain words ("changed Sarah's role to Admin", "merged LUM-19"), and project chip;
  - filters for person, project, kind and dates in the header.

  Private agent activity never appears, and the empty state says so.

Implementation in `apps/web`: spend rows use server-provided organization totals and labels, with no private workspace details. Above them (2026-11-13), Billing shows recorded usage only. In live mode a summary pairs **Metered model spend · {month}** with **Official CLI tokens reported**; rows split agents on Veltic's gateway (and how much of that ran on members' own keys), Desks, and Ask Veltic, rubric checks and deleted agents. A help line gives the CLI agents' all-time token totals and says each member's own plan pays for them, so they have no dollar figure. Compute lists sandboxes by placement with running and stopped counts and a Fly list price where one exists, followed by "Sandbox run time isn't recorded, so compute shows current state, not a monthly total." A limits line names the enforced member limits and team budgets, or says none is set. The last line says either that the instance is self-hosted and Veltic does not bill it, or that paid Veltic billing isn't connected. Mock mode shows one **Simulated usage** total and says nothing is metered or billed. There is no usage alert setting. Network chips come from the enforced sandbox allowlist. Audit filters use a shared allowlist of organization and shared-project actions; private account preferences and agent work never enter this view.

GitHub App connection (2026-10-20): Organization → GitHub uses the same divided provider rows and inline settings forms. Instance operators see Set up the Veltic GitHub App and choose a GitHub organization or personal account before continuing to GitHub's manifest form. Owners/Admins see Connect GitHub; every organization member can see connected account names, repository selection and Manage on GitHub. Disconnect asks for confirmation and explains that the app stays installed on GitHub. The section description reads: "Veltic reads and syncs only the repositories you choose on GitHub. Agents never see GitHub credentials." New project → Bring a repository shows the shared searchable checkbox picker with owner/name, Private and default branch. Its heading, GitHub-access explanation, persistent selections and multi-import behavior follow New project and Add repository above.

Review refinement (2026-10-16): Billing uses "This month", with a compact inline Members / Projects / Teams selector and a changing "By member · totals only" subtitle. The owner's spend visibility switch sits in a bordered settings row above the totals; amount and limit stay together. Network starts with its description, and its empty additional-host row keeps Add host inline. Audit has one row of Person, Project, Kind and Dates filters; Custom reveals two date inputs. Phones show a Filter button with the active count and a focused sheet. Activity is grouped under sticky day headings, with time only on each row and project chips where present. Shared settings tabs reveal the active tab with padding and show fades at scrollable edges.

### Observability (organization) · 2026-10-25

- **Organization → Observability** is the final section in the sidebar's last group, after Billing and Audit log. The description reads: "Send traces of your organization's Desk runs and project trigger deliveries to your own OpenTelemetry collector. Personal agents and personal Desks are never included."
- **Endpoint** is a text field with `https://otel.example.com/v1/traces` as its placeholder and "OTLP over HTTP." below. **Protocol** is a static settings row, "HTTP/JSON".
- **Headers** are name and value rows, with **Add header** as a text button. Values use Add a secret's password input and Show control. After saving, a value reads **Saved**, with **Replace**; it is never returned or restored into the field. Header values stay outside settings drafts and disappear when the section closes. A changed endpoint origin clears saved header values and says "Re-enter header values for the new endpoint".
- **Include prompts and responses** is a switch, off by default, with "Secret values are always removed. Personal work is never sent." Organization export includes project and organization Desk runs plus content-free project trigger deliveries. It never includes personal agents, personal Desks or per-member metrics. Personal export to a member's own collector is later work.
- **Footer:** **Send test trace** (secondary) and **Save** (primary), beside the settings dialog's Done action. Test uses the saved configuration; unsaved changes say "Save changes before sending a test trace." Results appear inline: "Delivered in 240 ms" in mint, or a plain error sentence. Tests and exports never expose header values.
- **Status** sits below the description once enabled: "Last export 2 minutes ago · 48 spans", or the last error in amber with "Retrying". Before the first delivery it says "Waiting for the first export · 0 spans". **Disable** is a quiet destructive text button below the form.
- Only Owners and Admins see the form. Other members see "Only owners and admins can change observability." Phones use the settings sheet, with stacked header fields, 16px inputs, 44px targets and the pinned action footer. Light and dark themes use the existing settings tokens.

### Integrations (Project → Integrations)

Live providers (2026-10-25): Sentry is the first row, before the retained sample providers. **Connect with a webhook** opens an inline setup with a password **Client Secret** field. Saving reveals a new random webhook URL once with **Copy webhook URL**; reconnect to generate another URL, invalidating the previous one. The instructions read: "In Sentry: Settings → Developer Settings → Custom Integration (Internal) → Webhooks, paste this URL, enable Issue and Error alerts." Save confirms connection; saved secrets and URLs are never restored into the field. Replace requires a new value, and Disconnect revokes ingestion. Only project Admins can connect, replace or disconnect; other members see the connection state and the permission explanation. Setup fields and actions stack in the phone settings sheet using existing controls and theme tokens.

**Review bots** sits below Sentry, initially `coderabbitai[bot]`, with a comma-separated editable allowlist for project Admins. The explicit state reads **Linked to GitHub pull requests** when the project has a mirrored review, otherwise **Not linked to a GitHub pull request**. Help points to Repository settings → GitHub to enable review pull requests. Trusted mirror mappings attach bot feedback to the exact snapshot commit, with the GitHub author, **Bot**, the seven-character snapshot SHA and a GitHub source link. Archived snapshot discussions remain readable so old-SHA feedback stays attached to its original snapshot.

### GitHub review pull requests · 2026-10-26

Repository settings → GitHub offers **Open a GitHub pull request for each review** for connected repositories, off by default. Help reads: "Lets GitHub Actions and review bots such as CodeRabbit check the shared snapshot. Merging still happens in Veltic." The existing switch saves immediately against the repository revision, with Saving and inline error states. Only project Admins can change it; other members see its saved state disabled and "Project Admins manage GitHub review pull requests." Disconnected repositories keep the connection action without a mirror switch.

The task dialog's review section shows a compact **GitHub PR #42** link chip followed by **Draft**, **Open**, **Merged** or **Closed**. Each repository's chip links to its own pull request, with the repository and full head SHA in its tooltip. Chips wrap and keep 44px phone targets. A snapshot without a mirror retains **GitHub pull request: not linked.** Named GitHub checks appear alongside the other candidate-bound checks as **GitHub · {check name}**, with a details link inside the expanded check. Superseded and closed review snapshots preserve their own PR mapping, check results and discussion; closed reviews expose no merge or feedback actions. The existing dialog, theme tokens and phone sheet remain the surfaces for this flow.

The author and project Admins can **Close review**. An inline confirmation explains that its GitHub pull requests close and its review branches are deleted, with **Keep review** focused before the closing action. Closing does not merge code. A review being merged or already partially merged cannot be closed here. Completed closure collapses under **Closed review**, retaining the snapshot and its checks for inspection.

Mirror work reports **Opening GitHub pull request…** as a small status line. A failure shows the server's safe connection or retry explanation in the same area, including when a replacement snapshot or cleanup fails after a PR has already been linked. The PR chip remains usable while that work is pending.

- **The section.** One row per provider: Linear, Slack, Jira, Notion, Microsoft Teams. Each row shows a mark (a lettermark, not a logo), the name, one sentence of what it does, and its state:
  - **Connect**, which until real apps exist creates a "Sample workspace" with an amber "Sample" tag;
  - **Connected to Acme**, with Disconnect;
  - for Slack and Teams, "Posts in #lumen" with Change.
- **Your account.** A second line per connected provider reads "You're linked as @pawel", or "Link your account to start agents from Linear" with **Link**.
- **The privacy line** is the section description above the list, always visible: "Veltic posts task state, plan headlines and review links there. Your prompts, files and terminals never leave Veltic."
- **Provider rows** keep the mark, name, description, connection state and personal link in one divided row, with actions aligned right. Not-connected providers use the same spacing and dividers.
- **Recent events** and sample actions sit in an inline disclosure inside the provider row, opened with its more button. Events use plain words such as "Posted progress on LUM-26", "Linked review to LUM-26" and "Received a delegated issue", with relative times and exact-time tooltips. Provider method names never appear.
- **Development.** "Simulate an event…" (a delegated Linear issue, a Slack mention and so on) shows only for sample installs, as a ghost button within that disclosure.
- **Tools.** In Agent settings → Context, linked providers are listed as "Tools: Linear (through Veltic)".

**Credential connections (2026-11-13).** The provider rows keep their layout, and each row's description says what it really does ("Import Linear issues as board tasks, linked back to Linear.", "Post reviews ready, merges and finished tasks to a Slack channel."). **Connect {provider}** opens an inline form with only the fields that provider needs (Personal API key; Jira site, Atlassian account email and API token; Internal integration token; Incoming webhook URL; Workflow webhook URL), one sentence on where to create the value, and "Veltic checks it with the provider, then keeps it encrypted. It is never shown again." (webhooks: "Veltic sends a test message to check it…"). A connected row shows Connected or Needs a new credential, with Check connection (Send test message for webhooks), Replace credential and Disconnect, whose confirmation says the saved credential is erased and imported tasks stay. Only project Admins connect; members see the state and use **Import issues** or **Import pages**: a search field, a checkbox list with "Already on the board." on items imported before, and Import N selected. Manage connections in Repositories holds a person's private Linear, Jira and Notion connections. Sample workspaces, linking, channel choice and Simulate an event appear only in mock mode.

### Run summaries and handoffs

- **Share changes** gains a step after file selection: **How it was built**.
  - Small muted "Step 2 of 2" precedes the single "How it was built" title. It is a drafted summary to skim and lightly edit, with "Attach to the review" on, using the app's switch control.
  - Only the owner sees spend by default. An unchecked "Include spend in the shared summary" checkbox includes it for reviewers and handoff recipients. The server removes spend otherwise. Device paths are reduced to repository-relative paths; unrelated local paths are omitted.
  - Costs are measured facts in one line: "Cost $0.42 · model $0.30 · compute $0.12 · 14 min". Minutes appear only when measured duration is available; private runs currently do not persist duration. Checks are read-only rows with status icons, or "No checks ran yet". Legacy events without a recorded status do not appear as check results.
  - Plan and Decisions are prefilled auto-height textareas, two to six lines. Hide empty sections, offering "+ Add a note" for Decisions. Commands are a read-only mono list with a remove button per line.
  - The footer follows the existing dialog style: Back (ghost), then the primary action; retain Cancel where already present.
  - The note: "Only this summary is shared, never your conversation."
- **The review dialog** shows an approved summary as a "How it was built" disclosure under the files. Binary files show their size, with PNG, JPEG, GIF, WebP and SVG image previews up to 500 KB. Files above the 10 MB binary transport cap have an explicit owner warning in Changes and Share.
- **Merge confirmation** includes "Mark LUM-19 done", checked when this is the task's only open review and unchecked when other reviews remain. The checkbox controls task completion independently of publishing the selected code.
- **Hand off to a teammate…** is a Workspace menu item. It reuses the share selection, then adds:
  - "To" (project members), first in its own group above the summary;
  - the summary;
  - the note "They start their own agent with these files. Your conversation and terminals stay private." immediately above the footer.

  The recipient gets a Needs you item, "Pawel handed you CSV import", with **Start my agent**.
  A task dialog retains its existing "Start my agent" action and offers a separate "Start from Pawel's handoff" only for a pending handoff addressed to the current user. The handoff starts with the published files and approved summary.

### Network, backups and checks (agent workspace)

- **Blocked hosts.** A blocked connection shows in the conversation as a quiet Veltic notice: "Blocked a request to api.stripe.com", with **Allow for this agent**. Runtime's Network group starts with "Package registries, model providers and Veltic are always allowed." Then "Allowed for this agent" has removable workspace-host chips and an inline host input plus Allow. "Blocked recently" rows show the host at the same mono size as allowed-host chips, with muted small count and relative time, and Allow. Organization allowances are identified separately and cannot be removed here.
- **Agent settings → Runtime → App data** lists each database's name, kind and measured size on one line, with its last backup below. **Back up now** sits in the group header. A compact history lists backup times and sizes with Restore… per row; its inline confirmation states what will be replaced and from when in one sentence, and progress stays visible.
- **Stop pending** stays visible in the header and conversation until compute stops. Final backup failures cannot leave compute running indefinitely; a completed stop names the missing backup and retained workspace disk. Repeated identical backup alerts share one disclosure with a count.
- **Live subscription models** remain selectable before sign-in and say "Sign in on first run". The workspace runs the official CLI sign-in; sample connections exist only in mock mode.
- **Model-call errors** use a plain cause sentence in the conversation with raw detail in its disclosure. A Done agent has no Pause action. Spending-limit presets include Custom with a validated number input using the same server bounds.
- **Native preview** uses a 320px concept phone and at least a 480px live simulator stage when the desktop conversation is open; the preview pane scrolls if needed. Held touches require verified simulator support; the current stream declares long-press unsupported and does not turn a hold into a tap.
- **Review checks** read "Typecheck · passed · `a1b2c3d`", with command and output in the disclosure. Only older checks carry the muted amber "Ran on an older version" tag.

### Tool activity · 2026-10-20

Model waiting (2026-10-20): after ten seconds in a model call, Current work shows `Waiting for DeepSeek V4.1 Flash · 32 s`, with a live seconds counter. At 45 seconds add `slow response from Fireworks`. Use the existing waiting indicator, status line and quiet Veltic conversation notices. A retry reads `Retrying the model call (1 of 1)`. All unhealthy deployments leave an explicit provider waiting state. Once per endpoint change, say `DeepSeek's main endpoint is slow; continuing on a pinned deployment of the same model.` or `DeepSeek's main endpoint is slow; continuing on GLM-5.3 Flash, as your organization allows.` The actual chosen catalog model replaces GLM when another backup was selected. After restart, say `Veltic restarted; continuing where the agent left off.` Organization Models has `When Veltic AI is degraded, continue on a backup model`, off initially, with the existing priced model picker restricted to supported Fireworks deployments. Only the owner edits this choice; other members read it.

The conversation leads with plan steps when a run has a plan. Each step has a status icon and text, a heading, a short summary from its agent message (or an action count and measured duration), and a measured duration. A short agent message of one or two sentences appears once as the summary, wrapping fully when needed. A longer or formatted message appears once as the body with no derived subline. Step messages appear above the actions inside that step. Actions are folded under a count by default; the current running step opens on desktop and folds when completed. Phones start with every action group folded. Earlier requests retain their saved plan when available; events without matching metadata remain visible. Plan-update events never appear as activity rows. The final answer stays outside the folded actions, with Veltic's generated **Running now** section shown as a compact table: repository, service, port, status and Open preview. That action selects the same service in the workspace preview.

Each tool remains one compact disclosure, updated in place. Its sentence-case plain description is the primary label; the raw command or path is secondary mono text, truncated with its full text on hover and inside the disclosure. Missing descriptions use a readable action fallback. Status, duration and redacted output remain available. Browser tools show a small screenshot thumbnail, opening full size. Runs without a plan retain a flat list with the same descriptions. Phone summaries keep 44px targets. Only text the model writes appears as an agent message; tool starts and grouped tool recaps never impersonate it. Older commands with no saved result say Recorded and explain that output was not recorded.

Before the first agent step, **Starting your sandbox** shows the setup's live progress, status and measured timings. Labels follow the confirmed machine, volume, repository and agent stages; durations use successive receipt timestamps. Older startup data uses its current progress text without invented step completion or timings. Known blocked-host receipts use the supplied label and category, for example "Blocked Wrangler telemetry (sparrow.cloudflare.com) · 3 times · safe to keep blocked", with a quiet Allow text button. An agent allowance shows Allowed for this agent and an Undo text button, which removes that allowance through the revision-checked operation and confirms the hostname in a toast. Organization allowances cannot be undone here. Safety copy follows the backend's known-host safeToKeepBlocked field. Unknown hosts retain the existing notice and permission checks. Local router, neighbour and multicast housekeeping never produces a blocked-traffic notice. Real application denials and network errors remain visible.

### Sign-in

The `/device` approval page shows the eight-character code in large mono text, the requesting IP and age, and "Does your iPhone show this code?". Approve stays disabled until "My iPhone shows this code" is checked. Changing the code clears that confirmation. Keep "Only approve a code you requested on your own iPhone just now." visible. Expired, denied or used codes cannot be approved. iPhone sessions use only the companion operations; sensitive settings require a browser sign-in.

- The sign-in card offers **Email me a link or code** under the password form.
- That switches to:
  - the email field;
  - Send;
  - a code input (6 digits, mono, auto-advance and paste);
  - "Check your email. The link signs you in, or type the code.";
  - Resend after 30 s.
- Errors are inline and never say whether an email exists.

Review refinement (2026-10-16): after sending, replace the email input with "Sent to pawel@example.com · Change". Change returns to the email step. Password and invitation alternatives share one quiet line separated by a middle dot. Pasting a complete six-digit code fills all boxes and submits immediately.

## Desks, secrets and notifications · 2026-10-19

Security confirmation (2026-10-26): agent-requested hosts in Keys start unchecked, including secret host bindings and imports. Each host is confirmed explicitly; organization-blocked hosts show "Your organization allows only the hosts in Organization → Network". A new observability endpoint origin clears saved header values and shows "Re-enter header values for the new endpoint". Sentry webhook URLs are shown once after connect; reconnect rotates the URL and disconnect invalidates it.

Builders move their existing products into Veltic, and Veltic aims to be the place where a business's persistent agents run. This section adds real **secrets**, **desks** (persistent agents at personal, project and organization level that replace and extend project agents) and **notifications** that reach people outside the browser. It reuses the existing patterns: the settings dialog's scopes and sections, focused dialogs, the board's Suggested lane, Needs you and the conversation. The only new place is a **Morning brief** section on Home. There are no new pages or sidebar items: desks are configured rarely and read daily, and daily reading already happens on Home and the board. A solo builder meets secrets when an app needs a key, and desks only once they add one.

### Where things live

| Thing                                      | Where                                                                                     | Not                                                            |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Personal, project and organization secrets | A **Secrets** section in Personal preferences, Project settings and Organization settings | A secrets page; values pasted in chat                          |
| What one agent actually gets               | Agent settings → Runtime → **Secrets**                                                    |                                                                |
| An agent asking for a key                  | Its question in the conversation, with a secure field; a Needs you row                    | A message in the transcript; Ask Veltic; a notification action |
| Desks                                      | A **Desks** section in each scope; each desk opens the **desk dialog**                    | A Desks page or sidebar item                                   |
| One run's brief                            | The desk dialog's Briefs view                                                             |                                                                |
| What desks found since you last looked     | **Morning brief** on Home, after Needs you                                                | An inbox, a bell or an activity dashboard                      |
| Findings                                   | The project's Suggested lane, its board (To do) or the brief only                         |                                                                |
| Channels, Morning brief time, quiet hours  | Personal → Notifications                                                                  |                                                                |
| What a desk interrupts you about           | **Notify me** in the desk dialog, and Personal → Notifications                            |                                                                |

**Section order.**

- Organization: General; Instructions; Agent defaults; Models; Compute, **Desks**, People; GitHub; Network; **Secrets**, Billing; Audit log.
- Project: General; Instructions; Agent roles; Agent defaults, **Desks** (renamed from Agents, same place), **Secrets**; Sharing; Integrations; People. `/settings/project/agents` opens Desks.
- Personal: Profile; Make it yours; Appearance; Layout; Shortcuts, Notifications, Subscriptions; API keys; **Secrets**, Instructions; Agent roles; **Desks**.

Desks and Secrets carry their own actions, so the settings footer shows only Done there (add both to `canSave`'s exclusions). API keys stays separate: it holds model-provider keys for reaching models; Secrets holds what apps and their code use.

**Routes.**

- `/settings/<scope>/secrets` (`?id=<projectId>` for a project). `&add=NAME` opens Add a secret with the name filled.
- `/settings/<scope>/desks?id=<scopeId>&desk=<deskId>` opens the desk dialog; `&view=briefs|setup|history` picks the view and `&run=<runId>` one brief.
- Like the workspace's `?do=`, `add`, `desk`, `view` and `run` open their dialog once and are removed from the URL.

### Secrets

**Words.** The interface says secret, value, **stand-in** (never placeholder), **Sent only to** {hosts} and **Visible to the app**. It never says brokered, egress or proxy. "Intercept" appears only in the sentence promising that Veltic never intercepts coding tools' model traffic.

#### The Secrets section

- **Intro** (`st-intro`, one line per scope):
  - Personal: "Only your agents get these. Teammates, desks and organization owners never see them, not even their names."
  - Project: "Every member's agents in Lumen get these, and so do Lumen's desks. Members see names and details, never values."
  - Organization: "Every agent in Larkspur gets these unless its project or its owner sets the same name. Members see names only."
- **Heading row:** "Secrets" with a muted count, then **Paste .env** and **Add secret** (`button small`, plus icon) on the right, for people who manage this scope. On phones the two buttons wrap under the heading.
- **Groups:**
  - Personal shows **Everywhere**, then **Only in** with a project select (your projects, the current route's first), like Personal → Instructions.
  - Project shows its own secrets, then a closed disclosure **From Larkspur · 4**: organization secrets by name only, each marked "Overridden in Lumen" where the project sets the same name.
  - Organization shows one list.
- **A row.** A two-column grid (`minmax(0, 1fr) auto`), 12px vertical padding, `--border-soft` dividers, at least 56px tall. The whole row is the target, with the card hover surface and a chevron; focus is the inset 2px accent ring (`outline-offset: -2px`).
  1. The name in JetBrains Mono 13px, weight 500, truncated with the full name in a tooltip. Then the mode tag (`product-tag`, 11px): a send icon and "Sent only to api.stripe.com", with "+2" when there are more hosts (the tag's accessible name lists every host; the tooltip too), or an eye icon and "Visible to the app". Neither uses a state colour.
  2. Meta, 12px `--muted`: "ends 7f3a" in mono (only when the value has 16 or more characters), "Set by Sarah · 3 d" (or "Changed by"), then use: "128 uses · last 2 h ago", "Not used yet", or for Visible to the app "Use isn't counted".
  3. Only when it applies, one line with a layers icon, written for the viewer:
     - "Your personal value is used in your agents" (only its owner sees this);
     - "Overrides Larkspur's value";
     - "Lumen uses its own value" (organization admins; only projects they can see).
  4. Amber, when the stand-in was blocked this week: "2 blocked requests this week · See uses".
- **Read-only rows** (project members) have no chevron or hover. Organization members see the name alone on a 40px line. Viewers and Guests don't see the section (see Open questions).
- **States:**
  - Loading: "Loading secrets…" (`role=status`).
  - Error: "Secrets could not load." with Try again.
  - A server without its encryption key replaces the actions with a notice: "Secrets are off on this Veltic server until its administrator sets an encryption key."
- **How secrets reach agents** closes every Secrets section as a disclosure (`rv-disclosure`) holding the honest limits below.

Empty states:

| Scope                | Title                       | Text                                                                                                   | Actions                                 |
| -------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| Personal             | No secrets yet              | "Add the keys your apps need. Only your agents get them."                                              | Add secret · Paste .env                 |
| Project              | No project secrets yet      | "Project secrets reach every member's agents in Lumen and its desks. Members see names, never values." | Add secret · Paste .env (Admins)        |
| Project, member      | No project secrets          | "Lumen's Admins add these. To use your own key, add it under Personal → Secrets."                      | Your secrets                            |
| Organization         | No organization secrets yet | "Every agent in Larkspur gets these, unless a project or person sets the same name."                   | Add secret · Paste .env (Owner, Admins) |
| Organization, member | No organization secrets     | "Owners and Admins manage these."                                                                      |                                         |

#### Add a secret

A focused dialog, 560px wide; a bottom sheet on phones. Its title is "Add a secret", or the secret's name when editing. Focus lands on Name, on Value when the name is filled in, and on the dialog itself when editing.

1. **Scope.**
   - Opened from a section, it is a fixed line: a lock icon and "Only you · every project", "Only you · Lumen", "Lumen · members' agents and desks" or "Larkspur · every project".
   - Opened from anywhere else (an agent's question, App setup, first-run Next steps), it is a **Save to** select offering only scopes the person may manage. It defaults to Only you in the current project, except in a project whose only member is its Admin, where it defaults to the project.
2. **Name**, mono.
   - Letters become capitals, and spaces or dashes become `_`, as you type. Help: "Capital letters, digits and _."
   - Error: "Start with a letter or _, then use capital letters, digits and _."
   - A known provider adds a muted line: "Stripe · from the name", or "Stripe live key · from the sk_live_ prefix" once a value is pasted.
   - Editing locks the name, with the help "To rename it, add a new secret and delete this one."
3. **Value**, mono, `type=password`, with a Show button (eye icon, `aria-pressed`, labelled "Show value") that reveals only what was typed here.
   - Editing: the field is empty, with the placeholder "Leave empty to keep the current value" and the help "The saved value ends 7f3a. Veltic never shows a saved value."
   - A paste with line breaks, or **Choose file** (up to 64 KB: `.pem`, `.p8`, `.json`), turns the field into a summary row, "Private key · 27 lines · 1.7 KB", with Clear. Multi-line values are never drawn.
   - Checks under the field: surrounding spaces are trimmed ("Removed spaces around the value", muted); a Veltic stand-in pasted by mistake blocks saving ("This is a Veltic stand-in, not the real value. Paste the key from Stripe.").
   - The value never enters the settings draft store, the URL, a toast or a log, and closing the dialog drops it. The field sets `autocomplete="off"`, `spellcheck="false"` and `autocapitalize="off"`.
4. **How agents use it**: a fieldset of two radio cards (`check-option`, side by side from 520px, stacked below, 12px apart, at least 96px tall).
   - **Sent only to chosen hosts**, with a Recommended tag for HTTP API keys: "Your code and the agent see a stand-in. Veltic puts the real value only into HTTPS requests to the hosts you list."
   - **Visible to the app**: "The real value is in the workspace, so your app, the agent and anything it runs can read it. For database URLs, signing keys and anything not sent to an API."
   - "What this means", under the chosen card, opens the matching honest-limits paragraph.
   - For model-provider keys (the never-brokered list), the first card is disabled with its reason visible beneath: "Not for model provider keys. Coding tools like Claude Code call their provider directly, and Veltic never intercepts that traffic."
   - For providers Veltic's own agents can use (Anthropic, OpenAI, Google AI Studio, xAI, OpenRouter), a muted line with a link: "For Veltic's agents to use your Anthropic account, add it under API keys. This secret is for your app's code."
   - Names starting `VITE_`, `NEXT_PUBLIC_`, `EXPO_PUBLIC_` or `PUBLIC_` get an amber line under the first card: "This name is built into the browser app, so the browser would get the stand-in. Use Visible to the app."
5. **Destinations**: a host chip field labelled **Sent only to** with the first card, or **The app may call** with Visible to the app. Both modes retain and allow these hosts. Model-provider hosts are accepted for Visible to the app; only the first card refuses them.
   - Chips: mono 12px, 24px tall, 6px radius, each with a remove button ("Remove api.stripe.com"). The input follows them, placeholder `api.example.com`. The field uses `--border-strong` and shows the 2px accent ring while focused within.
   - Enter, comma, space or Tab adds; Backspace in an empty input removes the last chip and announces "Removed api.stripe.com".
   - A pasted URL keeps only the host ("Kept only the host", muted). `*.` is allowed only at the start. Up to 20 hosts. At least one: "Add a host, or choose Visible to the app."
   - **Suggestions** sit under the field: "Suggested for Stripe" and dashed chip buttons "+ api.stripe.com", from the known-providers table.
   - **Refusal** of a never-brokered host, in red under the field (`role=alert`); the chip isn't added: "Veltic never puts secrets into requests to api.anthropic.com. Coding tools reach their models there directly and Veltic doesn't intercept that traffic, so this secret can only be visible to the app." Button: **Make it visible to the app**.
   - With paired Veltic Host devices, one muted line: "Not on your devices yet. Agents on Pawel's MacBook Pro get only secrets visible to the app."
6. **Uses** (editing only).
   - The last 14 days by host, one row each: "api.stripe.com · 128 sent · 0 blocked · last 2 h ago".
   - Blocked counts are amber, explained once: "Blocked: the stand-in was sent to a host this secret isn't for. Nothing was sent."
   - Visible to the app: "Veltic can't see when your app reads this value, so uses aren't counted."
   - Then "Revision 3 · changed by Sarah · 3 d ago".

**Footer.** Cancel and **Save secret** (Save changes when editing); when editing, Delete sits apart on the left (danger ghost). Ctrl/Cmd+Enter saves.

- Saving disables the buttons and reads "Saving…". The typed value stays in the field until the dialog closes.
- Success closes the dialog, returning to the section or question that opened it, with the toast "STRIPE_SECRET_KEY saved. Agents get it on their next step."
- Invalid input focuses the first problem and saves nothing.
- A revision conflict: "Sarah changed this secret first. Her version is shown and your value wasn't saved. Save again to replace it." The typed value stays.
- Any other failure: "The secret wasn't saved. Try again."
- **Delete** confirms in the footer, focusing the safe button: "Delete STRIPE_SECRET_KEY from Lumen? Agents lose it on their next step. Apps that already read it keep it until they restart." When a broader value exists, it adds "Larkspur's value applies again." Buttons: Keep secret, Delete secret.

#### Paste a .env file

A focused dialog, `min(860px, 100vw - 32px)` wide; a full-height sheet on phones.

- **Paste.** A mono textarea (10 rows, 13px) and Choose file, under the line "Veltic reads each line and suggests how agents should use it. Nothing is saved until you choose Save." **Review** is the primary (Ctrl/Cmd+Enter). The text is cleared when the review opens; Back returns to an empty field.
- **Review.**
  - Top: **Save to** (scopes the person manages, defaulting to the section's) and a live summary, "12 found · 9 selected · 2 replace current values · 1 skipped".
  - A table, one row per key:
    - include checkbox (32px; the header checkbox selects all, with a mixed state);
    - Name (mono, `minmax(160px, 1fr)`);
    - Value ("ends 7f3a", "3 lines" or "Empty", 96px);
    - How agents use it (a compact select: Sent only to hosts, Visible to the app; 184px);
    - Sent only to (a compact chip field with suggestions, `minmax(180px, 1.4fr)`; Visible shows “The app may call” and its detected hosts).
  - Notes span the row beneath, 12px:
    - why, muted: "Stripe · from the sk_live_ prefix", "Database URL", "Unknown name · visible to the app until you add a host";
    - overrides: amber "Replaces your current value (ends 91c2)"; muted "Overrides Larkspur's value"; amber "Lumen's own value still wins in Lumen";
    - locked to Visible: "Model provider key · never sent only to hosts", "Built into the browser app";
    - skipped, unchecked and disabled: "Empty in the file", "A Veltic stand-in, not a value", "Appears twice; the last one is used", "Not a valid name", with **Use NEXT_PUBLIC_URL** when the fix is obvious.
  - A parse problem shows above the table as an amber notice: "Line 14 couldn't be read: a quote isn't closed. The other lines are below."
  - Footer: Back (ghost), Cancel, **Save 9 secrets** (the count follows the selection; disabled at 0). It saves everything in one operation.
    - Success: "9 secrets saved to Lumen." The new rows settle in once.
    - Failure saves nothing: "Nothing was saved. Try again."
    - A conflict names the row: "Sarah changed STRIPE_SECRET_KEY while you were reviewing. Check its row, then save again."
  - Under 760px each row becomes a card: checkbox and name, value hint, the mode select, the chip field, notes. The footer stays pinned.

#### What an agent gets (Agent settings → Runtime)

- A **Secrets** group after Network: "What {agent} gets after precedence. Values never show here."
- One row per effective secret: name (mono), where it comes from (Yours, Lumen or Larkspur) and the mode tag. "2 overridden" is a disclosure listing the losing values struck through, each with the one that wins.
- On a Veltic Host device, secrets sent only to hosts are amber: "Not on Pawel's MacBook Pro".
- Links: **Your secrets**, **Lumen secrets**. Footnote: "Changes reach this workspace on the agent's next step."
- Runtime → Network shows hosts added by secrets as chips marked "for STRIPE_SECRET_KEY", which can't be removed there. Organization → Network adds: "Hosts from secrets are allowed only in workspaces that get those secrets."
- **Where should this run?** In Start agent, a device card adds "3 secrets sent only to hosts aren't available on devices yet" when the project has any.

#### The agent asks for a secret

Agent questions collect one or several names in the Keys panel below. The conversation keeps only the count and Open, never a value field. Legacy `request_secret` calls use the same panel with one row. Needs you opens that panel, and phones answer in its full-height sheet. Notifications carry only names or the generic lock-screen line when privacy is on.

The composer keeps “Message CSV import…” and a hint, “Use the Keys panel for RESEND_API_KEY. Messages are kept in the transcript.” A message that looks like a credential gets “This looks like a key. Messages are kept in the transcript.” with **Add as a secret** (moves the value into Add a secret and clears the composer) and **Send anyway**. Ask Veltic never collects values; it offers “Secrets go into a secure field, never a message.” and **Add a secret**.

#### Keys needed to run a repository (2026-10-20)

The setup agent reads configuration templates, environment references in code, README environment sections, framework or platform config and outbound HTTPS calls in server code immediately after reading the repository. It asks for every missing key and network destination together, once, through `request_secrets`. The optional `network` list includes services called without keys, with a reason and source locations. Comments, documentation links, local/example hosts and rendered UI links do not count as calls. Sources retain paths and line numbers, never example values. Variables with fallbacks are optional; Cloudflare D1, KV and R2 bindings explain local Wrangler storage and ask for no key. Already effective secrets and platform variables are omitted. The agent continues installation and builds while the question waits, and names the features left off by optional keys.

**Workspace pane.** An open request adds **Keys** first beside Preview, Files and Changes, with a key icon and an amber count. It opens once for that question; later updates never take the person away from another tab. The heading is “Siftly needs 3 keys to run”, followed by “Values go to Veltic's encrypted store. The agent and this conversation only ever see their names.” This describes the secure collection step; Visible to the app still exposes the saved value to the workspace, as its mode controls explain.

Each separated row has the name in mono, Required or Optional, the one-line reason, and “Found in `.env.example:4`”, with further sources collapsed. The mode line says “Sent only to api.x.com · Change” or “Visible to the app · the app may call bsky.social”, with a reason. `NEXT_PUBLIC_*` and `VITE_*` are always visible to the app, labelled “built into the browser app”, with an explicit public configuration warning. Change reuses Add a secret's mode cards, host chips and refusal of coding-tool provider hosts. Values use the existing password field and Show control; they never enter drafts, URLs, toasts, events or conversation text.

**Save to** defaults to **Only you in Siftly**, including for a solo Admin. This panel-specific default refines decision 1 below; the project option is offered only to people allowed to manage its secrets. **Save keys** saves every filled row and resumes the agent in one atomic, idempotent, revision-checked operation. Partial saves keep the remaining names available. The receipt shows “Added · api.x.com allowed” for each key with destinations; the Keys tab disappears when none are missing. The agent restarts the app to pick up its new configuration.

**Paste .env** opens the existing import dialog with the requested names prefilled; matching names are selected for review. **Skip for now** continues without keys. Missing or skipped keys appear as one compact amber chip at the end of the preview service row: a key icon and "2 keys missing", named "2 keys missing. Some features are off. Open keys". It opens the same Keys panel, including on phones. No keys state adds a banner, strip or extra row to Preview. After every key is saved there is no confirmation strip; the panel keeps its per-key receipt until the Keys tab disappears. The conversation request changes from "Asked for 9 keys · Open" to "Added 9 keys" with a check icon, or "Added 7 keys · 2 skipped · Add" for a partial save; Needs you has one key-icon row, “Siftly needs 3 keys”, opening the panel. Phones use the same entry points and form in a full-height sheet with Close, Escape, contained keyboard focus and a fixed action footer.

Network access (2026-10-25): under the keys, **Network access** says “Siftly's apps also call these services”. Each hostname has an unchecked checkbox requiring explicit confirmation, its reason and “Found in mockups/lib/discovery.mjs:42”, with extra sources collapsed. Save keys atomically saves the filled keys and checked hosts to this owner and workspace; Skip for now saves neither. Values visible to the app, including file delivery, retain their declared destinations. Unlocked organizations permit each effective secret's explicitly confirmed hosts. When workspace extensions are disabled, only organization network hosts, shared known-provider hosts and hosts on Owner/Admin-managed organization secrets are permitted. Secret hosts have the same explicit checkboxes and blocked-host copy. Changing or deleting a secret removes its old destinations on the next policy sync unless another allowance grants them. The policy sync finishes before the saved-keys note reaches the agent, which then restarts the affected apps.

When workspace extensions are disabled, replace the checkboxes with “Your organization allows only the hosts in Organization → Network. Ask an owner to add these.” Keep the host list, reasons and sources, and offer **Copy list**. Owners and Admins also see **Add to organization**, which updates Organization → Network's Also allowed list through its existing operation. A blocked app call reaches the running agent as a network notice; the agent identifies the service in one sentence and requests access in the same Keys panel.

#### Hidden values and refusals

- **Hidden values.** `[secret:NAME]` in the conversation, tool output, file views and review diffs renders as a small mono chip with a key icon and the name, titled "Value hidden". Terminals print it as dim text.
- **A blocked stand-in** is a quiet Veltic notice in the conversation, like a blocked host: "Blocked a request to api.example.com carrying the stand-in for STRIPE_SECRET_KEY. It's sent only to api.stripe.com." People who manage the secret get **Send it to api.example.com too**, which opens the edit dialog with the host added but not saved. Others read "A Lumen admin can add the host."
- **Share changes** refuses a value visible to the app with an amber notice: "apps/api/src/config.ts contains the value of SESSION_SECRET. Remove it, then share again." Open file sits beside it, and the share button is disabled.
- **Instruction and role lint** now says "Looks like a credential. Instructions reach every agent run; add it as a secret instead." with **Add as a secret**.
- **App setup's** "Missing MAIL_API_KEY" offers **Add MAIL_API_KEY**; first-run Next steps' "Add a secret" opens Add a secret.

#### Honest limits

The "How secrets reach agents" disclosure, word for word:

- **Sent only to chosen hosts.** Your code and the agent get a stand-in, such as `sk_live_vsec_…`, in `.env.local`. When the workspace makes an HTTPS request to one of the secret's hosts, Veltic swaps in the real value in the headers and URL path or query, never the body. Requests using HTTP do not get the real value. A stand-in sent to another host that handles secrets is blocked and counted. Hosts without a secret keep their encrypted connection, so a stand-in sent there passes through as inert text and isn't counted. The preview browser, Java, Rust with bundled certificate roots and certificate-pinning tools don't trust the workspace certificate; they need Visible to the app. HTTP/2-only clients such as gRPC also need Visible to the app. Sandboxes created before October 19, 2026 need restoring into a new sandbox before secrets sent only to hosts work.
- **Visible to the app.** The real value is written to `.env.local` in each of the agent's repositories, outside Git. Your app, the agent and anything it runs can read it, print it or send it anywhere the workspace may reach. Veltic hides it in the transcripts, terminals and logs it keeps, and won't share changes that contain it.
- **Your devices.** Agents on Veltic Host devices get only secrets visible to the app. Secrets sent only to hosts work on Veltic Cloud for now.
- **Model provider keys.** Keys for Anthropic, OpenAI, xAI and other model providers used by coding tools are never sent only to hosts. Coding tools like Claude Code and Codex talk to their provider directly, and Veltic never intercepts that traffic. Keep such keys visible to the app, or add them under API keys for Veltic's own agents.
- **Who gets what.** Your personal secrets reach only your agents. Project secrets reach every member's agents in that project, and its desks. Organization secrets reach every agent in the organization. The most specific value wins: yours in one project, then yours everywhere, then the project's, then the organization's. Desks never get anyone's personal secrets.
- **How they're kept.** Values are encrypted and never shown again after saving. Ask Veltic, notifications and the audit log see names, never values, and personal secrets never appear in the audit log.

### Desks

**Words.** Desk, brief, finding, Morning brief, version, Try this version, In use. Templates are names people choose, not engines. The form says "When it runs" and "Where findings go", never triggers or routing.

#### Where desks live and how people find them

- **Settings.** Personal → Desks (only you), Project → Desks (members see, Admins manage; it replaces Agents in the same place) and Organization → Desks (everyone sees what applies to them; the Owner and Admins manage).
- **Project → Desks** lists the project's desks, then **Also watching Lumen**: organization desks that cover it, one line each ("Security desk · Larkspur · Daily at 6:00 · Active") with Open.
- **Personal → Desks** lists your desks, then **Other desks you can see**, grouped by scope ("Larkspur · 2", "Lumen · 1"), each with Open. It is the one list of every desk you can see.
- **Home.** The Morning brief's heading links Desks; every item names its desk, and the name opens it.
- **The board.** Lane cards and the suggestion dialog name the desk; tasks a desk created say "From Security desk".
- **⌘K** offers Morning brief, Add a desk, and each desk by name with its scope ("Market desk · Larkspur"). The account menu gains **Desks**, which opens Personal → Desks.
- **One teaching row.** An organization Owner or Admin with two or more projects and no desks sees, where the Morning brief would sit: "Get a Morning brief: a desk can watch your products overnight." with Add a desk and Not now. Not now hides it for good.
- **Migration.** Existing project agents become project desks with the same names, runs, memory and spend; Market Scout becomes Market desk. Project → Desks says once: "Project agents are now desks. They run as before." with Got it.

#### The list

One row per desk, the whole row the target, with hover and a chevron (as project agents today):

- the template icon, the name, and a muted "v4";
- organization and personal desks add coverage: "All projects · 2 external products" or "Aldera, BugNest and Siftly";
- the cadence line, "Daily at 7:00 · next in 3 h" (plus "and on merges to main" when it applies), with the state right-aligned on the same line:
  - Active (mint dot);
  - Running (the live-work shimmer: "Running · reading pages");
  - Paused (with who and why);
  - Slowed down (amber: "Few findings were used, so it runs every 2 days");
  - Paused at its monthly cap (amber);
  - Waiting for AI access (amber);
- this month's spend against its cap as the thin bar (`au-budget-bar`), "$4.20 of $20 this month";
- "18 findings · 7 used", with an amber "Last run failed" tag when it did.

Organization members see neither the spend line nor projects they aren't in: coverage reads "Your projects and external products".

Empty states:

| Scope        | Title                        | Text                                                                                                     |
| ------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| Personal     | A desk keeps watch for you   | "Desks run on a schedule, check what you ask and file a short brief. Only you see your desks."           |
| Project      | A fresh look at your product | "Add a desk to bring evidence-backed suggestions to your board."                                         |
| Organization | Watch every product at once  | "An organization desk covers all of Larkspur's projects and any products you list, and files one brief." |
| Read-only    | No desks yet                 | "Admins add Lumen's desks." (or "Owners and Admins add Larkspur's desks.")                               |

Each has **Add a desk** when the person may add one. Loading reads "Loading desks…"; failure "Desks could not load." with Try again.

#### Add a desk

**Add a desk** (`button small`) in the heading replaces the list with the templates, with a Back to desks link.

**Where it lives** comes first only when Add a desk starts outside a Desks section (Home, ⌘K). Three radio cards, each saying who sees it and who pays:

- **Larkspur · all projects**: "Every member sees items about their projects · Larkspur's account";
- **One project**, with a project select: "Lumen's members · Lumen's budget";
- **Only you**: "Only you · counts toward your monthly limit".

It preselects Larkspur for the Owner and Admins, the current project for its Admins, and otherwise Only you.

**Templates** are radio cards in a two-column grid (each at least 280px, 12px apart; one column on phones): an 18px icon, the name (14px, 500), one sentence (13px), a defaults line and what it needs (12px, muted), and a rough monthly cost marked "estimate". Cards that don't fit the scope are disabled with their reason.

| Template                | Sentence                                                                                                                       | Defaults                                                                                         | Needs                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| **Market desk**         | "Scans the web each morning for what people say about your products and competitors, and turns gaps into suggestions."         | Daily at 7:00 · web search, Hacker News, GitHub, your published code, the board · Suggested lane | "Nothing. Listing competitors sharpens it."      |
| **Growth desk**         | "Follows trends, launches and conversations in your markets and drafts post ideas for each product."                           | Weekly on Monday at 8:00 · web search, Hacker News, pages · Brief only                           | "Nothing"                                        |
| **Security desk**       | "Checks each product's dependencies for new vulnerabilities and malicious packages, and scans published code for leaked keys." | Daily at 6:00 and when a lockfile changes · urgent and high to the board, the rest to Suggested  | "Code in Veltic. External products are skipped." |
| **Competitor Watch**    | "Follows competitors' pages and says what changed and what it means for you."                                                  | Daily · the pages you list · Suggested lane                                                      | "Competitors' pages"                             |
| **Preview Walkthrough** | "Uses your published app like a person would and reports what's broken or confusing."                                          | Weekly and on each release tag · Suggested lane                                                  | "A project's published app" (projects only)      |
| **Overnight digest**    | "Sums up what your own agents did, where they wait and what they spent since yesterday."                                       | Daily at 7:00 · your agents' activity · Brief only                                               | "Nothing" (Only you)                             |
| **Custom**              | "Write its instructions and choose what it reads."                                                                             | Nothing turned on                                                                                | "Instructions"                                   |

Continue opens the desk dialog's Setup filled from the template, titled "New desk". Its footer holds a checkbox **Run once now** ("up to $0.50", checked) and **Add desk** (primary), which saves v1 as the version in use.

#### The desk dialog

A focused dialog, `min(1040px, 100vw - 32px)` wide and `min(86vh, 880px)` tall, opened from any desk row, brief item or link. Back and Escape return to the settings section it came from, drafts intact. Focus lands on the active view tab.

- **Header:** the icon and name, then one line: scope ("Larkspur · organization desk", "Lumen · project desk", or a lock and "Only you"), state, "v4 in use", and "$4.20 of $20 this month". On the right, **Notify me**: a menu button showing the current choice ("Urgent only") for everyone who can see the desk; it changes only their own notifications.
- **Views:** a compact segmented control, **Briefs**, **Setup** and **History** (`role=tablist`, arrow keys move). New desks open on Setup, others on Briefs.
- **Footer**, by view:
  - Briefs, and Setup without changes: Delete apart on the left (managers only), then Pause or Resume, Run now and Done.
  - Setup with changes: "Unsaved · becomes v5 · Compare with v4" on the left, then Discard changes (ghost), **Try this version** and **Save and use v5** (primary).
  - History and read-only views: Done.
- **Delete** confirms in the footer, focusing the safe button: "Delete Market desk? Its briefs and memory go too. Suggestions and tasks it made stay." Keep desk, Delete desk.
- **Run now** queues at once with the toast "Market desk is running. Its brief appears here." Pause asks nothing and says "Paused by Pawel · now".
- **Phones:** a full-height sheet. The segmented control sticks under the header. The footer keeps its primary and moves Pause, Run now and Delete into a More menu.

Polish refinement (2026-10-19): Back to desks is a quiet, left-aligned ghost action with a left chevron above the title, shared with the template picker. The title carries the template's own icon; Overnight digest uses a clock. Header facts use middle-dot separators, retaining the state's dot. Programmatically focused brief headings and articles have no focus outline; interactive controls retain keyboard focus indicators. Desk row details share the name's left edge, with a short budget bar beside the spend. Empty Desks sections keep only the empty state's Add a desk action. Settings section labels never shrink: the active section is fully revealed with padding and edge fades, including with arrow keys, Home and End. Choose file stays left-aligned beneath the secret value.

##### Setup

Two columns: the form (up to 640px) and a 288px **This desk** summary on a sunken panel, like Start agent's How it runs, 32px apart with 24px padding. Under 900px the summary follows the form. Sections use the settings group rhythm: an h3, one line of help, controls, a divider.

1. **Name** and **Instructions**, "What should it watch for?": an auto-growing textarea (6 to 20 lines) prefilled by the template, with a counter "1,240 of 8,000". A credential is refused with the lint line "Looks like a credential. Desks don't need keys in their instructions."
2. **Covers.**
   - Organization desks: a switch, **All projects in Larkspur** (on; "New projects are included as they're created"). Turning it off shows each project as a toggle chip (`chip-toggle`, `aria-pressed`, check icon).
   - Project desks: "Lumen", fixed.
   - Personal desks: toggle chips for your projects.
   - **External products**, "Products whose code isn't in Veltic, such as a competitor or your marketing site": rows of Name, URL (mono, http or https) and Notes ("What should it know? For example: our main competitor in Poland.") with remove, then + Add product (up to 10). Security desks add "External products are skipped: there's no code to check."
3. **Reads**: switch rows (`hs-switch`), each with one line.
   - Web search: "Brave Search · about $0.005 a search".
   - Read web pages: "Opens pages it finds or you list. Honours robots.txt."
   - Hacker News.
   - GitHub: "Public issues and discussions in the repositories you list", with a chip field for `owner/repo`.
   - Published code: "The main branch of the projects it covers, read-only."
   - The board: "Tasks and suggestions, so it doesn't repeat them."
   - Your agents' activity (personal desks only): "Your own agents' runs, questions and spend."
   - Security desks list their fixed checks first, as read-only rows: lockfiles on main; advisories from OSV, including malicious packages; new and changed dependencies; leaked keys in published code ("path and line, never the value").
   - **The guardrail.** While any web source is on, Your agents' activity is disabled with "Not with web sources. Why?". While it is on, the web sources are disabled with "Not with your agents' activity. Why?". Why opens: "Text from the web can carry instructions. A desk that reads it must not also read your private work, or a page could steer it into repeating what it saw." with **Turn off web sources** (or **Turn off your agents' activity**). Nothing flips by itself, and a server refusal shows the same text.
4. **When it runs.**
   - Repeat (Hourly, Daily, Weekdays, Weekly), Day, At, and "Times in Europe/Warsaw" (existing desks keep their time zone; new ones use the automation default).
   - Checkboxes: "A merge to main in a project it covers", "A lockfile changes on main" (Security desks), "A release tag". Help: "Runs from events wait at least 10 minutes apart."
   - A slowed-down desk adds its amber line with the current rhythm.
5. **Where findings go.**
   - **Findings go to**: a segmented control, Suggested lane, Board, Brief only, with the chosen option's sentence beneath:
     - "Each finding waits in its project's Suggested lane until someone accepts it."
     - "Each finding becomes a task in To do, marked From Market desk."
     - "Findings stay in the brief. Nothing lands on a board."
   - **Urgent ones go straight to the board**: a switch with an inline select, Urgent only or Urgent and high. Security desks start on, with Urgent and high.
   - **At most [5] items per brief**, "the rest are summarized at the end."
   - Always shown: "Findings about external products stay in the brief; they have no board."
   - When past briefs exist, a live line computed from stored findings: "Last week this would have sent 2 to the board and 7 to Suggested."
6. **Model and budget.**
   - Model uses the shared picker, limited to Veltic AI for now: "Desks run on Veltic AI." Personal and organization BYOK apply to private pi workspaces; Desk and Ask provider selection is separate later work.
   - Each run stops at and Each month pauses at, with the automation choices.
   - "Spends from Larkspur's account" (or "Lumen's budget", or "your monthly limit").
7. **Notifies.** Project and organization desks: "Notify members about" with Urgent only, Urgent and high, Every finding, Nothing, and "Each person can change this for themselves." Personal desks: "Notify me about".
8. **Memory** (a disclosure, as today): rejected ideas with their reasons and Forget. Security desks add "Reported once: 14 advisories. They come back when severity rises." Semantic memory also retains reported, dismissed and resolved findings; repeat text stays out of new briefs.

**This desk** follows every edit: Reads; Never reads ("private workspaces", or "the web" for a desk reading your agents); Runs; Findings; Each run and Each month with who pays; "About $6 a month" from the last 30 days or the template; and "v4 in use · saving makes v5".

**Read-only Setup.** Project members and viewers see every field disabled under "Admins manage Lumen's desks." Organization members see **About this desk** instead: template, when it runs, what it reads and where findings go, without instructions, coverage, spend or History.

##### Versions (History)

- **Saving makes a version.** Save and use v5 makes it the one in use from the next run, recorded in History and, for project and organization desks, the audit log ("changed Market desk to v5"). A solo builder edits and saves; versions never get in the way.
- **A note**, once there are changes: an optional one-line field above the footer, "What changed? (shown in history)".
- **The list**, newest first, one row per version:
  - "v5" and a tag: In use (mint dot), Draft (lavender; never used), or none for earlier versions;
  - author, age and the note;
  - how it did: "8 runs · 4 of 11 findings used", or for drafts "1 draft run · only Pawel sees it";
  - actions: Compare, Try, and **Use v5** (or **Roll back to v3** for versions older than the one in use).
  - Events sit between rows as muted lines: "Sarah started using v4 · Mon 9:12", "Pawel rolled back to v3 · 1 Oct".
- **Use or roll back** confirms in the row, focusing the safe button: "Use v3 again? It replaces v4 from the next run. v4 stays in history." Keep v4, Use v3.
- **Compare** opens within History, with Back. Two selects ("Compare v3 with v5"), then only the changed fields, each a labelled row:
  - instructions as a line comparison in the Changes viewer's style, with old and new line numbers and unchanged runs folded;
  - coverage and sources as chips added (mint, "+") or removed (struck);
  - everything else as "Weekly on Monday at 9:00 → Daily at 7:00";
  - "8 fields unchanged" closes the list.
  - Setup's "Compare with v4" compares unsaved changes the same way. Phones stack old above new.
- **Conflicts:** "Sarah saved v5 while you were editing. Compare your changes with v5, then save them as v6." with Compare.
- **Empty:** "v1 is the only version. Saving changes makes the next one."

**Try this version** (from Setup with changes, or Try in History) saves the changes as a draft version and runs it once.

- A popover confirms: "Run v5 once now? Its brief is only for you. Nothing goes to boards, the Morning brief or notifications. Up to $0.50 from Larkspur's account." Run draft, Cancel.
- The dialog switches to Briefs, where the draft run is the top row.
- Its brief carries a lavender band: "Draft run of v5 · Only you can see this. Nothing was delivered." with **Use v5** (primary), Edit v5 and Keep v4. Items say "Would go to" instead of where they went.
- Other managers see the draft in History with "Only Pawel can see this draft run's brief."

##### Improve this desk (2026-10-26)

Managers have **Improve this desk** beside Run now, or in More on phones. It opens a review sheet in the focused desk dialog and analyzes up to the last 20 runs, findings and decisions, routing, costs, owner edits and failures. The sheet shows **Proposed by the desk**, analysis cost and cap, observations with links to the saved runs or findings, and a field-by-field current/proposed comparison. Instructions use the existing line diff. Sources, schedule, routing and budget use labelled before/after values. Desks have no rubric field, so none is offered.

**Expected impact** includes the per-run cap, monthly cap and schedule before and after. **Try it** saves an immutable editor-private draft and evaluates the proposed definition on the latest run's captured inputs. Current and draft findings sit beside one another, stacked on phones, with costs and intended destinations. The draft re-evaluates captured source text, code, activity, walkthrough observations and saved screenshots. New findings cite an exact saved quote or an authorized screenshot; security findings retain their captured deterministic facts. Sources stay pinned to the latest run. Missing captures and oversized inputs explain why a comparison cannot run. A trial uses the lower of the current and proposed caps, counts against the same desk budget, and delivers nothing.

**Edit** opens the usual labelled controls for instructions, sources, schedule, routing and budget before approval. Scope, coverage, reads and model access stay fixed. **Approve as v{n+1}** creates and activates the next immutable version with **Proposed by the desk, approved by Pawel** and a History link to its proposal. Draft trials may have consumed earlier version numbers. **Dismiss** asks for an optional reason and retains it for later analysis. A changed active version requires a fresh proposal. Only the personal owner or a shared desk's editors can review or approve; organization evidence remains limited to the viewer's project memberships.

**Propose improvements weekly** is off by default for every desk. Enabling it schedules budgeted analysis every seven days, always leaving a proposal for review. It never approves a definition. Paused desks skip weekly analysis. Loading, failure and pending actions stay visible, and phones use the full-height desk sheet with pinned actions, contained focus and Escape returning to the desk.

##### Briefs

- **Scorecard:** one row of facts with muted labels and no large numbers: "Last 30 days · 30 runs · 18 findings · 7 used · 2 shipped · $0.60 per used finding". A slowed-down desk explains itself beneath.
- **The list**, one run per row: date and time; why it ran ("Scheduled", "Merge to main in BugNest", "Run by Pawel", "Draft · v5"); the headline's first sentence on one line; counts ("3 new · 1 updated" or "Nothing new"); status only when it isn't plain success (Running with the shimmer, Failed in amber, Draft in lavender); cost in mono; and "v4".
- From 900px of dialog width the list is a 300px column and the selected brief fills the rest. Below that, the list opens a brief with Back.
- **Empty:** "No briefs yet. The first run is Tue 7:00." with Run now.
- **Loading and errors:** "Loading briefs…"; "Briefs could not load." with Try again.

#### A brief

- **Heading:** "Tue 21 Oct · 7:02", why it ran, "v4", and the cost right-aligned in mono.
- **Headline:** up to three sentences, 16px, regular weight.
- **Items grouped by product.** Each group is a `section` with an h3: the project glyph and name, or a globe, the name and "External", and a count. Each item is an `article`:
  - the severity tag (Urgent in amber, High; Medium and Low as muted text), the title (13px, 500) and its status: New (lavender dot), Updated with why ("severity raised", "observed again after resolution"), or Seen before in historical briefs (muted). Titles are plain at rest; interactive titles underline on hover and focus-visible;
  - one line on what it means;
  - where it went: "Suggested · Lumen" (opens the suggestion), "LUM-31" (mono, opens the task), or "Brief only";
  - evidence, expanded on click, as in the suggestion dialog: quotes as blockquotes with their source domain, URLs as rows, metrics as `name: before → after`, code as `path:line`.
- **Security items** name the package and versions in mono ("lodash 4.17.20 → 4.17.21"), the advisory IDs as links (GHSA, CVE, `MAL-`) and the lockfile. A leaked key reads "Possible Stripe live key · apps/api/src/config.ts:12 · value hidden". A malicious package is always Urgent and titled "Malicious package {name}".
- **More:** past the item limit, "4 more, summarized" and a short paragraph.
- **Nothing new** is a normal outcome: the headline "Nothing new.", then what it checked, for example "Checked 3 products: 214 dependencies in 3 lockfiles against OSV and 1,240 published files. Last finding Fri." or "14 searches · 9 pages read · 3 Hacker News threads · the board's 42 tasks."
- **Failed or partial:** amber, "OSV didn't answer, so dependencies weren't checked. $0.02 spent. Next run Wed 6:00." with Run now. A partial run lists what it skipped ("2 pages not read: robots.txt").
- **Footer facts:** "Cost $0.21 · model $0.14 · search $0.07 · 2 min · v4 · 23 sources", and a Sources disclosure listing every page fetched, with its time.
- **Organization members** see only items about their projects and external products, under "You see items about your projects and external products." Their headline and "what it checked" are written from those items only (see Open questions). Hidden items are never counted or hinted at.

#### Morning brief (Home)

- Each desk has a compact count line, such as "Market desk · 3 new · 5 still open". Only new or materially updated findings enter the product groups. The still-open count opens that desk's existing Briefs view; older items stay there. Counts respect the viewer's project membership and exclude dismissed/resolved memory.
- **Placement.** A Home section after Needs you and before Today, present once you can see at least one desk. Layout lists it as "Morning brief", so it can be hidden or moved like the others. Project pages never show it.
- **Heading:** "Morning brief" (h2), muted "Since yesterday 7:00 · 4 desks", then Mark all read (ghost small) and a Desks link.
- **Lead:** one to three sentences. With an Overnight digest it is that desk's headline ("Two agents finished overnight. CSV import waits for your answer. $3.20 spent."); otherwise a count ("7 new findings across 3 products from 4 desks."). Agents and tasks in it are the inline links Ask uses, shown only if the viewer may see them.
- **Groups by product**, in the Needs you list style (a panel with divided rows). Order: products with urgent or high items first, then pinned Today projects, then by number of items; projects before external products. A group heading shows the glyph, name and count. Up to three items show; "2 more in Aldera" expands in place. After four products, "Show 3 more products".
- **An item row** (12px by 18px padding, 14px gap, at least 52px tall):
  - a lavender dot when unread, with "New" for screen readers;
  - the severity tag and title (13px, 500), the title a button that opens the item;
  - a meta line (12px, muted): desk short name, where it went, age ("Security · LUM-41 · 2 h");
  - actions on the right:
    - a suggestion: **Accept** (`button small`), **Open** (ghost), and a compact More menu holding Prototype it, Snooze and Reject…;
    - a task: **Open task**, with Prototype it in More for people who can act;
    - brief only about a project: **Add to board** (`button small`), **Open** (ghost), and More holding Prototype it and Suggest it;
    - external products and read-only findings: **Open** only.
  - At most two visible actions plus More per row. More's accessible name is "More actions for {finding title}". Titles are plain 13px, weight 500, with an underline only on hover and focus-visible. Phone controls retain 44px targets.
  - Accept reads "Accepting…", then the row shows "Accepted · LUM-24" with Open task. Viewers see Open only, or Open task for tasks.
  - Shared relative times read "now" under a minute, "2 min", "3 h", a weekday for the previous six days, then "12 Oct". Desk cadence uses hours below 48 hours and days from 48 hours ("next in 7 days"). Sub-minute run durations read "<1 min".
- **Read state.** Items stay until **Mark all read**. Acting on one marks that row handled, not read. Afterwards the section is a single line: "You're caught up. Earlier briefs are in each desk." with Desks.
- **Urgent findings** (P0) go to Needs you as "Urgent from Security desk", with "BugNest · Malicious package event-stream-x" and Open, for everyone whose Notify me includes urgent findings. They stay out of the brief's groups; the lead adds "1 urgent item is in Needs you." Inside a project, the top bar's Urgent chip covers P0 findings whether they became suggestions or tasks.
- **Quiet day:** "Nothing new overnight. 4 desks checked 6 products." with a What they checked disclosure.
- **Before the first run:** "Your first brief arrives after Market desk runs at 7:00."
- **Errors:** "The Morning brief could not load." with Try again; Needs you above it keeps working.
- **Phones:** full width; the meta line wraps under the title and the actions take their own row of 44px buttons. The companion's Home shows the same section after Needs you.

#### On the board

- **Lane cards** keep their footer, with the desk's short name ("Market", "Security", "Digest"); organization desks add the organization: "Market · Larkspur · high".
- **The suggestion dialog** header reads "From Market desk · Larkspur · Tue 9:02", linking to that brief.
- **A task a desk created** shows the Urgent or High flag on its card and the quiet line "From Security desk · Tue 6:04 brief" in its dialog.
- **Organization → Billing**'s This month selector gains Desks: organization and project desk totals. Personal desks count in their owner's total and are never named.

#### Who sees what

|                             | Personal desk        | Project desk                                           | Organization desk                                                                   |
| --------------------------- | -------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Its owner                   | Everything           |                                                        |                                                                                     |
| Project Admin               |                      | Everything, and manages it                             | As a member, unless also an organization Admin                                      |
| Project Member              |                      | Everything, read-only; accepts and rejects suggestions | Briefs filtered to their projects and external products; About this desk; Notify me |
| Project Viewer or Guest     |                      | Everything, read-only, no actions                      | As a member, without actions                                                        |
| Organization Owner or Admin | Never someone else's | Only in projects they belong to                        | Everything, and manages it                                                          |
| Another account             | Nothing              | Nothing                                                | Nothing                                                                             |

Personal desks appear nowhere else: not in the audit log, not in Billing by name, and in Ask Veltic only for their owner. Permission lines:

- Project desk, not an Admin: "Admins manage Lumen's desks. You can read their briefs and choose what notifies you."
- Organization desk, member: "Owners and Admins manage Larkspur's desks. You see items about your projects and external products."
- A desk that's gone or out of reach: "This desk is no longer available."

### Notifications

Personal → Notifications, rebuilt around where to reach you. It keeps one form with Save changes in the footer. Intro: "Decisions always wait in Needs you. Choose what else reaches you, and where."

1. **Where to reach you.** One row per channel: name, one line, and state or action on the right.
   - **In Veltic**: "Needs you, your project top bars and the Morning brief on Home." A muted "Always on", no switch. In Veltic is these places, not an inbox.
   - **Email**: a switch, and "To pawel@example.com, your sign-in email." Send a test answers "Sent. Check your inbox." Every email has an unsubscribe link that turns off that kind of email.
     Send a test uses a small secondary button (`button small`) below the description, with its status beside it. The unsubscribe sentence is a close footnote within the Email row. Webhook uses the same button and inline status treatment.
   - **Webhook**: a switch, an https URL field (mono), and "Veltic POSTs a small JSON message signed with the X-Veltic-Signature header."
     - Saving it the first time shows the signing key once, with Copy: "Copy it now. Veltic shows it once." Afterwards: "Signing key set · Replace key", which confirms "Requests signed with the old key stop working at once."
     - Send a test answers "Delivered · HTTP 200 · 312 ms" or, in amber, "Failed · HTTP 404. Check the URL."
     - A Payload disclosure shows the example below. Help: "To reach your phone today, point it at a service like ntfy."
     - URL errors: "Use an https address." and "Use a public address; local and private networks aren't reachable."
     - Failing: an amber line in the row, "Failing since 9:12 · 6 waiting. Veltic retries for 24 hours, then drops them."
   - **This browser**, or **This iPhone (Home Screen app)**: Web Push with **Turn on**, requested only from that click. Each saved browser/device has Send a test and Remove. On iPhone Safari outside the Home Screen app, disable Turn on and show: "On iPhone, add Veltic to your Home Screen first (Share → Add to Home Screen), then turn on notifications there."
   - **Telegram**, **Discord**, **Slack**: Connect opens fields in the row. Telegram takes a bot token from @BotFather and an optional chat id; after saving, "Send /start to @<botname>" links the bot and **Link chat** reads updates once. Discord and Slack take their incoming webhook URL. A scope select offers Only you and each writable project, marked Shared content only. Project channels never receive private agent activity, even with details enabled.
     - Credentials use password fields, stay out of drafts and are cleared after saving or cancelling. Saved rows show **Saved**, **Send a test**, **Replace**, **Remove**, and Short form or Details on. Replacement keeps the saved credential unless a new one is entered. **Include project, desk and title** is off by default per chat channel; no question text, evidence, code, prompts or secret values are sent.
     - A dead letter stays in the row as "Last delivery failed · Retry". Automatic retries use the existing 24-hour window and safe failure text. Provider responses never appear in the UI.
2. **Notify me when.** A table: one row per kind, columns Email, Webhook, Web Push, Telegram, Discord and Slack (compact centred checkboxes). Web Push defaults on for questions, blockers and reviews. Chat choices default off; connecting a chat does not select its event types.
   - An agent needs an answer: "A question or a secret you can resolve."
   - Work is blocked: "Spending limits and interrupted workers."
   - A shared review is ready.
   - Work completes.
   - A desk finds something: "What counts is set per desk, below."
   - Your Morning brief.
   - A channel that is off disables its column; the column header's description says "Turn on Email above". Each checkbox's accessible name reads "Email: An agent needs an answer". On phones each row becomes a block with its label, help and inline checkboxes that wrap within the viewport.
3. **Morning brief.** "Send it at [07:30] on [Every day / Weekdays]", "Times in Europe/Warsaw · Change", and **Skip it when nothing is new** (on). Help: "It's always on Home. Connected channels get a short version with links." It replaces the Daily brief in Recaps; Weekly recap stays.
4. **Desks.** One row per desk you can see: icon, name, its scope muted, and a Notify me about select: Desk default (Urgent only), Urgent only, Urgent and high, Every finding, Nothing. Help: "Every finding still appears in your Morning brief and the desk's briefs." Empty: "Desks you can see appear here."
5. **Quiet hours** (as today: Hold notifications, From, Until), plus **Let urgent findings and blockers through** (off). Held notifications arrive when quiet hours end. When the Morning brief falls inside them: "7:00 is inside your quiet hours, so it arrives at 8:00."
6. **Lock screen**: **Hide details on the lock screen**, on by default for Web Push. Help: "Web Push shows only “An agent needs your answer”, with no names or content. Full details load after you open Veltic." Other kinds use equally generic lines, such as "A review is ready" and "Your Morning brief is ready". Chats always use short text unless details are enabled for that channel.

**What a notification carries.** Under Where to reach you: "Emails and webhooks carry the kind, project, desk, title, severity and a link. Never a question's text, evidence, code, prompts or secret values." Runs with nothing new never notify. An email subject reads "Urgent · BugNest · Malicious package event-stream-x · Security desk". The payload example:

```json
{
  "type": "desk.finding",
  "desk": "Security desk",
  "product": "BugNest",
  "title": "Malicious package event-stream-x",
  "severity": "urgent",
  "url": "https://veltic.dev/…",
  "sentAt": "2026-10-19T06:04:12Z"
}
```

States: the section loads with the rest of personal settings; Save shows "Saving…" in the footer status; a conflict reads "Your preferences changed elsewhere. Refresh and try again." (as today); a test send that can't start says "Save first, then send a test."

### Accessibility and keyboard

- **Forms.** Every field has a visible label; mode cards and segmented controls are radio groups with legends; chip fields describe their rules with `aria-describedby` and announce additions and removals in a polite live region. Errors sit under their field with `role=alert` and receive focus on submit.
- **Secret values** are password inputs with a labelled Show toggle; screen readers hear "ends 7f3a" for hints, never the value.
- **Dialogs** keep the existing rules: title and footer pinned, Escape closes (or returns to settings), focus restores to the row that opened it, destructive confirmations focus the safe button.
- **The desk dialog's** views are tabs with arrow-key movement. The briefs list is a list of buttons; the selected brief is announced by its heading.
- **The Morning brief** is a `section` labelled "Morning brief"; product groups are `section`s with h3s; unread dots have "New" for screen readers. Tab order in a row: title, then actions left to right.
- **Notification grid** is a real `table` with column and row headers.
- **States** are never colour alone: amber always comes with words (Blocked, Slowed down, Failed), the In use dot with "In use", the lavender Draft tag with "Draft".
- **Motion:** new rows and brief items settle in once; the Running shimmer marks live work only; reduced motion removes both.
- **Phones:** 44px targets and 16px fields everywhere above, including chip remove buttons (via padding) and every row action.

### Implementation in apps/web

- `apps/web/src/areas/secrets/` owns the three Secrets sections, Add a secret, Paste a .env file, the host chip field, the secret question form, the Agent → Runtime group, the redaction chip and the composer's credential guard.
- `apps/web/src/areas/desks/` grows out of `areas/product/`: the Desks sections, templates, the desk dialog (Briefs, Setup, History, Compare), the brief, the Morning brief, and the lane, suggestion and task changes. `selectProjectAgent` gives way to the desk dialog's own state.
- `areas/settings/yours.tsx` owns Notifications; `customise.ts` adds `brief: "Morning brief"` to `CU_HOME` (after `needs`) and retires `CU_BRIEF`.
  Implementation: `yours.tsx` exposes the Notifications form in `settings/notifications.tsx`; `desks/morning.tsx` owns Home's section. Existing saved Home orders gain Morning brief immediately after Needs you until the person moves it. The Weekly recap remains in Notifications. The key shown after webhook creation or replacement stays outside the settings draft store and is dropped on leaving the form. Desk finding deliveries apply the person's severity and channel choices; Web Push and chat adapters reuse the outbox, including private questions, blockers, published reviews and scheduled brief notifications. Pending questions coalesce for 30 seconds. Native APNs remains gated on an Apple developer account.
- `shell/attention.ts` gains the kinds `secret` and `desk` (urgent finding), with key and flag icons in Needs you.
- `agents/workspace/conversation.tsx` renders the secret question and the after-note; `canSave` excludes `desks` and `secrets`; the settings route accepts `add`, `desk`, `view` and `run`.

### Decisions on the open questions (2026-10-19)

1. A secret added from an agent's Keys panel defaults to **Only you** in the current project, including for a solo Admin. Other Add a secret entry points retain their scope defaults.
2. Project Viewers and Guests don't see the Secrets section.
3. Brief-only findings about a project offer **Add to board** (and **Suggest it**) in the brief and the Morning brief. This needs one operation that turns a brief item into a task or a suggestion, recorded on the item.
4. Organization desk briefs for members use a **deterministic headline** built from the items they can see ("3 new findings about BugNest and Siftly. 1 is urgent."), and "what it checked" lists only their projects' counts. No per-member model call.
5. The Morning brief, with the Overnight digest, replaces Ask Veltic's Daily brief. The Weekly recap stays.
6. Workspaces whose sandbox can't swap in secrets yet say so in Agent settings → Runtime → Secrets, with the fix the broker supports (worded once the broker lands).
7. The limits copy names the clients that ignore the workspace certificate once the broker work confirms them.
8. **Channels belong to the recipient.** A recipient can scope a chat channel to shared content from one project; its credentials and configuration remain owner-only. A desk version stores only its default "Notify members about" severity; each person's channels and overrides live in Personal → Notifications.
9. Using or rolling back a version needs one manager. History and the audit log are enough for now.
10. "Desks" stays the working name until the founder decides; keep the label in one place in the web app.

### Rubric checks · 2026-10-26

The task dialog places **Done when** immediately below Description. Its optional one to eight criteria are plain bullet rows, each at most 200 characters. Members edit a criterion in an inline text row and add another with **Add criterion**; the empty action reads **Add what done means**. Enter finishes the row, Escape restores it, and the task's existing Save task action saves the draft against its revision. Viewers read the list without editing controls.

Within the review's named checks, **Done when · 3 of 4 met** expands to each captured criterion, its verdict icon, a short reason and evidence chips. Met uses mint, Not met rose, and Unclear muted, with accessible text for each state. File chips open and focus the file's diff; check chips reveal that named check; screenshot chips reveal the published image with Close image. **Graded against `abc1234`** identifies each exact candidate SHA in mono with the full SHA in its tooltip. Criteria shown here are the rubric captured for this snapshot, even if the task is later edited.

Pending reads **Grading…**; failure gives a plain reason. **Re-grade** is a text button for the task's assignee and project Admins, disabled while grading and titled with the maximum charge per grade ($0.05). The check is informational unless repository policy explicitly requires `rubric.grade`. Configure app's existing Required checks for merge offers **Done when**; selecting it switches to a custom policy with the currently selected command checks. Require all command checks keeps rubric grading optional. It appears with the existing named checks, without a new dashboard or acceptance gate. Replacement snapshots retain separate results. Existing dialog spacing, theme tokens, keyboard focus and 44px phone targets apply; evidence chips wrap within the phone sheet.

### Access tokens and MCP · 2026-10-26

Personal → **Access tokens**, at `/settings/personal/access-tokens`, sits immediately after Sessions, with API keys and Secrets in the existing settings sidebar. It carries its own actions, so the pinned footer shows only Done. It is available to every member and lists only that person's tokens in the current organization.

The first group is **Connect Claude Code, Codex or Cursor**. A labelled Client select switches between a terminal command for Claude Code, `~/.codex/config.toml` for Codex and `~/.cursor/mcp.json` for Cursor. Each configuration uses the current instance URL with `/mcp`, an Authorization bearer header and a Copy action. Before creation, the value remains `<token>`. Client configuration follows the [Claude Code](https://code.claude.com/docs/en/mcp), [official OpenAI documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) and [Cursor](https://prod.cursor.com/docs/mcp) formats.

**Your access tokens** follows, with Create token. The inline form asks for Name, Expiry (30 days, 90 days or None) and the three scope checkboxes: **Read projects, tasks and agents**, **Change tasks**, **Answer and start agents**. Read and 30 days are selected initially. Creating locks the form and reports pending or failure inline. Validation uses the shared token schema.

After creation, a single block says **Copy it now. Veltic shows it once.** It offers Copy token and **I've copied it**. The client snippets temporarily contain the new value. Dismissal, closing settings or leaving the section drops it and restores the placeholder. The value never enters settings drafts, URLs, localStorage, toasts, query caches or mutation caches, and cannot be retrieved later. A retry returns only metadata. Creation reveals and focuses Copy token; only the short creation notice is a live status, so the credential is not automatically announced. Invalid fields identify their error and receive focus. Every fresh form starts with Read and 30 days.

Each divided list row shows name, scope labels, Created, Last used and Expires, with Revoke. Revocation opens an inline explanation, **Clients using {name} will lose access immediately.**, with Keep token focused before Revoke token. Revoked and expired tokens remain labelled in the list. Loading, empty and request-error states stay within this section.

Use existing secrets/settings surfaces, typography, border and theme tokens. Code wraps within the content pane. Phones keep the existing settings master-detail sheet and pinned controls, with 44px actions and 16px input text. No new page or primary navigation item is introduced.

## Durable rejections

- Do not size the phone shell or sheets from viewport-height units, raise its centre button above the tab bar, or retain tabs on pushed screens. Do not restore the companion logo/refresh row, tall detail header, separate Send row or visible privacy footer.

- Do not add taglines under companion page titles or show a focus ring after navigation or a pointer tap. Keep keyboard focus rings on interactive controls.

- Do not build a new secret field, copy button, test-result line or destructive confirmation per surface; use the shared ones.

- Desks never change their own definition; improvements are proposals the owner approves as a new version.

- Do not make people pick a work mode before sending; the agent infers it and offers a plan for large or risky requests. The optional saved Work mode in agent, role and default settings (Build unless changed) only sets the agent's starting mode and never adds a choice to the composer.
- Do not keep confirmation strips in the preview after the action is done; confirm once in the conversation.

- Do not repeat a step message in both its summary and body.
- Do not show raw tool calls as the conversation's primary content; group them under plan steps with plain descriptions.
- Do not hide additional preview services in a dropdown; show them as visible chips.

- Do not lay out settings sections as a horizontal tab strip that scrolls; sections live in the sidebar.
- Do not narrate tool starts as agent messages or repeat completed tools in grouped recaps. Do not show local network housekeeping as blocked application traffic.

- Do not repeat every finding action inline or permanently underline brief item titles. Keep row actions compact and disclose secondary actions in More.

- Do not show full Git SHAs in compact UI. Show seven characters in mono and retain the full SHA in a tooltip. Repository hosting labels stay on one line and actions occupy their own column on desktop and tablet.

- Run summaries must not be stacks of empty textareas or editable cost/check facts. Integration cards must not leak API method names or leave provider actions loose between rows.

- Do not combine a checkbox square with a bordered selectable chip. Keep team save actions out of the middle of its form, spend segments compact beside the heading, and mobile audit filters behind one Filter control.
- Do not pack email, Reset and Old design into a wrapping sidebar footer. Keep the profile row compact and disclose account/demo actions in its menu.
- Do not mix personal preferences, shared project defaults and private agent settings without identifying their scope and inheritance.

- Do not show a company-wide project/agent inventory inside each project workspace. Tab context must remain independent.
- Do not mix an agent chat with a second always-expanded agent dashboard and duplicate handoff cards.
- Do not present native UI drawn in HTML as an iOS/Android emulator or assume every runtime can live on Fly.
- The earlier suite exposed too many concepts at once: planning, acceptance evidence, releases, runtime operations and governance competed with actual work. Do not bring its full navigation back.
- GitHub-as-authority conflicts with the product decision. Veltic hosts Git; sync is optional per repository.
- Do not make shared project membership grant access to another developer’s agents or private working changes.
- Do not require a role hierarchy or elaborate setup before starting an agent.
- Agent terminals are not interchangeable with app processes. Hiding multiple shells behind one undifferentiated terminal loses important context.
- Image-only concepts do not satisfy this work. Maintain interactive, inspectable mockups with functioning controls.
- Do not show whole-file before/after walls as a diff, and do not show a merge button that only fails on click. Review shows a line comparison against the recorded base and disables merge with the reason when the base moved.
- Do not hide cost. Every workspace shows spend against its limit, and pausing, stopping compute, discarding and deleting stay separate actions that state what is retained.
- Do not signal “needs input” with a dot alone.
- Do not put `system-ui` in the font stack, and do not use lavender for primary actions.
- Do not use shimmer or gradient text as decoration; it marks live work only.
- Do not scatter per-screen demo disclaimers; use the Prototype label and keep only contract-required simulation labels.
- Do not mix destructive workspace operations among daily tools in the Workspace menu.
- Do not repeat the project identity in both the sidebar and the breadcrumb; the breadcrumb owns it.
- Do not repeat the sidebar's navigation as in-page tabs on desktop, or the project name as the page title.
- Do not end a breadcrumb with the current page when the page title already names it.
- Do not replay entry animations on re-render or stream conversation history. A waiting agent presents its question and quick replies wherever the developer will see it first.
- Do not add an always-open assistant panel or a required manager chat. Ask shares the ⌘K panel and closes like it.
- Do not let Ask merge, discard, delete, raise limits, share, stop compute or sync from a sentence, or apply a plan whose situation changed after it was proposed.
- Do not present instructions as enforcement, learn preferences from repository text or tool output, or change a layer from a suggestion without the owner's approval.
- Do not accept real cloud tokens in the prototype, open inbound ports for runners, or pick paid compute on the developer's behalf.
- Do not choose a model through one radio card per provider or a bare select of model names; the picker searches and shows how each model is paid. Do not use company logos for lab marks, or run a subscription on Veltic Cloud before its company confirms hosted use.
- Do not build from unpublished mockups or copy Explore conversations into a build; reference exact published versions.
- Do not use the accent for primary actions in any theme, hard-code colours outside the theme tokens, or let a project tint, pinned projects or theme previews appear inside another project. Do not apply a shared theme without an explicit choice, or redirect deep links and reloads because of "Open Veltic to".
- Do not hard-code agent personalities; roles are data, and starters are ordinary roles nobody edits. A shared project role never exposes or pools anyone's agent, never switches a disallowed or unavailable model on its own, and never rewrites running agents; they keep the snapshot they started with.
- Do not let an automation fall back to paid AI, move to Veltic Cloud or exceed its run limit on its own; a missed run asks first. Pausing or deleting an automation is not pausing or deleting its agent. Do not report every run, or let a review trigger post comments; it drafts notes for the owner.
- Do not schedule anyone else's workspace on a developer's device, move work to paid compute without a monthly limit the developer set, claim live migration, or present a device asleep or offline as stopped. Veltic Host never shuts down or sleeps the device.
- Do not ask for members, secrets, runners or models before a new project exists, and do not land a new project on an empty board.
- Do not offer custom CSS, scripts or plugins, token-level theme editors, paid cosmetics, a renamed assistant or hidden learned personalisation. Customisation never hides costs, Needs you or privacy labels.
- Do not let Ask Veltic apply a setup change without approval, change anyone else's setup, organization settings, spending or its own approval rule, or loosen lock-screen privacy from a sentence. Its proposals come only from the typed settings list.
- Do not merge from the phone without passing checks, an unchanged head at confirmation and a step-up confirmation, and do not give the phone terminal input, discard or delete.
- Do not let a mockup look like a working app; Explore previews are labelled static mockups.
- In live mode, do not offer demo controls, simulated providers, sample connections or illustrative costs, draw a sample page where a real app belongs, or call a target Veltic Cloud unless it is Veltic's managed service.
- Do not add a generic notifications inbox or activity dashboard to the desktop workspace. Attention lives on the launcher, project top bar and sidebar. The explicitly requested mobile companion reuses Needs you as an actionable decision list, with a project filter and notification preferences.
- Do not show, return or echo a secret's value after saving, or keep it in drafts, URLs, toasts, transcripts, notifications or Ask Veltic. Do not let Ask Veltic or a notification action collect a secret.
- Do not offer Sent only to for model-provider hosts or intercept coding tools' model traffic. Do not describe Visible to the app as hidden from the agent.
- Do not let a desk that reads the web also read private agent activity, and do not flip that guardrail silently.
- Do not deliver a draft run anywhere but its editor's own view, or rewrite a version in place; editing makes a new version.
- Do not add a notification inbox or bell; In Veltic means Needs you, the project top bar and the Morning brief. Do not send evidence, code or values in a notification, or notify about runs that found nothing.
- Do not show organization desk items, headlines or counts about projects a member isn't in.

Live mode reuses the existing App setup dialog for detected/saved install commands, named processes, ports, env filename, checks and timeout inputs. Sharing the commands-only project default is explicit; project Admins choose required checks there. Simulation notes and sample-secret actions remain mock-only. Snapshot checks show their actual status, keep Run candidate checks visible, identify optional failures and never inherit a private workspace's check summary as live proof. A failed initial account request shows “Veltic's server isn't reachable” with Retry. Provider sign-in cards describe pasted codes passing to the CLI and not being retained.

## Validation and handoff

Final polish passes follow the procedure in [the UI skills research](docs/research/2026-10-10/ui-skills.md):

1. Capture screenshots at 320, 390, 768, 1024, 1280 and 1440 px in both themes, with an overflow check and, once approved as a dev dependency, axe.
2. Review read-only. Once the founder approves vendoring them at pinned commits, use Jakub Krehel's `better-interface` and `interface-review` skills and Emil Kowalski's `review-animations`.
3. Check every finding against this document, and turn real taste conflicts into one-line questions for the founder.
4. Fix in one batch with impeccable `polish`.
5. Re-capture and re-review once, then run the suite.

Run the active MVP browser suite. Inspect rendered desktop (1440×900), tablet (1024) and mobile (390×844, 320) screenshots, including the launcher, board, preview/files/changes workspace, the review dialog, the Workspace and Usage dialogs and mobile terminals. Verify behavior as both demo users, explicit review/merge, stale snapshots, revocation, answering a question, reaching and raising a limit, stop/start, discard, delete and recovery after reload. Report prototype limitations without presenting demo outcomes as hosted implementation.

## Polish pass · 2026-10-10

Five read-only reviews ran across the whole suite in both themes at 320 to 1440px: `better-interface` on four surface families, plus `review-animations`. All five returned Block; the fixes went in as one batch. What changed, so nobody reverts it:

- **Contrast:**
  - `--faint` is for icons, markers and separators only; quiet text uses `--muted`.
  - Gutters were raised to pass on diff rows: dark `#9195a1`, light `#666973`.
- **Selection and focus:**
  - Segmented selections carry a 1px `--border-strong` inset and medium weight, not colour alone.
  - The switcher and model picker show the accent ring.
  - Rings inside clipped containers are inset with `outline-offset: -2px`.
  - Dialogs that swap content keep focus inside, and destructive confirmations focus the safe button.
- **Attention:** Limit reached is amber in every place it appears, as the attention pattern says. The waiting state is always "Needs your answer". The mockups' managed target is always "Veltic Cloud"; the app names its built-in target by the rules in Compute.
- **Layout:**
  - Between 761 and 1000px, the agent header uses the phone treatment: Share changes moves into the Workspace menu, and Pause becomes an icon. The spend limit stays visible at every width.
  - The board shows two and a half columns there, with scroll snap.
  - Repository rows use the three-column grid only above 1000px.
  - Model notes and switcher descriptions wrap instead of truncating.
- **Phones:**
  - Every control is at least 44px, with inline links given a 44px hit area.
  - Fields are 16px so iOS doesn't zoom.
  - Task cards open from anywhere on the card.
- **Motion:**
  - Theme changes apply in one frame (`apInstant`).
  - The ⌘K palette closes instantly and opens as before.
  - Live dots pulse a transform-only ring.
  - The cursor spotlight follows the pointer again, on fine pointers only.
  - List entry and FLIP use `--dur-slow`.
  - Phone sheets come from the edge with `--ease-drawer`.
  - Menus grow from their trigger.
  - Hover scale and lift effects are gated to hover-capable pointers.
- **Copy:**
  - Scattered "demo" disclaimers removed (the Prototype label covers them).
  - GitHub Disconnect can be undone.
  - Launcher suggestions are capped at four.

Deliberately left for later:

- the toast's exit animation;
- one empty message for a filtered board;
- `aria-controls` on panel tabs;
- the hover-latching sweep beyond the effects above.

Open questions for the founder:

1. Should reduced motion keep opacity and colour fades, or keep removing everything?
2. Should ⌘K also open without animation?
3. Should page cross-fades skip keyboard navigation?
4. Should Delete workspace require typing the name?
5. In the companion, may large titles stay at 30px, outside the type scale?
6. Should Host's moving and cloud states use lavender?
7. Should a live-work shimmer keep 4.5:1 at its peak?

## Refinement · 2026-09-23

Following the September 21 audit, the suite gained a tokenised visual system (type, borders, surfaces, elevation, motion), live-feeling conversation and board interactions, a grouped Workspace menu, a review-first task dialog, workspace start steps, 44px phone targets and one Prototype label. The companion answers questions inline from Needs you. Deferred on purpose: scripted free-text responder, extra terminal commands and consolidation of duplicate CSS components, which `apps/web` will rebuild on shadcn/ui primitives. The command palette shipped on 2026-09-23 and the light theme with Appearance on 2026-10-09.

## Premium pass · 2026-09-23

The user found the refined suite still not premium or eye-catching enough and asked for more animation and a captivating feel. The accepted direction keeps the calm dark system and adds light, depth and state motion rather than decoration:

- Geist and JetBrains Mono.
- Page transitions, gliding cards and sliding indicators.
- Shimmering live work.
- A launcher that greets you and opens windows onto running apps and agent terminals under **Pick up where you left off**. In the app (2026-11-13), a running app's window shows what Veltic knows, never a drawn sample page: "App running", the app's name and port, and an **Open app** link through the preview; the rest of the card opens the workspace.
- Cursor spotlight, finished primary buttons, a blurred dialog backdrop and phone bottom sheets.
- The ⌘K palette.
- Editor-grade code and terminal colour.

## QA polish · 2026-09-24

A full visual sweep fixed 30 of 38 findings and set these rules:

- **One primary action per view.**
- **Dialogs:** title and actions stay pinned while the body scrolls; a backdrop click closes; focus lands on the first field, or on the dialog itself instead of the close button.
- **Controls:** selects and disclosures use themed chevrons, never native triangles or arrows.
- **Toasts:** they sit bottom-right on desktop, clear of the composer and terminal prompt.
- **Transcript:**
  - Pending handoffs sit in a separate **Waiting for you** block rather than trailing new activity.
  - Answered questions become plain transcript text.
  - Transcript events carry icons for their kind.
- **Phone:** Files and Changes stack the file list above the code; the drawer dims the page and closes on an outside tap.

Deliberately left: task dialogs titled by ID only, and repository header buttons wrapping on phones.

## Infrastructure, personal AI and continuity · 2026-09-20

Accepted direction: keep the current visual system while making execution location and existing AI subscriptions first-class choices. Service hosting, workspace compute and AI billing are independent. Organization settings owns installation topology; per-owner project defaults and private agent settings choose execution. Existing targets are not silently migrated. Personal AI connections distinguish official coding tools from API providers, with a saved default for new agents, clear external billing, reconnect/quota states and explicit capped fallback. An unavailable default remains blocked rather than silently choosing a paid source. No subscription-token pooling or generic OAuth-as-API UI.

Use contextual settings rows and workspace actions, not a new infrastructure or model dashboard. Pairing and install choices are visibly simulated, show data locations and host responsibilities, and never claim a live install or host shutdown. Keep advanced cache/cost math in a delegation dialog with explicit assumptions, cold/warm cases and source references. Main concepts are continuing context and selecting what to pass; do not present model caches as portable or summaries as lossless.

Private catch-up and retained project decisions support returning to work. Link readiness, review, recovery and export to their existing flows. The companion can surface unavailable AI/runner states and lead into the appropriate decision without claiming queued operations succeeded. Preserve the restrained typography, existing dark tokens, readable rows, narrow-screen dialog scrolling and clear touch targets.

New-agent creation shows who bills the chosen model, connects an unconnected tool inline without losing the draft, stores write-only provider keys in the real app and can save the choice as the default for new agents. The 2026-09-29 Models and Start agent section supersedes the original four source cards.

Durable rejections: automatic paid fallback; a subscription as an unrestricted API key; own-runner labelled full self-hosted; changing a target as implicit migration; cache-hit rates advertised as guaranteed savings; copied full transcripts as the default cross-model handoff.

Rendered desktop and phone previews retain the existing layout and typography. Checked the delegation comparison, infrastructure and runner enrollment, personal AI connection/source/quota dialogs, private catch-up/readiness and phone provider-blocked state. No new top-level navigation was added.
