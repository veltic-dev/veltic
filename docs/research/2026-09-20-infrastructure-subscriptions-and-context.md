# Infrastructure choice, existing subscriptions and context economics

Research checked September 20, 2026. Evidence and proposed experiments, not a replacement for PRODUCT.md or IMPLEMENTATION_PLAN.md. No live provider credentials, paid calls or infrastructure provisioning were used. All provider-policy interpretations, model capabilities and prices below are the dated findings of this research, not current permission or availability guarantees; reverify the intended integration before release.

## Product conclusion

Support existing subscriptions through the provider’s supported coding tool, API accounts through separate adapters, and Veltic-billed API usage as an optional convenience. Distinguish service hosting from workspace execution: an attached home server is useful but is not a self-hosted Veltic installation. The defensible product hypothesis is a reliable, understandable work environment across these choices: setup, preserved work, short decisions, revision-aware review, phone supervision and accountable costs. A model picker alone is easy to copy.

Subagents can be economical when a bounded piece of work is separable. They are not inherently cheaper, and poor implementations are only part of the problem. Repeated setup, large handoffs, lost constraints, coordination, expensive verification and retries can dominate the worker bill. Start with one agent for coupled editing; make delegation an informed choice.

## Supported routes and boundaries

| Route | Authentication/integration | Billing boundary |
| --- | --- | --- |
| Codex + ChatGPT | Official Codex app-server supports embedded authentication, history, approvals and events; browser/device sign-in | User’s eligible subscription and provider quota |
| Codex/OpenAI API | API authentication, independently of ChatGPT | User API account or supported Veltic API product |
| Claude Code + subscription | Host the **unmodified official binary**, preserving its own authentication methods | User pays Anthropic directly; do not intermediate/resell this subscription usage |
| Custom Claude agent / Agent SDK | API key or supported inference-provider authentication | Separate API billing; Claude.ai subscription login is not a generic SDK credential |
| GitHub Copilot SDK | Per-user GitHub OAuth for a multi-user app/SaaS | Each user’s entitlement; independent from Git repository sync |
| Gemini CLI | Official CLI Google authentication, with documented ACP integration | Eligible Google plan; confirm the intended hosted deployment before promising support |
| DeepSeek and other APIs | Provider API authentication | User key or Veltic-billed product where agreements permit |

OpenAI explicitly describes app-server as an integration mechanism for another product. A per-user process with a local stdio bridge is a reasonable first adapter; its experimental remote WebSocket transport should not become Veltic’s public endpoint. Quota endpoints report provider state; externally supplied ChatGPT tokens are experimental. [Codex app-server](https://learn.chatgpt.com/docs/app-server), [Codex authentication](https://learn.chatgpt.com/docs/auth).

The Claude policy reviewed on September 20 was interpreted as permitting platforms to host unmodified Claude Code, including user subscription sign-in, under its stated conditions. That is materially different from a custom agent borrowing Claude OAuth. Commercial API application rights also do not establish unrestricted raw-token resale rights. [Claude Code legal/compliance](https://code.claude.com/docs/en/legal-and-compliance), [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview), [Anthropic Commercial Terms, effective June 17, 2025](https://www.anthropic.com/legal/commercial-terms).

Copilot’s documentation explicitly supports SaaS per-user OAuth; billing metrics include quota/tokens/credits, with some accumulated metrics experimental. [Copilot OAuth](https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup/github-oauth), [usage and billing](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing).

Gemini documents official CLI authentication and ACP integration, while expressly prohibiting extracting its OAuth to power another agent. OAuth users do not get the same cache-token statistics as API users. [Authentication, updated September 18](https://geminicli.com/docs/get-started/authentication/), [ACP](https://geminicli.com/docs/cli/acp-mode/), [FAQ](https://geminicli.com/docs/resources/faq/), [quota/pricing](https://geminicli.com/docs/resources/quota-and-pricing/).

UX implication: label the tool, billing source and connection status. On exhaustion show wait/reconnect/change source, with explicit capped paid fallback. Unknown quota stays unknown. Do not imply a Veltic dollar limit enforces a provider’s subscription allowance. Model availability is adapter/account-specific; current mock choices are samples.

## Infrastructure choices

Use independent records for the Veltic installation, workspace execution target and AI connection. Useful precedent is Coder’s separation of control plane, provisioners and workspaces; external provisioners can retain cloud credentials outside the central server. Attaching an existing machine does not imply start/stop/delete control over that machine. [Architecture](https://coder.com/docs/admin/infrastructure/architecture), [provisioners](https://coder.com/docs/admin/provisioners), [external workspaces](https://coder.com/docs/admin/templates/managing-templates/external-workspaces).

| Topology | User value | What Veltic must make explicit |
| --- | --- | --- |
| Hosted service + managed compute | Lowest setup burden; laptop-off execution | Managed pricing, retained storage, backup/restore guarantees |
| Hosted service + customer cloud | Cloud account control, location and capacity choice | Cloud billing remains external; control-plane metadata/transcripts may still be hosted |
| Hosted service + existing machine | Reuse tools, hardware and existing development setup | Runner reachability; isolation; host remains user-operated; no whole-host shutdown |
| Full self-hosted Veltic | Service, repositories and storage under customer administration | Identity, secrets, updates, database/Git/data backups, preview routing and mobile access |

Proposed engineering: outbound authenticated runner channel; single-use scoped enrollment; capabilities and heartbeat; short-lived command authority; idempotent operations with expected revisions; explicit reconciliation after disconnect; separate code/data restore. These are Veltic design recommendations, not measurements. Root administrators can access host data. Using your own compute does not make a hosted AI model offline. A container image alone is not a complete self-hosted offering.

Provider selection should remain behind SandboxDriver. Compare Fly, E2B, Daytona and a connected container runner on the same supported web app: cold setup, readiness, overnight idle, pause with services still alive, worker loss, independent file/database restore and phone reconnect. Check provider-specific persistence guarantees independently; a paused machine, volume snapshot and tested backup are different mechanisms. Measure total active/idle cost and manual intervention before choosing a managed default; do not add providers solely to expand a selector.

## Named model price snapshot, 2026-09-20

USD per million tokens at the standard rates recorded on the research date. This is the fixed input to the worked example, not a current price list, inferred subscription charge or Veltic quote.

| Model | Ordinary input | Cached read | Cache write | Output |
| --- | ---: | ---: | ---: | ---: |
| GPT-6 Astra | 10.00 | 1.00 | 12.50 | 50.00 |
| GPT-5.6 Luna | 0.20 | 0.02 | 0.25 | 1.20 |
| DeepSeek 4.1 Flash, peak | 0.30 | 0.006 | No separate premium | 1.20 |
| DeepSeek 4.1 Flash, off-peak | 0.15 | 0.003 | No separate premium | 0.60 |

Exact OpenAI identifiers are `gpt-6-astra` and `gpt-5.6-luna`; DeepSeek’s `deepseek-flash` resolves to DeepSeek-V4.1-Flash. DeepSeek’s peak periods are 01:00–04:00 and 06:00–10:00 UTC on weekdays excluding Chinese public holidays. Astra input above 272K raises the entire request’s input/cache prices 2× and output 1.5×. [Astra](https://developers.openai.com/api/docs/models/gpt-6-astra), [Luna](https://developers.openai.com/api/docs/models/gpt-5.6-luna), [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/).

The GPT-5.6+ cache terms recorded on the research date say writes cost 1.25× ordinary input; reads cost 0.1×, with minimum 1,024 visible tokens and a default/minimum 30-minute lifetime refreshed by reuse. A write rate replaces the ordinary rate; do not add both. Explicit-only caching can leave a one-use suffix uncached. Matching prefixes and relevant configuration matter. Sessions do not guarantee hits; caches are isolated across organizations and processing regions. Older claims that OpenAI cache creation is always free do not apply to these models. [OpenAI caching](https://developers.openai.com/api/docs/guides/prompt-caching).

DeepSeek documents reusable prefix units that take time to create; the second related request need not hit. Retention is best effort, usually hours to days for unused entries, not a guaranteed fixed TTL. Capture actual hit/miss receipts. Cross-model/provider KV portability is not documented and should not be assumed. [DeepSeek caching](https://api-docs.deepseek.com/guides/kv_cache/).

Claude API generally has 1.25× five-minute writes, 2× one-hour writes and 0.1× reads, with model-specific exceptions. TTL starts at request start. These API details do not determine Claude Code subscription quotas. [Claude caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching).

## Worked handoff example

An illustrative token budget, **not measured quality or guaranteed savings**. Assume the same accepted outcome, standard context tier, billed reasoning included in output totals. Excludes infrastructure, tools, taxes and Veltic margin. Worker counts are aggregated across its calls.

| Strategy/stage | Token assumptions | Cost |
| --- | --- | ---: |
| Astra alone, warm | 100K cache reads + 20K writes + 10K output | $0.8500 |
| Astra alone, cold | 120K writes + 10K output | $2.0000 |
| DeepSeek worker | 80K misses + 400K reads + 12K output | $0.0408 |
| Astra planning | 2K ordinary input + 1K output | $0.0700 |
| Astra compact review, warm | 100K reads + 4K ordinary handoff + 2K output | $0.2400 |
| Compact delegated total, warm | Worker + planning + review | **$0.3508** |
| Compact delegated total, cold reviewer | Reviewer writes its 100K prefix instead of reading | **$1.5008** |
| Full 120K transcript handoff, warm reviewer | Replace 4K packet with 120K ordinary input | **$1.5108** |
| Full 120K transcript, cache-written | Charge handoff at write rate | **$1.8108** |

The compact warm case saves 58.7%; both-cold saves 25.0%. But a cold review is worse than retaining the already-warm $0.85 baseline. The full transcript case costs 77.7% more; writing it costs 113.0% more. Under fixed other assumptions the transfer breaks even at 53,920 ordinary-input tokens or 43,136 write tokens. Another 9,984 Astra output tokens wipes out the compact savings. Output/reasoning and repeated reviews deserve as much attention as input cache hits.

Luna with the same worker budget (80K writes, 400K reads, 12K output) costs $0.0424, giving a $0.3524 total—close to peak DeepSeek. There is no universal cheapest worker without workload and quality measurements.

For a reusable prefix, a write multiplier `w` and read multiplier `r` pay off after `n` future reads when `w + n*r < 1+n`. At 1.25 and 0.1, one full reuse recovers the premium; a never-reused suffix should not be written just because it is cacheable. Simplified repeated-attempt cost is `0.07 + 0.2808/(1-p)` if planning occurs once and each failed attempt repeats worker/review costs. It reaches $0.85 at a 64% failure probability, assuming the single-agent baseline succeeds once. A different failure pattern—one full Astra fallback after delegation—erases savings above 58.7% fallback probability. Neither is a measured reliability estimate.

## What the multiagent evidence supports

Anthropic reported a 90.2% improvement over its internal single-agent research comparator, alongside multiagent usage around 15× chat and ordinary agents around 4× chat. **That does not mean multiagent costs 15× single-agent.** It identifies shared context/dependencies, including much coding, as a poor fit. [Engineering report, 2025](https://www.anthropic.com/engineering/multi-agent-research-system).

The April 2026 v3 of *Towards a Science of Scaling Agent Systems* evaluates 260 configurations over six benchmarks. Results range from +80.8% for decomposable finance to −70% for sequential planning. Overhead and error propagation depend on task and architecture; code subsets are small and predictive fit moderate. Treat this as directional evidence, not an automatic router formula. [Paper v3](https://arxiv.org/html/2512.08296v3).

A narrow June repository-documentation experiment found similar lexical quality with 86% fewer tokens and twice the speed for its single-agent approach, but stronger structural consistency for multiagent. This does not generalize to all repairs. [README study](https://arxiv.org/abs/2606.30524). Conversely, Anthropic’s August vulnerability experiment found more issues with coordinated agents, but used more tokens and expanded search scope: evidence of parallel exploration potential, not an equal-cost savings result. [Multiagent systems study](https://www.anthropic.com/research/multiagent-systems).

Proposed handoff design: durable task facts plus a 2–4K starting packet, separate provider/model sessions, exact authorized artifact references, unresolved questions and source retrieval. Expand the packet when needed; never silently discard correctness-critical context. Anthropic’s context guidance supports summaries plus retained source material while warning against over-aggressive compaction. [Context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents).

## Proposed engineering validation

On representative existing-repo tasks compare strong-single, cheap-single and bounded delegation, with repeated runs, identical revision-bound acceptance tests and the same tool permissions. Include an isolated bug, independent repo investigation, coupled refactor, test generation and review. Record accepted work per dollar and minute; coordination, reads/writes/output, retries, escalation, lost constraints and human intervention. Compare a warm incumbent with a cold switch as well as symmetric warm/cold conditions.

Measure infrastructure, storage, backup and relay usage separately from model usage. The experiment should establish resource costs and operational limits without implying a Veltic price or unlimited capacity.
