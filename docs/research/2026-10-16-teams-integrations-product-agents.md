# Teams, integrations and product agents

Research date 2026-10-16.

This note examines collaboration and scaling for medium (20 to 100 engineers) and large (100+) teams. It covers four things:
- integrations with Jira, Notion, Linear, Slack and Microsoft Teams, for a start;
- a system of autonomous agents (for example daily market research) that suggest fixes, features and market gaps;
- how Claude Managed Agents works;
- how Veltic's agents can do better.

**Method.**
- Four parallel research passes used primary sources (vendor docs, changelogs, pricing pages and terms), checked on 2026-10-15 and 2026-10-16.
- The current `PRODUCT.md`, `DESIGN.md`, `IMPLEMENTATION_PLAN.md` and database schema were also read.
- Each fact carries a source. UNVERIFIED marks claims found only in secondary sources; they are collected at the end.

**Historical scope.** Implementation observations and provider capabilities, prices and policy interpretations describe the research on 2026-10-16. They have not been reverified for publication. Provider-term summaries are dated research interpretations, not authorization for an integration. Everything marked **Proposal**, including the questions in section 7, records the recommendation at that date. `PRODUCT.md`, `DESIGN.md` and `IMPLEMENTATION_PLAN.md` own subsequent decisions and implementation status.

---

## TL;DR

1. **Don't copy Claude Managed Agents. Beat it on what it structurally lacks, and borrow four of its ideas.**
   - **What it is:** a hosted harness for Claude models only, in public beta since 2026-04-08.
   - **Its gaps:**
     - schedules are cron only, with no event triggers;
     - budgets cap a single session, never cumulative spend;
     - sessions and credential vaults are visible to a whole Console workspace;
     - it isn't eligible for zero data retention (ZDR);
     - it has no board, Git, reviews or previews.
   - **Veltic already wins on:**
     - any harness;
     - the developer's own machines, including a Mac with Xcode;
     - private workspaces;
     - board, Git, reviews and previews;
     - monthly caps and event triggers.
   - **Borrow:**
     - rubric graders, tied here to exact revisions;
     - versioned agent definitions;
     - secrets substituted at egress, so the agent never sees them;
     - OpenTelemetry export.
   - **Possible later use:** an optional execution backend for Claude-only research runs. Not now: it conflicts with invariant 6 and its terms need checking.
2. **Teams need three new concepts, kept optional so a solo builder never sees them:**
   - **Teams**: groups inside the organization that grant project membership, budgets and policy.
   - **Simple roles**: org Owner, Admin, Billing, Member and a free Viewer; project Admin, Member, Viewer and Guest.
   - **Project agents**: team-owned agents that run under a service identity on a project budget, with runs visible to project members *by design*. They never touch anyone's private workspace.

   Every competitor converged on team-owned automations in 2026: Codex Team Tasks, Cursor service-account automations and Linear Loops.
3. **One current rule fails medium-team buyers.** PRODUCT.md hides per-member usage from the organization owner, but every competitor shows billing admins per-member spend.

   Proposal: show billing admins per-member totals and limits, never agent names, prompts or activity.

   Large buyers will also ask for a disclosed, audited compliance export of agent content, which touches invariant 4. That's a founder decision, not a default.
4. **Integrations: build them in-house, in this order:**
   - **Foundation:**
     - workspace installs and per-user account links;
     - signed webhook ingress into `jobs`;
     - an outbound status projector fed by board events;
     - an MCP broker that gives sandboxes short-lived, revocable tokens.
   - **Linear agent** (M): no review gate, and its Agents API maps one-to-one onto Veltic's model.
   - **Slack** (M to build): Marketplace listing needs 10 active installs before review, and the researched review timeline was up to about 12 weeks. Listing unlocks MCP, Real-time Search and full message history.
   - **Notion** spec import, plus per-user MCP for Linear, Notion and Atlassian (S).
   - **Jira** through a Forge Rovo agent connector plus the Development panel (M to L).
   - **Microsoft Teams** bot (M).

   Two rules apply everywhere:
   - **Outward surfaces get board-level state only:** task state, owner-approved plan headlines, and review and preview links.
   - **Mentioning @Veltic always starts the mentioner's own private agent,** after a one-time account link.
5. **Product agents should be a loop, not a feed.** Signals become **Suggestions** in a Triage lane on the project board. That isn't a new inbox; DESIGN.md rejects generic inboxes.
   - Accept creates a task. "Prototype it" starts the accepter's own private agent on a branch with a live preview. After merge, an impact check re-runs the evidence.
   - Principles: evidence or silence (citations verified, quotes matched to their source), a weekly digest by default, a scorecard per agent with automatic throttling, and cost caps.
6. **Build the Preview Walkthrough agent first, not daily market research.** It's a UX and accessibility auditor that uses the running app.
   - Only Veltic can do it.
   - It works for pre-launch apps that have no users yet.
   - Its findings can be checked, and re-running it proves a fix.

   Then Competitor Watch (daily diff, weekly digest), Bug Triage (built on Sentry/Seer rather than competing with it), and a **weekly** Market Scout. The evidence shows open-ended market research is where trust is lowest and noise highest; PostHog Self-driving and Sentry Seer already cover the maintenance end.
7. **Sequencing.** Team features shouldn't jump the phase plan, which validates with solo builders and teams of 2 to 8 first.
   - Do now (cheap):
     - put teams and roles in the data model;
     - build the integration foundation and the Linear agent, which help small teams too;
     - account for the Slack Marketplace review prerequisites;
     - use the walkthrough agent as an automation template.
   - Later team requirements: SOC 2 Type II, SCIM, SIEM streaming, compliance export, residency.

---

## 1. Where Veltic stands

### From the code (2026-10-16)

| Area | State |
|---|---|
| Tenancy | `accounts` hold `account_members` with role `owner` or `member`. `projects` have `project_members`. **There are no teams, groups or project roles.** |
| Agents | Each `agent_workspaces` row is owner-private. Connected agents and handoffs work only between the same owner's agents. |
| Automations | The `automations` table holds one row per workspace, private to its owner. Triggers (GitHub label, Sentry, failed check, review, webhook) and schedules are simulated in the browser. `IMPLEMENTATION_PLAN.md` §6.2 specifies the real scheduler: idempotent run keys, reservations against the run budget and recorded missed runs. |
| Integrations | `integration_connections` is a demo row: "No token is ever stored." |
| Ledger and events | `operations` records every idempotent mutation. `task_events` is the sanitized, append-only public stream per project, and `jobs` drives durable work. These three are the natural base for an audit log, outbound integrations and agent triggers. |
| Ask Veltic | Reads server-side scoped data and proposes plans that run through existing operations. It can deliver a digest without a new surface. |

### Constraints that shape any proposal

| Source | Constraint |
|---|---|
| Invariant 4 | Project members never see another developer's prompts, files, refs, terminals, events or usage. |
| Invariant 6 | Veltic-billed calls, and calls Veltic's own agents make with a user's key, go through the metered gateway. |
| Invariant 12 | Mutations are idempotent and server-authoritative, with expected-revision checks. |
| DESIGN.md durable rejections | No generic notifications inbox or activity dashboard. No role hierarchy or elaborate setup before starting an agent. No company-wide inventory inside a project. No return to the earlier suite's planning, governance and evidence dashboards. |
| Automation rules | No paid fallback, no exceeding a run limit, and review triggers draft notes rather than posting comments. |
| Subscription boundary | The proposed team-owned agent uses an organization API key or Veltic AI, rather than an individual's subscription. Hosted subscription support remains subject to the provider-confirmation gate in the canonical plan. |

---

## 2. Claude Managed Agents, and how Veltic's agents should be better

### 2.1 What it is

| Topic | Facts | Source |
|---|---|---|
| Status | Public beta since 2026-04-08. Every endpoint needs the header `managed-agents-2026-04-01`. Enabled for all API accounts, and on Claude Platform on AWS since 2026-05-11. | [overview](https://platform.claude.com/docs/en/managed-agents/overview), [release notes](https://platform.claude.com/docs/en/release-notes/overview) |
| Objects | **Agent**: model, system prompt, tools, MCP servers, skills; versioned, with optimistic concurrency. **Environment**: `cloud` or `self_hosted`. **Session**: an agent in an environment, with statuses idle, running, rescheduling and terminated. **Events**: user, agent, session and span events over SSE, with persisted history. A user can steer or interrupt mid-run. | [agent setup](https://platform.claude.com/docs/en/managed-agents/agent-setup), [sessions](https://platform.claude.com/docs/en/managed-agents/sessions) |
| Tools | Built in: bash, read, write, edit, glob, grep, web_fetch and web_search, each with its own permission policy. Also custom tools, remote MCP (private servers need MCP tunnels, in research preview), and skills loaded from a GitHub repo's `.claude/skills`. | [tools](https://platform.claude.com/docs/en/managed-agents/tools) |
| Secrets | Vaults hold MCP OAuth tokens, bearer tokens and env secrets. Env secrets are **substituted at egress, so the agent never sees the value**. Vaults are scoped to the Console workspace, with at most 20 credentials each. | [vaults](https://platform.claude.com/docs/en/managed-agents/vaults) |
| Memory | Memory stores, in beta. "Dreams" (reorganising memory from transcripts) is in research preview. | [release notes](https://platform.claude.com/docs/en/release-notes/overview) |
| Multi-agent | Beta. Sub-agents get their own threads but share the sandbox, with at most 25 child threads. Dynamic workflows entered beta on 2026-10-09. | [multiagent](https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration) |
| Outcomes | Beta. A required rubric, graded in a separate context. Up to 3 iterations by default, 20 at most. Results: satisfied, needs_revision, max_iterations_reached, failed. | [define outcomes](https://platform.claude.com/docs/en/managed-agents/define-outcomes) |
| Scheduling | Cron deployments only: minute granularity, up to 1,000 per org, up to 15% jitter, no backfill. **No event triggers.** | [scheduled deployments](https://platform.claude.com/docs/en/managed-agents/scheduled-deployments) |
| Sandbox | Ubuntu 24.04 on x86_64, up to 8 GB memory and 10 GB disk. Common languages, Postgres 16, Redis and Playwright are preinstalled. Each session gets a fresh container. Networking is `limited` (an allowlist) or `unrestricted`, and API-created environments default to unrestricted. | [sandbox reference](https://platform.claude.com/docs/en/managed-agents/cloud-sandboxes-reference), [environments](https://platform.claude.com/docs/en/managed-agents/environments) |
| Price | Token rates, plus **$0.08 per session-hour while running**, plus web search at $10 per 1,000. US-only inference costs 1.1×. | [pricing](https://platform.claude.com/docs/en/about-claude/pricing) |
| Spend control | Budgets are per session, in cents, and checked between model requests. **Deployment budgets apply per run and don't cap cumulative spend.** | [budgets](https://platform.claude.com/docs/en/managed-agents/budgets) |
| Data | **Not eligible for ZDR or HIPAA.** Transcripts persist until the session is deleted. The Console session viewer is visible to every Developer and Admin in the workspace. OpenTelemetry export has been in beta since 2026-10-14. | [retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention), [observability](https://platform.claude.com/docs/en/managed-agents/session-observability) |
| Models | Claude 4.5 and later only. No non-Claude option is documented. | [agent setup](https://platform.claude.com/docs/en/managed-agents/agent-setup) |
| Credits | The research recorded subscriber API credits for Max and Team, covering the API, Managed Agents and Agent SDK rather than Claude Code. The 2026-10-16 reading treated them as account-holder credits; eligibility for third-party use was not established. | [API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers), [credit terms](https://www.anthropic.com/legal/credit-terms) |
| Terms | The 2026-10-16 reading identified restrictions on competing products and resale in D.4(a). Their application to a Veltic adapter needs review before implementation. | [commercial terms](https://www.anthropic.com/legal/commercial-terms) |

Related Anthropic team products:
- **Claude Tag (Claude in Slack).** Public beta, Team and Enterprise only.
  - It connects to Jira, Linear, Notion, Confluence, GitHub, Datadog and Sentry using organization credentials.
  - It supports scheduled jobs and channel triggers.
  - Source: [Claude Tag](https://claude.com/docs/claude-tag/overview.md).
- **Routines.** Still a research preview.
  - They belong to one claude.ai account, can't be shared with teammates, and run at most hourly.
  - Source: [routines](https://code.claude.com/docs/en/routines).

### 2.2 Veltic compared with Managed Agents

| Dimension | Managed Agents | Veltic today or planned | Proposal: make it clearly better |
|---|---|---|---|
| Models and harness | Claude only | Claude Code, Codex, Copilot, Cursor, Grok and Veltic's own agent (pi on any gateway model) | **One policy across every harness.** Egress, secrets and the model allowlist are enforced in Veltic's sandbox, so they hold for Claude Code and Codex alike. Claude Code has no per-group managed settings and no org-pushed egress allowlist ([server-managed settings](https://code.claude.com/docs/en/server-managed-settings)). |
| Where it runs | Anthropic cloud, or a self-hosted worker | Fly, plus Veltic Host on the developer's own devices, including a Mac with Xcode and live simulators | Keep. Add published concurrency limits and queue position (§3.6). |
| Triggers | Cron only | Schedules, plus GitHub, Sentry, checks, reviews and webhooks (simulated today) | Make §6.2 real, then add Linear, Jira, Slack and Teams intake (§4). |
| Spend | Per-session cap only | Per-run limit plus monthly cap per automation | Add project and team budgets with alerts at 50%, 75% and 100%. Show queued runs and the reserved amount. |
| Privacy | Sessions visible to the Console workspace; workspace-scoped vaults; not ZDR | Owner-private by construction | Keep. Add **project agents** for explicitly shared work (§3.4), and **run summaries** on reviews (§3.5). |
| Shared work state | None | Board, authoritative Git, reviews and scoped previews | The product loop (§5) ties these together, which no harness vendor can do. |
| Verification | Rubric grader, not tied to a revision | Check results tied to exact revisions (invariant 13) | **Borrow outcomes.** A task can carry a short rubric ("done when…"). A separate grader context scores the exact snapshot, using check results and preview screenshots as evidence. The verdict is a check result, not a gate the agent passes itself. |
| Memory | Memory stores; dreams | Layered instructions with suggestions the owner approves | Product agents keep memory (rejected ideas, fingerprints, taxonomy) under the same approval rule: admins can see and edit it, and the agent never rewrites it silently. |
| Secrets | Env secrets substituted at egress | Egress and credential proxy planned (§7 of the plan) | **Ship it as the MCP broker** (§4.2). Integration tokens never enter a sandbox; per-run tokens are revocable. |
| Observability | Console timeline and OpenTelemetry | Transcript and events | For large teams: OpenTelemetry export, plus an audit stream derived from `operations` and agent actions (§3.6). |
| Agent definitions | Versioned agents with optimistic concurrency | Roles with snapshots | Add explicit role versions ("v3, edited by Sarah"), so an agent's snapshot names the version it started from. Revision checks already exist. |

### 2.3 Use it as a backend?

**Proposal: not now.** It's worth revisiting as an optional execution adapter for Claude-only, cloud-only research runs (for example a deep Market Scout run) if outcomes or dreams prove valuable. Four obstacles:

1. **Invariant 6.** Managed Agents calls go straight to Anthropic, not through the gateway. Treating it like an official harness, metered afterwards from `session.usage`, would need a documented exception.
2. **Credits.** The 2026-10-16 reading did not establish permission to use a person's Max or Team credits for this adapter. The proposed path is an organization's own Console API key, subject to provider confirmation.
3. **Terms.** The applicability of D.4(a) and the adapter's branding requirements remain review questions. This note does not establish permission to offer Managed Agents through Veltic.
4. **Privacy.** It needs one Console workspace per Veltic tenant, with Veltic's own authorization in front of every read.

---

## 3. Teams at scale

### 3.1 What competitors ship (2026-10)

| Vendor | SSO / SCIM | Structure and roles | Audit | Spend and analytics | Agent visibility | Team pricing |
|---|---|---|---|---|---|---|
| Cursor | SAML on Teams; SCIM on Enterprise | Member and Admin; Enterprise Organizations → Teams, plus Groups carrying spend and model rules | Enterprise: Admin API and streaming to Splunk, Sumo and S3; no prompts | Per-member and group limits; AI-code share and leaderboard | Cloud agents read-only to the team (with repo access); follow-ups use the creator's secrets | $30, $100 or $200 per seat, plus a pooled balance |
| Devin | SAML/OIDC, SCIM, JIT | Enterprise → Organizations; custom roles, including impersonating sessions | Audit API with a 100-day window | Org and session ACU caps; per-user policies | Team-visible, with "Hide from team" added 2026-10-09 | $80 minimum + $40 per seat; Enterprise billed in ACUs |
| OpenAI Codex | SAML on Business; SCIM on Enterprise | Custom roles; groups; `requirements.toml` policy per group, failing closed | Compliance API with JSONL export | Per-user limits; Spend Controls API | Tasks private; Slack replies don't grant task access | $20 to $25 per seat; Enterprise credits |
| Claude Code | SSO on Team; SCIM on Enterprise | Up to 1,000 groups with limits; **no per-group policy** | Compliance API, which **excludes cloud sessions** | Limits per org, group and member; Analytics API | Private, or a Team link showing the latest state | Team $20 to $125 per seat; Enterprise $20 per seat + usage |
| GitHub Copilot | Through GHE: SAML/OIDC, SCIM, EMU | Enterprise → org → team; up to 2,500 enterprise teams; cost centers | 180-day log with agent attribution; streams to SIEM | Budgets per user, org and cost center; **overage on by default**; ROI dashboard | Cloud-agent sessions visible with repo access | $19 or $39 per seat with pooled credits |
| Factory | SAML/OIDC and SCIM on Enterprise only | Sub-organizations with their own region and model policy | OpenTelemetry to the customer's SIEM | Limits per org, group and user | `/share` exposes a session to the whole org | Teams $60 + $40 per seat (up to 10) |
| Amp | SAML on Teams; SCIM on Enterprise | Admin, Member, Auditor, Usage Viewer, Billing | Auth events only | Per-user quotas | **Shared by default; Multiplayer** lets members prompt for 7 days | Pooled; no paid seats on Enterprise |
| Linear | SAML/SCIM on Enterprise | Workspace → teams (5 levels) → projects; private teams; guests | n/a | AI-credit limits since 2026-10-08 | Agents are delegates; the human stays assignee | $10 or $16 per user + AI credits |

Sources:
- Cursor: [SSO](https://cursor.com/docs/account/teams/sso), [groups](https://cursor.com/docs/enterprise/organization-groups), [cloud agent](https://cursor.com/docs/cloud-agent).
- Devin: [roles](https://docs.devin.ai/enterprise/security-access/custom-roles), [release notes](https://docs.devin.ai/release-notes/overview).
- Codex: [roles](https://learn.chatgpt.com/docs/enterprise/roles-and-workspace-permissions), [managed config](https://learn.chatgpt.com/docs/enterprise/managed-configuration).
- Claude Code: [groups](https://support.claude.com/en/articles/13930452), [compliance](https://support.claude.com/en/articles/13015708).
- GitHub: [enterprise teams](https://github.blog/changelog/2026-06-04-enterprise-teams-is-now-generally-available/), [agent audit events](https://docs.github.com/en/enterprise-cloud@latest/copilot/reference/enterprise-administrators/agentic-audit-log-events).
- Factory: [org model](https://docs.factory.com/enterprise/organization-model).
- Amp: [workspaces](https://ampcode.com/docs/collaborate/workspaces), [multiplayer](https://ampcode.com/docs/collaborate/multiplayer).
- Linear: [teams](https://linear.app/docs/teams), [agents](https://linear.app/developers/agents).

Market changes worth knowing:
- SpaceX acquired Cursor on 2026-08-14, and Cursor has run its own hosted Git (Origin) in beta since 2026-08-17.
- Windsurf became Devin Desktop.
- GitHub moved to pooled AI Credits on 2026-06-01.
- Augment is selling its core technology to Harness.
- Every major vendor now ships scheduled or triggered agents. The **team-owned** variant, running under a service identity, is the 2026 pattern: Codex Team Tasks, Cursor service-account automations, Linear Loops and Factory delegations.

### 3.2 Shared or private agent runs: what the evidence says

The market is converging on four rules:
- Local sessions are private.
- Cloud runs on shared repositories are team-visible and read-only.
- Steering someone else's run is opt-in.
- Admins see usage, not content. Compliance APIs are the exception.

Evidence for each side:
- **Toward privacy:**
  - Devin added "Hide from team" (2026-10-09).
  - Amp ended public threads (2026-06-02), because reviewing them for leaked file contents became too hard.
  - Jira agent output is private until the person shares it.
  - There's been a backlash against usage leaderboards: Meta took down its token dashboard in April 2026 ([Fortune](https://fortune.com/2026/04/09/meta-killed-employee-ai-token-dashboard/)).
- **Toward sharing:**
  - Amp Multiplayer.
  - Cursor forum requests for shared projects.
  - A GitHub request for the Agents tab to be visible to everyone with repo access.
- **Agent pull requests stall for lack of an owner.** LinearB's 2026 benchmark of 8.1M PRs found:
  - agent PRs merge within 30 days 32.7% of the time, against 84.4% for unassisted PRs;
  - at the 75th percentile they wait 17.6 hours for pickup, against 3.4 hours;
  - its explanation: "ownership of agent-created work is unclear".
  - Source: [LinearB](https://linearb.io/library/ai-in-software-development).

**Reading.** Veltic's private-by-default model is defensible and matches where sentiment is moving. It's stricter than the market in two places buyers will notice:
- billing admins can't see per-member spend;
- there's no compliance access to content.

### 3.3 Table stakes

**Medium teams (20 to 100 engineers), ranked:**
1. SAML/OIDC SSO with a verified domain, included below Enterprise. Cursor, OpenAI, Anthropic, Lovable and Amp all do this. CISA asks for SSO at no extra cost ([CISA](https://www.cisa.gov/sites/default/files/2023-04/principles_approaches_for_security-by-design-default_508_0.pdf)).
2. A security package:
   - a SOC 2 Type II report;
   - a DPA and a sub-processor list;
   - a trust page;
   - written no-training and provider ZDR terms.

   In ISC2's 2025 survey, 77% of buyers named standards compliance their top vendor requirement ([ISC2](https://www.isc2.org/Insights/2025/11/2025-isc2-supply-chain-risk-survey)).
3. Pooled usage with limits per member and per group, alerts, and **per-member totals visible to billing admins**.
4. Groups or teams, simple project roles, private projects, and free viewer seats for PMs and designers (as with Vercel's Viewer).
5. An organization model allowlist, required instructions, and MCP and tool allowlists enforced in the sandbox. Veltic has the first two.
6. Slack, plus assign-to-agent from Linear or Jira.
7. Guardrails on agent changes: the person who requested an agent's change can't approve it, and branch protection applies.
8. Team-owned automations alongside personal ones.
9. Aggregate analytics and an admin or usage API.
10. A shared catalog of skills, rules and MCP servers.

**Large teams (100+), in addition:**
- SCIM with IdP groups mapped to roles, and enforced SSO;
- an audit stream to a SIEM, attributing both the agent and the person;
- a compliance export of agent content with retention controls;
- sub-organizations with delegated admins and chargeback;
- custom roles;
- US/EU residency, CMEK and IP allowlists;
- customer-VPC runners;
- ISO 27001 (and ISO 42001 or AIUC-1);
- a contractual SLA and managed settings for local clients.

### 3.4 Proposal: the team model

Everything below is optional and invisible until it's needed. A solo builder or a team of 3 sees exactly today's product: "Do not require a role hierarchy or elaborate setup before starting an agent."

**Structure: Organization → Teams (optional) → Projects.**
- A **team** is a group of members. It grants membership of its projects, and can narrow the model policy, set a default target and hold a budget.
- A project can belong to several teams, and keeps direct members too.
- Later, SCIM maps IdP groups onto teams.
- This follows the sub-organization layer that Cursor, Devin and Factory added. It stops short of their full sub-organizations until large customers ask.

**Roles:**

| Scope | Roles | Notes |
|---|---|---|
| Organization | Owner, Admin, Billing, Member, Viewer | Viewer is free: it can see projects it's added to, comment and open shared previews, but can't start agents. Billing sees spend; Admin manages members, teams and policy. |
| Project | Admin, Member, Viewer, Guest | Guest is external and limited to one project, for example a client in an agency. Member is today's default. |

**Project agents (new).** These are team-owned agents for shared work: product agents, triage, release notes, and a "first look" on new issues.
- **Identity.** A service identity owned by the project. A project Admin creates one; members can see its definition, runs, memory and spend.
- **Access.** Published branches only, its own preview of `main`, and integrations through the broker. It has **no access** to any private workspace, private branch or teammate's transcript.
- **Billing.** It runs on Veltic AI or the organization's API key, within a project budget. It never runs on a person's subscription.
- **What it can do:** propose. It may create Suggestions, draft notes and open a private-to-itself branch for review. It never merges, never changes task status except through Accept by a person, and never posts to external channels beyond board-level state.
- **Effect on the core model.** It adds a fourth visibility class next to Organization, Project and Agent workspace: "Project agent: project members". PRODUCT.md's core model table and invariant 5's wording need updating.

**Spend visibility.**
- Billing admins see per-member totals against limits, and per-project and per-team totals.
- They never see agent names, prompts or activity.
- PRODUCT.md currently forbids "another developer's … detailed usage". Proposal: keep forbidding detail and allow totals.

**Compliance export (large teams, later, founder decision).**
- Off by default. Only the organization owner can enable it, and enabling it is announced to every member.
- Every export is audited and visible to the affected members.
- Teammates and project admins never get it.
- This separates "teammate visibility" from "legal hold", which competitors blur: Amp's "private" threads are visible to admins, while Cursor gives admins nothing. It needs an amendment to invariant 4.

### 3.5 Collaboration gaps Veltic can own

1. **Run summaries.** When a developer shares changes, they can attach an owner-approved summary of the agent run: plan, commands run, checks, cost and decisions, without prompts. It sits between "the whole transcript" (Cursor, Copilot, Amp, Devin) and "nothing" (Codex), and gives reviewers the reasoning while keeping invariant 4.
2. **A human owner for every agent change, by construction.**
   - In Veltic the owner's agent makes the change and the owner publishes it.
   - Show the reviewer assignment and pickup age on the board.
   - Offer a repository policy: "agent-authored changes need a second member's approval".
   - This answers LinearB's ownership finding.
3. **Safe handoffs between developers.** The recipient gets the published files plus a summary, and starts their own agent with their own credentials. Cursor's teammate follow-ups reuse the creator's secrets, and Claude's teleport needs the same account.
4. **Outcome analytics without surveillance.** Project-level merged reviews, cycle time and cost per merged change. No per-developer leaderboards.
5. **One policy across harnesses** (§2.2), enforced in the sandbox.
6. **Previews with team grants.** App builders have protected previews; developer-agent tools don't.
7. **Published concurrency limits and queue position** for agent runs and previews. Almost no competitor publishes these.

### 3.6 Scaling the system (proposal)

The current shape is one Fastify process, one Postgres, and a `jobs` table. It scales a long way if the following are planned now:

- **Jobs.**
  - Postgres claiming with `FOR UPDATE SKIP LOCKED`.
  - Fair-share scheduling across accounts.
  - Concurrency caps per organization, team and member.
  - Queue position shown in the UI ("3rd in line, about 2 minutes").
  - Runs record their reservation (§6.2 already does).
- **API replicas.**
  - Fastify instances stay stateless.
  - tRPC subscriptions fan out through Postgres `LISTEN/NOTIFY` first, and Redis or NATS when that stops being enough.
  - The Veltic Host listener holds live device connections, so it stays one process per region, with routing by host ID.
- **Webhook ingress.**
  - A separate, small endpoint that verifies signatures, deduplicates on the provider's delivery ID and writes a `jobs` row.
  - It must acknowledge within each provider's deadline: Slack 3 s, Linear 5 s (and a first activity within 10 s), Sentry 1 s.
- **Provider rate budgets** per install.
  - Atlassian's Tier 1 is "a single 65,000 point hourly quota across all tenants" ([Jira rate limiting](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/)), so use events only, never polling, and request Tier 2.
  - Linear allows 5,000 requests and 2M complexity points per hour per app.
- **Authorization.**
  - One `can(actor, action, resource)` function over membership, team and role tables in Postgres, used by tRPC, `/v1`, MCP and streams alike.
  - Adopt a Zanzibar-style service only if relationship depth demands it.
- **Audit log.**
  - `operations` already records every mutation. An `audit_events` view adds agent actions, attributing both the agent and the person, plus IP and user agent.
  - Export first; SIEM streaming for large customers.
- **Regions.** EU first. Add a US control-plane region when US teams arrive, and state residency per data class, as the infrastructure settings already do.
- **Large boards.**
  - Triage, saved filters and team swimlanes.
  - Search across projects, within membership.
  - The launcher already scales to many projects through search and pins.

---

## 4. Integrations: Linear, Jira, Notion, Slack and Microsoft Teams

### 4.1 Principles

1. **Board-level state only, outward.** Issues and channels receive task state, plan headlines the owner approved, and review and preview links. Prompts, transcripts, terminals and cost stay behind Veltic login. Every external surface leaks more widely than it looks:
   - Linear session activity renders on the issue for anyone who can see it.
   - Slack and Teams channel posts reach guests and people outside the project.
   - Teams channel content is discoverable by tenant admins.
2. **The mentioner's own agent.**
   - An @mention or assignment starts the private agent of the person who did it, after a one-time account link: Linear's `auth` signal, Jira's `AUTH_REQUIRED`, Teams' personal-scope sign-in.
   - Guests and unlinked users get a link prompt and nothing else.
   - Competitors use service accounts in channels (Copilot, Factory, @ChatGPT). Veltic's privacy model points the other way, and Jira's design (private until shared) agrees.
3. **Re-authorize every button.** A click in Slack or Teams is checked in Veltic against the clicking user's linked identity, with an expected revision (invariant 12). A channel click is never authority on its own.
4. **External text is untrusted input.** Thread and issue text is passed as data. Agents that read it get no other private data and no outbound actions they didn't already have.
5. **Read on demand, store little.** The 2026-10-16 review identified retention and reuse restrictions; this design still needs provider-specific review:
   - Slack's API terms dated 2025-10-10 were read as restricting model training, bulk export and cross-organization reuse ([Slack API terms](https://slack.com/terms-of-service/api)).
   - The Zendesk review identified restrictions on persistent copies.
   - Persist only the confirmed task text and permalinks.

### 4.2 Foundation (S to M)

These pieces sit under all five integrations:

- **`integration_installs`** (organization or project scope): provider, external workspace or site ID, installed by, scopes and a token reference. Installed by an org or project Admin.
- **`integration_links`** (per user): the provider user ID linked to the Veltic user, and that user's token reference for MCP.
- **`external_refs`**: a task linked to an external issue (key and URL), and a project linked to a channel.
- **Webhook ingress** (§3.6) writes `jobs` rows keyed by the provider's delivery ID:
  - `Linear-Delivery`;
  - `X-Atlassian-Webhook-Identifier`;
  - Slack's `event_id`;
  - Notion's event `id`.

  This matches §6.2's `(automation_id, source_event_id)`.
- **Outbound projector.** It reads `task_events` and review events, writes provider updates through an outbox and is idempotent. It suppresses echoes of Veltic's own writes; Forge events carry `selfGenerated`.
- **MCP broker.**
  - Upstream refresh tokens stay in the control plane, encrypted.
  - Each sandbox gets a short-lived, per-run, revocable token for a Veltic MCP endpoint, which attaches the upstream token server-side (invariant 1).
  - Token refresh is single-flight: Linear fixed rate-limit errors caused by frequent rotation on 2026-10-08.
- **A `ConnectionProvider` interface,** so Nango (self-hosted auth and proxy, or its agent sessions) can serve the long tail later.

The broker design keeps upstream OAuth tokens encrypted in the control plane and gives workspaces only scoped, revocable credentials. The canonical implementation plan owns the current storage and integration gates.

### 4.3 Integration cards

**Linear: effort M, build first.**
- **What exists:** the Agents API, a Developer Preview since 2025-05-20 ([agents](https://linear.app/developers/agents)).
  - Installing with OAuth `actor=app` and the scopes `app:assignable` and `app:mentionable` makes the agent assignable and mentionable. Installed agents aren't billable users.
  - Delegating sets `Issue.delegate`, and the human stays the assignee.
  - Session webhooks `created` and `prompted` must be answered within 5 s, with an activity within 10 s.
  - Activity types are thought, elicitation, action, response and error.
  - `externalUrls` carries PR or review links.
  - Signals are `stop`, `auth` and `select`.
  - S256 PKCE has been required since 2026-10-08.
  - The MCP server is at `mcp.linear.app/mcp` (OAuth 2.1 with dynamic client registration).
- **Distribution:** public apps install without a listing.
- **Competitors already there:** Cursor, Copilot (GA 2026-07-23), Codex, Factory and Devin. Linear's own coding sessions (2026-06-11) and Loops (2026-07-20) mean **Linear itself competes on the issue → agent → review loop**.
- **Build first:**
  1. On delegation or @mention: verify the signature, enqueue the job, send a `thought` within 10 s, and set `externalUrls` to the Veltic task.
  2. Start the session creator's private agent.
  3. Post plan items and milestones only.
  4. When a review is shared, call `attachmentCreate` and send a `response`.
  5. Map `stop` to pausing the agent. Use `auth` for account linking and `select` to choose the repository.
- **Positioning:** Veltic in Linear brings the running app preview, the developer's own machine and any harness, which Linear's sandbox doesn't.

**Slack: effort M, with Marketplace review prerequisites.**
- **What exists:**
  - Streaming (`chat.startStream`) and `plan` and `task_card` blocks.
  - Agent sessions with a native stop button (2026-08-20).
  - Work Objects (GA 2025-10-22) and Slack Code channels.
  - MCP at `mcp.slack.com/mcp`.
- **The gate:**
  - MCP, Real-time Search and Slack Code work only for apps listed on the Slack Marketplace (and internal apps).
  - Listing needs **at least 10 active workspace installs, maintained throughout review**: preliminary review takes up to 10 business days, then functional review up to 10 weeks ([install requirement](https://docs.slack.dev/changelog/2026/09/01/slack-marketplace-install-requirement), [review guide](https://docs.slack.dev/slack-marketplace/slack-marketplace-review-guide)).
  - New unlisted commercial apps are limited to 1 `conversations.history` call per minute.
  - Unlisted commercial distribution is for development and testing only.
  - The 2026-10-16 policy review identified data-retention restrictions and restrictions on executing terminal commands from Slack. These need review for the proposed status and approval flow.
- **Build first:**
  1. @Veltic in a thread reads at most 15 messages and shows an ephemeral confirmation (project, repository, editable task text).
  2. Confirming creates the task (for example LUM-31) and starts the mentioner's private agent.
  3. The thread gets a status line and high-level plan steps, then a review link with Approve and Request changes buttons.
  4. The owner gets DMs. A project channel can receive a board feed.
  5. Later: Work Objects, then Slack Code channels once approved.

**Notion: effort S for specs and MCP, M for sync.**
- **What exists:**
  - API version `2026-03-11`, with data sources since `2025-09-03`, and Markdown page read and write since 2026-02-26.
  - Webhooks are thin, unordered and retried; treat them as a "re-fetch" signal.
  - Hosted MCP at `mcp.notion.com/mcp` (OAuth with DCR or CIMD, plus PKCE).
  - External Agents (Claude and Cursor first, 2026-07-01) are alpha, with a waitlist.
  - Marketplace listing is optional, needs a security review and takes 5 to 10 business days.
- **Build first:**
  1. "Import a Notion page as the task spec": a Markdown snapshot plus a back-link, only on an explicit member action.
  2. Per-developer Notion MCP for private agents.
  3. Join the External Agents waitlist now.
- **Gotcha:** create the public connection as "Any workspace" from day one, because install scope can't change later.

**Jira (Atlassian): effort M to L.**
- **What exists:**
  - Agents in Jira (open beta 2026-02-25). Since 2026-07-15, work items can be assigned to Claude Code, Cursor and Copilot.
  - Third parties plug in through a Forge `rovo:agentConnector` module speaking A2A 1.0.
  - Conversations are private until the user shares them as a comment.
  - Timeouts: 55 s synchronous, 900 s streaming, 60 minutes per work item ([remote agents](https://developer.atlassian.com/platform/forge/remote-agents-in-jira/)).
  - Rovo must be enabled.
  - Connect is closed to new Marketplace apps; Forge pricing has been consumption-based since 2026-01-01.
  - Rovo MCP at `mcp.atlassian.com/v2/mcp` needs each organization admin to allowlist Veltic's domain.
- **Build first:**
  1. A Forge app with the agent connector and Forge Remote pointing at the Veltic API, so assigning or @mentioning starts the triggering user's private agent. About 3 to 5 weeks.
  2. A `devops:developmentInfoProvider`, so Veltic branches and reviews appear in Jira's Development panel.
- **Gotchas:**
  - The shared 65k Tier 1 quota.
  - The 60-minute limit means returning a link and finishing asynchronously.
  - Enterprise Certified requires SOC 2 Type II or ISO 27001.

**Microsoft Teams: effort M, last.**
- **What exists:**
  - The Teams SDK (formerly Teams AI library v2) on top of the M365 Agents SDK. Bot Framework support ended 2025-12-31.
  - New multi-tenant bot registrations are deprecated. The ISV pattern is a single-tenant bot plus an Entra app open to any organization.
  - Streaming works in 1:1 chats only.
  - Channel scope doesn't support OAuth directly, so sign-in happens in a personal chat first.
  - Adaptive Card `Action.Execute` with `refresh.userIds` gives per-user views.
- **Store requirements:**
  - Publisher Verification (Partner Center plus a custom domain).
  - AI disclaimers and content reporting.
  - Individual workflows completed in 1:1 chat.
  - Agent 365 and Copilot custom engine agents need Copilot licences, so defer them.
- **Build first:**
  1. A TypeScript bot. @Veltic in a thread starts the mentioner's private agent after a one-time link in a personal chat.
  2. One shared status card per task, updated in place. Approvals are refreshed for the owner only.
  3. Pilot by sideloading into a few tenants.

### 4.4 Build or buy

Proposal: **build.**
- Unified APIs flatten exactly the agent-specific surfaces Veltic needs: Linear agent sessions, Forge A2A connectors, Slack streaming and code channels, Teams approvals.
- Their custody models also conflict with Veltic's:
  - Merge stores end-user data by default.
  - Composio doesn't support exporting tokens.
  - Pipedream's MCP uses a project-wide token that must never reach a sandbox.
- **Nango** (ELv2 licence; self-hosting is free for auth and proxy, and its agent sessions give scoped, expiring, revocable MCP URLs) is the right later option for the long tail, behind `ConnectionProvider`.
- Register Veltic's own OAuth apps from the start, for the consent-screen branding and so tokens remain exportable.

### 4.5 Order

| Step | What | Why this position |
|---|---|---|
| 0 | Foundation (§4.2) | Every integration needs it. The broker also fixes MCP for private agents today. |
| 1 | Linear agent | No review gate; one-to-one with Veltic's model; early adopters use Linear |
| 2 | Slack (in parallel with 1) | Marketplace prerequisites and review add calendar time. Listing unlocks MCP and full history. |
| 3 | Notion specs, plus per-user MCP for Linear, Notion and Atlassian | Cheap, and useful for private agents straight away |
| 4 | Jira Forge connector and Development panel | Highest value for medium and large teams, but needs Forge, Rovo, Tier 2 and eventually SOC 2 |
| 5 | Microsoft Teams | Microsoft-only organizations; publisher verification and per-tenant admin approval |
| Later | Slack Code channels, Notion External Agent, two-way Jira field sync | Only on customer demand. Two-way sync is expensive; if it's ever built, follow [Linear's Jira sync rules](https://linear.app/docs/jira), with every inbound change going through `packages/board` with revision checks. |

---

## 5. Product agents: the product loop

### 5.1 Landscape: what works and what's noise

- **Turning signals into insights is a commodity.** Productboard Spark, Dovetail Agents, Enterpret Agent OS, Amplitude Custom Agents, the Mixpanel always-on agent, Linear Loops and Jira Product Discovery with Rovo all ship scheduled agents, MCP and handoff to coding agents. The standalone tools are being absorbed:
  - Kraftful went to Amplitude.
  - Cycle went to Atlassian and was discontinued.
  - G2 is buying Capterra.
- **The closest analogue is [PostHog Self-driving](https://posthog.com/docs/self-driving).**
  - It turns signals into reports, then into PRs, then checks the metric after merge.
  - It costs $15 per PR, with 3 free a month and refunds for unworthy PRs.
  - It explicitly "doesn't set product direction".
  - Its "scouts" use dedupe keys, ignore lists and P0 to P4 severity, and promote a weak finding only after a second independent report.
- **Sentry Seer** runs on its own only above thresholds: at least 10 events in 14 days and a high enough fixability score.
- **What works:**
  - narrow triggers with thresholds;
  - concrete artifacts (a PR, a diff, a screenshot);
  - approval gates;
  - pricing tied to accepted outcomes;
  - measuring after shipping.
- **What's noise:**
  - open-ended theme generation;
  - invented or stitched quotes;
  - irrelevant competitor alerts;
  - citations nobody checks.
- **Trust data:**
  - 40% of product leaders name trust in AI output as their top blocker, and 48% struggle to separate signal from noise ([airfocus 2026-06-01](https://www.prnewswire.com/news-releases/airfocus-by-lucid-research-reveals-ai-is-shifting-softwares-biggest-bottleneck-from-engineering-to-product-alignment-302787001.html)).
  - PMs use AI for roadmap ideas 1.1% of the time, but prototyping is the most wanted use: 44.4% want it, against 19.8% using it today ([Lenny's 2025-12-23](https://www.lennysnewsletter.com/p/ai-tools-are-overdelivering-results)).
  - Deep-research citation URLs are hallucinated 3% to 13% of the time, and checking them cuts that below 1% ([arXiv 2604.03173](https://arxiv.org/abs/2604.03173)).

**What follows for Veltic.**
- Don't compete on synthesis. Compete where only a builder platform can act: the running preview, the code, the board, prototype branches, and several projects.
- Daily open-ended market research is the weakest-evidence case. Make it weekly, and build it after the verification and memory machinery exists.

### 5.2 The loop

```
Signals → Suggestions (evidence, confidence) → Triage on the board → Accept → task
   ↑                                                    │           └→ Prototype it: the accepter's private agent,
   │                                                    │              branch + live preview, shared as a review
   └────── Learn: scorecards, memory of rejections ←── Impact check after merge (+7/+14 days)
```

1. **Ingest.** Webhooks first (Sentry, failed checks, GitHub labels, and Linear and Jira once connected), then scheduled pulls. Each signal is normalized into source URL, time, kind and a stable fingerprint. Only a summary and the link are stored.
2. **Cluster.** Embed, cluster and drop clusters below a minimum size. **A person owns the taxonomy and the model applies it.** LLMs agree with people when applying a codebook, but poorly when inventing themes.
3. **Suggest.** A suggestion has:
   - a title and the problem;
   - evidence, where every claim links to a source, quotes are string-matched and URLs are checked to resolve;
   - the proposed change;
   - a predicted metric and a check date;
   - a confidence score from evidence count, source diversity, recency and customer weight;
   - a novelty check against the project's own board, code, past suggestions and rejections.
4. **Triage (people).** Accept creates a task through `packages/board`, which stays the only writer of task status. Reject asks for a reason and optionally a revisit condition ("after 3 more reports"). Snooze is the third option.
5. **Prototype.** "Prototype it" starts **the accepter's own private agent**, on their budget and with their choice of harness, on a branch with a live preview. The result comes back as a normal shared review, so triage judges a working thing rather than a document.
6. **Impact check.** After merge, at +7 and +14 days, re-run the walkthrough or the analytics query. The verdict is attached to the task as a public event.
7. **Learn.** Update each agent's scorecard: acted-on rate, accepted, shipped, metric moved, cost per accepted suggestion. Update the memory of rejections. A rejected idea resurfaces only on materially new evidence.

### 5.3 Where things land (respecting DESIGN.md)

| Thing | Where | Not |
|---|---|---|
| Suggestions from project agents | A collapsed **Suggested** lane at the left of the project board, with a count in the project top bar, visible to project members | A new "Insights" page or inbox (rejected: no generic inbox or activity dashboard) |
| Suggestions from a developer's own private automation | That developer's Needs you, until they share one to the lane | The shared lane by default |
| Weekly digest | Ask Veltic ("What did the agents find this week?"), the phone's Needs you, and optionally a Slack or Teams channel with board-level text only | Email blasts or per-run notifications ("Do not report every run") |
| Agent definitions, memory, scorecards and spend | Project settings → Agents: the existing settings dialog pattern | A separate governance dashboard |
| P0 alerts (error spike, broken main) | Needs you immediately, like a waiting agent | Batched |

### 5.4 Agent catalog (proposal)

The catalog describes inputs, cadence, output and guardrails. Actual run costs need measurement against the selected models, search APIs and execution target before setting limits; use current [provider pricing](https://platform.claude.com/docs/en/about-claude/pricing).

| Agent | Inputs | Cadence | Output | Guardrails |
|---|---|---|---|---|
| **1. Preview Walkthrough** (UX and accessibility) | Its own preview of `main` with seeded data, declared journeys and personas, axe and Playwright, the code | Weekly, and on release tags | Findings with a screenshot, selector, WCAG criterion and repro steps; optional fix branch | Never production data or payments. Rules run before model judgment (axe finds about 57% of issues; agentic audits reached 86% recall but 56% precision, [arXiv 2609.09379](https://arxiv.org/abs/2609.09379)), so a person confirms agent-only findings. Dedupe against the last baseline. |
| **2. Competitor Watch** | Competitors' changelogs, pricing and docs pages, read logged out, honouring robots.txt | Daily diff, weekly digest | "What changed", with diffs, plus a gap check against the code ("we don't have X; draft task") | Material changes only; store diffs, not copies |
| **3. Bug Triage** | Sentry webhook, failed checks on `main`, labelled issues, Linear and Jira intake | On events | Root cause plus a draft fix branch for review | Seer-style thresholds, a daily run cap, dedupe on fingerprint. Use Seer's root cause where the customer has it, rather than competing. |
| **4. Market Scout** | Exa or Parallel search, HN Algolia, GitHub search, optionally a Gemini Deep Research call | **Weekly** | 3 to 5 opportunities with evidence, novelty and confidence | Verified URLs and quotes; novelty checked against the board, code and rejections; a sandbox for untrusted input |
| **5. Feedback Synthesizer** | App Store Connect and Play reviews, GitHub issues and discussions, Intercom, Zendesk and Slack read on demand | Daily classification, weekly digest | New or growing themes with counts and verbatim quotes | Human-owned taxonomy, minimum cluster size, no stored Slack or Zendesk mirror |
| **6. Funnel Analyst** | PostHog or Amplitude MCP with the owner's OAuth, the merge timeline, the event code | Weekly, and on anomalies | Metric shifts tied to commits; instrumentation gaps | Minimum sample size; every claim carries a query link |
| **7. Product Editor** | Suggestions, board, memory and scorecards | Weekly | A ranked top 3 with one-page specs; builds a prototype on Accept | Never creates tasks without Accept; shows the build cost before starting |
| **8. Release Notes and Impact** | Merged reviews, tasks, metrics after shipping | On merge, batched weekly; checks at +7 and +14 days | Draft changelog; "did it work" verdicts | Drafts only; never publishes |

**Capabilities supported by the integrated project workflow:**
- proposals arrive as working prototypes in a live preview;
- re-running a walkthrough proves a fix without needing user traffic;
- "do we already have this?" is answered from the code;
- metric changes are tied to the exact merge, because Veltic hosts Git;
- a portfolio digest covers all of a builder's projects.

### 5.5 Data sources and terms

These are restrictions identified by the 2026-10-16 review. A public page or an API key alone does not establish permission for the proposed use; recheck the linked terms before connecting each source.

| Sources considered | Restrictions identified; review before integration |
|---|---|
| Search and crawl APIs: Exa ($4 to $7 per 1,000; note Exa's perpetual licence to inputs), Parallel, Tavily, Firecrawl, Brave (results transient only; no use to train or evaluate AI) | **Reddit**: no new API access after 2026-10-31, public API ends March 2027, commercial use needs a contract ([TechCrunch](https://techcrunch.com/2026/09/30/reddit-is-killing-rss-feeds-ending-public-api-access-because-of-ai-bots/)) |
| Hacker News (Firebase API and Algolia; free) | **G2 and Capterra**: scraping is prohibited, and G2 bars using its content to train *or evaluate* AI ([G2 terms](https://legal.g2.com/terms-of-use)) |
| App Store Connect `customerReviews` (own apps); Google Play reviews (last 7 days only) | **Product Hunt**: no commercial use without permission |
| GitHub issues and discussions (within rate limits) | **X**: $0.005 per post read; only if the value is proven |
| Competitors' public changelogs and pricing pages (logged out, honouring robots.txt) | **Zendesk**: no persistent copies or indexes; read inside the run only |
| The project's own PostHog, Amplitude and Sentry through MCP or webhooks, with the owner's OAuth | **Gong**: nothing that extracts data or displaces Gong |

### 5.6 Guardrails

1. **Evidence or silence.** No suggestion ships without verified sources: quotes match exactly and URLs resolve. A separate citation-check pass runs before anything reaches the lane.
2. **Suggestions, not tasks.** Only a person's Accept creates a task. Agents never merge, and never post outside board-level state.
3. **Weekly by default,** with at most 5 items per digest. Real time only for P0s. One tap from the phone to accept, reject or snooze.
4. **A scorecard per agent with automatic throttling.** Google keeps "effective false positives" under 10% ([CACM](https://cacm.acm.org/research/lessons-from-building-static-analysis-tools-at-google/), UNVERIFIED figure). An agent whose acted-on rate stays low drops to a lower cadence and says why.
5. **Avoid the lethal trifecta.** An agent that reads the web gets no private data and no outbound actions. Agents pass structured summaries to each other, and fetched text is treated as data ([Willison](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/)).
6. **Cost before a run.** Search calls are capped per run, the per-run limit and monthly cap apply, and there's no paid fallback (the existing automation rules).

### 5.7 Build first: Preview Walkthrough

1. **Only Veltic can do it.** It needs the running preview, the browser tool, the code and a build agent together.
2. **It works for pre-launch apps with no users.** It can run against the project's own preview with seeded data, without a third-party data integration.
3. **Its findings can be checked** (a screenshot, repro steps, an axe rule), so precision is measurable from day one. Re-running it proves a fix.
4. **It builds the shared spine:** the Suggested lane, fingerprints and memory, scorecards, Accept-to-task and cost display. Every later agent reuses these.

**After that:**
1. Competitor Watch: low hallucination risk, because it works from deterministic diffs. It answers the market-research request safely.
2. Bug Triage, on triggers already planned.
3. Market Scout, weekly, once citation checking and novelty memory exist.
4. Feedback Synthesizer and Funnel Analyst, once a project has users.

---

## 6. Sequencing against the phase plan

The plan says not to start phase N+1 before phase N's demo gate. Validation targets solo builders and teams of 2 to 8 first. Team features shouldn't jump that, but several pieces are cheap, help small teams too, and avoid a rewrite later.

| When | What |
|---|---|
| **Now (fits the current phases)** | Teams and roles in the schema, with a single `can()` function (no UI until needed). Make the §6.2 automation scheduler real, since product agents and integrations both ride on it. The Preview Walkthrough as an automation template on a private agent. Run summaries on shared reviews. Per-member spend totals for billing admins (needs the PRODUCT.md decision). |
| **Integration foundation** | The Linear agent and Slack MVP, accounting for Marketplace installation and review prerequisites. Notion spec import and the MCP broker. |
| **After Phase 3's cooperation, review and sharing gate** | Project agents (the PRODUCT.md and invariant changes in §7), the Suggested lane and Competitor Watch. SSO (SAML/OIDC) included in the team plan. |
| **Later team requirements** | Jira Forge connector, Microsoft Teams bot, SOC 2 Type II (about 6 to 12 months, including the observation window: UNVERIFIED general estimate), audit export. |
| **Large-team gate** | SCIM, SIEM streaming, compliance export (invariant 4 amendment), residency, CMEK, customer-VPC runners, SLA. |

---

## 7. Questions recorded on 2026-10-16

1. **Project agents.** Introduce team-owned agents whose runs project members can see, which never access private workspaces? This changes PRODUCT.md's core model table and invariant 5's wording.
2. **Per-member spend for billing admins.** Allow totals against limits (never agent names, prompts or activity)? This changes PRODUCT.md's organization billing rule.
3. **Teams and roles.** Add optional Teams, org roles (Owner, Admin, Billing, Member, free Viewer) and project roles (Admin, Member, Viewer, Guest)?
4. **Compliance export** for large customers later: disclosed, owner-only and audited. Accept in principle (it needs an invariant 4 amendment), or rule it out?
5. **Integrations.** Use the order foundation, Linear, Slack in parallel, Notion, Jira, Teams, with control-plane credential storage and provider registration gates?
6. **The first product agent.** Preview Walkthrough first, with market research weekly and later? The research favoured a daily competitor diff over daily open-ended research.
7. **Managed Agents as a backend:** not now (§2.3)?

---

## 8. Watch list

- Linear's own coding agent, Loops and $0.25-per-20-minute environments: Linear is moving into Veltic's issue → agent → review loop.
- Cursor Origin (hosted Git), GitHub Agent HQ and Devin's Agent Command Center (a Kanban view) narrow the "hosted Git, board and many harnesses" story.
- Claude Tag (Claude in Slack) with organization connectors and scheduled jobs: Anthropic's own team-agent surface.
- Whether Claude Code and Codex subscription terms allow organization-procured team use on a third-party host. Confirm before enabling that path.
- Anthropic's ZDR, HIPAA and CMEK configurations disable Claude Code cloud sessions ([cloud sessions](https://code.claude.com/docs/en/claude-code-on-the-web)). Strict buyers may not be able to use hosted Claude Code at all, which favours Veltic Host and API-key harnesses for them.
- The Slack Marketplace install requirement, and changes to Atlassian Rovo credit pricing (credits are charged from 2026-12-03).

## UNVERIFIED

- **Managed Agents:** sandbox CPU count, maximum session length, regions and SLA. Whether it uses the Claude Code loop. The supplemental credit terms text.
- **Linear:** that there's no official Claude delegate agent (a negative claim).
- **Jira:** the Atlassian Marketplace review timeline, the Rovo MCP GA date, and whether third-party agents consume Rovo credits.
- **Microsoft:** the Teams Store listing fee.
- **Notion:** the webhook launch date, and how tools become "Notion-verified".
- **Competitor prices:** Klue, Crayon and Unwrap pricing.
- **Research figures:** the CJR citation figures, the Google static-analysis false-positive figure, and NN/g's synthetic-user findings.
- **Other vendors:** Devin's per-plan concurrency, and Copilot's certification scope.
- **SOC 2 timeline:** the general estimate in §6.
