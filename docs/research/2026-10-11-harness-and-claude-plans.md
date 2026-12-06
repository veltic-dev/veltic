# Agent harness base and Claude plans in hosted sandboxes · 2026-10-11

Evidence gathered on 2026-10-11 with a generic client (no login), and not product direction. `IMPLEMENTATION_PLAN.md` §6.1 records the decisions. Licence and provider-policy readings below describe the evidence available on that date; they are not current legal clearance or confirmation of a Veltic deployment.

## Open-source harness to build Veltic's own agent on

Licences were checked against each repository's LICENSE file. Stars and releases came from the GitHub API, as seen on 2026-10-11.

| Harness                | Licence     | Runtime          | Embedding                                                   | Adoption                                                    | Main gotcha                                                  |
| ---------------------- | ----------- | ---------------- | ----------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------ |
| pi (earendil-works/pi) | MIT         | TS, Node ≥ 22.19 | in-process SDK, JSONL RPC; ACP only via community `pi-acp`  | 114k stars; v1.1.0 (2026-10-07); ~4.2M weekly npm downloads | 1.0 is days old; no permissions, todos or subagents built in |
| OpenCode (anomalyco)   | MIT         | TS on Bun        | HTTP server + SDK, V2 in-process SDK, native `opencode acp` | 213k stars                                                  | V2 rewrite (Sept 2026) broke the server and plugin APIs      |
| Codex (openai)         | Apache-2.0  | Rust             | app-server JSON-RPC, `exec`, TS SDK                         | 129k stars                                                  | Responses API only (Chat Completions removed 2026-02-01)     |
| Goose (aaif-goose)     | Apache-2.0  | Rust             | ACP-first (`goose acp`, `goose serve`)                      | 55k stars                                                   | General-purpose; open compaction bugs                        |
| OpenHands SDK          | MIT         | Python           | Python SDK, agent-server                                    | 91k stars (OpenHands)                                       | Python, heavy                                                |
| Cline SDK / CLI        | Apache-2.0  | TS               | `@cline/sdk` 0.0.92, `cline --acp`                          | 70k stars                                                   | Pre-1.0; telemetry on by default                             |
| Qwen Code              | Apache-2.0  | TS               | `--acp`, SDK                                                | 28k stars                                                   | Usage statistics sent by default                             |
| Crush                  | FSL-1.1-MIT | Go               | n/a                                                         | 29k stars                                                   | Licence forbids competing use                                |

Notes:

- pi's tools take pluggable operations: read, write, edit, bash, ls and find. That let Veltic run pi in the control plane while every file and shell operation happens in the sandbox through agentd.
- pi's built-in Fireworks definition of DeepSeek V4.1 Flash uses the Anthropic Messages API with prompt caching. Cached input is $0.006 per million tokens against $0.30 uncached.
- Turn off pi's own network calls: `PI_TELEMETRY=0`, `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1`.
- Cline's self-published Terminal-Bench results on DeepSeek V4 Pro put the harnesses close together: Cline 53.9, pi 52.9, OpenCode 51.7. These are unverified.

Sources:

- pi: [LICENSE](https://github.com/earendil-works/pi/blob/main/LICENSE), [SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md), [extensions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
- OpenCode: [LICENSE](https://github.com/anomalyco/opencode/blob/dev/LICENSE), [ACP](https://opencode.ai/docs/acp/)
- Codex: [Chat Completions removal](https://github.com/openai/codex/discussions/7782)
- Crush: [LICENSE.md](https://github.com/charmbracelet/crush/blob/main/LICENSE.md)

## Claude plans and third-party products

The [plan-usage article](https://support.claude.com/en/articles/15036540), as read on 2026-10-11 with an update dated 2026-10-07, described monthly API credits for Claude Max and Team, covering the Agent SDK, `claude -p`, the API and Managed Agents. It also described continued SDK, headless CLI and third-party use against subscription limits. The article did not specify an authentication or hosting mechanism.

The [credit explanation](https://support.claude.com/en/articles/17154008), at that date, listed:

- Max 5x $100 and Max 20x $200.
- Team $20 or $100 per seat, pooled and capped at $500.
- Pro was not eligible.

The research distinguished plan-limit usage from API credits: signing in with a plan for `claude -p` or SDK use did not by itself mean the credits were charged. These are historical provider-plan figures, not current availability or Veltic pricing.

The [Claude Code legal/compliance documentation](https://code.claude.com/docs/en/legal-and-compliance), reviewed on 2026-10-11, was interpreted as requiring the Commercial Terms for hosted Claude Code and preserving the unmodified binary and its authentication methods. It distinguished users signing into that official binary themselves from a platform paying for, reselling or intermediating their usage or handling their Claude.ai credentials. The research read its hosted-use exception as including users signing into an unmodified hosted binary with their own subscription. This interpretation still requires checking against the actual integration.

The [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview), read on the same date, separately restricted third-party products from offering Claude.ai sign-in or subscription limits without prior approval. The distinction between the SDK and official hosted binary was an unresolved integration question in this evidence, not an approval from Anthropic.

**Amp** ([news](https://ampcode.com/news/use-your-claude-plan), 2026-10-10; [docs](https://ampcode.com/docs/the-dial)):

- Its hosted "orbs" use a linked Claude subscription through the Agent SDK. How the link works isn't public.
- No Anthropic employee confirmation could be found. The cited HN item has no Anthropic-affiliated comments.

**OpenAI** ([SIWC for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source)):

- Since 2026-09-29, Plus and Pro users can spend plan usage in partner apps.
- Paid or remotely hosted apps must complete an interest form and get a client ID.
