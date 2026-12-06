# Veltic execution infrastructure: stack analysis

Research date 2026-10-10. Scope: execution infrastructure only (sandboxes, hosted Git, durable orchestration, agent harnesses, model gateway, terminals and file sync, preview edge, host daemon and tunnel, native runners). The product app stack (web, API, DB, auth, billing) is covered elsewhere. Inputs: `AGENTS.md`, `IMPLEMENTATION_PLAN.md` (sections 2, 5, 6, 6.1, 7, 7.1, 7.2, 9, 10, 11, 13, 14), `docs/research/2026-10-09-host-models-and-features.md` and `docs/research/2026-09-20-*`.

**Historical scope.** This note records alternatives and proposals from 2026-10-10. In particular, the Rust guest agent, VM layout, orchestration engine and preview-edge proposals below are not implementation claims. `IMPLEMENTATION_PLAN.md` owns current architecture and demo gates. Provider prices, licences and policy readings are dated evidence, not current service availability or legal clearance.

**Method and caveats.**
- Facts were checked against primary sources on 2026-10-10: vendor docs, pricing pages, GitHub/npm/crates.io metadata, and licence files. Each section lists its URLs.
- The session's shared web-search budget ran out partway through. After that, only known primary URLs were fetched directly, so several items are marked **UNVERIFIED** (collected in section 13).
- The Git isolation claims in section 2 were verified with throwaway local experiments using git 2.55.0 in `/tmp`. Nothing was installed and the repository was not modified.
- Vendor latency figures are labelled as claims.
- Cost figures marked "estimate" are arithmetic on published list prices under stated assumptions, not measurements.

---

## 0. Conclusions at a glance

| # | Area | Plan today | Recommendation | Keep / change | Confidence |
|---|---|---|---|---|---|
| 1 | Sandboxes | Fly Machines feasibility adapter | **Keep Fly Machines as the first managed adapter.** Change the comparison set to **Fly Sprites and E2B** (drop Daytona; its core went closed-source in June 2026). Fly offers no destination-level egress control and single-host volumes, so Veltic owns egress and durability *inside* one VM-per-workspace layout. Self-managed Cloud Hypervisor on bare metal comes later, behind explicit triggers. | Keep + amend | Medium (Fly), medium (self-manage later) |
| 2 | Hosted Git | "prove an isolation design" (open) | **Separate bare repos:** one *published* repo per repository, one *private* repo per (workspace, repository). Private repos borrow from published through alternates, never the reverse, and never through a shared pool. Smart HTTP only, via `git upload-pack`/`receive-pack` behind Veltic authorization. Snapshots are built server-side from validated content. Backups are incremental bundles plus Postgres PITR. | Decide (close open item) | High (principle, tested), medium (ops) |
| 3 | Orchestration | Postgres ledger/outbox; Temporal/Restate as candidates | **Keep:** Postgres ledger + reconcilers + **pg-boss** (MIT). Replace the candidate list with **DBOS Transact, then Temporal**. Restate is BSL and adds a second state store. | Keep + amend | Medium-high |
| 4 | Harnesses | Codex app-server first; unmodified Claude Code; Copilot SDK; Cursor CLI | **Native adapters** for Codex app-server, Claude Code (Agent SDK / stream-json) and the Copilot SDK. A **generic ACP adapter** covers Cursor (`agent acp`), Gemini, OpenCode, Goose, Kiro and Vibe. **One `veltic-mcp` server** exposes Veltic tools, with a *non-blocking* `ask_user`. The event model is normalized on ACP `session/update`. Two **legal confirmations** are needed first (see 4.4). | Keep + amend | Medium-high (tech), medium-low (Claude subscription policy) |
| 5 | Gateway | Own gateway, OpenRouter upstream | **Keep.** Pin routes with `provider.only` + `allow_fallbacks:false`, not `order`, which disables sticky cache routing. Strip `models`/`fallbacks`. Use concurrency-safe reservations in Postgres. Add a direct Anthropic adapter early. Get written confirmation of OpenRouter ToS §7(4). **Keep the official Claude Code provider path outside Veltic's gateway**, the boundary recommended by the dated policy reading in §4.4. | Keep + amend | High (own metering), medium (OpenRouter long-term) |
| 6 | Terminals / files | Raw PTY WS; recordings | The **PTY lives in an in-guest Rust `veltic-agent`** (pty-process, ring buffer with byte offsets, headless VT snapshot, a separate pty-holder process). Use xterm.js 6 and credit-based flow control. The agent writes **asciicast v3 segments to object storage**; file events use `notify` + `ignore`. | Specify | Medium-high |
| 7 | Preview edge | `*.preview.veltic.dev` | **Change:** previews go on a **separate registrable domain submitted to the Public Suffix List**, using first-level unguessable labels. The **edge is Rust** (Pingora or hyper) on Fly. The handshake uses a signed one-time token exchanged for a host-only cookie, and a generation number gives live revocation. | Change | High |
| 8 | Host daemon | Rust + Tauri 2 + iroh | **Keep.** Fixes: iroh is MIT OR Apache-2.0 and v1.0 shipped on 2026-06-15 (now 1.3.0); self-host relays from day one. The Tailscale runner-up is weaker than assumed. On Windows, **spike WSL containers** (GA 2026-09-29) against a dedicated WSL 2 distro. | Keep + amend | Medium-high |
| 9 | Native runners | Concept | **The user's own Mac via Veltic Host first** (iOS Simulator plus arm64 Android emulator). Managed iOS is deferred because the Apple SLA requires a 24-hour minimum, sole-use lease. Managed Android on KVM comes later; Appetize/Genymotion at $3.60/h is an opt-in fallback. | Specify | Medium-high |

Two cross-cutting structural recommendations:
- **One Rust guest agent everywhere.** The same `veltic-agent` binary runs inside every workspace VM, whether a Fly Machine, the Veltic Host libkrun/WSL VM, or a later Cloud Hypervisor VM. It owns PTYs, process supervision, file watching, WIP commits, recordings and egress setup. `veltic-hostd` is the host-side daemon that manages the VM and the tunnel. A TypeScript harness bridge (needed for the official TS SDKs) runs as a child of `veltic-agent`.
- **One durability mechanism everywhere.** Veltic Host's "keep a cloud copy current" mechanism (WIP refs to private Git, Postgres dumps/WAL to object storage, harness transcripts to object storage) *is* the managed backup design. On Fly the volume is a cache plus live data, not the durable copy.

---

## 1. Sandboxes and compute (behind `SandboxDriver`)

### 1.1 What Veltic needs
- **Workspace shape.** One owner's agent workspace holds several worktrees, named long-running app processes (Vite + API + Postgres), PTYs, and previews with WebSockets.
- **Durability.** Files and app data must outlive compute.
- **Lifecycle.** The agent may wait overnight while apps stay reachable.
- **Egress.** Default-deny with an allowlist, enforced outside the agent's reach.
- **Targets.** Customer-cloud targets later. Apple Silicon hosts make cloud arm64 relevant.

### 1.2 Managed providers: documented facts (checked 2026-10-10)

| Provider | Storage | Pause semantics | Max runtime | Ports / domains | Provider egress allowlist | arm64 | EU | BYOC / licence |
|---|---|---|---|---|---|---|---|---|
| **Fly Machines** | Local NVMe volume, ≤500 GB, one host, no replication. Daily snapshots, default 5 days; "shouldn't be your primary backup". | Stop is cold. Suspend (memory snapshot) only for **≤2 GB RAM**, "not guaranteed". Proxy wake on request. | Unlimited | Any port. 6PN private network. Wildcard certs ($1/mo). | **Port/protocol only.** Once a rule exists, the default is deny all. No destination IP or domain rules. Fly Proxy traffic is excluded. Changes need a restart. | No (amd64 only) | ams, arn, cdg, fra, lhr | None |
| **Fly Sprites** (Jan 2026) | 100 GB ext4 on an NVMe cache, synced to object storage. CoW checkpoints in about 1 s (no memory). Fork-at-timestamp (Apr 2026). | Pauses after about 30 s idle. **Warm:** memory kept, 100–500 ms wake (claim). **Cold:** services restart, 1–2 s (claim). Wakes on HTTP. | Idle-driven; tasks ≤1 h, renewable | **One HTTP port (8080)** per URL, private by default. Custom domains undocumented. | **DNS allowlist via API**, read-only in-guest, wildcard support. Raw IPs blocked. | Undocumented | Undocumented | None; TS SDK MIT |
| **E2B** | Pause snapshot kept indefinitely. Volumes in private beta. 10/20 GiB disk. | Memory pause (about 4 s/GiB, claim). `autoResume` on HTTP. | **24 h continuous** on Pro (a pause resets it) | `PORT-id.e2b.app`; custom domain means your own proxy | Domains (SNI/Host, ports 80/443) + CIDR, changeable live | Undocumented | Pro, on request | **Apache-2.0 infra** (Terraform GCP/AWS/Azure); managed BYOC is Enterprise |
| Daytona | Local disk. FUSE-over-S3 volumes "can not be used for… database tables". | Memory pause only for VM sandboxes | Unlimited (auto-stop 0) | Per-port URLs + tokens | Domains + CIDR | ? | us, eu | **Repo archived; core private since June 2026**; last public release AGPL |
| Modal | Volumes, FS snapshots | No pause; memory snapshot alpha (terminates the sandbox) | **24 h** | Tunnels; custom domain on Team ($250/mo) | Domains beta (443) + CIDR | ? | Yes (×1.15–1.75) | None |
| Cloudflare Containers / Sandbox SDK | **Ephemeral disk ≤20 GB**; snapshots beta | Sleep loses memory and disk | Kept alive via a Durable Object | Via your Worker | `allowedHosts`; HTTPS needs TLS MITM | No (amd64 images) | No pinning documented | None |
| Vercel Sandbox | FS-only persistence (GA); Drives beta | Stop restarts processes; "not designed to run continuously" | **24 h**/session | 15 public port URLs | **Best documented**: domains/CIDR, credential brokering, live changes | ? | 5 EU regions | None |
| Northflank | Volumes $0.15/GB-mo | Scale to zero (memory not stated) | Unlimited | Wildcard domains | FQDN/CIDR (documented for BYOC) | ? | Yes | **BYOC with no added fee on PAYG**; Kata microVMs |
| Runloop | Disk | Disk-only suspend | ? | Tunnels | Hostnames | **Yes** | ? | VPC on Enterprise |
| Blaxel | Volumes, standby snapshot | Standby keeps processes, under 25 ms wake (claim) | Unlimited standby | Preview URLs | Firewall "not recommended for production" | ? | lon, fra | Custom |
| Morph, CodeSandbox/Together | Memory snapshots | Pause keeps memory | ? | ? | Undocumented | ? | ? | Pricing not public / pages 403 |
| Render, Railway | Disks/volumes | Render: no exec API. Railway: no pause. | Unlimited | Domains | **None** | ? | Render yes | No |

Sources: [Fly volumes](https://docs.fly.io/volumes/overview), [Fly pricing](https://docs.fly.io/about/pricing), [Fly suspend](https://docs.fly.io/reference/suspend-resume), [Fly autostop](https://docs.fly.io/launch/autostop-autostart), [Fly network policies](https://docs.fly.io/machines/guides-examples/network-policies) (verified directly: rules are "port and protocol objects", "the default for that direction becomes deny all", "do not affect traffic routed through the Fly Proxy", "restart or redeploy… for changes to take effect"), [Fly Machines API limits](https://docs.fly.io/machines/api/working-with-machines-api), [Fly ARM thread](https://community.fly.io/t/fly-io-arm/16587), [Sprites lifecycle](https://docs.fly.io/sprites/concepts/lifecycle), [Sprites networking](https://docs.fly.io/sprites/concepts/networking), [Sprites pricing](https://fly.io/sprites/), [Sprites design](https://fly.io/blog/design-and-implementation/), [E2B pricing](https://e2b.dev/pricing), [E2B persistence](https://docs.e2b.dev/sandbox/persistence), [E2B auto-resume](https://docs.e2b.dev/sandbox/auto-resume), [E2B internet access](https://docs.e2b.dev/sandbox/internet-access), [E2B BYOC](https://docs.e2b.dev/byoc.md), [e2b-dev/infra](https://github.com/e2b-dev/infra), [Daytona repo](https://github.com/daytonaio/daytona), [Daytona volumes](https://www.daytona.io/docs/en/volumes.md), [Modal sandboxes](https://modal.com/docs/guide/sandbox), [Modal snapshots](https://modal.com/docs/guide/sandbox-snapshots), [Cloudflare Containers limits](https://developers.cloudflare.com/containers/platform-details/limits/), [Cloudflare Sandbox outbound](https://developers.cloudflare.com/sandbox/sdk/guides/outbound-traffic/index.md), [Vercel Sandbox pricing](https://vercel.com/docs/vercel-sandbox/pricing), [Vercel firewall](https://vercel.com/docs/sandbox/concepts/firewall), [Vercel persistence](https://vercel.com/docs/sandbox/concepts/persistent-sandboxes), [Northflank sandboxes](https://northflank.com/docs/v1/application/sandboxes/sandboxes-on-northflank-cloud.md), [Northflank BYOC](https://northflank.com/docs/v1/application/sandboxes/sandboxes-in-your-own-cloud.md), [Runloop lifecycle](https://docs.runloop.ai/docs/devboxes/lifecycle), [Runloop arch](https://docs.runloop.ai/docs/devboxes/configuration/devbox-architecture), [Blaxel standby](https://docs.blaxel.ai/knowledge-base/configuration-and-operation/understanding-sandbox-active-vs-standby-states-and-billing.md), [Railway sandboxes](https://docs.railway.com/sandboxes), [Render sandboxes](https://render.com/docs/sandboxes.md), [AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/), [Freestyle pricing](https://www.freestyle.sh/pricing).

### 1.3 Reference monthly cost (estimate)

**Reference workspace (A):** 2 vCPU / 4 GB, active 132 h/month, 20 GB retained all month.
**Overnight variant (B):** an extra 220 h/month with apps up, either at 1 vCPU / 1 GB or at the same size.
**Assumption:** providers that bill only active CPU are taken at 30% utilization while active.

| Provider | A | A + B | Notes |
|---|---|---|---|
| Fly Machines performance-2x | $15.35 | $17.40 (1 GB overnight, needs a restart to resize) – $35.52 (same size) | $0.0917/h; volume $3; stopped rootfs about $0.25. Shared-cpu-2x A is about $7.91 (6.25% CPU baseline). |
| Fly Sprites | $16.80 | about $17 (frozen, wake on HTTP) – $25 | Billed on actual CPU/memory; hot storage about $0.50/GB-month |
| E2B | $21.86 + $150/month org Pro fee | about $22 (paused, autoResume) – $58 | |
| Daytona | $23.04 | $37.69–59.47 | |
| Modal | $31.41 | $52–84 | 24 h cap |
| Cloudflare | $13.80 + $5 | $28.37 | Disk is ephemeral |
| Vercel Sandbox | $22.93 | $33.67–44.40 | |
| Northflank | $11.80 | $17.30–26.47 | |
| Runloop | $41.82 | $71–112 | |

No provider keeps app processes *running* while "paused". The difference is whether a preview request wakes the workspace with memory intact (Sprites warm, E2B, Blaxel, Fly suspend ≤2 GB) or cold (Fly stop, Sprites cold, Runloop). For a 4 GB Fly Machine, "apps keep running while the agent waits overnight" costs about +$20/month at the same size.

### 1.4 Self-managed virtualization and hardware

| Tech | Boundary | Snapshot | Needs KVM | arm64 | Fit | Licence / latest |
|---|---|---|---|---|---|---|
| Firecracker | KVM microVM, minimal devices, jailer | Full; diff snapshots in dev preview; restore needs identical hardware and software | Yes | Yes | Short-lived, fork-heavy; **no virtio-fs**; free page reporting supported | Apache-2.0, v1.17.0 (2026-09-10) |
| **Cloud Hypervisor** | KVM microVM; virtio-fs, hotplug, VFIO | Snapshot/restore, **live migration**, lazy UFFD restore (v52), postcopy (v53) | Yes | Yes | **Long-lived persistent workspaces**; Ubicloud runs it on Hetzner | Apache-2.0/BSD-3, v53 (Jul 2026); CVE-2026-45782 fixed in v52 |
| Kata 4.x | VM per pod | VMM-dependent | Yes | Yes | Kubernetes RuntimeClass; Firecracker in runtime-rs reported unmaintained (2026-10-02) | Apache-2.0, 4.2.0 |
| gVisor | Userspace kernel (not a hardware boundary) | Checkpoint/restore (Modal uses it) | No (systrap) | Yes | KVM-less fallback; slower on syscall/file-heavy work (pnpm/Postgres numbers unpublished) | Apache-2.0, weekly |
| libkrun | KVM/HVF library VMM | Undocumented | Yes | Yes | Guest and VMM **share one security context**: fine for a single-owner device, wrong for multi-tenant hosts | Apache-2.0, 1.19.6 |

**Hardware** (effective price at 70% packing; €1 = $1.15 assumed):

| Option | Effective rate (thread-hour / GB-month) | Comparison with Fly on-demand | Notes |
|---|---|---|---|
| Hetzner AX102-1 | $0.0188/thread-h ($0.0377 with SMT off) and $3.93/GB-month | Fly on-demand is about 1.6× (shared CPU) to 3.1× (performance CPU) the cost | After the **15 June 2026 price rise**: €257.30/month + €129 setup |
| Latitude m4.metal.medium | — | Fly is about 1.1–2.1× | $456/month |
| AWS m7g.metal (arm64) | — | Roughly at parity with Fly on-demand | $1,906/month on-demand |
| AWS nested virtualization on C/M/R 7i/8i | — | — | Intel only; supported on these instance families |
| Hetzner Cloud | — | — | No nested virtualization |
| Hetzner RX arm64 | — | — | Not offered |

Firecracker's production guidance (SMT off, KSM off for tenant separation) halves sellable vCPUs. Per always-on 4 GB workspace (estimate):

| Option | $/month |
|---|---|
| Fly shared-cpu-2x | about $28 |
| Fly performance-2x | about $69 |
| Self-managed AX102, all-in before engineering | about $21–22 |

**Operating-cost limitation:** the per-workspace estimate excludes engineering, on-call coverage and security maintenance. Compare measured total operating costs before choosing self-managed infrastructure.

Sources: [Firecracker releases](https://github.com/firecracker-microvm/firecracker/releases), [snapshot support](https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md), [prod host setup](https://github.com/firecracker-microvm/firecracker/blob/main/docs/prod-host-setup.md), [virtio-fs issue](https://github.com/firecracker-microvm/firecracker/issues/1180), [Ubicloud internals](https://www.ubicloud.com/blog/cloud-virtualization-red-hat-aws-firecracker-and-ubicloud-internals), [Kata 4.0](https://katacontainers.io/blog/release-4-0-0-preview/), [Kata PR 13936](https://github.com/kata-containers/kata-containers/pull/13936), [gVisor platforms](https://gvisor.dev/docs/architecture_guide/platforms/), [libkrun](https://github.com/containers/libkrun), [AWS nested virt](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-nested-virtualization.html), [GCP nested virt](https://docs.cloud.google.com/compute/docs/instances/nested-virtualization/overview), [Hetzner cloud FAQ](https://docs.hetzner.com/cloud/servers/faq/), [Hetzner price adjustment](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/), [AX102](https://www.hetzner.com/dedicated-rootserver/ax102/), [Latitude pricing](https://www.latitude.sh/pricing), [OVH Advance](https://www.ovhcloud.com/en/bare-metal/advance/), [m7g.metal](https://instances.vantage.sh/aws/ec2/m7g.metal), [kubernetes-sigs/agent-sandbox](https://github.com/kubernetes-sigs/agent-sandbox), [GKE Agent Sandbox](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/machine-learning/agent-sandbox), [Hocus on Firecracker](https://hocus.dev/blog/qemu-vs-firecracker/), [Railway data centre](https://blog.railway.com/p/data-center-build-part-one).

### 1.5 What competitors use (public sources)

| Product | Compute / isolation | Persistence | Source |
|---|---|---|---|
| Cursor cloud agents | "Run on AWS, in isolated virtual machines"; egress open by default with allowlist modes; self-hosted machines option | Environment snapshots expire after 90 days inactive | [cursor docs](https://cursor.com/docs/cloud-agent/security-network) |
| OpenAI Codex cloud | "Each cloud task runs in a VM"; proxy egress | VM state recoverable 7 days; Plus 2 vCPU/8 GiB, Pro 4/16 | [cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environments) |
| Claude Code on the web | "Isolated, Anthropic-managed VM" (Ubuntu 24.04 x86_64); security and GitHub proxies keep credentials outside the VM; self-hosted runners in beta | Setup snapshot about 7 days; idle VM pauses | [web docs](https://code.claude.com/docs/en/claude-code-on-the-web), [self-hosted envs](https://code.claude.com/docs/en/self-hosted-environments) |
| Devin | VM "Devbox" per session from an org snapshot; Outposts on customer machines (partners: Namespace, Modal, Daytona, E2B, Cloudflare) | Session changes don't persist back | [Devin env](https://docs.devin.ai/onboard-devin/environment), [Outposts](https://docs.devin.ai/cloud/outposts/overview.md) |
| Replit | NBD block devices backed by GCS in 16 MiB chunks; CoW manifests | Constant-time checkpoints and forks incl. Postgres | [snapshot engine](https://replit.com/blog/inside-replits-snapshot-engine) |
| Lovable | Modal Sandboxes (gVisor) | Peak of 20k concurrent | [Modal case study](https://modal.com/blog/lovable-case-study) |
| Bolt.new | WebContainers in the browser; Bolt Cloud on Netlify + Supabase | — | [Bolt Cloud](https://support.bolt.new/cloud/bolt-cloud.md) |
| v0 | Vercel Sandbox (Firecracker). That v0 itself runs on it is UNVERIFIED. | 30-day snapshots | [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) |
| GitHub Copilot agent | Ephemeral Actions runners + firewall | 59-minute cap | [about coding agent](https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent) |
| Factory, Amp, Warp, Ona | Persistent managed VMs ("Droid Computers", "Orbs"); Warp/Ona self-hosted workers | Pause on idle, resume with services | [Factory](https://docs.factory.com/droid-computers/overview.md), [Amp orbs](https://ampcode.com/manual/orbs), [Ona runners](https://ona.com/docs/ona/runners/overview) |

**Pattern:**
- a VM per session or workspace, with a setup filesystem snapshot;
- pause on idle, keeping files;
- credentials held outside the VM behind a proxy;
- an optional customer-hosted runner (Anthropic, Cursor, Devin, Warp, Ona).

This validates both Veltic Host and the in-guest-agent-plus-external-proxy design.

### 1.6 Recommendation: sandboxes

**Keep Fly Machines as the first managed adapter. Confidence: medium.** Only Fly combines all of these:
- a custom OCI worker image with root and Docker;
- unlimited runtime;
- attached block volumes;
- a private network, so Veltic can run its own preview edge and egress proxy next to workspaces without public ports;
- wildcard certificates, five EU regions and per-second billing;
- the lowest reference cost among full-VM options;
- a plain REST API that maps onto `SandboxDriver`.

Three Fly gaps must be designed around explicitly:
1. **Egress (invariant 7).** Fly policies cannot express destinations. Run the workspace's processes in an unprivileged (rootless) container inside the Machine. `veltic-agent`, running as root in the Machine and outside that container, installs nftables default-deny rules that permit only loopback services and Veltic's egress/credential proxy. This is the same "VM protects host, container separates workspace, egress enforced outside the workspace" model as Veltic Host, so both share code. Docker-in-workspace means rootless Podman/Docker inside the container, or a separate opt-in profile.
2. **Durability (invariant 9).** Volumes are single-host NVMe and snapshots are not a backup:
   - code is durable through WIP commits to the private Git repo after each agent step (section 2);
   - app Postgres through logical dumps or WAL archiving to object storage;
   - transcripts and recordings are copied to object storage;
   - `node_modules` and build outputs are reinstallable cache.
3. **Overnight.** A 4 GB Machine cannot suspend (the limit is 2 GB). The UI must say which option is in force: "apps stay up (billable)", or "workspace sleeps; the preview wakes it in N s and apps restart".

**Comparison set for Phase 0 (replaces Daytona):**
- **Fly Sprites.** Object-backed 100 GB filesystem, warm memory pause with wake-on-HTTP, DNS egress allowlist enforced by the provider, billing on actual use. A single HTTP port is not a blocker, because the edge talks to `veltic-agent` on one port and the agent proxies to loopback ports. Open questions: custom images and Docker, region pinning and residency, SLA, WebSockets, fixed 8 vCPU.
- **E2B.** Provider domain allowlists, memory pause with autoResume, a mature TS SDK, and **Apache-2.0 infrastructure that could double as the customer-cloud target**. Its limits are the 24 h continuous-run cap, the $150/month Pro fee and volumes still in beta.
- **For BYOC:** watch Northflank (Kata in the customer's cloud, no BYOC fee) and `kubernetes-sigs/agent-sandbox` (Apache-2.0).

**Self-manage later: Cloud Hypervisor on Hetzner AX (EU) / Latitude (US). Confidence: medium.** Evaluate it against:
- measured total operating costs and workspace density;
- a hard Fly gap (arm64, memory overcommit, live migration, durable volumes);
- committing to the full self-host compute package.

Build it as "Veltic Host in fleet mode", with Cloud Hypervisor replacing libkrun on multi-tenant hosts. A middle path is AWS C8i/M8i with nested virtualization for customer-cloud.

**Risks:**
- in-VM egress enforcement must withstand a root-capable workspace;
- Fly's region list shrank to 17;
- no arm64 at Fly, so Mac→cloud moves are always cross-architecture;
- Sprites and E2B volumes are young and their prices move (Sprites' rates roughly halved during 2026).

**Phase 0 spike (about 2 weeks, about €300–600 if bare metal is included):** run the same fixture (Vite + API + Postgres, two worktrees, one official harness binary) on Fly performance-2x and shared-2x, Sprites and E2B, in fra. Measure:
- create → ready and stop → ready p50/p95 with N≥50, plus wake-on-request time to a healthy preview;
- egress red-team as root inside the workspace (raw IP, IPv6, DoH, the internal resolver, ICMP, domain fronting);
- volume or host loss followed by a timed restore from Veltic's own backups;
- Vite HMR through the edge, PTY reattach, and idle overnight cost;
- harness auth through the egress proxy (CA trust, proxy variables).

Optionally rent one AX102 to compare Cloud Hypervisor, Firecracker and runsc on pnpm install, pgbench and idle RSS.

---

## 2. Hosted Git with private object isolation

### 2.1 What was verified (local experiments, git 2.55.0, 2026-10-10)
1. **Hidden refs do not protect objects under protocol v2.**
   - Setup: a bare server repo with `uploadpack.hideRefs=refs/private`, `allowTipSHA1InWant=false` and `allowReachableSHA1InWant=false`. Alice's secret commit is reachable only from a hidden ref.
   - Protocol v0: `fetch <sha>` is rejected ("Server does not allow request for unadvertised object").
   - **Protocol v2: the same fetch succeeds and returns the secret file.**
   - Explanation: in `upload-pack.c`, v2's `process_args` → `parse_want` only rejects objects that do not exist and never consults `allow_uor` (`check_non_tip` runs only in the v0 path) ([upload-pack.c](https://raw.githubusercontent.com/git/git/master/upload-pack.c)).
   - The protocol spec says "Wants can be anything and are not limited to advertised objects" (gitprotocol-v2). Protocol v2 is the default for modern clients.
2. **Shared object pools leak by SHA.** Bob's empty repo borrows from a pool through `objects/info/alternates`, and the pool contains Alice's private commit. A v2 `fetch <sha>` from Bob's repo URL returns Alice's commit.
3. **Git's own docs** say namespaces/hidden refs are not read access control: "If you have private data that you need to protect from a malicious peer, your best option is to store it in another repository." They list two attacks: a client creating a ref to a SHA it lacks, and delta leaks via false `have` claims ([gitnamespaces SECURITY](https://git-scm.com/docs/gitnamespaces)). The `uploadpack.allow*SHA1InWant` docs repeat: "it's best to keep private data in a separate repository".
4. **`extensions.preciousObjects=true`** makes `git repack -ad` fail ("cannot delete packs in a precious-objects repo"), and `gc --prune=now` deletes nothing. This protects a repo that others borrow from.

**Conclusion:** isolation equals *which object stores a credential can reach*. Ref filtering, namespaces and hidden refs provide **no** confidentiality.

### 2.2 How the large forges handle shared objects
- **GitHub:** "Repositories in the network share Git data", "Commits pushed to any repository in a network can be accessible from other repositories in that network", and "If you delete a fork, code contributions from that fork can remain accessible to the repository network" ([GHES 3.21 forks](https://docs.github.com/en/enterprise-server@3.21/pull-requests/reference/forks)). Truffle Security named this Cross Fork Object Reference (CFOR): private and deleted fork data is fetchable by hash ([Truffle](https://trufflesecurity.com/blog/anyone-can-access-deleted-and-private-repo-data-github)). So GitHub must never be the backing store for private work. The plan already says so; this is the evidence.
- **GitLab/Gitaly:** object pools are created only for "eligible (non-private, hashed storage, non-forked)" projects; never prune pools ([GitLab dedup](https://docs.gitlab.com/development/git_object_deduplication/)). Issue history: data pushed to a pool's source "should be considered public to everyone with access", and a leak of internal objects through a public fork by SHA ([gitlab#247523](https://gitlab.com/gitlab-org/gitlab/-/work_items/247523), [gitaly#1353](https://gitlab.com/gitlab-org/gitaly/-/work_items/1353)).

### 2.3 Options considered

| Option | Verdict |
|---|---|
| **Per-store bare repos + Smart HTTP (spawned `git upload-pack`/`receive-pack --stateless-rpc` or `git http-backend`) behind Veltic auth** | **Recommended.** Canonical Git, no second permission model, works in the self-host package. |
| Gitaly (gRPC, backups, pools; MIT) | Strong at scale, but expects GitLab's internal API for hook authorization and Praefect for HA. Revisit for scale. |
| Forgejo / Gitea embedded | Second user/permission model to sync. Forgejo is GPL-3.0+ since v9 (current v16.0, 2026-07-16; v17 on 2026-10-15), so redistribution must include source. Forks copy repositories. Rejected. |
| soft-serve | SSH-first with its own ACLs; critical auth bypass fixed in v0.11.3 (Jan 2026). Rejected. |
| go-git / gitoxide / libgit2 as the server | gitoxide's crate status lists "[ ] upload-pack / receive-pack server plumbing" ([crate-status](https://raw.githubusercontent.com/GitoxideLabs/gitoxide/main/crate-status.md)); libgit2 has no server protocol; go-git's server is partial. Use them only as libraries for reads. |
| Cloudflare Artifacts (Git on Durable Objects; beta) | Repo-per-agent with separate read/write tokens, which fits the layout. $0.50/GB-month plus $0.15/1k operations. Open beta adds jurisdiction controls. Workers lock-in and no self-host. Watch as a possible backend for private WIP repos ([blog, 2026-04-16](https://blog.cloudflare.com/artifacts-git-for-agents-beta/)). |
| code.storage (Pierre) | Headless Git API; customers include Lovable, Bolt and Amp. Hot storage $0.005/GB-hour (about $3.60/GB-month), cold $0.0002/GB-hour; managed BYOC; no self-host ([code.storage](https://code.storage/)). Watch. |
| Git on S3/R2 directly (bundles, JGit DFS) | Poor fit for interactive fetch/push latency; use object storage for backups, not serving. |
| GitHub as backend | No (CFOR, above). |

### 2.4 Recommended layout

```text
git/
  published/<account_id>/<repository_id>.git          # project-visible
    config: extensions.preciousObjects=true, receive.fsckObjects=true
    refs/heads/<published branches>                   # protected; written only by gitsvc operations
    refs/veltic/reviews/<review_id>/<n>               # immutable selected snapshots
    refs/veltic/keep/<id>                             # every SHA Postgres references
  private/<account_id>/<owner_user_id>/<workspace_id>/<repository_id>.git   # owner-only
    objects/info/alternates -> published/<account_id>/<repository_id>.git/objects
    refs/heads/*                                      # agent branches
    refs/veltic/wip/<step_seq>                        # WIP commit after each agent step (incl. untracked, unignored)
```

**Rules:**
1. **Borrowing goes one way only:** private → published. A private repo can borrow published objects, which its owner can already read. Never published → private, never a shared pool containing private objects, and never private ↔ private, even for the same owner. Same-owner handoffs copy objects through a control-plane operation authorized by the handoff record.
2. **One private repo per (workspace, repository).** Delete workspace removes the directory and expires its backups, so there is no need to prune objects from a shared store.
3. **Transport is Smart HTTP only.** No SSH, dumb HTTP, `git://` or `upload-archive`.
   - `packages/gitsvc` authorizes a short-lived token scoped to (account, project, owner, workspace, repository, mode). It resolves the repo path server-side from the token, never from URL segments, then spawns `git upload-pack`/`receive-pack --stateless-rpc` with `GIT_PROTOCOL` passed through.
   - Worker tokens grant **read** on the published repo and **read/write** on their own private repo, nothing else. Pushing to published refs is refused for workers.
   - `pre-receive` enforces ref namespaces, `receive.maxInputSize` and object/size quotas.
4. **Every non-Git read path selects the same store as the transport:** file browser, diff, blame, search index, archive download and LFS. Search indexes are per store.
5. **Publication never fetches between stores.** gitsvc builds the snapshot in the published repo from validated selected content:
   - `hash-object -w` the selected blobs;
   - start a temporary index (`GIT_INDEX_FILE`) from the base tree, apply the selection, then `write-tree` and `commit-tree -p <base>`;
   - write ref `refs/veltic/reviews/...`.

   Private history, WIP commits, unrelated files and prompts never enter the published store. The tree SHA is the immutable candidate identifier the plan asks for.
6. **Merge** runs in the published repo with `git merge-tree --write-tree` (no worktree), then a compare-and-swap `git update-ref refs/heads/main <new> <expected-old>`. Checks bind to exact commit and tree SHAs.
7. **Pruning the published store** (rare, for example a secret purge) is an admin operation:
   - rewrite the affected refs;
   - `repack -a -d` borrowers so they stop depending on the purged objects (but note that repack copies borrowed objects they still reference);
   - then clear `preciousObjects` temporarily and prune.

   Document it; it is not routine maintenance.
8. **Storage** is local NVMe/block volumes on gitsvc nodes, sharded by account, with no NFS. Run `git maintenance` (incremental repack, commit-graph) on published repos.

**Backup and restore:**
- **Per repo:** incremental bundles in the gitaly-backup model: a manifest per backup ID plus numbered `NNN.bundle`/`NNN.refs` pairs, with incremental runs chained to a full backup ([gitaly-backup](https://gitlab.com/gitlab-org/gitaly/-/raw/master/doc/gitaly-backup.md)). Store them in versioned object storage with Object Lock.
- **Private bundles** use the published refs as prerequisites, so they stay small; restore published first.
- **Postgres:** PITR via WAL archiving.
- **Ordering rule:** the Git write (objects plus ref CAS) completes *before* the Postgres commit that references it. Every SHA Postgres references has a `refs/veltic/keep/*` ref, so gc never drops it and bundles include it.
- **Restore drill:** restore Postgres to T and Git to at least T, then run `git cat-file --batch-check` over every SHA Postgres references. Missing SHAs become visible reconcile operations, never silent success.

**Confidence:** high on the isolation principle (tested); medium on operational details (cadence, sharding).

**Phase 0 spike (about 1 week):**
- Seed Alice and Bob in one project, harvest Alice's commit, tree and blob SHAs, and from Bob's token try:
  - v0 and v2 fetch-by-SHA;
  - a crafted receive-pack request that creates a ref to Alice's SHA without sending objects;
  - file, diff and blame API reads.
- All must fail.
- Verify that `rev-list --objects base..snapshot` contains only the selected blobs.
- Race two merges on the same expected head.
- Run a full restore drill (bundles + PITR) with the SHA cross-check.
- Measure storage per workspace with alternates, and clone/fetch time into a Fly Machine.

---

## 3. Durable orchestration

**Facts (checked 2026-10-10):**

pg-boss ([repo](https://github.com/timgit/pg-boss), [releases](https://github.com/timgit/pg-boss/releases), [queues](https://pgboss.io/api/queues), [adapters](https://pgboss.io/api/adapters)):
- MIT, v12.37.1 (8 Oct), requires Postgres 13+ and Node 22.12+.
- SKIP LOCKED claiming, cron/RRULE schedules, dead-letter queues, `flow()`, and `key_strict_fifo` (per-key FIFO, so it can serialise per workspace).
- Enqueue inside a Drizzle transaction via `fromDrizzle(tx, sql)`.
- Pitfall: created/retry jobs are deleted after the 14-day `retentionSeconds` default, so never use a far-future job as the record of a deadline.

Graphile Worker ([pro](https://worker.graphile.org/docs/pro)):
- MIT, v0.18.0.
- Without Pro, a crashed worker's jobs stay locked for up to 4 h. Pro is $100/month and "not to be distributed".

Absurd ([repo](https://github.com/earendil-works/absurd), [post](https://lucumr.pocoo.org/2026/4/4/absurd-in-production/)):
- Apache-2.0, a single SQL file, step checkpoints.
- Calls itself "an experiment in durability"; no fencing and no scheduler.

DBOS Transact TS ([repo](https://github.com/dbos-inc/dbos-transact-ts), [upgrades](https://docs.dbos.dev/typescript/tutorials/upgrading-workflows), [pricing](https://www.dbos.dev/pricing)):
- MIT, Postgres-only, v5.2 (29 Sep).
- `send`/`recv`, durable sleep, queues.
- Deterministic workflows; recovers only workflows whose app version matches.
- Conductor is proprietary: Pro $99/month, Teams $499/month.

Temporal ([license](https://github.com/temporalio/temporal/blob/main/LICENSE), [persistence](https://docs.temporal.io/temporal-service/persistence), [limits](https://docs.temporal.io/cloud/limits), [pricing](https://temporal.io/pricing)):
- MIT server; Postgres 13–16 persistence; TS SDK v1.24.0.
- 51,200 events / 50 MB per workflow history.
- Patching or Auto-Upgrade needed for long waits.
- Cloud $25–50 per million actions; Business from $500/month.

Restate ([LICENSE](https://github.com/restatedev/restate/blob/main/LICENSE), [server](https://docs.restate.dev/server/overview.md)):
- **BSL 1.1**, with a use grant that excludes a "Public Restate Platform Service"; Apache-2.0 after 4 years.
- Single binary with its own log and RocksDB, plus S3 for HA, so a **second durable store** outside Postgres.
- Old deployments must be kept until invocations finish.

Inngest ([LICENSE](https://github.com/inngest/inngest/blob/main/LICENSE.md), [self-hosting](https://www.inngest.com/docs/self-hosting)):
- **SSPL**; self-host start is Beta.

Hatchet ([repo](https://github.com/hatchet-dev/hatchet)):
- MIT; Postgres with optional RabbitMQ; deterministic durable tasks.

Trigger.dev v4 ([self-host](https://trigger.dev/docs/self-hosting/docker)):
- Apache-2.0.
- Self-host needs Postgres, Redis, ClickHouse, S3 and a registry, and has "No checkpoint support".

Cloudflare Workflows ([limits](https://developers.cloudflare.com/workflows/reference/limits/)):
- `waitForEvent` up to 365 days; no self-host.

Vercel Workflow ([Postgres World](https://workflow-sdk.dev/worlds/postgres)):
- Its Postgres World is "a reference implementation… not optimized for scale, speed, or security".

**Recommendation: keep the Postgres ledger and reconcilers, with pg-boss as the job substrate. Confidence: medium-high.**
- The expected-revision CAS, the operation insert and the outbox insert commit in **one** Drizzle transaction. Every external engine still needs an outbox to start reliably.
- Controller-style desired-vs-observed reconciliation is level-triggered state, not workflow history.
- Waits of days are cheapest as rows, and long waits make Temporal patching and DBOS/Restate version pinning harder.
- Self-host stays Postgres-only, with consistent backups.

**Concrete pattern:**
- **`operations`**:
  - columns: idempotency key + request hash (unique per account/actor), `expected_revision`, `target_generation`, status (pending, running, waiting, succeeded, failed, cancelled, superseded), attempt and `next_attempt_at`, lease owner + expiry + **fence** bigint, `revocation_generation`;
  - **`operation_steps`**: one per repository in a multi-repo merge, with `expected_head`/`result_head` CAS so a retried step that already landed reads as succeeded.
- **Resource rows** (for example `workspace_runtime`):
  - columns: desired/observed state and generation, `provider_ref`, `revision`, `reconcile_after`, `no_progress_count`;
  - mutations use `UPDATE … WHERE revision=$expected` (zero rows means 409);
  - an operation succeeds only when `observed_generation >= target_generation`.
- **Reconcile loop:**
  - claim with `FOR UPDATE SKIP LOCKED`, bump the fence, and commit immediately; never hold a transaction across a provider call;
  - observe, then act idempotently. Fly create has no idempotency key, so name Machines by (workspace, generation) and adopt an existing one before creating;
  - write back `WHERE fence=$mine`;
  - `pg_notify` is only a wake-up hint (it needs a session connection, not PgBouncer transaction pooling), and polling is authoritative;
  - all times come from DB time (`clock_timestamp()`).
- **"Waiting for user" is a row, not a sleeping workflow.**
  - Question: insert `agent_questions(open, options, expires_at, revision)`, set the session to `waiting_for_user`, write a push outbox entry, and let the idle policy stop compute.
  - Answer: CAS `open → answered` (zero rows means superseded or expired; show current state), insert operation `agent.resume_turn` keyed by the question id, and bump desired runtime to running.
  - The reconciler starts compute; the bridge resumes the harness session.
- **Other tables:**
  - `webhook_deliveries`, unique on (provider, delivery_id);
  - `automation_runs`, unique on (automation_id, scheduled_for) and on (automation_id, source_event_id);
  - budget reservations as one conditional UPDATE (section 5).
- **Pitfalls:**
  - helpers that use the global `db` instead of `tx` (require a `Tx` type);
  - bigserial commit order versus cursor order (use a per-stream counter or the xmin watermark);
  - queue-table bloat;
  - token and PTY streams never go into operation rows.

**Adopt an engine** (DBOS first; Temporal if self-host stops mattering for orchestration) when any of these holds:
- more than about 10 branching or compensating workflows;
- heavy fan-out/fan-in;
- sustained load above 500–1,000 transitions/s;
- two or more framework-caused incidents per quarter.

**Cost (estimate):**
- Postgres-native: about $20–60/month of headroom, plus 3–5 engineer-weeks for the framework.
- Temporal Cloud: $250–500+/month at about 10M transitions/month.

**Phase 0 spike (about 2 weeks):** build `packages/ops` with a fault-injecting mock `SandboxDriver`. Inject latency, crash-after-create (ghost machines) and duplicate/5xx responses, run 3 workers under `kill -9`, restart Postgres, and do 1,000 chaos iterations. Pass criteria:
- no duplicate machine per (workspace, generation);
- no operation reads succeeded before convergence;
- stale fences are rejected;
- a 3-repo merge with one failure recovers without overwriting a moved base;
- 100 replays of a webhook produce one effect;
- 50 concurrent reservations never overshoot a cap;
- an answer 3 days later resumes the turn with compute stopped in between.

---

## 4. Agent harness integration

### 4.1 Facts (checked 2026-10-10)

**Claude Code** ([headless](https://code.claude.com/docs/en/headless), [TS SDK ref](https://code.claude.com/docs/en/agent-sdk/typescript), [user input](https://code.claude.com/docs/en/agent-sdk/user-input), [sessions](https://code.claude.com/docs/en/agent-sdk/sessions), [authentication](https://code.claude.com/docs/en/authentication), [MCP](https://code.claude.com/docs/en/mcp))
- **Headless invocation:** `claude -p --input-format stream-json --output-format stream-json --verbose`.
- **Events:**
  - `system/init`, assistant/user content blocks, `stream_event`, `system/api_retry`, `permission_denied`, hook events;
  - `result` with `usage`, `modelUsage`, and `total_cost_usd` (a client-side estimate);
  - SDK extras: `rate_limit_event {status, resetsAt, utilization}`, `session_state_changed` and `accountInfo().subscriptionType`.
- **Approvals:** `canUseTool` (allow with edited input, or deny); `--permission-prompt-tool`; a `PreToolUse` hook `defer` lets the process exit and resume later.
- **Questions:** `AskUserQuestion`, with 1–4 questions and 2–4 options.
- **Resume:** `--resume <id|path>`, `--fork-session`. Transcripts live at `~/.claude/projects/<encoded-cwd>/<id>.jsonl`.
- **Agent SDK:** "a library that runs the Claude Code binary". Bundles the native binary; `pathToClaudeCodeExecutable` and `spawnClaudeCodeProcess` let it run "in VMs, containers, or remote environments".
- **Auth:**
  - `/login` is unavailable in `-p`;
  - `claude auth login` supports paste-code login when the localhost callback is unreachable;
  - `--bare` ignores OAuth.
- **Caution:** without `--bare`, `-p` runs the repo's hooks and `.mcp.json` servers without a trust dialog.

**Codex** ([app-server](https://learn.chatgpt.com/docs/app-server), [auth](https://learn.chatgpt.com/docs/auth), [SIWC](https://learn.chatgpt.com/docs/sign-in-with-chatgpt), [SIWC token sharing](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server), [sandboxing](https://learn.chatgpt.com/docs/sandboxing), [non-interactive](https://learn.chatgpt.com/docs/non-interactive-mode))
- **Status:** "The app-server command and WebSocket transport are experimental and aren't supported for production workloads", even though SIWC partners are pointed at it.
- **Protocol:** JSON-RPC over stdio JSONL with a thread → turn → item model.
  - Turn methods: `turn/start`, `turn/steer`, `turn/interrupt`.
  - Approvals: command and file approval requests (accept, acceptForSession, decline, cancel, execpolicy amendment).
  - Questions: `item/tool/requestUserInput` (experimental).
  - Quota: `account/rateLimits/read` (usedPercent, resetsAt, planType, credits).
- **Login:** `account/login/start` with `chatgptDeviceCode`. Device auth must be enabled in the user's ChatGPT settings.
- **SIWC:** client IDs are for "a select group of commercial partners" (waitlist). Host-specific attribution and revocation for transferred sessions are "not yet available".
- **SDK and exec:** the TS Codex SDK wraps `codex exec`, which has no interactive approvals.
- **Sandbox:** the Linux sandbox uses `bwrap` and needs unprivileged user namespaces (spike inside the VM).
- **Licence:** Apache-2.0.

**GitHub Copilot** ([copilot-sdk](https://github.com/github/copilot-sdk), [multi-tenancy](https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup/multi-tenancy), [usage](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing), [ACP server](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server), [CLI licence](https://github.com/github/copilot-cli/blob/main/LICENSE.md))
- **SDK:** MIT, GA, multi-language; JSON-RPC to the CLI runtime.
- **Approvals and questions:** `onPermissionRequest` (7 result kinds), `onUserInputRequest`, elicitation.
- **Usage:** `assistant.usage` and `account.getQuota`.
- **Isolation:** "isolated CLI per user" is the strongest pattern.
- **ACP:** `copilot --acp` is in public preview.
- **Licence:** the CLI may be redistributed unmodified inside an app that adds substantial functionality.

**Cursor** ([headless](https://cursor.com/docs/cli/headless), [output format](https://cursor.com/docs/cli/reference/output-format), [ACP](https://cursor.com/docs/cli/acp), [SDK](https://cursor.com/docs/api/sdk/typescript))
- **`-p` stream-json:** has no usage fields and no approval round-trip.
- **`agent acp` (best surface):** `session/request_permission` plus extensions `cursor/ask_question`, `cursor/create_plan` and `cursor/update_todos`. MCP comes only from `.cursor/mcp.json`.

**ACP** ([repo](https://github.com/agentclientprotocol/agent-client-protocol), [schema](https://agentclientprotocol.com/protocol/schema), [RFDs](https://agentclientprotocol.com/rfds/updates), [agents](https://agentclientprotocol.com/get-started/agents))
- **Basics:** Apache-2.0; protocol version 1; TS SDK `@agentclientprotocol/sdk`.
- **Coverage:** `session/new|load|resume|list|prompt|cancel`, `request_permission`, `session/update` (message/thought chunks, tool_call/update with diff and terminal content, plan, `usage_update`), `fs/*`, `terminal/*`, `elicitation/create`.
- **Remote transport:** Streamable HTTP/WebSocket is still a **draft RFD**.
- **No concept of** quota or rate limits.
- **Adoption:**
  - Native: Cursor, Copilot (preview), Gemini CLI, OpenCode, Goose, Kiro CLI, Junie, Qwen Code, Mistral Vibe, Cline, Factory Droid, OpenHands.
  - Adapters: Claude (claude-agent-acp wraps the Agent SDK) and Codex (codex-acp wraps app-server).
  - Not listed: Grok.

**MCP** ([2026-07-28 revision](https://blog.modelcontextprotocol.io/posts/2026-07-28/))
- **Current revision 2026-07-28:** stateless (no `initialize`, no `Mcp-Session-Id`).
- **Multi Round-Trip Requests** replace server-initiated elicitation and sampling; tasks became a poll-based extension; DCR deprecated in favour of CIMD.
- **Harness support:** all harnesses accept static bearer headers from env or a helper.
- **Elicitation:** support varies by harness.

### 4.2 Recommended adapter architecture (confidence: medium-high)

**Harness bridge.** A per-owner harness bridge (TypeScript, so it can use the official SDKs) runs inside each workspace VM as a child of `veltic-agent`. It spawns harnesses over stdio, normalizes events, and streams them outbound with monotonic sequence numbers. Pending approvals and questions persist server-side. **Diffs come from Veltic's own worktree comparison**; harness diffs are only for live display.

**Tier 1 (native):**
- **Codex app-server:**
  - stable surface only, opting in to individual experimental methods;
  - pinned version, with the `generate-ts` schema checked in;
  - device-code login, then SIWC token injection once Veltic is an approved partner;
  - keep injected tokens out of agent shell environments.
- **Claude Code:**
  - **API key / 3P path:** the TS Agent SDK pointed at the installed unmodified binary.
  - **Subscription path:** the user signs in with `claude auth login` in their *own* PTY, and Veltic never reads `.credentials.json`. Interactive Claude Code in the PTY, structured through hooks and transcript tailing, is the safe default *until Anthropic confirms in writing* that headless `-p` / Agent SDK driving is acceptable with a subscription login. See 4.4.
- **Copilot SDK:** one CLI runtime per owner VM, per-session token provider, dedicated low-permission GitHub App.

**Tier 2 (generic ACP):** Cursor (`agent acp`), Gemini, OpenCode, Goose, Kiro, Vibe and similar via `@agentclientprotocol/sdk`, mapping `_`-prefixed and `cursor/*` extensions.

**Veltic tools: one MCP server.** `veltic-mcp` is a stdio shim that every harness can launch. It talks to the bridge over a unix socket with a short-lived token bound to (account, owner, workspace, agent session), and re-checks membership and ownership on every call.
- **Tools:** `ask_user`, `report_progress`, `request_handoff`, `publish_review_snapshot`, `get_task_context`.
- **`ask_user` is non-blocking:** it records the question, the turn ends, and the answer arrives as the next user message. This avoids Codex's 60 s tool timeout, Claude's 2-minute backgrounding and process restarts.
- Support MCP 2025-11-25 and 2026-07-28. Do not depend on elicitation or tasks.

**Normalized event model** (ACP `session/update` plus Veltic additions):
- **Envelope:** `{seq, sessionKey, turnId, itemId, parentItemId, kind, payload, nativeType, fidelity: exact|derived|estimated, observedAt}`.
- **Kinds:**
  - `message.delta`, `thought.delta` (private, optional), `plan.updated`;
  - `tool.started|updated|completed`;
  - `approval.requested|resolved`: the ACP four options plus native extras;
  - `question.asked|answered`;
  - `turn.completed`, `session.state`;
  - `usage.observed` and `quota.observed` (source plus observation time).
- **Lossy spots:**
  - ACP has no quota;
  - Claude cost is an estimate;
  - Cursor `-p` has no usage;
  - rich approval options (edited input, policy amendments) survive only as native extras.

**Session resume.** Keep harness home directories (`~/.claude`, `~/.codex`, `COPILOT_HOME`) on the owner's durable volume at a **stable mount path and cwd**, because Claude encodes the cwd into directory names. Treat a move as a volume and transcript move. Exclude credential files from Veltic backups.

### 4.3 Phase 0 spike
Inside one Fly Machine:
- **Codex:** device-code login through the Veltic UI, browser approvals, rate-limit read, bridge kill followed by `thread/resume`, and `bwrap` vs danger-full-access.
- **Claude (API key):** Agent SDK with `canUseTool`, `AskUserQuestion`, `rate_limit_event`, interrupt and resume.
- **Claude (subscription):** PTY login.
- **Cursor and Gemini:** via ACP.
- **`veltic-mcp`:** non-blocking `ask_user` in every harness.
- **Fixtures:** record raw transcripts as fixtures, then golden-test the normalized events and a `MODEL_MODE=mock` replay adapter.

**Gate:** reconnect with no duplicate or missing events; a pending approval survives a browser reconnect; a bridge crash reads as failed, not successful.

### 4.4 Policy interpretation recorded on 2026-10-10

The [Anthropic legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance) was read on 2026-10-10. The research summarized it as requiring Commercial Terms for hosted use, an unmodified binary with its authentication methods intact, and end-user authentication through supported credentials. It distinguished a user's sign-in to the hosted official binary from a third-party app offering Claude.ai login. These summaries retain the basis for the design recommendations; they are not a current legal determination.

Design recommendations from that reading:
1. **Veltic-billed ("Veltic AI") usage must not run Claude models through the Claude Code binary**, including via the Agent SDK. Veltic-billed Claude runs only in Veltic's own API agent, calling the Messages API through the gateway. Whether Veltic-billed *non-Claude* models may run in the Claude Code binary via `ANTHROPIC_BASE_URL` is undocumented; do not rely on it.
2. **Claude Code using the developer's own credential should call the provider directly** (Anthropic, Bedrock, Vertex or Foundry, on the egress allowlist), not through Veltic's gateway. The research interpreted an additional metering proxy as a possible policy risk. The coordinator meters these runs from harness-reported usage (labelled estimates), as it already does for subscriptions. This proposed a change to the invariant as it stood on the research date. The current invariant in `AGENTS.md` separates Veltic's own agents from official harness provider paths.
3. **Do not use managed settings that restrict providers or auth methods** (for example `allowedProviders`) for hosted Claude Code; the dated reading treated these as restrictions on built-in authentication. The gateway research proposed this setting; it is rejected here.
4. **Headless driving with a subscription:** the reviewed CLI and Agent SDK documentation left ambiguity about this use. The research recommended obtaining confirmation before shipping subscription-backed headless runs.

Other policy points:
- **Codex:** app-server is officially experimental, and SIWC is partner-gated. The plan's "Veltic completes registration before Codex runs on Veltic Cloud" stands.
- **OpenRouter:** the [terms](https://openrouter.ai/terms) reviewed on 2026-10-10 included resale and competing-service restrictions in §7(4). This note did not establish whether Veltic-billed usage qualified; it recommended confirmation.

---

## 5. Model gateway

### 5.1 Facts (checked 2026-10-10)

**OpenRouter** ([pricing](https://openrouter.ai/pricing), [provider routing](https://openrouter.ai/docs/features/provider-routing), [ZDR](https://openrouter.ai/docs/features/zdr), [usage accounting](https://openrouter.ai/docs/use-cases/usage-accounting), [generation](https://openrouter.ai/docs/api/api-reference/generations/get-generation), [messages](https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-a-message.md), [responses](https://openrouter.ai/docs/api/reference/responses/overview), [caching](https://openrouter.ai/docs/features/prompt-caching), [keys](https://openrouter.ai/docs/features/provisioning-api-keys), [streaming](https://openrouter.ai/docs/api/reference/streaming.md), [Feb 2026 outages](https://openrouter.ai/blog/announcements/openrouter-outages-on-february-17-and-19-2026/))
- **Fees:** 5.5% on credit purchases (Business 8%, adding EU/US in-region routing and a DPA). BYOK is free up to $25k/month, then 5%.
- **Fallbacks:** a `models` array or a Messages `fallbacks` field switches models; the gateway must strip both.
- **ZDR:** Claude ZDR only on Bedrock/Vertex, GPT ZDR only on Azure.
- **Usage:** arrives in the final SSE chunk with cached, cache-write and reasoning tokens plus `cost`. `/generation` gives `total_cost`, `cancelled` and `native_tokens_*`.
- **API shapes:** native `/api/v1/messages` (`cache_control`, cache usage fields) and stateless `/api/v1/responses` (`store`/`previous_response_id` return 400).
- **Sticky routing (verified directly):**
  - `session_id` or `x-session-id` becomes the sticky key;
  - it expires after 10 minutes idle;
  - "Setting `provider.order` skips sticky routing… your explicit ordering takes priority".
- **Cancellation:** aborting a stream does **not** stop billing on Bedrock, Vertex, Groq or Mistral.
- **Per-key limits:** these exist, but the latency page says balances are cached and refreshed more aggressively near limits, so they are a backstop, not a hard cap.
- **Outages:** about 35–38 minutes each on Feb 17 and 19, 2026.

**Claude Code gateway contract** ([llm-gateway-protocol](https://code.claude.com/docs/en/llm-gateway-protocol)):
- `/v1/messages`;
- pass `anthropic-beta` and `anthropic-version` through verbatim;
- no buffering;
- forward error bodies unmodified, since retries match on their wording;
- `x-claude-code-session-id` header.

This applies only where Veltic legitimately sits in the path (see 4.4).

**Alternatives:**

| Option | Licence / footprint | Budgets / reservations | Other notes |
|---|---|---|---|
| LiteLLM | MIT plus an `enterprise/` directory | Pre-dispatch reservations need Redis and fail open by default | **PyPI 1.82.7/1.82.8 credential stealer (2026-03-24)**; 17+ advisories in 2026 including critical SQLi and auth bypass |
| Portkey | MIT | Budgets are Enterprise-only and immutable | — |
| Cloudflare AI Gateway | SaaS | Spend limits "can briefly exceed" | Account-scoped tokens; 5% Unified Billing fee |
| Vercel AI Gateway | SaaS | **Soft cap** | 0% markup; first-party Anthropic/OpenAI ZDR; failed BYOK falls back to paid credits; terms forbid service-bureau use |
| Helicone | — | — | Maintenance mode under Mintlify (2026-03-03) |
| TensorZero | — | — | "No longer maintained" |
| Bifrost | Open-source edition single-node | Post-hoc budgets | Blocks `anthropic-beta` by default |
| Kong | Enterprise | Post-hoc | — |

Sources: [LiteLLM security update](https://docs.litellm.ai/blog/security-update-march-2026), [LiteLLM advisories](https://github.com/BerriAI/litellm/security/advisories), [Cloudflare spend limits](https://developers.cloudflare.com/ai-gateway/features/spend-limits/), [Vercel budgets](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets), [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok), [Helicone](https://www.helicone.ai/blog/joining-mintlify), [TensorZero](https://www.tensorzero.com/), [Bifrost budgets](https://docs.getbifrost.ai/features/governance/budget-and-limits).

### 5.2 Recommendation: keep the own gateway with OpenRouter upstream

Confidence: **high** that metering belongs in Veltic, **medium** on OpenRouter as the long-term upstream.

No off-the-shelf data plane offers concurrency-safe reservations by default, and each would add a second key and budget store. OpenRouter already speaks all three API shapes, so `packages/gateway` can be a **same-shape passthrough**: authenticate, check policy, reserve, forward the original bytes with only `model` and a `provider` block changed, then tee the SSE stream for usage. Run it as its own Fastify process (undici + eventsource-parser) so long streams are isolated from `apps/api`.

**Corrections to §6.1:**
- Pin with `provider.only: [one]`, `allow_fallbacks: false` and quantization, not `order`.
- Send `session_id` for caching.
- Strip `models` and `fallbacks`.
- Add a **direct Anthropic adapter early**: OpenRouter's ZDR Claude routes are Bedrock/Vertex only, which lack some betas and can't be cancelled.
- Keep Vercel AI Gateway as a candidate second upstream for first-party ZDR, subject to its terms.

**Reservation algorithm.** Store amounts as bigint nano-USD.
1. **Estimate:** `R = input_estimate × worst input price (cache-write when cache_control is present) + max_tokens × output price (+ tool allowance)`.
2. **Reserve** in one transaction, locking scopes in id order:

   ```sql
   WITH s AS (SELECT id FROM budget_scope WHERE id = ANY($ids) ORDER BY id FOR UPDATE)
   UPDATE budget_scope b SET reserved_n = b.reserved_n + $R
   FROM s WHERE b.id = s.id AND b.spent_n + b.reserved_n + $R <= b.limit_n
   RETURNING b.id;
   ```

   If fewer rows come back than there are scopes, roll back and pause the agent with a visible reason. Otherwise commit before dispatch.
3. **Settle** exactly once from provider usage, summing `usage.iterations` where present and pricing cache read/write separately. Overage from a wrong estimate pauses the agent and raises an alert.
4. **Interrupted streams:**
   - on non-cancellable routes, keep reading to capture usage;
   - if final usage never arrives, set state `reconciling` and poll `/generation`, then charge the reservation after a deadline;
   - a sweeper reclaims expired leases.
5. **Reconcile daily** against OpenRouter generations and balance; alert on drift above 0.5%.

**Cost (estimate):**
- OpenRouter fees at $10k / $50k / $200k of monthly Veltic-billed inference: $550 / $2,750 / $11,000.
- Gateway infrastructure: about $50–150/month.
- Build effort: 4–6 engineer-weeks.

**Phase 0 spike (1–2 weeks):**
- Veltic's own agent (AI SDK) and Codex (`wire_api="responses"`) go through the gateway to OpenRouter. Check that cached and reasoning tokens are metered within 1% of `usage.cost` and `/generation`.
- In `MODEL_MODE=mock`, 200 concurrent calls against a $1 cap never overshoot.
- Kill streams on cancellable and non-cancellable routes.
- Gateway hop p99 under 5 ms.
- Get OpenRouter's written answer on §7(4).
- Claude Code via the gateway is tested only for the API-key-owned-by-the-user case, and only after Anthropic confirms (4.4).

---

## 6. Terminals and file sync

**Facts (checked 2026-10-10; npm, crates.io and GitHub metadata):**

| Component | Facts |
|---|---|
| node-pty | 1.1.0 stable ships prebuilt binaries only for darwin and win32; 1.2.0-beta adds Linux |
| `@replit/ruspty` | 3.7.1; what Replit runs in production |
| `pty-process` | 0.5.3, MIT, Unix + tokio |
| `portable-pty` | 0.9.0 (Feb 2025) |
| tmux | 3.8; control mode has flow control |
| zellij | 0.45.1; its web client brings its own auth |
| shpool | 0.11.5; one client per session |
| ttyd / gotty | One command per server |

How others keep sessions alive:
- **Coder:** reconnecting PTY via `screen` or a 64 KiB ring buffer; sessions do not survive an agent restart.
- **E2B:** byte-offset replay is still a draft PR.
- **VS Code:** pty-host with an `@xterm/headless` serializer.
- **Replit:** pid2 + ruspty + xterm-headless; explicitly rejected tmux.

Browser and recording:
- **xterm.js 6.0.0** (canvas renderer removed; WebGL addon 0.19.0); app-level ACK flow control is recommended. ghostty-web 0.4.0 is pre-1.0.
- **asciicast v3:** delta intervals; event codes o/i/r/m/x.
- **Licences:** the asciinema CLI is GPL-3.0 (v3.2.1); asciinema-player is Apache-2.0 (3.17.0).

File watching and git status:
- **Watchers:** Rust `notify` 8.2.0 (CC0) with the `ignore` crate; Go fsnotify (no recursive watching); @parcel/watcher 2.6.0; chokidar 5 (ESM).
- **inotify:** `max_user_watches` now scales with RAM.
- **git:** `fsmonitor--daemon` lists Linux; `core.untrackedCache` must be tested per filesystem.

Sources: [node-pty](https://github.com/microsoft/node-pty/releases), [Coder reconnectingpty](https://github.com/coder/coder/tree/main/agent/reconnectingpty), [E2B PTY](https://docs.e2b.dev/sandbox/pty), [E2B PR 1887](https://github.com/e2b-dev/E2B/pull/1887), [Replit shell2](https://replit.com/blog/shell2), [tmux control mode](https://github.com/tmux/tmux/wiki/Control-Mode), [zellij web](https://zellij.dev/documentation/web-client.html), [xterm.js releases](https://github.com/xtermjs/xterm.js/releases), [xterm flow control](https://xtermjs.org/docs/guides/flowcontrol/), [ghostty-web](https://github.com/coder/ghostty-web), [asciicast v3](https://docs.asciinema.org/manual/asciicast/v3/), [notify](https://github.com/notify-rs/notify), [fsnotify](https://github.com/fsnotify/fsnotify), [@parcel/watcher](https://github.com/parcel-bundler/watcher), [git fsmonitor](https://git-scm.com/docs/git-fsmonitor--daemon), [inotify default commit](https://github.com/torvalds/linux/commit/92890123749bafc317bbfacbe0a62ce08d78efb7).

**Recommendation: PTYs in the in-guest Rust `veltic-agent`. Confidence: medium-high.**
- **PTY state:** spawn with `pty-process`. Each PTY keeps:
  - a 1–4 MiB ring with absolute byte offsets;
  - a headless VT emulator (`avt` or `alacritty_terminal`) for snapshots;
  - an asciicast writer.
- **Reattach:** the client sends `ATTACH{term, last_offset}` and gets either the missing bytes or a VT snapshot followed by live output.
- **Surviving agent restarts:** a minimal **pty-holder** process (same binary) owns the PTY masters and state, and the network-facing agent talks to it over a unix socket. Later, add fd handoff (SCM_RIGHTS) for upgrades. tmux is only an opt-in user tool.
- **Compute stop:** PTYs die; show the recording and offer to revive the terminal with the same cwd and command.
- **Protocol:**
  - one raw WebSocket per browser tab, with binary frames `[varint channel][type][payload]` (OPEN with ro/rw mode, DATA, ACK, RESIZE, SNAPSHOT, CLOSE);
  - **credit-based flow control** of about 256 KiB per channel, ACKed after xterm's write callback;
  - slow read-only viewers never throttle the PTY; they resnapshot instead;
  - only the writer resizes;
  - agent ↔ edge uses one QUIC stream per channel over iroh, or the same framing over WS/yamux as a fallback.
- **Revocation:** a generation bump closes channels at both relay and agent; ro channels drop input frames at both.
- **Browser:** xterm.js 6 + WebGL; ghostty-web later.
- **Recording:** the agent writes asciicast v3 itself (never embed the GPL CLI). Record only o/r/m/x; never `i`, which captures passwords.
  - Segments every 30 s or 512 KiB, zstd-compressed, stored at `account/owner/workspace/terminal/seq` in object storage, indexed in Postgres.
  - On stop, write a final VT snapshot so stopped-workspace playback needs no compute.
  - Apply an exact-match redaction of known workspace secrets with a sliding window. Recordings are as sensitive as the live terminal and get 7–30 day retention.
  - Storage at R2's $0.015/GB-month is about $0.015 per developer per month at 1 GB.
- **Files:**
  - `notify` + `ignore` per worktree, debounced 75 ms trailing / 500 ms max, with RESYNC on overflow;
  - tree deltas only for subscribed directories;
  - `git status --porcelain=v2 -z` debounced (≥300 ms, ≤1/s) with `untrackedCache` and `fsmonitor`;
  - diffs on demand.

**Phase 0 spike:**
- `yes` flood → Ctrl-C under 200 ms;
- browser kill with delta and snapshot reattach;
- live revoke of a ro viewer;
- agent restart with the holder surviving;
- record Claude Code, `npm i` and `vite` sessions for bytes/minute;
- play back with the Machine stopped;
- redact a secret split across two chunks;
- 100k-file monorepo × 3 worktrees for watch count and `git status` latency.

---

## 7. Preview routing and edge

**Facts (checked 2026-10-10):**

Same-site exposure:
- Subdomains of one registrable domain are **same-site** ([web.dev](https://web.dev/articles/same-site-same-origin)). Without a PSL entry, `x.preview.veltic.dev` is same-site with `app.veltic.dev`:
  - SameSite stops protecting against CSRF;
  - previews can toss `Domain=veltic.dev` cookies (only `__Host-` cookies are immune).

The Public Suffix List ([list](https://publicsuffix.org/list/public_suffix_list.dat), [guidelines](https://github.com/publicsuffix/list/wiki/Guidelines)):
- **Listed:** vercel.app, netlify.app, github.io, csb.app, replit.dev, ngrok-free.app, e2b.app, fly.dev, sprites.app, pages.dev, lovable.app.
- **Not listed:** app.github.dev and webcontainer.io.
- **Process:** a `_psl` TXT record, more than 2 years of registration, **no review SLA**, and browsers pick changes up slowly.

Browser and cookie behaviour:
- Chrome keeps third-party cookies by user choice and retained CHIPS and FedCM ([Privacy Sandbox update](https://privacysandbox.google.com/blog/update-on-plans-for-privacy-sandbox-technologies)).
- Safari blocks third-party cookies ([WebKit](https://webkit.org/tracking-prevention/)).
- Vite enforces `server.allowedHosts` ([Vite](https://vite.dev/config/server-options)).

Proxy options:

| Option | Facts |
|---|---|
| Pingora | 0.9.0, Apache-2.0, pre-1.0 |
| Caddy | On-demand TLS needs an `ask` endpoint; WebSockets close on config reload unless `stream_close_delay` is set ([Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)) |
| Traefik | HTTP provider polls every 5 s |
| Cloudflare Workers / Durable Objects | WebSockets are cut on deploys; cannot reach Fly 6PN or iroh. Cloudflare for SaaS wildcard hostnames are Enterprise-only. |
| `fly-replay` | Takes the edge out of the data path, so it can't close sockets; bodies over 1 MB can't be replayed ([Fly dynamic routing](https://docs.fly.io/networking/dynamic-request-routing)) |

**Recommendation: change the domain layout. Confidence: high.**

**Domain:**
- Use a **separate registrable domain** for previews (name to choose; availability UNVERIFIED) and **file a PSL request in Phase 0**. Security must not depend on the PSL entry landing.
- The app keeps `__Host-` host-only cookies.
- Hostnames are `<≥128-bit base32 id>.<previewdomain>` (first-level labels), with one host per workspace preview group and declared path routes (`/` → vite, `/api` → API), keeping frontend and API same-origin.
- This needs one wildcard certificate (Fly charges $1/month); never issue certificates per preview.

**Edge:** a Rust proxy (Pingora, or hyper/axum as fallback) on Fly in 2 regions.
- A routing table maps preview id → current placement and generation:
  - **Fly sandboxes:** proxy over 6PN to `veltic-agent`;
  - **devices:** open an iroh QUIC stream to the daemon, which dials only declared loopback ports.
- **On a move:** bump the generation, close sockets (HMR reconnects on its own), and return 503 with `Retry-After` during the switch.

**Handshake:**
1. The control plane mints an Ed25519 token `{aud: exact host, grant_id, ws, route_set, gen, mode, jti, exp: 60 s}`.
2. A top-level auto-POST sends it to `/__veltic/auth` on the preview host.
3. The edge sets `__Host-vp` (HttpOnly, Secure, SameSite=Lax), plus a `Partitioned` `SameSite=None` cookie for iframe mode, then 303-redirects to a relative path.
4. WebSocket upgrades require `Origin` equal to the preview host; sockets are indexed by session, grant, user and workspace.

**Revocation and limits:**
- Logout, membership removal, grant revocation and moves bump generations; every edge instance closes matching sockets in under 2 s.
- Fail closed if pub/sub is silent for more than 10 s.
- Anyone-with-link uses a hashed ≥128-bit secret through the same exchange.
- Rate limits per IP and per grant.
- Strip Veltic cookies before forwarding upstream.
- Redact `/__veltic/*` bodies, query strings and cookies from logs.
- Add `frame-ancestors` restricted to the app origin, plus `noindex`.

**Iframe caveat:** the iframe is a third-party context, so the user app's own Lax cookies are not sent and Safari blocks unpartitioned cookies. "Open in tab" is the full-fidelity mode.

**Cost (estimate):** about $15/month base plus $20/TB of preview egress.

**Phase 0 spike:**
- register the domain and file the PSL request;
- owner, member and link grants;
- revocation closes the HMR socket in under 2 s;
- a cloud ↔ laptop move under the same hostname;
- Safari iframe with the CHIPS cookie;
- `:5432` and agent ports unreachable;
- measure the latency the edge adds.

---

## 8. Host daemon and tunnel (brief; confirms prior research)

**Facts (checked 2026-10-10):**

iroh ([v1 post](https://www.iroh.computer/blog/v1), [releases](https://github.com/n0-computer/iroh/releases/tag/v1.3.0), [relays](https://docs.iroh.computer/add-a-relay)):
- **1.0 shipped 2026-06-15**; now **v1.3.0** (2026-09-28).
- Licence is **MIT OR Apache-2.0**.
- Self-hostable `iroh-relay` with ACME and bearer-token auth; QUIC multipath.
- About 90–95% direct-connection claims are vendor figures.
- Public relays for 0.9x/1.0-rc builds stopped on 2026-09-30.

Tailscale ([tailscale-rs preview](https://tailscale.com/blog/tailscale-rs-rust-tsnet-library-preview)):
- **tailscale-rs** (2026-04-15) is an experimental preview, "do not use it in production", with no NAT traversal.
- tsnet is still Go-only.

NetBird ([AGPL announcement](https://netbird.io/knowledge-hub/netbird-agpl-announcement)):
- Server components are AGPLv3 since v0.53.

Desktop shells:
- **Tauri 2.12** (2026-09-26): tray, updater, notarization and Azure Artifact Signing documented ([Tauri 2.12](https://v2.tauri.app/blog/tauri-2.12/)).
- **Wails v3** is still beta.

VMs on macOS and Windows:
- **libkrun 1.19.6** ([releases](https://github.com/libkrun/libkrun/releases)):
  - free-page reporting actually returns memory to macOS;
  - **Podman 6.0 made libkrun the default macOS machine provider** ([Podman 6.0](https://github.com/podman-container-tools/podman/releases/tag/v6.0.0));
  - open issue [podman#29897](https://github.com/podman-container-tools/podman/issues/29897): `:ro` virtio-fs volumes are writable from the VM.
- **Apple `container`** 1.5.0 requires macOS 26 and runs one VM per container.
- **WSL containers (WSLC)** went **GA 2026-09-29**, with a per-user session process and an embeddable C/C++/C# API ([Windows blog](https://blogs.windows.com/windowsdeveloper/2026/09/29/wsl-containers-now-generally-available/), [architecture](https://devblogs.microsoft.com/commandline/wslc-architecture-deep-dive/)).

**Conclusion: keep Rust daemon + Tauri 2 + iroh + libkrun. Confidence: medium-high.**

Amendments:
1. Correct the iroh licence wording; pin to 1.x.
2. Run Veltic-owned relays in at least 2 regions from day one.
3. iroh's real value on the daemon → edge path is key identity, HTTPS relay fallback and path migration; NAT traversal matters only for future direct paths. A plain `quinn` tunnel is the fallback.
4. Ship a pinned libkrun build and never rely on virtio-fs read-only flags as a boundary; enforce read-only in the guest and daemon.
5. **Windows: spike WSLC against a dedicated WSL 2 distro.** All classic WSL 2 distros share one utility VM and kernel. WSLC may give per-session isolation with an API. Still UNVERIFIED: per-session VM, Windows 10 support, memory reclaim, egress control, redistribution terms.
6. Tailscale as runner-up is weaker than the plan implies (Go sidecar, or a pre-alpha Rust port).
7. libkrun's shared guest/VMM security context is acceptable for a single-owner device, not for a multi-tenant fleet (section 1.4).

---

## 9. Native mobile build runners (brief)

**Apple licence interpretation, 2026-10-10** (summary of the [macOS Tahoe 26 SLA PDF](https://www.apple.com/legal/sla/docs/macOSTahoe.pdf), not a current legal assessment):
- up to two additional macOS VMs per Mac;
- no service bureau or time-sharing;
- leasing for developer services requires a **minimum of 24 consecutive hours**, with the lessee having **sole and exclusive use**, and the lessor must **notify Apple in advance**.

The research therefore rejected pooling a managed Mac across users by session-hour. Confirm the applicable licence and hosting arrangement before offering managed iOS runners.

**Prices (checked 2026-10-10):**

| Option | Price | Minimum / scope |
|---|---|---|
| AWS EC2 mac-m4 | $1.23/h | 24 h Dedicated Host minimum, about $29.5 per allocation (rates via Vantage) |
| Scaleway M4-S | €0.22/h (€149/month) | 24 h |
| MacStadium M4.S | $149/month | Monthly |
| GitHub macOS runners | $0.062/min ($3.72/h) | CI only |
| Codemagic M4 | $0.114/min | CI only |
| Expo EAS Build | $2–4 per iOS build | Per build |
| Appetize / Genymotion | $0.06/min ($3.60/h) | Per minute |

The Tart/Orchard licence reviewed on 2026-10-10 was **FSL-1.1-ALv2 with "OpenAI 2022-2026" copyright**. Its competitive-use restriction led this research to reject it as the hosted implementation; any later use needs a fresh licence review.

Streaming and emulators:
- **scrcpy** 5.0.1.
- **ws-scrcpy** is a stale fork of scrcpy 1.19.
- **serve-sim** (Expo, Apache-2.0, young) streams the iOS Simulator as H.264/WebRTC.
- **idb** (MIT) for input.
- The Android emulator needs KVM; GCP nested virtualization is Intel-only with a 10%+ penalty.
- **Redroid** shares the host kernel, so it must run inside a per-tenant VM.

Sources: [AWS Mac](https://aws.amazon.com/ec2/instance-types/mac/), [Scaleway](https://www.scaleway.com/en/pricing/apple-silicon/), [MacStadium](https://www.macstadium.com/pricing), [GitHub runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing), [Codemagic](https://codemagic.io/pricing/), [Expo](https://expo.dev/pricing), [Appetize](https://appetize.io/pricing), [Genymotion](https://www.genymotion.com/pricing/), [Tart licence](https://github.com/openai/tart/blob/main/LICENSE), [serve-sim](https://github.com/expo/serve-sim), [idb](https://github.com/facebook/idb), [scrcpy](https://github.com/Genymobile/scrcpy/releases), [emulator container scripts](https://github.com/google/android-emulator-container-scripts), [Redroid](https://github.com/remote-android/redroid-doc).

**Recommendation:**
- **First native target: Veltic Host on the user's own Apple-silicon Mac, for both iOS and Android. Confidence: medium-high.**
  - iOS Simulator via serve-sim (or own capture) plus idb, streamed as H.264 over iroh → edge → WebCodecs.
  - An arm64 Android emulator on the same Mac.
  - No leasing is involved; Veltic's cost is edge egress, about $0.05–0.15 per session-hour (estimate, UNVERIFIED).
- **Second: managed Android on KVM bare metal inside per-tenant VMs. Confidence: medium.** About $0.10–0.40 per emulator-hour (estimate), with Appetize/Genymotion as an explicit opt-in fallback.
- **Managed iOS: defer. Confidence: high.** If ever offered, it is a per-user dedicated-Mac add-on (≥€5.28/day at Scaleway) with Apple notice.
- **Risks:**
  - simulators run on the host, outside the VM, so the daemon must mediate input and adb and agents never get a host shell;
  - sharing a live simulator with project members is a grey area under the SLA's remote-desktop clause, so default to owner-only;
  - serve-sim is young.

---

## 10. Consolidated table

| Area | Choice | Runner-up | Confidence | Main risk | Phase 0 proof | Indicative cost |
|---|---|---|---|---|---|---|
| Managed compute | Fly Machines, one VM per workspace, in-guest `veltic-agent`, rootless workspace container | Fly Sprites; E2B (also a BYOC path) | Medium | Egress only enforceable in-guest; single-host volumes; 2 GB suspend limit; no arm64 | Fixture on Fly/Sprites/E2B: latency, egress red-team, restore, overnight | About $15/workspace-month (A), $17–36 with overnight apps |
| Self-managed compute | Cloud Hypervisor on Hetzner AX / Latitude, as "Host fleet mode" | Firecracker (+ E2B infra fork) | Medium | Ops load, SMT-off density, EU-only Hetzner | Optional AX102 benchmark | About $21–22/always-on workspace before engineering, on-call coverage and security maintenance |
| Hosted Git | Published repo + per-(workspace, repo) private repos; private → published alternates only; Smart HTTP via canonical git; server-built snapshots | Gitaly at scale; Cloudflare Artifacts / code.storage for private WIP (watch) | High / medium | Every non-Git read path must use the same store selection | Fetch-by-SHA attacks (v0/v2), crafted ref push, restore drill | Storage at block-volume rates; backups at object-storage rates |
| Orchestration | Postgres ledger + reconcilers + pg-boss | DBOS Transact, then Temporal | Medium-high | Homegrown framework bugs | Chaos harness with fault-injecting driver | About $20–60/month + 3–5 eng-weeks |
| Harnesses | Native: Codex app-server, Claude (Agent SDK / interactive PTY), Copilot SDK; ACP for the rest; `veltic-mcp` | ACP for everything (lossy) | Medium-high / medium-low (Claude policy) | Anthropic subscription-headless policy; app-server "experimental" | Per-harness bridge spike with fixtures | — |
| Gateway | Own passthrough gateway; OpenRouter (`only`, no fallbacks); direct Anthropic adapter early | Vercel AI Gateway as second upstream | High / medium | OpenRouter ToS §7(4); single upstream | Cap race test, metering parity, cancellation | 5.5% of Veltic-billed credits + about $50–150/month |
| Terminals / files | Rust agent PTYs + holder, ring + VT snapshot, xterm.js 6, asciicast v3 to object storage, `notify` | node-pty relay | Medium-high | VT snapshot fidelity | Flood/reattach/revoke/record spike | Negligible; about $0.015/dev-month recordings |
| Preview edge | Separate registrable domain + PSL; Rust edge; token → `__Host-` cookie; generation revocation | Caddy with modules | High | PSL timing; Safari iframes | Grants, revocation under 2 s, move under same host | About $15/month + $20/TB |
| Host daemon | Rust + Tauri 2.12 + iroh 1.x + libkrun; WSLC spike | quinn tunnel; dedicated WSL distro | Medium-high | WSLC unknowns; virtio-fs ro bug | Relays, UDP-blocked network, Wi-Fi handover | Relays about $20–50/month |
| Native | User's own Mac via Host (iOS + Android) | Managed Android on KVM; Appetize | Medium-high | Host-side processes; SLA sharing clause | Later spike | About $0.05–0.15/session-h (own Mac); $3.60/h vendor |

---

## 11. Proposed changes to `IMPLEMENTATION_PLAN.md`

These are proposals only; the repository was not modified. Quoted text is suggested replacement or insertion wording.

### §6 Agent execution and cooperation
- **Replace** the sentence "Every Veltic-managed or user-key API call passes through the gateway." with:
  > "Every API call made by a Veltic agent adapter, whether Veltic-billed or using the developer's own key, passes through the gateway. Official harnesses that sign in with the developer's own provider credential keep their provider path: Claude Code with the developer's Anthropic key, subscription or Bedrock/Vertex/Foundry credential calls the provider directly, preserving its supported authentication and inference path. The coordinator meters those runs from harness-reported usage, marked as estimates."

  Reconcile frozen invariant 6 in `AGENTS.md` and §11 item 6 at the same time.
- **Add after the reservation sentence:**
  > "A reservation holds the worst-case cost (input estimate at the cache-write price plus maximum output) in one conditional update across every budget scope it touches. Calls settle exactly once from provider-reported usage, including per-attempt `usage.iterations`. An interrupted stream keeps its reservation until reconciled against the upstream's generation record."
- **Replace** the agent-question sentence with:
  > "Agent questions are structured events: harness-native questions (Claude AskUserQuestion, Codex requestUserInput, Copilot user-input requests, Cursor `cursor/ask_question`) or Veltic's own `ask_user` tool. `ask_user` records the question and ends the turn; the answer is an ordinary user message bound to the question that resumes the session. No tool call blocks waiting for a person."

### §6.1 Official harnesses, billing and context continuity
- **Replace** the first paragraph's adapter list with:
  > "Use native adapters for Codex app-server, Claude Code and the Copilot SDK, and one generic Agent Client Protocol adapter for Cursor (`agent acp`), Gemini, OpenCode, Goose, Kiro and Vibe. A per-owner harness bridge inside the workspace VM normalizes their events into one model based on ACP `session/update`, plus usage and quota observations that carry source, fidelity and time. Veltic's tools (`ask_user`, `report_progress`, `request_handoff`, `publish_review_snapshot`, `get_task_context`) reach every harness through one MCP server holding a short-lived, workspace-scoped token. Codex app-server is officially experimental even over stdio: pin its version and check in its generated schema."
- **Claude Code bullet, append:**
  > "Veltic-billed usage never runs Claude models in the Claude Code binary or the Agent SDK; Veltic-billed Claude runs in Veltic's own API agent. Managed settings never restrict Claude Code's built-in authentication methods. Driving the binary headlessly (`-p` stream-json or the Agent SDK) with a subscription login needs Anthropic's written confirmation. Until then, subscription sessions run as interactive Claude Code in the owner's terminal, signed in by the user and structured through hooks."
- **OpenRouter bullets:**
  - **Route pinning, replace with:**
    > "Pin each model to one provider with `provider.only`, `allow_fallbacks: false` and quantization. `provider.order` disables sticky cache routing. Strip `models` and `fallbacks` fields so a request can never change model."
  - **Add a Terms bullet:**
    > "OpenRouter's terms (§7(4)) restrict reselling API access; obtain written confirmation before Veltic-billed usage launches."
  - **Gaps bullet, add:**
    > "Build the direct Anthropic adapter early: zero-retention Claude on OpenRouter is Bedrock/Vertex only, which drops some Anthropic betas and bills streams in full after cancellation."

### §7 Sandboxes, services and durable runtime
- **Replace paragraph 2** with:
  > "Start with a deterministic local/mock driver, a Fly Machines managed adapter and the connected-runner spike. In Phase 0, compare Fly Machines with Fly Sprites and E2B on the same fixture."
- **Insert a new paragraph, "Workspace guest layout":**
  > "Each workspace runs in one VM: a Fly Machine, the Veltic Host VM, or later a self-managed Cloud Hypervisor VM. Inside it, `veltic-agent` (Rust, same binary everywhere) owns PTYs, process supervision, file watching, WIP commits, recordings and egress setup. The workspace's processes run in an unprivileged container that it supervises. Default-deny egress is enforced by `veltic-agent` outside that container, through nftables plus Veltic's egress and credential proxy. Fly network policies filter only port and protocol, so destination control cannot rely on the provider."
- **Add a durability paragraph:**
  > "Fly volumes are single-host NVMe, and their snapshots are not a backup. Code is durable through WIP commits to the private repository after each agent step. App databases are durable through dumps or WAL archived to object storage, and transcripts and recordings through object storage. The volume holds live data and reinstallable cache. This is the same mechanism as Veltic Host's cloud copy."
- **Add an overnight paragraph:**
  > "A Fly Machine over 2 GB cannot suspend. While an agent waits, the owner's idle policy either keeps apps running (billable) or stops the Machine and wakes it on the next preview request (apps restart). The UI states which."
- **Add a terminals paragraph:**
  > "PTYs live in `veltic-agent`, with a byte-offset ring buffer and a headless terminal snapshot for reattach. A separate holder process keeps them alive across agent restarts. The agent writes recordings as asciicast v3 segments to object storage, never recording input, so stopped workspaces replay without compute."
- **§7.2 Networking:**
  - change "The edge terminates `*.preview.veltic.dev`" to "The edge terminates the preview domain (§9)";
  - change "iroh, Apache-2.0" to "iroh 1.x, MIT OR Apache-2.0, with Veltic-run relays in at least two regions".
- **§7.2 Isolation (Windows):** add "Spike WSL containers (GA 2026-09-29) against a dedicated WSL 2 distribution."
- **§9 (outside the requested sections, but required for consistency):**
  - replace preview hosting under `*.preview.veltic.dev` with "a separate registrable preview domain submitted to the Public Suffix List, with first-level unguessable labels";
  - add the token → `__Host-` cookie handshake and generation-based live revocation.

### §13 Verify before implementation
- **Replace paragraph 2** with:
  > "Compare Fly Machines, Fly Sprites and E2B behind `SandboxDriver` on the same supported app. (Daytona's core went closed-source in June 2026.) Measure cold setup, readiness, laptop disconnect, waiting overnight, agent pause with apps reachable, worker loss, restore of files and database from Veltic's own backups, egress bypass attempts as root inside the workspace, and duplicate mobile actions. Record latency, lost work, manual intervention and total active/idle cost."
- **Replace paragraph 3's engine sentence** with:
  > "A Postgres operation ledger with level-triggered reconcilers and pg-boss is the durable-control foundation. If workflows outgrow it, evaluate DBOS Transact (MIT, Postgres-only) first, then Temporal. Restate's BSL licence and separate state store are a poor fit for self-host."
- **Add:**
  > "Private Git isolation is proven by fetch-by-SHA attacks over protocols v0 and v2. Protocol v2 serves any object present in the store regardless of hidden refs. The proof also covers crafted ref-creating pushes and every file/diff/blame API."
- **Add:**
  > "Before the relevant adapter's gate, obtain written answers on: Anthropic, headless subscription driving and the gateway path for user keys; OpenRouter, §7(4) resale; OpenAI, Sign in with ChatGPT partner registration."

### §14 Open decisions
- **Resolve** "Concrete Git storage/transport isolation and backup layout" as:
  > "Proposed: published repository plus one private repository per (workspace, repository), borrowing published objects only, over Smart HTTP, with server-built snapshots and incremental bundles plus PITR. Phase 0 proves it."
- **Resolve** "How many instances a multi-repository workspace needs" as:
  > "One VM per workspace, holding all its worktrees and app processes."
- **Add:**
  - preview domain name and PSL submission;
  - Claude subscription headless driving (pending Anthropic);
  - Fly Machines vs Sprites as the default managed tier;
  - when to self-manage compute (measured operating costs and workspace density, a hard Fly gap, or the self-host compute package);
  - WSLC vs a dedicated WSL 2 distribution;
  - an arm64 cloud pool (AWS Graviton metal is about cost parity with Fly on-demand).

---

## 12. Rejected options (one line each)

**Compute**
- **Modal:** hard 24 h lifetime; memory snapshots are alpha and terminate the sandbox.
- **Cloudflare Containers / Sandbox SDK:** ephemeral ≤20 GB disk, no region pinning, HTTPS allowlisting needs TLS interception.
- **Vercel Sandbox:** filesystem-only persistence, 24 h sessions, "not designed to run continuously".
- **Daytona:** core closed-source since June 2026, repo archived; FUSE volumes unfit for databases.
- **Runloop:** about 2.7× Fly's cost, disk-only suspend (reconsider only for cloud arm64).
- **Blaxel:** egress firewall "not recommended for production".
- **Morph and CodeSandbox/Together:** pricing and egress undocumented.
- **Render:** no exec API.
- **Railway:** no egress controls.
- **Kata with Firecracker:** runtime-rs Firecracker support reported unmaintained.
- **Sysbox or gVisor as the hosted primary boundary:** no hardware boundary, plus slowdown.
- **libkrun on multi-tenant hosts:** shared guest/VMM security context.
- **Nomad:** BUSL.
- **Hetzner Cloud as a microVM host:** no nested virtualization.
- **Equinix Metal:** reportedly sunset (UNVERIFIED).

**Git**
- **GitHub as backend:** fork-network object sharing (CFOR).
- **Hidden refs, namespaces or a shared pool for private work:** protocol v2 serves any stored object (tested).
- **Forgejo/Gitea embedded:** second permission model; GPL-3.0+ redistribution for Forgejo.
- **soft-serve:** own ACLs, critical 2026 auth bypass.
- **gitoxide/libgit2 servers:** no server plumbing.
- **Serving Git straight from object storage:** latency.

**Orchestration**
- **Graphile Worker:** 4 h crash locks without the non-redistributable Pro.
- **Absurd:** experimental, no fencing.
- **pgflow:** Supabase-centric.
- **Restate:** BSL plus a second store.
- **Inngest:** SSPL.
- **Trigger.dev v4:** no self-host checkpoints, heavy infrastructure.
- **Cloudflare Workflows:** lock-in.
- **Vercel Workflow Postgres World:** reference implementation without auth.
- **Temporal now:** cluster plus patching burden.

**Harnesses**
- **ACP for Claude and Codex:** drops quota and approval detail; the Claude adapter is Agent SDK-based.
- **Codex SDK / `codex exec`:** no approvals.
- **Cursor `-p` as the main surface:** no approvals or usage.
- **App-server WebSocket as the product transport:** officially unsupported.
- **Collecting setup tokens or copying `auth.json`:** violates provider rules.
- **Blocking `ask_user`:** timeouts and restarts.
- **Elicitation or MCP tasks as the core mechanism:** uneven support; changed in 2026-07-28.
- **Claude Remote Control / self-hosted environments:** Anthropic-owned UI.
- **Shared Copilot runtime across owners:** breaks isolation.
- **Managed `allowedProviders` for hosted Claude Code:** restricts auth methods.

**Gateway**
- **LiteLLM:** fail-open budgets; 2026 PyPI compromise and critical advisories.
- **Portkey:** budgets Enterprise-only and immutable.
- **Cloudflare AI Gateway:** account-scoped tokens, documented overshoot.
- **Vercel as primary:** soft caps, silent BYOK fallback, service-bureau clause.
- **Helicone:** maintenance mode.
- **TensorZero:** unmaintained.
- **Bifrost:** post-hoc budgets, single-node open source.
- **Kong:** Enterprise-only, post-hoc.
- **Envoy AI Gateway / Agent Router:** Kubernetes-centric, no reservations.

**Terminals**
- **node-pty in the control plane:** PTYs cross the trust boundary; no stable Linux prebuilt binaries.
- **ttyd/gotty:** one command per server.
- **zellij web:** second auth system.
- **tmux control mode as the core:** parsing cost; Replit and Coder avoided it.
- **screen, dtach, abduco, shpool:** stale, no state restore, or single client.
- **Embedding the GPL asciinema CLI.**
- **Recording input events.**

**Edge**
- **`*.preview.veltic.dev`:** same-site with the app.
- **Path-based previews on the app origin.**
- **Per-preview ACME certificates:** rate limits.
- **Traefik:** 5 s polling.
- **`fly-replay` to sandboxes:** the edge can't revoke.
- **Workers/Durable Objects as the data path:** deploys drop sockets; no 6PN or iroh.
- **Cloudflare Tunnel, frp, sish:** duplicate iroh.

**Host**
- **tailscale-rs:** pre-alpha.
- **tsnet:** Go-only.
- **NetBird:** AGPL.
- **Wails v3:** beta.
- **Electron:** idle memory.
- **Apple `container` per workspace:** VM per container, memory ratchet, macOS 26 only.

**Native**
- **Pooled cloud Macs:** Apple SLA 24-hour sole-use rule.
- **Tart/Orchard for hosted:** FSL non-compete.
- **ws-scrcpy:** stale.
- **Redroid on a shared kernel.**
- **Cuttlefish for app previews.**

---

## 13. Unverified items and caveats

The search budget ran out, so these could not be confirmed from primary sources:

**Infrastructure and providers**
- Fly Sprites: custom images, Docker, regions, arm64, WebSockets and SLA.
- Fly KVM availability inside Machines, and Fly EU price multipliers.
- E2B, Vercel and Modal arm64.
- Morph, CodeSandbox and Render pricing.
- Azure nested virtualization; Oracle Ampere pricing; the Equinix sunset date; Hetzner AX162 RAM per variant.
- gVisor pnpm/Postgres overhead; gVisor's use in Claude Code on the web.
- Cursor's use of Anyrun; v0's use of Vercel Sandbox.

**Harnesses and MCP**
- How the Claude ACP adapter authenticates.
- Codex's `thread/tokenUsage` payload and session file layout.
- Codex `bwrap` behaviour inside Fly VMs.
- Details of MCP 2026-07-28 beyond the cited blog post.
- That a non-first-party `ANTHROPIC_BASE_URL` disables Claude Code tool search (reported, not checked).

**Gateway and orchestration**
- Whether OpenRouter's Messages endpoint passes `anthropic-beta` through, and its latency figures.
- Licences of Bifrost, TensorZero and agentgateway.
- Restate Cloud paid prices.

**Host daemon and native**
- WSLC per-session VM and Windows 10 support.
- OpenAI–Cirrus Labs ownership terms.
- Limbar, BrowserStack and EAS simulator pricing.
- Bitrise per-minute units.
- Preview domain availability.

**Legal interpretations (sections 4.4, 5 and 9)** summarize the research reading on 2026-10-10 and do not establish current permissions. The proposed hosted uses need confirmation against the applicable provider terms.
