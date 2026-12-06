# Coding CLIs as agents: Orca, subscription terms, and driving Claude Code · 2026-10-12

Evidence gathered on 2026-10-12 with a generic client (no login), and not product direction. `IMPLEMENTATION_PLAN.md` §6.1 records the decisions. Event formats were captured from Claude Code 2.1.293, Codex 0.159.3 and Grok Build 1.0.50 in a local probe, each doing one small task. Protocol observations are measured evidence for those versions. The provider-policy and licence interpretations below are readings as of 2026-10-12, not current legal clearance or evidence that Veltic has an approved integration.

## Orca (stablyai/orca)

MIT, "Copyright (c) 2026 Lovecast Inc." Read at commit `1a1a2a1` without running anything.

- **Shape:** an Electron app with a detached terminal daemon (node-pty, a headless xterm mirror per session for reattach). The same runtime runs headless as `orcad` for SSH hosts and VMs.
- **Launching:** the default is each CLI's interactive TUI in a PTY, for about 35 CLIs, with permission bypass on by default. Structured "native chat" modes:
  - Claude uses the Agent SDK `query()` driving the user's own `claude` binary;
  - Codex uses `codex app-server` JSON-RPC;
  - Grok uses ACP over `grok agent stdio`.
  - An experimental chat view tails each CLI's transcript files while the terminal stays the source of truth.
- **Status:** CLI hooks (Claude Code hooks, Codex `hooks.json`) post to a loopback HTTP server. The hook script always prints `{}`, and the server always answers 204, so a hook never blocks the agent. The states are working, blocked, waiting and done. Terminal-title glyphs and screen-text rules are fallbacks.
- **Accounts:** one `CLAUDE_CONFIG_DIR` and one `CODEX_HOME` per account. Trust entries are written in advance.
- **Usage:**
  - Claude's statusline `rate_limits`, with an OAuth usage endpoint as a fallback;
  - Codex's `account/rateLimits/read`;
  - Grok's billing endpoint.
  - The fallbacks spoof CLI user agents. Veltic doesn't copy this.
- **Remote:** credentials are never copied to remote hosts. Orca's own guide says to log in inside the VM with device auth.
- **Multi-agent:** mailboxes in SQLite, delivered by typing a pointer into the worker's PTY.

## Subscription sign-in in other products: policy readings on 2026-10-12

(a) = a third party's own agent calls the model with the user's subscription credential. (b) = the unmodified official CLI runs on the third party's infrastructure, signed in with the user's own plan.

| Provider             | (a)                                         | (b)                               | Program noted at that date             |
| -------------------- | ------------------------------------------- | --------------------------------- | ------------------------------------- |
| Anthropic Claude     | Read as restricted without approval         | Read as allowed under Commercial Terms   | None ("unless previously approved")   |
| OpenAI ChatGPT/Codex | Only via Sign in with ChatGPT               | Via SIWC for hosted apps          | SIWC; paid or hosted apps apply first |
| xAI Grok             | Unofficial, allowlisted tools only          | Not addressed                     | None published                        |
| Google AI            | No                                          | No (Antigravity FAQ)              | Jules API (alpha)                     |
| GitHub Copilot       | Yes, via the Copilot SDK and GitHub OAuth   | Yes                               | Copilot SDK                           |
| Cursor               | Not the IDE token; yes with an SDK user key | Yes, no resale                    | Cursor SDK                            |
| Amazon Kiro          | No                                          | Unclear                           | None                                  |
| Mistral Vibe         | No                                          | Not without written authorization | Written authorization                 |
| Kimi                 | Yes, in listed coding agents                | Not addressed                     | Informal allowlist                    |
| Z.ai GLM             | Supported tools only                        | Likely no                         | Supported-tools list                  |
| MiniMax              | Individual, interactive use                 | Not addressed                     | None                                  |
| Alibaba Qwen         | No for backends                             | Unclear                           | None                                  |

Sources:

- [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance): the research distinguished prohibited platform handling of Claude.ai credentials from users signing into an unmodified official binary themselves, including a hosted binary.
- [Claude plan article](https://support.claude.com/en/articles/15036540), updated 2026-10-07: described SDK, `claude -p` and third-party use against plan limits without specifying a hosting/authentication design.
- [OpenAI SIWC for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source): described a separate application process for paid or remotely hosted apps.
- [xAI Grok/OpenCode announcement](https://x.ai/news/grok-opencode): described partner access; the research also found allowlist restrictions in Hermes documentation.
- [Antigravity FAQ](https://antigravity.google/docs/faq): was read as excluding third-party consumer-plan wrappers.
- [Kiro FAQ](https://kiro.dev/faq), [Z.ai FAQ](https://docs.z.ai/devpack/faq), [MiniMax M-plan FAQ](https://platform.minimax.io/docs/m-plan/faq), and the Alibaba Coding Plan page (updated 2026-10-11).

The pass found no relevant change in the reviewed Anthropic pages between 2026-10-07 and 2026-10-12 (Claude Code 2.1.293 to 2.1.296). That is a report of the pages reviewed, not proof that all provider terms were unchanged.

## Claude Code: "mods" and orchestration

- **Mods** ([overview](https://code.claude.com/docs/en/plugins/mods/overview)) are plugins with in-process JS/TS event handlers that "change how Claude Code looks and behaves". They can draw panes and rewrite tool calls and prompts. In `claude -p` and cloud sessions only their hooks run. They don't help orchestration.
- **Self-hosted environments** ([docs](https://code.claude.com/docs/en/self-hosted-environments)) are a Team and Enterprise beta. An organization registers runners (`claude self-hosted-runner`) for cloud sessions it watches at claude.ai/code. They use the organization's usage, with Anthropic-issued session tokens, and aren't a way for a product to host its users' sessions.
- **Remote Control:** `claude remote-control` needs a claude.ai login and a TTY to trust the directory.
- **Background agents:** `--bg`, `claude agents --json`, `attach`, `logs`, `respawn`, under a local supervisor.
- **Headless:**
  - `-p --output-format stream-json --verbose` emits `system/init` (with `session_id`), `stream_event` deltas (with `--include-partial-messages`), `assistant` and `user` messages, and `result` (usage, `total_cost_usd`).
  - It also emits a `rate_limit_event` with the plan's `five_hour` and `seven_day` utilization, as seen in our capture.
  - Follow-up input via `--input-format stream-json` is documented; the raw `control_request` protocol isn't.
- **Sign-in:** `claude auth login` prints Anthropic's page and waits at "Paste code here if prompted", which needs a TTY. `claude auth status --json` exits 0 when signed in. A root process may bypass permissions only with `IS_SANDBOX=1`.

## Agent SDK or `claude -p`

The TypeScript Agent SDK bundles Claude Code, or drives an installed one with `pathToClaudeCodeExecutable`. `spawnClaudeCodeProcess` is documented "to run Claude Code in VMs, containers, or remote environments". On top of the raw protocol it adds:

- `interrupt()` with a receipt;
- `setPermissionMode` and `setModel`;
- `canUseTool`;
- in-process hooks and MCP tools (`createSdkMcpServer`);
- a `usage_report` with `rate_limits`.

The SDK was supplied under Anthropic’s Commercial Terms at the research date.

Veltic runs `claude -p` instead:

- **Restarts:** with the SDK in the control plane, the agent lives only as long as the stdio tunnel. With `claude -p` writing to a file, the CLI keeps working through a control-plane restart.
- **Terms, interpretation on 2026-10-12:** the SDK overview restricted third-party sign-in and plan-limit use without approval. The research read `claude -p`, as the official binary, differently under the hosted-use exception. Choosing this transport is not by itself evidence of provider approval.
- **What's lost:** an interrupt receipt (SIGINT ends a turn cleanly) and permission callbacks (unneeded in a sandboxed VM). Veltic's tools reach every CLI through one MCP server instead of in-process tools.

## The three streams

All three were captured on the same task.

|            | Claude Code                                                                  | Codex                                                                                             | Grok Build                                        |
| ---------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Session    | `system/init` `session_id`; first run `--session-id <uuid>`, then `--resume` | `thread.started` `thread_id`; `codex exec resume <id>`                                            | `end.sessionId`; `--session-id`, then `--resume`  |
| Text       | `stream_event` text deltas, then `assistant` text blocks                     | `item.completed` `agent_message`                                                                  | `text` chunks (assembled into messages)           |
| Tools      | `assistant` `tool_use`, `user` `tool_result`                                 | `item.started` and `completed` (`command_execution`, `file_change`, `mcp_tool_call`, `todo_list`) | `tool_call`, `tool_call_update` (status)          |
| Usage      | `result.usage`, `rate_limit_event`                                           | `turn.completed.usage`                                                                            | `usage` per call, `end.usage`                     |
| Sign-in    | `claude auth login` (paste a code back, needs a PTY)                         | `codex login --device-auth` (code)                                                                | `grok login --device-auth` (code)                 |
| Signed out | `claude auth status --json` exits 1                                          | `codex login status` exits 1                                                                      | `grok models` prints "You are not authenticated." |

Other notes:

- `codex exec resume` has no `-s`, so read-only goes through `-c sandbox_mode="read-only"`.
- The npm Claude Code package needs `--allow-scripts=@anthropic-ai/claude-code` under npm's script policy.
- Grok's installer takes `GROK_BIN_DIR`. It also links itself into `/usr/local/bin` and edits `.bashrc`.
- The Codex package is about 425 MB, Claude Code 242 MB and Grok 175 MB.
