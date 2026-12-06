# Veltic

Updated 2026-11-13. Product intent and scope live here. `DESIGN.md` owns the experience; `IMPLEMENTATION_PLAN.md` owns architecture and delivery. Dated research is historical evidence.

## Status

Veltic is pre-release open source; engineering Phase 0 is in progress. The repository contains the web app and API, authentication, authoritative Git, private agent workspaces, deterministic mock execution (the demo) and live execution with real models, sandboxes, previews and GitHub. A self-hosted server installs from `SELF_HOST.md`, but that path has not yet passed its release gate on a fresh server. The phone companion is the installable web app at `/m`; native phone apps are roadmap. Local Git isolation is proven; hosted durability, restore and connectivity gates remain open in `IMPLEMENTATION_PLAN.md` section 12. `mockups-mvp/` remains the interactive design reference, with simulated activity and an optional local model bridge for design testing (see `DESIGN.md`). Prototype flows do not establish production support.

## Positioning and audience

**Bring the coding agent you already pay for. Veltic keeps it, and your app, running.** Run official Claude Code or Codex on your own subscription in a persistent cloud workspace where your full-stack app stays up, then check in from your laptop or phone. Keep several projects organized with a shared board, reviews and app sharing, on infrastructure you choose. Veltic AI and managed compute remain available when you want one bill.

This lead is a hypothesis, sharpened on 2026-09-21. Multi-provider agents are not unique: GitHub Agent HQ runs Claude, Codex and Copilot, billed through Copilot, and Claude Code and Codex have their own remote and cloud modes. The distinct combination is using the subscription you already have, next to a persistent, running full-stack app with preview, board and phone control. Lead with the one harness proven end to end first; unmodified Claude Code is explicitly permitted for hosted platforms under its stated conditions. Provider policy can change, so the Veltic AI and user API paths stay first-class.

Start with individual developers and technical founders who already use coding agents and juggle several projects. The recurring pain is managing local services, terminals, repositories and agent sessions, then deploying again just to let someone try a change.

The product should earn its place through reliable work across supported execution targets and a polished daily workflow. Mixing a capable lead model with faster or cheaper workers is a valuable capability, but model routing alone is easy to copy. Market fit is a hypothesis until builders repeatedly use Veltic for real projects and pay for continued hosting.

The initial product hypothesis is that technical solo builders and small product teams maintaining several existing products, often in short work sessions, need to spend less time supervising agents and reconstructing project state. Cloud execution, multiple models, shared boards and mobile control already exist in competing products. Veltic should earn preference through the combined experience of reliable app setup, understandable decisions, predictable spending, preserved work and a clear return to a working product. A polished interface requires matching infrastructure guarantees; neither a new agent list nor a provider wrapper is sufficient differentiation. These hypotheses do not establish market fit or enlarge the hosted MVP to every researched capability.

## Core model: shared project, private workspaces

| Object          | Meaning                                                                                   | Visibility                                                                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Organization    | Project launcher, membership administration and billing boundary                          | Authorized account members; no automatic private-workspace access                                                                               |
| Project         | A product or related set of work, with members                                            | Project members                                                                                                                                 |
| Repository      | A Veltic-hosted Git repository with an optional GitHub connection                         | Published branches/files shared with project members                                                                                            |
| Task            | A shared Kanban item, optionally covering several repositories                            | Project members; no private agent transcript                                                                                                    |
| Agent workspace | One developer’s agent instance, its model, worktrees, progress and terminals              | Its owner only                                                                                                                                  |
| Desk            | A persistent agent with a beat (market, growth, security, walkthroughs) that files briefs | Personal: its owner. Project: project members. Organization: members, for their projects only. Never reaches another person's private workspace |
| Connected agent | Another agent owned by the same developer, working on an explicit task/repository scope   | Same owner; explicit context handoff                                                                                                            |
| Change review   | An explicitly published snapshot of selected working changes                              | Project members                                                                                                                                 |
| Preview         | An app target and its services; web initially, native direction below                     | Private initially; explicit app-only sharing                                                                                                    |

A project is the daily product workspace: Aldera in one browser tab and BugNest in another have independent navigation, repositories, board, agents and preview context. Show other projects only through the launcher or an explicit switcher. Project identity is route-scoped, never a single globally synchronized active-project setting. The organization is the highest settings and billing scope, without adding an extra mandatory setup step to the daily project flow; “private agent workspace” describes the execution environment inside a project.

Project members can edit tasks, manage repository sync and merge explicitly shared code. Roles stay out of the way for small teams: an organization has an Owner, Admins, a Billing role, Members and free Viewers (for PMs, designers and clients who read, comment and open shared previews), and a project has Admins, Members, Viewers and Guests. Larger organizations can group people into teams, which grant membership of their projects and can carry a budget. People join with an emailed link or code. A new email can verify an emailed link or six-digit code to create its own organization and open New project. Returning users can use the same sign-in flow; pending invitations for their verified email are offered after sign-in without automatically joining another organization. Private workspace access still requires its owner.

One agent can work across multiple repositories in the same project. Each agent has isolated worktrees; several agents do not silently edit the same checkout. A developer may connect their own agents across providers. Teammates collaborate through shared tasks, code review and explicitly shared app previews, without browsing one another’s live agents.

**Veltic-managed Git is authoritative.** GitHub is optional import/sync per repository, with visible connection and divergence state. A project can mix connected and Veltic-only repositories. GitHub is not required to create a project, start an agent or review and merge changes.

## New project and first run

Repository creation acknowledges immediately, then opens the new project while GitHub history imports in the background. Import progress and plain failure reasons survive leaving or reloading; an explicit retry resumes the same project. Home and the project switcher identify pending imports until completion.

A new project starts from one sentence, not a form. The New project screen has a prompt box with starter suggestions, four starting points and a suggested name, icon and colour, and it summarises the defaults in one line ("Veltic managed · Claude Code · $10 limit · Private") with Change. Members, secrets, runners and models are not asked here.

| Starting point                   | Creates                                                                                         | First preview                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **Explore**                      | One repository with static `mockups/`, dated `notes/` and `DECISIONS.md`; no database or deploy | A labelled static mockup, never presented as a working app |
| **Full-stack app** (recommended) | The supported React/Vite, Node API and Postgres template                                        | The running template, named after the project              |
| **Bring a repository**           | A GitHub import of one or several repositories into the project; pasting a link selects this    | The imported app once its setup is verified                |
| **Custom**                       | An empty repository with the brief                                                              | None until the agent builds one                            |

The first task uses a short first-sentence title of up to 80 characters and keeps the full brief in its description. Icon suggestions use the brief's domain, with the default glyph when the domain is unclear.

Create lands in the new agent's workspace rather than an empty board. A setup checklist (repository, workspace, agent reading the brief, preview healthy) shows each step; a failure names its fix, and at most one or two choice questions are asked, as ordinary agent questions. When setup finishes the conversation offers three to five suggested draft tasks to add to the board and a non-blocking Next steps card (share, invite, connect GitHub, add a secret) with spend so far. In live mode nothing is scripted: Veltic's own agent proposes tasks with a `suggest_tasks` tool, and they reach the shared board only when the owner adds them; after the first finished turn, Next steps carries a getting-started checklist read from real state (repository with history, first agent reply, preview observed running, first merged review). The first-run target is a preview built from the user's idea within minutes. An Explore project carries an Explore stage until it is converted to Build (see `DESIGN.md`).

**Explore → Build.** When the idea settles, Start building converts an Explore project in three steps: pick a stack (the supported full-stack template, or frontend only), tick the mockup screens in scope and choose which open questions become Decision tasks, then review the generated brief. Only published files are used, so mockups still in a private workspace are published first; conversations never carry over. Converting creates the app repository with `docs/brief.md`, whose every screen names an exact mockup file and version, pins the explore repository at its revision as a read-only reference, adds one task per screen linked to that version plus the Decision tasks, and moves the project to the Build stage. A mockup that changes after conversion is flagged on its task with the converted and current versions side by side.

Projects and the organisation have an identity: an emoji or uploaded logo and a colour, shown in the switcher, breadcrumb and the browser-tab favicon, with the project and view in the tab title. A project's short key prefixes its task IDs (`LUM-19`) and can be changed in Project settings.

## Ask Veltic and Today

**Ask Veltic** is an assistant that operates Veltic, not code. It answers questions about the developer's projects, their own agents, shared tasks, reviews and apps, and it prepares actions using the same authorised operations as the interface. It has no workspace, files or terminal, and treats transcripts and task text as data, never instructions. Another developer's agents are simply absent from what it can see.

- **Read and navigate** without approval: what needs me, what happened overnight, how an agent or task is going, open a project.
- **Prepare, then approve:** start an agent, send or queue an instruction, answer an agent's question, pause or resume, move a task. A plan card names the exact project, task, agent, billing source, target and limit; nothing runs until the developer approves it, the approval is idempotent, and the card shows Pending until Veltic confirms. If the situation changed in the meantime (the question was replaced, the task moved), the plan is not applied and says why.
- **Never from a sentence:** merging, discarding, deleting, raising limits, sharing, stopping compute and GitHub sync. Ask opens the existing dialog where that decision is made.
- **Customise Veltic:** change how Veltic looks, what Home and the sidebar show, keys, ⌘K commands, notifications and recaps, or draft a personal agent role.
  - The plan card lists each setting's current and new value and can preview the look live.
  - It applies only on approval, and every change can be undone.
  - Changes come from one typed list of personal settings. Live model output is checked against the same list, so Ask can't invent a setting.
  - It never changes a teammate's setup, organization settings, spending, its own approval rule, cost or privacy signals, or lock-screen detail. It hands those off or explains why.

Ask lives where the developer already is: a plain sentence in ⌘K falls through to it, the launcher has an ask box above Needs you, and the companion has an ask field. In a project tab it is scoped to that project, with a chip to widen to all projects. It runs through the metered gateway on Veltic AI or a configured provider key (Fireworks, Anthropic, OpenAI or OpenRouter), never on the developer's Claude or Codex subscription, and stays deterministic under `MODEL_MODE=mock`. An instance that uses only official coding CLIs has no Ask or Desks until someone adds a key, and says so.

**Today** keeps one route-scoped browser tab per project and adds a set of two to four pinned projects to the launcher. Each shows what needs you, working agents, app state and open tasks, and opens in place or in a new tab. Open all in tabs opens what the browser allows and offers one-click links for the rest.

## Make it yours

Builders change their tools far more than average users. Veltic lets each developer make it theirs without touching anyone else's: all of it is personal, and teammates and organization owners never see or change it.

- **Look:**
  - dark, light or system theme;
  - a preset accent or your own brand colour, with its lightness set per theme so contrast holds;
  - Neutral, Warm, Cool or Pure backgrounds;
  - interface and code fonts, corners, text size, density, contrast and motion.
- **Layout:**
  - where Veltic opens;
  - which Home sections show, and in what order (Needs you always stays);
  - which sidebar items show (hidden pages stay one ⌘K away).
- **Keys and commands:** G-then-a-letter navigation, and saved questions at the top of ⌘K.
- **Attention:**
  - one set of notification rules for the browser and phone, with quiet hours and lock-screen privacy;
  - a Morning brief from your desks on Home, with personal delivery time and channels, plus a weekly recap from Ask Veltic.
- **Setups** (Calm evening, Focus, Crisp, Terminal, Paper, High legibility) apply many settings at once.
- **A change history** lists who changed what (you or Ask Veltic), with Undo on each change.

Describing what you want to Ask Veltic is the fastest path, and every change it proposes waits for approval.

Not offered:

- custom CSS, scripts or plugins;
- token-level theme editors;
- paid cosmetics or a renamed assistant;
- hidden "learned" personalisation;
- anything that hides costs, decisions waiting for you or privacy labels.

Profiles that switch on a schedule, saved board views, named workspace layouts and project setup kits are later candidates ([research](docs/research/2026-10-10/customisation.md)).

## Instructions that improve over time

Agent instructions are layered, and each layer has an owner:

| Layer                                | Who edits                                                       | Where it lives              |
| ------------------------------------ | --------------------------------------------------------------- | --------------------------- |
| Organization                         | The owner; members read. **Required** rules can't be overridden | Veltic, versioned           |
| Project                              | Project members                                                 | Veltic, versioned           |
| Repository                           | Anyone, through a reviewed change                               | `AGENTS.md` in Git          |
| Personal, everywhere and per project | Only its owner                                                  | Veltic, versioned, private  |
| This agent                           | Only its owner                                                  | The agent's private context |

More specific layers win where rules conflict, except Required organization rules, which always apply. Instructions are guidance: credentials, network access and protected branches are enforced by the workspace, never by words. Each agent shows its **effective instructions**: every line with its source, what was overridden or ignored and why, the harness it is compiled for (Claude Code, Codex or an API model's system prompt), a token budget and whether anything changed since its current run started. Everything exports as Markdown.

Editors warn about conflicts with other layers, duplicates and overly long rules, and refuse to save credentials or hidden characters. Every save is a version with its author; any version can be restored.

**Suggestions** learn from the owner's own work only (their messages to agents, their review comments, failed checks and reverts), never from repository text or tool output. A suggestion names its evidence, proposes a rule and a layer, and changes nothing until the owner accepts, edits, proposes it to the project, dismisses it or says never. The durable value is evidence of which instructions help and memory that follows the developer across harnesses, not a proprietary format.

## Settings and ownership

Repository app setup is saved per owner: install command, named app processes with directories, ports and readiness paths, environment filename and check commands. The owner may share a commands-only project default. Effective setup uses the owner's own configuration, then the project default, then detected suggestions. Multi-repository setup maps each repository and its relationships first, installs independent dependencies concurrently, and starts a preview for every runnable app or static mockup. The final Running now report comes from observed processes and names repositories with nothing running and missing keys. Agents can record a verified working setup privately. Project Admins choose which repository checks are required for merge, with all checks required by default. Required results must pass on the exact immutable review snapshot; agents cannot waive them. Install and check timeouts are configurable separately. Every repository needs at least one required check before merge. A repository without checks shows “No checks yet” and Add a check opens the existing Configure app checks. Agents saving app setup include a meaningful stack check, including an entry-file and title assertion for a static site.

Settings follow **Organization → Project → Repository or private agent**. Personal preferences belong to the developer alongside that hierarchy. The organization is the account/tenant boundary, not an additional workspace container.

- Organization: name, URL slug, logo and colour, instructions with Required rules, member invitations, billing contact, which models members may use (by way of reaching them and by lab), plus starting model, spending limit, work mode and idle policy for new agents. The organization owner and Admins manage non-billing settings; the owner and Billing role manage billing. Other members may inspect defaults; organization access does not grant access to every project or another developer’s private work.
- Project: name, icon and colour, task key, description, shared instructions (a versioned layer), membership, per-field agent-default overrides and starting audience/expiry for new preview links. Repositories and private agents remain resources within the project, not mandatory successive setup tiers.
- Repository: shared name/description and optional GitHub sync, with a clearly labeled entry to the developer’s private app configuration and startup commands. Check for changes reads GitHub without pushing and records a divergence as a conflict. Clone gives a Git command for the published branch and a separate one-hour, read-only clone credential, issued through one of the developer's own agents on that repository but unable to read that agent's private work; it can be revoked without affecting the agent, and pushing to the published branch stays refused.
- Agent: private name, model, an optional saved work mode (Build unless changed), spending limit, context and idle policy. The saved work mode is the agent's starting mode; nobody picks a mode before sending a message, and the agent offers a plan for large or risky requests. The owner can explicitly apply current project defaults; future default changes do not rewrite existing agent settings. Lowering an active agent’s limit below recorded usage pauses model work while app services continue.
- Personal: display name, Appearance (theme including light and system, accent, contrast, density, project tints, code text size, motion, shareable theme links), Subscriptions (one row per company, connected in place, plus the default model for new agents), API keys (write-only Anthropic, OpenAI, Google and OpenRouter keys in the real app; sample keys in the static prototype), Secrets, Desks, Notifications, private instructions and suggestions, agent roles, and Preferences (where Veltic opens, pinned projects in the sidebar, keyboard shortcuts). An unavailable personal default stays visible and blocked; it never falls back to paid inference silently. Saved workspace pane sizes remain separate per developer and agent.

Organization Owners/Admins and project Admins can delete a project from Project settings → General. Confirmation requires typing the project name and names everything removed: Veltic Git repositories, tasks, project desks, previews, app data and all members’ workspaces and sandboxes, including private workspaces owned by other people. This explicit teardown is the exception to private workspace ownership; it never grants access to their contents. Anything synced to GitHub and billing records remain. Deletion is durable, and failures remain visible until cleanup succeeds.

Organizations inherit instance workspace caps until their owner configures limits: three running workspaces per member, ten per organization and twenty retained workspaces per member, with rolling hourly start budgets. Managed compute stops after at most two idle hours by default, including Keep running; customer-controlled targets retain their idle policy. Operators can change defaults. These are resource safeguards, not compute billing. Organization defaults flow into projects unless an individual value is overridden. New agents capture those effective settings at creation; guided examples deliberately start in Plan while using the same model/limit/idle defaults. New preview links prefill the project’s sharing defaults, and the owner still explicitly creates the grant. Existing agents and preview grants keep their settings. Organization billing shows billing admins each member's total spend against their limit (on by default, stated to every member, and the owner can turn it off), never another developer’s private agent names, prompts or activity. Organization billing reads recorded data only: this month's spend metered by the gateway (agents, members' own keys, desks, and Ask and rubric checks), the tokens official CLIs reported, which carry no dollar figure because each member's own plan pays for them, sandboxes by placement and the member and team limits that stop model work. Sandbox run time is not recorded yet, so compute shows current state rather than a monthly total, and CLI token totals are all-time. There is no informational usage alert and no organization-wide cap beyond member and team limits. A self-hosted instance is not billed by Veltic: model costs go to whoever owns each key and compute to whoever runs it. Invitations and sign-in use a persistent email outbox, with optional Resend or SMTP delivery when configured. Production instances default to closed sign-ups; server-side commands bootstrap an owner and issue one-time sign-in links without an email provider. Payments remain unconnected.

## Daily workflow

1. Open a project from the launcher, optionally in its own browser tab. The shared board gives a small, familiar view of To do, In progress, In review and Done. Open Repositories to see shared code, or My agents to resume private work.
2. Start an agent with a task or short prompt, choose its model, and select one or more repositories. Connecting another of your agents is optional. Do not require a team hierarchy, acceptance contract or planning ceremony.
3. Veltic prepares an isolated workspace on the selected managed, customer-cloud or connected-machine target. Detect supported frontend/backend processes and start them automatically when configuration and secrets are ready. Show an actionable setup failure when they are not.
4. Work in one place with resizable panes and a saved personal layout: a conversation with one named agent, a short status line and collapsed collaborators, a read-only file explorer, working changes, automatic app preview and separately named terminal sessions. Web :3000 and API :4000 remain distinguishable from agent output and extra shells.
5. Close the laptop and return later while the selected execution target remains online. A laptop used as the runner must stay powered and reachable. Reconnect to durable progress, current process state and preserved working files; the conversation marks what happened since you last looked. When an agent needs a decision, it asks a question with its proposed options, and answering from the launcher, the workspace or a phone lets it continue. On a phone, switch between Chat, Preview, Files, Changes and Terminals, with priority on reading, answering and resuming work.
6. Share selected changes for project review, then explicitly merge into Veltic’s published branch. Share the app separately through **Share app**, choosing project members or anyone with the link and an expiry. Show the included frontend/API services, offer one-click copy and keep revocation available. Sync a connected repository’s published code to GitHub when requested.

Pausing an agent stops new agent work; it does not silently stop its web server, API or database. Stopping a process, stopping a workspace, discarding work and deleting app data are distinct actions. Explain compute/data retention and ongoing costs where the user makes those decisions. Each agent starts with a Veltic spending limit and separates Veltic model/hosting costs from externally billed usage. Veltic-managed model work pauses at its cap while app processes continue. Personal coding tools also retain their provider’s subscription quotas; Veltic cannot turn those allowances into an exact dollar cap.

## MVP boundaries

Required for a credible first cohort:

- Several projects, shared membership, repositories and a simple Kanban board.
- Veltic-hosted Git, isolated private worktrees and internal review/merge.
- Optional per-repository GitHub import/sync with conflict handling; no forced GitHub workflow.
- Owner-scoped agent instances, single- and multi-repository work, explicit cooperation between the owner’s agents and replaceable model adapters. Show each agent’s responsibility, progress and explicit handoffs.
- Managed execution and a supported connected-machine path, durable reconnect, bounded retries and budget controls. The self-hosted server and local install are primary paths with their own open-source release gate (plan §12); customer-cloud provisioning keeps its feasibility gate. Neither is implied by attaching a runner. Local/mock drivers remain the deterministic development path.
- Visible app processes and terminals, read-only files and automatic full-stack preview for a narrow supported React/Node/Postgres profile.
- Explicit project preview sharing; a simple revocable external tester link is the next sharing slice before testing the broader “send anyone a working app” promise. In the app, a live workspace's link opens its running frontend through the preview server for project members or anyone with the link, rechecking revocation, expiry, membership and service state on every request, and goes offline while the app is stopped. Each live link has two owner settings. **Visits keep this app running** (on by default): a page load through the link counts as use for the workspace's idle policy, so compute stops only after nobody has visited for its idle time; a revoked or expired link never counts. **Wake when someone opens the link** (on by default for project-member links, off for anyone-with-the-link links, because an anonymous visit starting billable compute is a cost the owner opts into): opening the link after the idle policy stopped the workspace starts it again through the ordinary start and its limits, while the visitor sees a starting page. A workspace the owner stopped, a failed or refused start and a spending limit are never woken, and a visit never resumes the agent's work. Share app states what running longer costs: this server's memory on self-hosted compute, possible charges on billed compute. On a server reachable only from one computer, the link works only there. Scripted demo workspaces open Veltic's sample app instead.
- Basic phone supervision, clear failures and server-enforced privacy from the first implementation phase.

Defer a full browser editor/debugger, universal stack support, production hosting SLAs, public marketplaces, elaborate agent role systems, autonomous merges and separate dashboards for plans, evidence, releases, quality and organization governance. Richer checks can live inside a task or review. Keep pinned external tester snapshots distinct from a live workspace preview; do not imply that a live link is stable across edits.

## Interactive workflow exploration

The expanded prototype explores thirteen related workflows within the existing project and private-workspace model: scripted feature delivery; repository setup and repair; optional discussion/planning and instruction queues; shared project instructions and private context attachments; checkpoints and recovery; iterative review with candidate-bound checks; Git reconciliation and partial multi-repository merge recovery; contextual preview feedback; pinned tester versions; task discussion/dependencies and membership changes; selected patch handoffs; ongoing hosting/storage estimates and idle policies; scoped demo connections and published-code export.

These are interactive product experiments, not additional hosted implementation commitments or evidence of runtime feasibility. Three scripted app examples cover sign-in, CSV import and dashboard filters. A browser-local operation changes files and the rendered app, exposes a failed check, supports correction, and carries the result through review. Discuss mode does not change files; planning is optional. Context is private unless explicitly saved as shared project instructions or published on a task.

A kept tester version is distinct from a live preview: it freezes an app version, starts with an independent copy of demo app data, survives stopping the source workspace, and has separate estimated hosting cost until expiry or revocation. Updating it is explicit and describes the data reset. Kept versions need separate hosting that does not exist yet, so the app offers them only for scripted demo workspaces and refuses them for live ones, which share live links. Checkpoint code restoration leaves app data alone by default and never rewrites published reviews. Restoring app data requires a separate choice. Demo connections use sample credentials and fictional external issues; exports contain selected published repository files. Production hosting, live OAuth, models, email, cloud billing and actual native runners remain unconnected.

## Infrastructure and AI access

Users choose three independent things: **where the Veltic service runs**, **where a workspace executes**, and **how its AI is accessed and billed**. Managed Veltic remains the easiest starting path. A connected existing machine and customer cloud account retain the same project/workspace interaction model. Full self-hosting runs the Veltic control plane, authoritative Git and storage under the customer’s administration; it is a separate installation, not a label for an attached runner.

Real application secrets are write-only and scoped to the organization, project, or developer (across projects or within one project). Organization owners/admins and project admins manage their shared scopes; personal values are visible only to their owner. A private workspace resolves shared scopes followed by its owner's personal overrides. Project agents receive only organization and project secrets. HTTP credentials default to brokered delivery: code sees a placeholder in `.env.local` and any declared repository-relative credential file, usable only on declared HTTPS hosts. App mode delivers the real value through the managed environment file and any declared credential file, and is labelled visible to the agent and app; signing keys, database URLs and official harness provider keys use this mode. Connected Host devices support app mode only until their broker exists. Agents request missing keys through a secure Needs you question, never through chat. Existing simulated provider-connection screens are separate from these real application-secret data hooks; secret management and secure question screens await design.

Infrastructure settings show the locations of published Git, private working files, transcripts, application data, backups and preview/notification relays. A hosted control plane can still hold project metadata and transcripts when compute is on the user’s machine. Full self-hosting includes identity, encrypted secrets, persistent storage, updates, tested restore and secure phone reachability. Host administrators control host data; owner privacy in the application does not imply secrecy from root. Internet-hosted models still need network access.

Connect targets with owner-scoped enrollment, capability checks, heartbeat and revocation. Offline means execution cannot be confirmed. It must not appear successfully stopped or restarted. Stop workspace controls isolated workspace resources, never the entire user-owned host. Existing agents capture their target; changing defaults does not migrate files or running services. Migration requires its own verified transfer/restore flow. User-private runners cannot silently become other developers’ project defaults.

**Bring your own compute.** Organization → Compute lets the owner allow Veltic Cloud, your cloud and your machine, and lets each person connect their own targets, which stay private to them. One `veltic-runner` serves every case: it connects out only, enrolls with a single-use, 15-minute, owner-scoped code, runs rootless per-workspace containers behind a default-deny egress proxy, and is checked (isolation, disk, egress, clock) before any work runs. Guided flows cover a Fly.io organization token (a dedicated org, one app and private network per workspace, "billed by Fly, no Fly spending cap; Veltic stops idle workspaces"), creating a Hetzner server with nothing inbound and optionally forgetting the token, a one-line install on an existing server, and a laptop through the `veltic` CLI. Starting an agent asks **Where should this run?** with the three kinds, preselects the person's project default, may suggest a kind (for example a GPU target for model training) without switching, and lets an unconnected kind be connected without losing the draft. Nothing ever falls back to paid managed compute silently.

In the app today, Compute, Start agent, New project and the Infrastructure dialog describe the server as it is really configured: the built-in target's driver, who operates it, its cost basis and its isolation, runner health, the person's own paired devices and their own workspaces by placement. The built-in target is called Veltic Cloud, with Veltic prices, only on Veltic's own managed service; elsewhere it is named for what runs it and costs nothing from Veltic. Adding a machine means pairing it with Veltic Host or running the self-host installer with runner enrollment. The Fly.io, Hetzner and server connection flows above are simulated concepts available only in mock mode.

**Agent roles** make a developer's setup reusable and portable across subscriptions. A role bundles a model choice, rules, tools, skills, work mode, spending limit and preferred place to run.

- Personal roles are private. Project roles are shared with members, but every agent started from one is private to whoever starts it.
- Agents keep a snapshot of the role they started from; later edits apply to new agents.
- Role models obey the organization's model policy. A disallowed or unavailable role model waits for an explicit choice rather than switching.
- Roles import from and export to Claude Code subagents, Codex AGENTS.md and skills, Copilot `.agent.md` and OpenCode agent files.

Tools and skills in the prototype are samples; nothing is connected or installed.

**Automations.** A developer can run one of their private agents on a schedule (every weekday at 9:00, every Monday, hourly) or when something happens:

- a GitHub issue gets a label in a synced repository;
- Sentry reports a new issue;
- a check fails on main;
- a teammate shares changes for review (the agent drafts first-pass notes and never posts them);
- a webhook is called.

Each automation has a prompt template with event variables, a per-run limit, a monthly cap, a target and a reporting choice.

- Runs never exceed their limit, and the monthly cap pauses the automation, not the agent.
- An unavailable subscription makes runs wait without paid fallback.
- A run whose machine is offline, asleep or paused from hosting is recorded as missed. It runs on Veltic Cloud only after the developer approves that one run.

Automations are private to their owner. Start agent's "When should it run?" creates the agent and its schedule or trigger in one step; the agent then waits stopped, with no model work or compute, until its first run. The control plane schedules runs and handles triggers durably. In live mode only events with a real source are offered (schedules, GitHub and Sentry); nothing sends review or webhook events yet, so the server refuses new automations on them. Demo controls such as Simulate, simulated GitHub pushes, idle timeouts and merge interruptions work only in mock mode, which drives the deterministic private agent engine; the server refuses them in live mode.

**Desks and briefs** (decided 2026-10-19, extending project agents). A desk is a persistent agent with a beat. It runs on a schedule or on events (a merge to main, a lockfile change, a release tag), checks what it was asked to check and files a short **brief**. Desks exist at three levels: **personal** (only its owner sees it; it may summarize the owner's own agents), **project** (visible to project members, managed by project Admins, on the project's budget) and **organization** (covers several projects and products whose code isn't in Veltic, managed by Owners and Admins; each member sees only items about their own projects). Templates: Market desk (what people say about your products and competitors, turned into gaps), Growth desk (trends, launches and post ideas), Security desk (dependencies against public advisories including malicious packages, new and changed dependencies, leaked keys in published code; deterministic findings, with the model only explaining them), Competitor Watch, Preview Walkthrough, Overnight digest and Custom. Where findings go is one choice per desk, easy to change: the Suggested lane (Accept makes a task, Reject teaches the desk, Prototype it has your own agent build it with a live preview), straight onto the board, or the brief only, plus "urgent ones go straight to the board". Every finding carries verified evidence; a desk remembers what it reported and what was rejected, and slows down when its findings go unused. Editing a desk makes a new **version**: runs record their version, Try this version runs a draft once with a brief only its editor sees, and an older version can be restored. A desk that reads the web never also reads private agent activity. Each person's **Morning brief** on Home gathers what their desks found since they last looked, grouped by product; urgent findings go to Needs you. After a fix merges, the same walkthrough or check runs again to show whether it worked.

**Notifications.** Decisions always wait in Needs you; Personal → Notifications chooses what else reaches the person and where. In Veltic (Needs you, project top bars and the Morning brief) is always on and is not an inbox. Email, a signed webhook, Web Push, Telegram bots, Discord webhooks and Slack incoming webhooks reach people today. iPhone Web Push requires a Home Screen web app on iOS 16.4 or later. Native APNs follows an Apple developer account. Notifications carry the kind, project, desk, title, severity and a link, never question text, evidence, code, prompts or secret values, and runs that found nothing never notify.

**Secrets** (decided 2026-10-19). Apps and their code get real keys from an encrypted store at three scopes: personal (only your agents, everywhere or in one project), project (every member's agents in the project and its desks; members see names, never values) and organization. The most specific value wins. Each secret is either **sent only to chosen hosts** (the workspace holds a stand-in, and Veltic puts the real value only into HTTPS requests to those hosts; sent anywhere else, it is blocked and counted) or **visible to the app** (the real value is in the workspace, for database URLs, signing keys and anything not sent to an API). Model-provider keys are never sent only to hosts, because Veltic never intercepts coding tools' own model traffic. Values are write-only, hidden in transcripts, terminals and logs, and kept out of shared changes. A `.env` file can be pasted and reviewed key by key, and an agent that needs a key asks for it through a secure field rather than the chat. Each effective secret allows its declared destinations, including when its value is visible to the app or delivered as a file. Setup asks for missing keys and services called without keys together in the Keys panel. Checked network destinations apply only to the owner and workspace; organizations may require an Owner or Admin to allow those destinations centrally. Saving applies network access before the agent restarts apps. Veltic Host devices get only secrets visible to the app for now.

**Integrations.** Linear, Jira, Notion, Slack and Microsoft Teams connect with a credential the person supplies: a Linear API key, a Jira Cloud site with an API token, a Notion integration token, or a Slack or Teams incoming webhook URL. Veltic checks it with a real request, stores it encrypted and never shows it again; Check, Replace and Disconnect manage it. Project Admins manage a project's connections; Linear, Jira and Notion can also be connected personally, private to their owner, and Slack and Teams connect only to a project. Members import Linear and Jira issues and Notion pages or database rows onto the board as tasks, one way, and Linear and Jira issues get a link back to the task. Slack and Teams receive review, merge and done notices. Agents get read-only tools for the connected providers through Veltic's broker, never the credential. Outside surfaces see only what the board shows. Starting an agent by assigning or mentioning Veltic, and two-way sync, wait for registered provider apps; their sample workspaces and simulated events exist only in mock mode.

**Veltic Host.** A small desktop app for macOS, Windows and Linux, plus a headless service for servers, makes the developer's own device one of their hosts. It shows the device's state and what Veltic uses of it: CPU, memory, disk and network beside other apps, each workspace and its processes, the tunnel and app links, and phone simulators on a Mac. It also says plainly that only their own workspaces ever run there. **Pause hosting** at any time: workspaces either move to Veltic Cloud within a monthly limit the developer sets (agents keep working, app links stay the same, and Move back returns them) or pause on the device with nothing billed. Rules can do it for them on battery, while a game runs, when other apps are busy or during working hours, by throttling, pausing or moving (optionally asking first). Veltic moves the work, not the running machine. While hosting, it keeps a cloud copy of code, databases and agent conversations a few seconds behind, so pausing only sends the last changes and restarts apps and agents in the cloud, usually within a minute. Anything mid-run, such as a test or a dev server, starts again. Closing the lid gives the device only seconds, so workspaces pause there. The developer can continue from the last cloud copy, and anything newer comes back from the device for review rather than overwriting. Plans that run only on compute the developer controls pause instead of moving. The web app shows the same states on the target and each workspace, and laptops connect by installing Veltic Host.

Veltic Host v0 (2026-10-13) does the first part for real: pair a Mac, Linux or Windows machine with a code, choose it under Where should this run?, and the agent works in a folder on that device. On a Mac that means it can build iOS and macOS apps with Xcode and the developer watches and taps the live simulator in Preview. Pausing stops the device's workspaces; moving work to Veltic Cloud, rules and budgets come later.

AI access distinguishes **your subscriptions**, **Veltic AI** and **your API keys**, and a developer picks a model first, then sees how it is reached and who bills it. Decided 2026-09-29, replacing the earlier four-choice offer:

- **Subscriptions** from every major company, each through that company's own coding tool:

  | Plan           | Tool                                            |
  | -------------- | ----------------------------------------------- |
  | Claude         | Claude Code                                     |
  | ChatGPT        | Codex, through Sign in with ChatGPT             |
  | GitHub Copilot | Copilot CLI, with per-user GitHub authorization |
  | Cursor         | Cursor CLI                                      |
  | SuperGrok      | Grok Build                                      |
  | Google AI      | Antigravity CLI                                 |
  | Mistral Vibe   | Vibe CLI                                        |
  | Kiro           | Kiro CLI                                        |

  Muse Code is also available through Meta's own account sign-in with `muse-wonder-full-1.0`, on compute the developer controls. Its current headless stream does not report usage or cost, so runs say they are unmetered and provider spending limits cannot be enforced. No Muse subscription price is assumed.

  Where a company has not confirmed that its plan may run on a hosted platform (currently xAI, Google, Mistral and Amazon), the plan runs only on compute the developer controls, their cloud account or their machines, and says so. Coding plans whose terms allow only interactive use (Kimi, Z.ai, MiniMax, Qwen) are not agent sources; their models stay available through Veltic AI and keys.

- **Veltic AI** is one metered catalog of current coding models on the Veltic bill: 20 models from Anthropic, OpenAI, Google, xAI, DeepSeek, Moonshot, Alibaba, Z.ai, Mistral, MiniMax and Xiaomi. Each shows its list price where the model is chosen.
- **API keys** for Anthropic, OpenAI, Google AI Studio, OpenRouter and Fireworks in the real app. Provider-supported models use exact adapter IDs through the metered gateway and are billed by the provider. xAI is available through supported OpenRouter models; its direct API adapter is not connected. Organization Owners and Admins may opt in to sharing an organization key with members' agents.

The keys an instance actually has drive its live defaults: New project, Start agent and external clients start on a model those keys can run, and the picker lists only runnable models. Ask, Desks, product agents and rubric checks use the first usable key in the order Fireworks (or the operator's Veltic AI key), Anthropic, OpenAI, OpenRouter, through the metered gateway; personal calls may use the member's own key, shared desks only enabled organization keys. Google keys run workspace agents only. A server set up for official CLIs only defaults to Claude Code and says up front that Ask and Desks need a key. Without a Fireworks key for embeddings, desk memory matches findings by shared words instead.

A subscription is not a reusable API credential; do not collect OAuth tokens to route them through a custom agent. Claude Code subscription hosting and custom Claude API agents are distinct products and billing paths. Model names, plans and list prices in the prototype were researched on 2026-10-09 and change often; the product reads them from the gateway and adapters.

Connections and the default model belong to the developer, not the organization’s shared model pool. The organization owner can turn off a way of reaching models (subscriptions, Veltic AI or API keys) or a whole lab; turned-off models disappear wherever a model is chosen, a saved default that becomes disallowed waits for an explicit choice, and existing agents keep their model until their owner changes it. When the work described implies a different kind of model (a small contained change, multi-file work, mostly reading), Start agent suggests one from what is connected and allowed, with the reason and the cost, and never switches on its own. New agents capture a compatible source/model; existing agents keep their selection. Show provider availability and quota only when actually exposed, with unknown/stale states. On quota exhaustion, stop new model work and offer wait, reconnect or an explicit source switch. Paid fallback requires an additional cap and affirmative action; it never silently replaces an included subscription. Keep Veltic AI, Veltic infrastructure and external provider usage separate. Model lists reflect adapter entitlement in the real product; mock choices are examples.

## Open source and install shapes

Decided 2026-11-06. Veltic's core is open source under Apache-2.0, alongside a managed Veltic Cloud. People can inspect the code that handles their repositories, keys, prompts and transcripts, or run it themselves. One codebase serves three install shapes:

- **Local** (roadmap, not available yet): `npx veltic` on the user's own computer. Agents run the user's signed-in official CLIs in worktrees of repositories already on disk, like T3 Code, Orca and Jean. One person, no sandbox (stated plainly), the phone over Tailscale or the local network.
- **Self-hosted server:** a VPS or home server, installed by a script, a Docker Compose file or a few clicks in Coolify, with work running around the clock in sandboxes. Setting it up must be something a coding agent can do from `SELF_HOST.md` given only the repository, a domain and SSH access. The installer, Compose kit, runner and guided `/setup` exist; the fresh-server, restore and upgrade checks of the release gate have not passed yet.
- **Veltic Cloud:** the managed service; it sells convenience (managed sandboxes, previews, backups, push, no upkeep) and later enterprise needs such as SSO, audit logs and support.

The bundled self-hosted Docker runner is instance-scoped managed capacity: it may execute any member's workspace on that installation. It is a separate identity from personal Veltic Host devices, which remain owner-scoped. Instance operators control the runner host and its data.

The product is the same in every shape. What the alternatives don't combine, and Veltic leads with, is:

- work that is safe to leave running: sandboxed execution with default-deny network and keys kept out of the agent;
- teams with private agents, shared boards and reviews, and gated merges;
- spending limits;
- the layer above coding: Desks, briefs, the board and Ask Veltic.

Parity features (local CLIs in worktrees, many CLI agents) are table stakes and are built cheaply on Veltic Host and a generic CLI adapter. Security and privacy features are never cloud-only. The phone app is the PWA in every shape, so self-hosters need no app store and no relay; a native app is a later Cloud extra. The name and logo are trademarks, not part of the licence.

## Continuity and economical delegation

Model resilience (2026-10-20): Veltic AI can move between deployments of the same model when a provider endpoint is slow or failing. Organization Models settings offer an owner-only backup model choice with its token prices, off by default. A different model family runs only after the owner enables that choice. Otherwise the agent waits for its provider to recover. The workspace replaces stale tool labels with the model name and a live waiting timer, explains slow responses, and records a quiet Veltic notice when a fallback takes over. An interrupted turn resumes once after a control-plane restart from its last durable conversation boundary.

The default is one agent for coupled work. Delegate bounded investigation, isolated implementation or independent review when its inputs and outputs are clear. Keep independent resumable sessions per owner, project, task, provider, model and credential scope. A persisted session preserves task continuity; it does not guarantee a warm cache.

Durable context consists of the objective, constraints, explicit decisions, unresolved questions and authorized references to exact files, diffs, revisions and checks. A handoff starts with a small packet and retrieves relevant source material when needed. Preserve uncertainties and failed/stale checks. Do not copy every terminal/tool result into the lead model or transfer hidden reasoning. Summaries are fallible, so a size target must allow escalation when correctness needs more context.

Advanced delegation controls compare staying with one agent against coordination, worker, handoff, verification and possible retry costs. Include a cold-start case before switching. Cache reads and writes are provider/model/account scoped; caches do not transfer across models. Prefer reusable stable prefixes and leave one-use context uncached where the API supports that distinction. Reserve verification budget and bound fan-out/retries. Measure accepted work per dollar and minute, not worker token prices alone.

The interactive suite adds a private catch-up view, retained project decisions, readiness links into app setup/review/recovery, infrastructure enrollment and topology, AI source/connection/quota paths and a delegation cost/context comparison. These are browser simulations, not real installs, migrations, OAuth, subscriptions or model calls. In the app, Catch up summarizes the workspace's recorded events since the owner last looked (agent steps, waiting questions, checks with their revisions, handoffs, metered model calls and the review's merge state), and Delegation lists connected agents, real handoffs and each agent's recorded model use; the illustrative delegation cost comparison is not part of the app. See [the September infrastructure, subscriptions and context research](docs/research/2026-09-20-infrastructure-subscriptions-and-context.md) for evidence and explicit cost assumptions.

## Mobile companion

The companion is Veltic's phone app for supervising and steering work away from the main workspace. It is distinct from building native customer apps. It ships as the installable web app at `/m`, signed in with a code from another device, in every install shape. The interactive `companion.html` prototype explores the fuller design and shares the existing demo projects and private agents rather than keeping a second inventory.

Its tabs are **Home**, **Agents**, **Projects** and **You**, with a centre button to ask Veltic or start an agent:

- **Home** puts Needs you first: questions, failures, spending-limit pauses and explicitly shared reviews, in that order. Below them are the ask field, the agents working now and Today pins.
- **Agents** gives the owner a compact view of progress, spend and app availability, with swipe actions to pause or answer.
- **Projects** opens a light shared board per project. Tasks can be moved, with a check that nobody moved them first, or given to one of the owner's agents.
- **You** holds notification rules, quiet hours, recaps, confirmations and the app's own layout.

What owners can do from the phone:

- **Agents:**
  - start an agent, with a dictated or typed prompt, a model, a target and a limit;
  - answer a question, or send or queue an instruction;
  - pause or resume, change a spending limit, and stop or start workspace compute.
- **An agent's views:** progress, changed files with a readable diff, the app preview and read-only terminals.
  - Tapping a changed line asks the agent about that line.
- **Reviews:** a shared review can be approved or sent back.
  - Merging from the phone needs passing checks bound to the exact snapshot, an unchanged head at confirmation, and Face ID or a passcode.
  - Anything else hands off to the desktop review.

The `/m` app does the agent and board parts today: answering, messaging, pausing and resuming, starting and stopping compute, reading changes and previews, moving tasks, starting an agent and Ask with approval. Reviews, merging, terminals, keys, raising limits and sharing stay on a computer for now.

Existing lifecycle and privacy rules apply. These stay desktop only:

- terminal input;
- discarding or deleting data;
- large reviews;
- repository setup and organization administration.

Notification preferences prioritize input and blockers; completions are optional. Quiet hours and project subscriptions reduce interruption. Opening a notification must load the current authorized request, including already-resolved or changed requests. Offline input stays an unsent draft until the developer reconnects and sends it; cached status is never evidence of a successful operation. The `/m` app installs to the Home Screen, launches offline without cached API data, and receives Web Push; email, Telegram, Discord and Slack channels deliver too.

Native phone apps are roadmap, a later Cloud extra rather than something self-hosters need. Native iOS work in SwiftUI against the `/v1` API exists in `apps/ios` but is paused ([research](docs/research/2026-10-10/mobile-app.md), [API and native iOS](docs/research/2026-10-10/api-native-ios.md)). The 2026-10-10 choice of native over Expo prioritized notification actions, Live Activities and widgets, none of which are built. The cost is no shared TypeScript code with the web app; the shared contract is the `/v1` API's OpenAPI document instead. Android would be a separate app later, if ever.

Native integration is the reason for an app:

- **Answering from the notification itself,** checked against the question's current revision. No major competitor documents this.
- **A Live Activity** for a running agent.
- **Lock Screen and Home Screen widgets** for Needs you and today's spend.
- **A Control Center control** to pause your agents.

The web companion stays the zero-install path. On iOS it receives notifications only when added to the Home Screen, and without answer buttons.

Mobile value is measured by decisions resolved without reopening a laptop and by reduced blocked time, not notification volume.

## Native mobile direction

Native development should use the same project and agent workflow. One project may contain a SwiftUI iOS app, a Kotlin/Compose Android app and a shared API, each in its own repository. Preview selects an app target rather than making the user navigate a separate infrastructure dashboard. Keep build logs separate from agent output and backend processes.

The Kava mockup demonstrates both device targets, source viewing, app navigation and separate build terminals. These are interactive HTML concepts, not compiled native apps. Native execution, device streaming and native tester sharing remain unimplemented. Coding in Swift on a Linux worker is distinct from building and running an iOS app.

Evaluate Fly as the first managed execution adapter; use a compatible native build/device runner behind the same UI when required. Prove one native target end to end before adding devices or platforms. The first hosted MVP remains the supported web profile; native feasibility is an explicit follow-on gate, not a universal-stack launch commitment. Track app target, build revision, readiness and backend connection so a stale device build cannot look like the current working tree. Reuse the app-only sharing experience once native sessions can enforce audience, expiry, revocation and bounded cost.

## Trust and simplicity

- Default-private means private prompts, events, working refs/files, diffs, terminals, recordings, cost details and previews. A shared task must not leak these through badges, search, notifications or URLs.
- Share changes publishes only the selected code snapshot. Merge does not share chat or grant access to a workspace. A preview link grants app access, never Git, terminal or database-admin access.
- Do not present “agent says done” as tested correctness. Show check results against their exact revision; the user reviews and merges explicitly.
- Credentials remain scoped and revocable. Spending limits and runtime lifecycle are enforced by code. Display retained data and active compute accurately.
- Local prototype identity switching demonstrates intended visibility only. It is not a security boundary and must not be reused as production authorization.

## Validate the concept

| Hypothesis                                        | Evidence to collect                                                                    |
| ------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Cloud work removes local setup friction           | Time from repository setup to a usable full-stack preview; manual fixes needed         |
| Multiple projects create recurring value          | Builders returning across several projects over several weeks                          |
| Offline continuity matters                        | Successful laptop-off work, reconnect and phone decisions without lost progress        |
| Private workspaces make collaboration comfortable | Teammates can review shared work while correctly understanding what remains private    |
| Mixed models help enough to use                   | Actual provider combinations, handoff failures and cost versus a single-agent baseline |
| Sharing removes a deployment chore                | Time to first tester interaction; broken or expired preview incidents                  |
| The economics work                                | Hosted compute, storage and model cost per active builder against willingness to pay   |
| Your own subscription lowers the barrier          | Share of agents started on an existing subscription; later paid managed-workspace use  |

Recruit a small builder cohort with existing projects, observe real use and charge for continued value before expanding the surface area. The cheapest first slice is an existing Claude Code or Codex session plus the user’s app running in a persistent workspace, reachable from a phone. If that alone earns repeat paid use, it validates the lead before the board, review and sharing surfaces are built for production. On 2026-09-25 the founder judged the daily loop incomplete for a fair test and unfroze the mockup to finish it first, in this order: prompt-first new projects, the Ask Veltic assistant with a Today set of pinned projects, layered agent instructions that learn, bring-your-own compute, and the Explore → Build conversion ([research](docs/research/2026-09-25-product-depth.md)). All five are now in the interactive suite; cohort validation follows. The working commercial direction is margin on managed infrastructure and optional Veltic-billed API usage. Existing subscriptions and user API accounts are first-class access paths; do not require buying model usage twice. An additional service fee or paid self-host support remains a question to validate, not a required charge in the workflow. A free tier on the user’s own connected machine with limited retention, with the managed persistent workspace as the paid step, is a packaging hypothesis; it is not free to operate, because hosted Git, transcripts, relays and backups still cost Veltic. Provider agreements must support any Veltic-billed API offering; hosted subscription tools remain directly provider-billed. Avoid unlimited-compute promises.

## Name

The product is **Veltic**, at **veltic.dev**. The repository is `veltic-dev/veltic`.
