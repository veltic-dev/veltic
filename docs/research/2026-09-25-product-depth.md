# Product depth: assistant, multi-project work, onboarding, agent instructions and compute

Research checked **25 September 2026** by four parallel research passes over vendor docs, changelogs, papers and user reports. It is evidence and proposals, not a decision; decisions move into `PRODUCT.md`, `DESIGN.md` and `IMPLEMENTATION_PLAN.md` once accepted. Sources below are the ones the passes relied on; several are single-source or vendor-authored and are marked **[thin]**. Vendor observations describe September 2026, not current availability. The prototype gaps and proposed order below are historical; current behavior and accepted decisions are in the canonical documents. In particular, the proposed universal container runner and setup commands in §5 do not describe the implemented Veltic Host v0, which runs on the owner’s machine without sandbox isolation. Spot-check any source before quoting it externally.

## Historical prototype gaps

The September 2026 prototype review identified these gaps:
- no assistant to ask "what's going on, open what I need";
- multi-project work relies on browser tabs;
- starting a project is a name-and-description dialog followed by two more dialogs before anything runs;
- agent instructions are one free-text box;
- bring-your-own compute (a Fly.io account, a spare VPS, a laptop) exists but is buried in settings rows;
- organisation and project settings lack identity and useful defaults.

The prototype audit at that date confirmed each point. These findings motivated the proposals below; they are not a report of the current implementation.

## 1. Ask Veltic: a cross-project assistant that operates Veltic, not code

**Market pattern.** Every serious product now has a coordinator separate from the coding agents:
- GitHub mission control and a "My work" view ([2025-12-01](https://github.blog/ai-and-ml/github-copilot/how-to-orchestrate-agents-using-mission-control/), [2026-06-02](https://github.blog/changelog/2026-06-02-expanded-technical-preview-availability-for-the-github-copilot-app/));
- Linear Agent, "can only reference or change content that you already have access to" ([docs](https://linear.app/docs/linear-agent));
- Cursor Projects, whose coordinator "doesn't write code itself" ([2026-09-10](https://cursor.com/changelog/projects));
- Claude Projects' coordinator with Ready / Waiting on you / Working groups ([docs](https://code.claude.com/docs/en/claude-projects));
- Vercel Agent: read-only by default, with writes approved per named target ([2026-09-18](https://vercel.com/docs/agent/chat/permissions)).

**Failure modes to design out:**
- prompt instructions mistaken for enforcement ([Replit production-database deletion, 2025-07-21](https://www.theregister.com/2025/07/21/replit_saastr_vibe_coding_incident/));
- phone sessions stuck on approvals nobody can give ([claude-code#39889](https://github.com/anthropics/claude-code/issues/39889));
- status scattered across pages ([GitHub discussion 168291](https://github.com/orgs/community/discussions/168291)).

**Proposal.** "Ask Veltic" calls the same authorised operations as the UI under the signed-in user's session. It has no workspace, files or terminal, and treats agent transcripts and task text as data, never instructions.
- **Where it lives.** A plain sentence in ⌘K falls through to Ask; there is also a message box above Needs you on the launcher and an Ask field in the companion. It is scoped to the current project in a project tab, with a chip to widen to all your projects. There is no always-open side panel and no required manager chat (DESIGN.md rejection stands).
- **Tier A: read, summarise, navigate.** No approval: "what's blocked?", "what did my agents do overnight?", "open Lumen".
- **Tier B: one approval on a plan card.** Start an agent, steer or queue an instruction, answer a question, pause or resume, move a task. The card names the exact project, target, billing source and limit, is idempotent, and shows Pending until the server confirms.
- **Tier C: never direct.** Merge, discard, delete, raise limits, share, sync. It opens the existing dialog prefilled.
- **Privacy.** Another developer's agents are simply absent, not redacted.
- **Billing.** It runs on Veltic AI through the gateway, never on the user's Claude or Codex subscription, and is deterministic under `MODEL_MODE=mock`.

## 2. Several projects at once

**Evidence.**
- About 25% of people in a CMU study had crashed a browser with too many tabs, and 30% hoard tabs for fear of losing them ([CMU CHI '21](https://www.cmu.edu/news/stories/archives/2021/may/overcoming-tab-overload.html)).
- Developers switched away from 59% of daily tasks and never resumed 29% ([Abad et al. 2018](https://arxiv.org/abs/1805.05508)).
- In-app tabs repeat Figma's tab-overflow complaints ([forum](https://forum.figma.com/t/new-tab-bar-is-frustrating-when-you-have-multiple-files-open/20366)).
- Browsers already provide tabs, groups, windows and, since Chrome 145, split view ([help](https://support.google.com/chrome/answer/16971124)).
- One click may open only one popup ([user activation](https://developer.chrome.com/blog/user-activation)).

**Proposal.** Keep one route-scoped browser tab per project, and add a **Today** set on the launcher.
- **Today.** Pin two to four projects; each row shows Needs you, running agents, app state and Open / Open in new tab. "Open these" opens the first in place and offers one-click buttons for the rest, falling back when pop-ups are blocked.
- **Tab identity.** Each project tab gets its project icon as the favicon and "Lumen · Board" as the title, so tabs are recognisable.
- **Background tabs** pause terminal and preview streams, and only one tab delivers notifications.
- **Phone:** companion plus Ask.
- **Later:** a desktop app with native tabs per project, in the style of Linear, rather than Chrome's tabbed mode for installed web apps.

## 3. New project: prompt-first presets and an Explore → Build stage

**Market pattern.**
- v0, Lovable, Bolt, Replit Agent 4 and Cursor all start from a prompt, not a form.
- Cursor and Codespaces host the repo from the first minute and connect GitHub later ([Cursor 2026-08-27](https://cursor.com/changelog/start-from-scratch)).
- Clarifying questions come as clickable choices (v0).
- Replit's Design Canvas converts a mockup to an app one way ([2026-03-19](https://replit.com/blog/whats-changed-agent3-to-agent4)); Claude Design hands a zip to Claude Code.
- Coder presets use pre-warmed workspaces ([docs](https://coder.com/docs/admin/templates/extending-templates/prebuilt-workspaces)).
- Railway keeps the last healthy deploy when a health check fails ([docs](https://docs.railway.com/reference/healthchecks)).

**Complaints to avoid:**
- surveys before value; required GitHub;
- agents starting after failed setup ([Copilot 2025-07-30](https://github.blog/changelog/2025-07-30-copilot-coding-agent-custom-setup-steps-are-more-reliable-and-easier-to-debug/));
- silent setup failure ([claude-code#62131](https://github.com/anthropics/claude-code/issues/62131));
- a first run that uses up the free quota (Bolt); hidden, hard-to-undo database choices;
- mockups that look like working apps.

Activation data is thin and mostly vendor-sourced **[thin]**; Veltic should measure time from New project to first preview built from the user's idea.

**Proposal.** One screen, one submit, then land in the workspace rather than an empty board.

| Preset | Creates | Instructions and checks | Compute and sharing |
| --- | --- | --- | --- |
| **Explore** | One repo with `mockups/` (static HTML), dated `notes/`, `DECISIONS.md` | HTML only, no database or deploy, cite sources, record decisions; instant static preview | Smallest size or own machine; private |
| **Full-stack app** (recommended) | The supported React/Vite + Node API + Postgres template | Stack conventions; web, API and database health checks; typecheck, lint, tests | Managed; generated `DATABASE_URL`; secrets asked when needed |
| **Bring a repository** | GitHub import of chosen repos, or push/zip | Reuse the repo's AGENTS.md/CLAUDE.md or propose one as a reviewed change; agent proposes setup, boot verified, setup committed | GitHub sync for that repo only |
| **Custom** | Empty repo | The user's prompt; offer to save working commands as setup | Defaults |

**The new-project screen:**
- a prompt box with three starter suggestions for the chosen preset;
- four preset cards, and pasting a GitHub URL selects Bring a repository;
- a name suggested from the prompt;
- a summary line ("Veltic managed · Claude Code (your subscription) · $10 limit · Private") with Change.

Members, secrets, runners and models are not asked here. The workspace opens with a checklist (Repository → Workspace → Agent reading brief → Preview healthy); failures come with a specific fix, and there are at most two choice questions.

**Targets for the first ten minutes:**
- workspace ready within a minute;
- first mockup or template app on screen by three;
- first requested change by eight, plus three to five suggested draft tasks to accept onto the board;
- a non-blocking Next card (share, invite, connect GitHub, add a secret) with spend so far.

**Explore → Build.** A project stage shows "Stage: Explore · Start implementation". The three-step wizard is: pick a stack, tick the mockup screens in scope, review the generated brief. It then:
- creates app repos and pins the explore repo as a versioned reference;
- writes `docs/brief.md` linking every point to exact files and versions;
- turns each screen into a task linked to its mockup version, and each open question into a Decision task;
- flags mockups that changed after conversion.

Private chats never carry over unless published. This is the lifecycle Veltic itself is going through.

## 4. Agent instructions that improve over time

**Market pattern.**
- AGENTS.md is a Linux Foundation (Agentic AI Foundation) standard, read by Codex, Cursor, Jules, Copilot, Devin, Gemini CLI and Amp ([agents.md](https://agents.md/), [LF](https://www.linuxfoundation.org/press/linux-foundation-announces-the-formation-of-the-agentic-ai-foundation)).
- Claude Code layers managed, user, project and local memory ([docs](https://code.claude.com/docs/en/memory)).
- Copilot now has organisation instructions ([2026-04-02](https://github.blog/changelog/2026-04-02-copilot-organization-custom-instructions-are-generally-available/)) and a memory that validates code citations and expires unused facts ([docs](https://docs.github.com/en/copilot/concepts/agents/copilot-memory)).
- Cursor's Bugbot learns rules from PR reactions ([2026-04-08](https://cursor.com/blog/bugbot-learning)).
- Precedence differs by tool; vendor memories are local to one machine or one vendor.
- Studies disagree on whether context files help **[thin; conflicting]**: [arXiv 2602.11988](https://arxiv.org/abs/2602.11988), [arXiv 2601.20404](https://arxiv.org/abs/2601.20404).
- Instruction files are an injection vector ([Pillar 2025-03](https://www.pillar.security/blog/new-vulnerability-in-github-copilot-and-cursor-how-hackers-can-weaponize-code-agents); vendor reports **[thin]**).

**Where value lies (and where it does not).** Instruction text and format translation are commodity, since open tools convert between formats, and auto-generated overviews may hurt. Proposed durable capabilities:
1. memory that follows the user across harnesses and machines;
2. organisation → project → repository → personal governance with visible precedence, Required rules and history across Claude, Codex and API models;
3. preferences learned from signals Veltic already holds (chat corrections, review comments, failed checks, reverts), always approved by the user;
4. evidence of which instructions help: each run records the layer revisions it used, linked to first-pass checks, review rounds and cost;
5. skill and environment-recipe libraries.

The design should preserve accumulated evidence and workflow without trapping user data. Everything must export as Markdown, `SKILL.md` and JSON history at any time, with an optional continuous Git mirror.

**Proposal.**

| Layer | Edit / see | Source of truth |
| --- | --- | --- |
| Organisation | Owners edit; members see; **Required** items cannot be overridden | Veltic, versioned |
| Project | Maintainers edit; members see | Veltic |
| Repository | Via reviewed change | Git: nested `AGENTS.md`, `.agents/skills` |
| Personal (global and per project) | Owner only | Veltic |
| Agent profile, task | Owner / project | Veltic |

**Precedence and enforcement.** More specific layers win except Required items. Hard rules (egress, credentials, protected refs) are enforced by sandbox policy, never prompt text.

**Compiled per harness** into its user or managed config inside the sandbox, not the worktree:
- Claude Code: managed and user `CLAUDE.md` plus rules, with AGENTS.md also loaded;
- Codex: `~/.codex/AGENTS.md`;
- Gemini CLI: `~/.gemini/GEMINI.md`;
- API models: the same ordered layers in the system prompt.

Each run stores a manifest.

**Screens:**
- a layered editor with inheritance preview, token budget, and a linter for conflicts, secrets and hidden Unicode;
- **Effective instructions** per agent and harness, showing where each line came from; private layers show as owner-only to others;
- history with revert;
- a **Suggestions** inbox, e.g. "You asked for tests in 4 of 6 Billing reviews. Add to Personal · Billing?" with Accept, Edit, Propose to project, Dismiss and Never. It learns only from the owner's own actions, never from repository text or tool output.

## 5. Bring your own compute

**Market pattern.**
- The common model is an outbound-only agent, a one-time enrollment code exchanged for a per-machine credential, labels, and heartbeat states. Examples:
  - GitHub runners ([docs](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/add-runners));
  - Buildkite's heartbeat, which marks an agent Lost after three minutes ([docs](https://buildkite.com/docs/agent/lifecycle));
  - Coder user-scoped provisioner keys ([docs](https://coder.com/docs/admin/provisioners));
  - Cursor self-hosted machines with worker pools and Allow/Require policy ([2026-09-02](https://cursor.com/changelog/self-hosted-machines)).
- SSH-key custody with inbound port 22 (Coolify) is the pattern to avoid.
- **Fly.io:**
  - Org tokens can create apps through the Machines API ([docs](https://docs.fly.io/machines/api/apps-resource/)).
  - Isolate each workspace with its own `network` ([docs](https://docs.fly.io/networking/private-networking/)).
  - Fly has no spend cap ([docs](https://fly.io/docs/about/cost-management/)).
- Hetzner tokens are per project ([docs](https://docs.hetzner.com/cloud/api/getting-started/generating-api-token/)) and servers accept cloud-init.

**Proposal.**
- **Where it lives.** Add an **Organisation → Compute** section and a **Where should this run?** step when creating an agent, with three cards: Veltic Cloud · Your cloud (Fly.io, Hetzner; AWS later) · Your machine.
- **One `veltic-runner` for every case.** It connects outbound only over WSS and enrolls with a single-use, 15-minute, owner-scoped code exchanged for a credential that rotates automatically. It runs rootless per-workspace containers behind a default-deny egress proxy, as an unprivileged `veltic` user, with no Docker socket exposed to workspaces.
- **Fly.io, illustrative proposal only.** Create a dedicated org and an org token (`fly orgs create veltic-work`, `fly tokens create org -o veltic-work -x 2160h`). Veltic validates the token, warns about non-Veltic apps in the org, and shows region, size and $/h with "billed by Fly, no Fly spending cap; Veltic stops idle workspaces". It creates one app per workspace on its own network. The token stays in the provisioner and never reaches a worker.
- **A VPS, illustrative proposal only.** The proposed `curl -fsSL https://veltic.dev/runner/install.sh | sudo sh -s -- --code VLT-XXXX-XXXX` is not a supported installer. A real installer would need a reviewed artifact, explicit host privileges and verified provenance, followed by a live checklist: Waiting for heartbeat → Connected → isolation, disk, egress, clock → Ready. Or "create one for me" through a Hetzner token and cloud-init with a firewall that allows nothing inbound, with an option to forget the token afterwards.
- **A laptop.** `veltic login`, then `veltic runner start` or `install`, with Docker, OrbStack or Podman. It is private to its owner and never a teammate's default. Offline shows as "state unconfirmed", never "stopped". Queued instructions expire as "not sent".
- **Targets:**
  - states Pairing, Online, Busy, Updating, Degraded, Offline, Revoked, Stale;
  - no automatic deletion, because data lives there;
  - labels OS, architecture and GPU;
  - "No GPU target online" instead of waiting forever.
- **Policy.** The organisation allows or requires target kinds; each owner sets a project default; agents capture their target.
- **Never fall back** to paid managed compute silently.

All Veltic commands in this section are historical proposals, not installation instructions. The provider token and network examples still require scope, revocation and cross-workspace isolation verification before use; an example network setting is not proof of isolation.

## 6. Organisation and project settings

Comparable platforms (Vercel, Linear, GitHub, Railway, Supabase, Sentry, GitLab) converge on:
- identity (name, slug, logo);
- lifecycle (archive, delayed deletion);
- spend alerts at 50/75/100% with an optional pause ([Vercel 2026-09-18](https://vercel.com/docs/spend-management));
- scoped secrets;
- simple roles.

⇣ marks settings that projects and agents inherit.

**Organisation:**
- **MVP:**
  - name, slug, logo (upload, or generated monogram and colour);
  - members;
  - Compute, with allowed target kinds ⇣;
  - agent defaults ⇣ and model keys through the gateway ⇣;
  - **Instructions** (organisation layer, Required items) ⇣;
  - billing with usage by project and alerts (no cap until enforced);
  - GitHub App;
  - export, then delayed deletion.
- **Next:** audit log, billing role, shared secrets with project policy, Slack, Discord and webhooks, an enforced cap, API tokens.
- **Later:** SAML/SCIM, custom roles, custom preview domains.

**Project:**
- **MVP:**
  - name and short key (task IDs);
  - **icon (emoji or logo) and colour** used in the switcher, breadcrumb, **browser-tab favicon and title**;
  - description;
  - **Instructions** (project layer) ⇣;
  - stage (Explore / Build);
  - members and repositories;
  - default target per owner ⇣, agent default overrides ⇣, preview defaults ⇣;
  - archive and delete.
- **Next:**
  - secrets split between agent environment and previews, with write-only sensitive values and private overrides;
  - notification rules;
  - review policy;
  - Linear, GitHub Issues and Sentry as inbound task sources; webhooks; templates.
- **Later:** project budget caps, move between organisations, custom preview domains.

## 7. What makes it enjoyable, beyond features

The research converges on the same loop: open Veltic, **know what needs you**, **get to a running app fast**, **say what you want in one sentence**, and have **the system remember how you like to work**. The prototype has the pieces (Needs you, previews, chat, reviews) but is missing:
- **the entry** (prompt-first presets);
- **the conductor** (Ask Veltic and Today);
- **the memory** (instruction layers that learn);
- **the reach** (compute you own, set up in two minutes).

Delight should come from speed and legibility rather than decoration:
- a first preview in minutes;
- an overnight summary that is correct;
- a suggestion that shows Veltic noticed a preference;
- a VPS going green on a live checklist.

## Proposed prototype order

1. **Entry:** New project with presets and the first-ten-minutes workspace; project icon, colour and tab favicon.
2. **Conductor:** Ask Veltic in ⌘K and on the launcher (scripted responses, tiers A/B/C with plan cards), plus Today pinned projects.
3. **Memory:** instruction layers (organisation, project, repository `AGENTS.md`, personal), the Effective instructions view and a Suggestions inbox.
4. **Reach:** Organisation → Compute with Fly.io, VPS and laptop connection flows and live checklists; Where should this run? in Start agent.
5. **Lifecycle:** the Explore → Build conversion wizard, which depends on 1 and 3.

Each step keeps existing invariants: owner-private workspaces, server-enforced policy, no silent paid fallback, explicit sharing, and durable operations that never show pending work as done.
