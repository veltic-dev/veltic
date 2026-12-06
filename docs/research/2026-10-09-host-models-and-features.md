# Veltic Host, current models and subscriptions, and what to add next

Research run 2026-10-08 and 2026-10-09 for three requests from the founder:

- an app that makes your own device a Veltic host;
- real current models and subscriptions, including Grok;
- deeper customisation, a mobile-development angle, and features that make Veltic attractive.

This note is evidence. Decisions live in `PRODUCT.md`, `DESIGN.md` and `IMPLEMENTATION_PLAN.md` (§6.1, §7.2). Timings below are estimates to measure in the Phase 0 spike. The Host architecture, feature rankings and provider-policy/licence interpretations are proposals and dated readings, not implementation or legal approval. The verification section checks documentation constraints; it does not measure a working migration. Later accepted behavior and completed gates are recorded in the canonical documents.

## 1. Veltic Host

| Area | Recommendation | Runner-up and why not | Sources |
| --- | --- | --- | --- |
| Tunnel | iroh 1.0 (Apache-2.0, QUIC, dial by key, about 90% direct, relay over HTTPS). Veltic Edge terminates `*.preview.veltic.dev`, so links survive moves. | Tailscale BSD stack: proven NAT traversal, but IP-level, and Headscale is single-org. Coder's tailnet is AGPL. Cloudflare Tunnel (their control plane, CDN video terms), ngrok (pricing), frp (single-tenant), NetBird/Pangolin (AGPL), ZeroTier (controller licence) rejected. | [iroh](https://docs.iroh.computer/what-is-iroh), [Tailnets API](https://tailscale.com/docs/features/tailnets-api), [Coder networking](https://coder.com/docs/admin/networking), [NetBird AGPL](https://netbird.io/knowledge-hub/netbird-agpl-announcement) |
| Isolation | One Linux VM per device: libkrun on macOS/Linux, a dedicated WSL 2 distro on Windows, gVisor on KVM-less servers. Rootless containers per workspace inside. | A microVM per workspace (Docker Sandboxes, Apple `container`): stronger, but three hypervisor integrations and per-workspace kernels. | [Apple container](https://github.com/apple/container), [Docker Sandboxes](https://www.docker.com/blog/docker-sandboxes-run-claude-code-and-other-coding-agents-unsupervised-but-safely/), [VM memory ratchet](https://arcbox.dev/blog/macos-vm-memory-ratchet), [WSL nested virt](https://github.com/microsoft/WSL/issues/40735) |
| Moving | Cold move plus continuous replication: WIP commits to private refs, incremental volume snapshots, a final delta, then reinstall dependencies per architecture. Roughly 30–90 s on the same architecture. | Live migration (CRIU, Firecracker snapshots) needs an identical CPU and architecture; RAM over a home uplink takes minutes. | [Firecracker snapshots](https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md), [CRIU](https://www.criu.org/Live_migration), [PG18 notes](https://www.postgresql.org/docs/release/18.0/), [Docker sbx move](https://www.heise.de/en/news/Laptop-off-agent-keeps-working-Docker-Sandboxes-move-to-the-cloud-11466627.html) |
| Rules | Daemon-side engine: battery, game or full-screen, busy CPU, calls, schedule, thermal, metered network. Actions are throttle, pause here or move (with a budget). Hysteresis of 2–5 minutes. | Server-only rules can't see presence and react too late to sleep. | [SHQueryUserNotificationState](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/ne-shellapi-query_user_notification_state), [Modern Standby](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/prepare-software-for-modern-standby), [systemd-inhibit](https://www.freedesktop.org/software/systemd/man/latest/systemd-inhibit.html) |
| App shell | Tauri v2 tray and window, plus a Rust daemon running as the user; signed updates. | Native SwiftUI + WinUI (Tailscale, OrbStack, Coder Desktop): best polish, two or three UI codebases. Electron idles at 100+ MB. | [Tauri updater](https://v2.tauri.app/plugin/updater/), [Windows signing](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options) |
| Security | Owner-only scheduling. Device key in the Secure Enclave or TPM, short-lived certificates. Default-deny egress outside the guest, blocking private ranges. Provenance labels on results. | mTLS with keys in files: fine on a VPS, weaker on laptops. | [GitHub runner long poll](https://docs.github.com/en/actions/reference/runners/self-hosted-runners), [Teleport reverse tunnels](https://goteleport.com/docs/reference/architecture/agents/) |
| Phone devices | Simulators beside the VM on a Mac (serve-sim capture, idb input, H.264 + WebCodecs). Android emulators natively on any host (scrcpy, adb). | Appetize: per-minute, third-party uploads, never the user's own Mac. | [serve-sim](https://github.com/expo/serve-sim), [idb](https://fbidb.io/idb/ui/), [scrcpy](https://github.com/Genymobile/scrcpy), [macOS licence](https://www.apple.com/legal/sla/docs/macOSSequoia.pdf) |

UX worth borrowing:
- Salad's "pause until idle" and its game grace period.
- BOINC's battery, in-use and CPU rules plus its exclusive-apps list.
- Folding@home's "keep awake".
- Tailscale's menu bar.
- OrbStack's near-zero idle cost.
- Docker's Resource Saver.
- Docker `sbx move` stating what won't move.
- Steam's download schedules.

## 2. Models and subscriptions (as of 2026-10-09)

**Models.** List prices are $ per million tokens, input / output. Each was cross-checked against `openrouter.ai/api/v1/models`.

| Lab | Models |
| --- | --- |
| Anthropic | Claude Opus 5.5 4/20, Claude Sonnet 5.5 2/10, Claude Haiku 5.5 0.10/0.50, Claude Fable 5.1 10/50 |
| OpenAI | GPT-6.1 Sol 2/10, GPT-6 Astra 10/50, GPT-6 Luna 0.10/0.50 |
| Google | Gemini 3.1 Pro (preview) 2/12, Gemini 3.8 Flash 0.75/3.75 (promotional until 2026-12-31, then 1.50/7.50) |
| xAI | Grok 4.7 2/6, Grok Build 0.1 1/2 |
| DeepSeek | DeepSeek V4.1 Flash 0.30/1.20 (half off-peak), DeepSeek V4 Pro 1.32/3.96 |
| Moonshot | Kimi K3 3/15 |
| Alibaba | Qwen3.8 Max 2/6 |
| Z.ai | GLM-5.3 1.40/4.40, GLM-5.3 Flash 0.15/0.50 |
| Mistral | Mistral Medium 3.5 1.50/7.50 (Devstral retired 2026-07-31) |
| MiniMax | MiniMax-M3 0.30/1.20 |
| Xiaomi | MiMo-V2.6 Flash 0.14/0.28 |

**Most-used for programming.** [OpenRouter's programming collection](https://openrouter.ai/collections/programming) opens with DeepSeek V4.1 Flash, MiMo-V2.6 Flash, Nemotron 3 Ultra (free), GLM-5.3 Flash and GPT-6 Luna.

**Subscriptions through official tools, and hosted use: interpretations recorded on 2026-10-09.** These rows are not current permission guarantees; eligibility, registration and deployment terms must be checked for the actual integration.

| Plan | Tool | Hosted use | Source |
| --- | --- | --- | --- |
| Claude Pro / Max | Claude Code | Read as allowing an unmodified binary under the Commercial Terms, with Anthropic’s own sign-in flow and no platform collection of tokens. | [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| ChatGPT Plus / Pro / Business | Codex | Sign in with ChatGPT is open to third-party tools since DevDay 2026-09-29, with a per-app weekly cap. Plan usage in a hosted commercial service goes through OpenAI's program registration. The founder decided Codex runs anywhere, with Veltic completing that registration. | [app-server](https://learn.chatgpt.com/docs/app-server), [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/) |
| GitHub Copilot Pro / Pro+ / Business | Copilot CLI | Documentation was read as supporting SaaS integration with one person per login and no resale. | GitHub Copilot SDK docs |
| Cursor Pro / Pro+ / Ultra | Cursor CLI | Documentation described SDK user-key billing and embedded agents; hosted eligibility needs integration-specific confirmation. | [Cursor SDK](https://cursor.com/docs/sdk/typescript) |
| SuperGrok / X Premium+ | Grok Build (`grok`, open source, v1.0 August 2026) | No stated policy. Warp's cloud agents can't use SuperGrok. Treated as your compute only. | [Grok Build](https://x.ai/news/grok-build-cli), [docs](https://docs.x.ai/build/overview) |
| Google AI Pro / Ultra | Antigravity CLI | Gemini CLI stopped serving these plans on 2026-06-18. The terms were read as restricting third-party sign-in use. Your compute only. | [discussion](https://github.com/google-gemini/gemini-cli/discussions/27274), [terms](https://antigravity.google/terms/) |
| Mistral Vibe Pro / Team | Vibe CLI | Terms silent. Your compute only. | Mistral docs |
| Kiro Pro / Pro+ / Power | Kiro CLI | CI allowed through a key, third-party harnesses banned. Running the official binary is plausible. Your compute only. | Kiro docs |
| Kimi, Z.ai GLM Coding Plan, MiniMax, Qwen | n/a | Interactive use only, so not agent sources. | [Z.ai terms](https://docs.z.ai/legal-agreement/subscription-terms) |

**OpenRouter.**
- **Fees:** 5.5% on credit purchases. Bring-your-own keys are free up to $25k a month, then 5%.
- **Privacy:** per request, set `provider: { data_collection: "deny", zdr: true }`. Zero-retention routes serve Claude only through Bedrock or Vertex and GPT only through Azure, and Claude Fable 5.1 has none.
- **Caching:** prompt caching passes through. Pin providers and quantization, because headline prices often come from cheaper third-party hosts.
- **Size:** 469 models at the time of checking.
- Sources: [FAQ](https://openrouter.ai/docs/faq), [ZDR](https://openrouter.ai/docs/guides/features/zdr), [BYOK](https://openrouter.ai/docs/guides/overview/auth/byok), [caching](https://openrouter.ai/docs/guides/features/prompt-caching).

## 3. Customisation, mobile and attractive features

**Customisation that people love:**
- Linear builds a theme from base, accent and contrast ([how](https://linear.app/now/how-we-redesigned-the-linear-ui)).
- Raycast has Theme Studio and shares themes as links ([manual](https://manual.raycast.com/themes)).
- Claude Code status lines are user scripts; ccstatusline alone has about 13k stars ([repo](https://github.com/sirmalloc/ccstatusline)).
- Arc gives each space its own colour.
- Agent profiles are converging on markdown with frontmatter: Copilot `.agent.md`, OpenCode agents, Zed profiles, Amp custom agents.
- Codex moved custom prompts to skills.

**Tiers for Veltic:**
- Table stakes: light, dark and system themes, accent, density.
- Delightful: themes from a few inputs shared by link, per-project tints, layout presets, agent roles with import and export, a "your kit" synced to each harness.
- Noise for now: token-level theme editors, custom CSS, code plugins in the web app.

**Mobile.**
- Expo is the default no-Mac path. EAS Workflows can ship to TestFlight, and Expo Launch handles signing.
- EAS Simulator streams cloud simulators ([blog](https://expo.dev/blog/build-ios-apps-on-windows-with-cloud-simulators)).
- Rork, Replit and Bolt build on Expo.
- Xcode 26.3 brings in Claude and Codex.
- Codex's phone app can't show the simulator ([issue](https://github.com/openai/codex/issues/24177)).
- Pain points: signing, needing a Mac, review queues, and Apple's 2.5.2 and 4.3(b) enforcement against vibe-coding apps ([MacRumors](https://www.macrumors.com/2026/03/30/apple-pulls-vibe-coding-app/)). So the companion stays a website.
- Ranked angle:
  1. Open on my phone through a QR code.
  2. A live device streamed from your own Mac (Veltic Host Devices).
  3. Device recordings attached to reviews.
  4. Ship to testers with a readiness checklist.
  5. OTA updates.
  6. A store listing assistant.
  7. A push test button.

**Features rivals ship that Veltic lacks (ranked):**
1. Schedules and triggers (Cursor Automations, Claude Code Routines, Codex scheduled tasks).
2. Open on my phone.
3. Appearance.
4. Proof on review: screenshots and video.
5. A live device from your Mac.
6. Agent roles and your kit.
7. Compare attempts across models.
8. Ship to testers.
9. Companion voice and notification rules.
10. Pinned preview comments that agents resolve.

Honourable mentions: data branches per agent (Neon), Slack/Linear intake, a weekly recap, a security scan before sharing.

Warnings: Kanban-plus-parallel-agent wrappers stalled in 2026 (Vibe Kanban, Crystal, Terragon), so differentiation has to come from the running app, the phone and infrastructure choice.

## Verification 2026-10-09

The founder asked to verify "true live migration isn't realistic, since a Mac is ARM and the cloud is x86; the device keeps syncing in the background, so a move takes roughly 30–90 seconds; closing the lid saves and pauses; the cloud can start from that save". Two independent checks followed.

### Live migration

The conclusion holds, but the reason was incomplete.

**"The cloud is x86" is true of Fly, false in general.** Fly Machines are amd64-only with "no plans" for arm64 ([forum](https://community.fly.io/t/are-arm64-fly-machines-available/5902)). AWS Graviton, GCP Axion, Azure Cobalt, Oracle Ampere and Hetzner CAX are all Arm. Nested virtualization on Arm VMs is generally unavailable ([AWS](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nested-virtualization.html), [GCP](https://docs.cloud.google.com/compute/docs/instances/nested-virtualization/overview)), so microVMs there need bare metal.

**Even on the same architecture, live migration fails:**
- Virtualization.framework save files are hardware-encrypted so "no other Mac … can restore" them ([WWDC23](https://developer.apple.com/videos/play/wwdc2023/10007/)).
- No project moves HVF or Hyper-V state into KVM.
- arm64 KVM needs `-cpu host`, so only near-identical hosts work ([QEMU](https://www.qemu.org/docs/master/system/arm/cpu-features.html)).
- Firecracker requires identical hardware and software ([docs](https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md)).
- CRIU cannot cross arm64↔x86_64, and its aarch64 CPU check is a stub ([cpu.c](https://github.com/checkpoint-restore/criu/blob/criu-dev/criu/arch/aarch64/cpu.c)). Apple M4 lacks SVE while Graviton3 has it, so a restored process can crash.
- Docker and Kubernetes checkpointing are single-host or alpha. Podman records the architecture.

**Bandwidth.** Ookla's August 2026 median fixed upload is 63.9 Mbps in the US and 37.9 in Germany ([index](https://www.speedtest.net/global-index/united-states)). Moving 4–8 GB of memory takes about 9–30 minutes.

**Prior art moves files only.** Docker `sbx move`: "running processes and in-memory state do not travel" ([docs](https://docs.docker.com/reference/cli/sbx/move/)). Memory snapshots in E2B, Daytona, Modal ("same exact instance type", [docs](https://modal.com/docs/guide/sandbox-snapshots)) and CodeSandbox work only inside each provider's matched fleet.

**Possible later experiment.** Mac → arm64 cloud with CRIU or gVisor checkpoints, a pinned CPU-feature baseline, identical kernels and paths, and `UV_USE_IO_URING=0`, accepting that TCP connections reset. That is months of fragile work, for Mac users only.

### Sleep and timing

**"Closing the lid saves and pauses" was wrong.** There is too little time, sometimes none:
- **macOS:** an app can delay forced sleep by at most 30 s ([QA1340](https://developer.apple.com/library/archive/qa/qa1340/_index.html)), and notifications can be missed.
- **Windows Modern Standby:** about 2 s, shared by all apps ([PBT_APMSUSPEND](https://learn.microsoft.com/en-us/windows/win32/power/pbt-apmsuspend)); power requests end on lid close.
- **Linux:** logind's delay inhibitors default to 5 s, and lid close ignores blocking locks ([logind.conf](https://man.archlinux.org/man/logind.conf.5)).
- The network may already be down.

So the cloud can only continue from what was copied before. The device must then be fenced on wake.

**"30–90 s" is plausible only for a Pause while awake, online and pre-staged:**
- a stopped Machine already exists ("well under a second" to start, [Fly](https://docs.fly.io/machines/overview));
- the image is cached;
- dependencies are pre-installed (pnpm with cache and lockfile: about 2–6 s, [benchmarks](https://pnpm.io/benchmarks));
- the database is replicated (physical replication lag is "typically under one second" but requires the same architecture, [Postgres](https://www.postgresql.org/docs/current/warm-standby.html));
- Vite starts in about 1–3 s.

Estimates:

| Situation | Estimate |
|---|---|
| Under 100 MB of changes at median upload | 10–40 s |
| 100–500 MB on slow cable | 30–90 s |
| Nothing pre-synced | 3–20+ minutes |

**Agent conversations survive.** Claude Code `--resume` finds a copied transcript ([docs](https://code.claude.com/docs/en/sessions)); Codex asks for the directory if it differs. Background tasks and an interrupted tool call do not survive.

**Corrected wording proposed at the time:** This describes the intended continuity behavior, not a measured durability or migration guarantee. Current scope and gates belong to `PRODUCT.md` and `IMPLEMENTATION_PLAN.md` §7.2. "Veltic moves the work, not the running machine. While hosting, it keeps a cloud copy of code, databases and agent conversations a few seconds behind, so pausing only sends the last changes and restarts apps and agents in the cloud, usually within a minute. Anything mid-run starts again. Closing the lid gives the device only seconds, so the cloud continues from the last copy it has, and anything newer waits on the device."
