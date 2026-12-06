import { execFile } from "node:child_process";
import { X509Certificate, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { promisify } from "node:util";
import { agentdBundleDirectory } from "./agentd.ts";
import { ensureLocalImage } from "./image.ts";
import { egressEnvironment } from "./egress.ts";
import type { SandboxDriver, SandboxRef, SandboxScope } from "./types.ts";

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run("docker", args, { timeout: 120_000 })).stdout.trim();
const missing = (error: unknown) =>
  error instanceof Error &&
  /No such (container|object|volume|network)|network [^\r\n]+ not found/i.test(
    String("stderr" in error ? error.stderr : error.message),
  );
const tolerateMissing = (error: unknown) => {
  if (!missing(error)) throw error;
  return "";
};
/* `docker stats` sizes such as "92.51MiB" or "1.2GB", in MB. */
export function statsMegabytes(value: string) {
  const match = /^([\d.]+)\s*([KMGT]?i?B)$/i.exec(value.trim());
  if (!match) return null;
  const units: Record<string, number> = {
    b: 1 / 1048576,
    kib: 1 / 1024,
    kb: 1 / 1024,
    mib: 1,
    mb: 1,
    gib: 1024,
    gb: 1024,
    tib: 1048576,
    tb: 1048576,
  };
  const factor = units[match[2]!.toLowerCase()];
  return factor === undefined ? null : Math.round(Number(match[1]) * factor);
}

/* What each workspace's containers (sandbox and egress proxy) use now, and what Veltic's own
   Compose services use. `docker stats` reports usage without reclaimable page cache. */
export async function dockerMemoryUsage() {
  const [stats, labels] = await Promise.all([
    docker("stats", "--no-stream", "--format", "{{.Name}}\t{{.MemUsage}}"),
    docker("ps", "--format", '{{.Names}}\t{{.Label "veltic.workspace"}}\t{{.Label "com.docker.compose.project"}}'),
  ]);
  const owner = new Map<string, { workspace: string; project: string }>();
  for (const line of labels.split("\n").filter(Boolean)) {
    const [name = "", workspace = "", project = ""] = line.split("\t");
    owner.set(name, { workspace, project });
  }
  const self = await docker("inspect", "-f", '{{index .Config.Labels "com.docker.compose.project"}}', hostname()).catch(
    () => "",
  );
  const workspaces = new Map<string, number>();
  let servicesMb: number | null = self && self !== "<no value>" ? 0 : null;
  for (const line of stats.split("\n").filter(Boolean)) {
    const [name = "", usage = ""] = line.split("\t");
    const used = statsMegabytes(usage.split("/")[0] ?? "");
    const labelled = owner.get(name);
    if (used === null || !labelled) continue;
    if (labelled.workspace) workspaces.set(labelled.workspace, (workspaces.get(labelled.workspace) ?? 0) + used);
    else if (servicesMb !== null && labelled.project === self) servicesMb += used;
  }
  return { workspaces, servicesMb };
}

/* The public half of the proxy's secrets-broker CA, once its admin server answers. The key never
   leaves the proxy container. */
async function proxyCa(url: string, adminToken: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    let res: Response | undefined;
    try {
      res = await fetch(`${url}/egress/ca`, {
        method: "POST",
        headers: { "x-veltic-egress-token": adminToken },
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      last = error;
    }
    if (res?.ok) {
      const { pem } = (await res.json()) as { pem?: unknown };
      if (typeof pem === "string" && new X509Certificate(pem).ca) return pem;
      throw new Error("The egress proxy returned an invalid certificate authority.");
    }
    if (res && res.status < 500) throw new Error(`The egress proxy refused its CA request (${res.status}).`);
    if (res) last = new Error(`The egress proxy answered ${res.status}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The egress proxy didn't come up in time: ${String(last)}`);
}

/* The workspace has only an internal network. Its separate proxy is the only member with
   an outbound network; no workspace capability can change that proxy's policy. */
export function dockerDriver(configured = process.env.SANDBOX_IMAGE, env = process.env): SandboxDriver {
  const bakedAgentd = env.SANDBOX_BAKED_AGENTD === "1";
  const runtime = env.RUNNER_RUNTIME;
  if (runtime && runtime !== "runsc") throw new Error("RUNNER_RUNTIME must be runsc or unset.");
  const instanceLabels = bakedAgentd ? ["--label", "veltic.runner-instance=a87a1912-286c-4eaf-9736-a447530da880"] : [];
  const networkName = env.RUNNER_NETWORK ?? "bridge";
  const controlHost = env.RUNNER_DOCKER_HOST ?? "127.0.0.1";
  const cpus = Number(env.SANDBOX_CPUS ?? 2);
  const pids = Number(env.SANDBOX_PIDS ?? 512);
  if (!Number.isFinite(cpus) || cpus <= 0 || !Number.isSafeInteger(pids) || pids <= 0)
    throw new Error("Sandbox CPU and pids limits must be positive.");
  const memoryMb = Number(env.SANDBOX_MEMORY_MB ?? 6144);
  if (!Number.isSafeInteger(memoryMb) || memoryMb <= 0)
    throw new Error("SANDBOX_MEMORY_MB must be a positive integer.");
  const diskMb = Number(env.SANDBOX_DISK_MB ?? 10_240);
  if (!Number.isSafeInteger(diskMb) || diskMb <= 0) throw new Error("SANDBOX_DISK_MB must be a positive integer.");
  const resourceNotices = new Map<string, string>();
  const resourceChecked = new Map<string, number>();
  const enforceResources = async (ref: SandboxRef, force = false) => {
    if (!force && Date.now() - (resourceChecked.get(ref.externalId) ?? 0) < 10_000)
      return resourceNotices.get(ref.externalId) ?? null;
    resourceChecked.set(ref.externalId, Date.now());
    const name = await docker("inspect", "-f", "{{.Name}}", ref.externalId);
    const workspace = name.replace(/^\//, "").replace(/-egress$/, "");
    if ((await docker("inspect", "-f", "{{.State.Status}}", workspace)) !== "running")
      return resourceNotices.get(ref.externalId) ?? null;
    let notice: string | null = null;
    try {
      const writable = Number(await docker("inspect", "--size", "-f", "{{.SizeRw}}", workspace));
      const output = (
        await run("docker", ["exec", "-u", "0", workspace, "du", "-s", "-B1", "/workspace"], {
          timeout: 10_000,
          maxBuffer: 4096,
        })
      ).stdout;
      const volume = Number(output.trim().split(/\s+/)[0]);
      if (!Number.isFinite(writable) || !Number.isFinite(volume)) throw new Error("Invalid disk usage");
      if (writable + volume >= diskMb * 1024 * 1024)
        notice = `Workspace stopped at its ${diskMb} MiB disk limit. Files are retained. Ask the instance operator to free space or raise SANDBOX_DISK_MB before restarting.`;
    } catch {
      notice =
        "Workspace stopped because its disk quota could not be checked. Files are retained. Ask the instance operator to inspect disk usage before restarting.";
    }
    if (!notice) {
      resourceNotices.delete(ref.externalId);
      return null;
    }
    await docker("stop", "-t", "1", workspace);
    await docker("stop", "-t", "1", ref.externalId);
    resourceNotices.set(ref.externalId, notice);
    return notice;
  };
  const urlOf = async (id: string) => {
    if (env.RUNNER_NETWORK) return `http://${id}:8080`;
    const mapping = await docker("port", id, "8080/tcp");
    const port = mapping.split("\n")[0]?.split(":").pop();
    if (!port) throw new Error("The sandbox container has no published agentd port.");
    return `http://${controlHost}:${port}`;
  };
  return {
    name: "docker",
    isolation: runtime === "runsc" ? "gvisor" : "container",
    enforceResources: (ref) => enforceResources(ref),
    resourceNotice: async (ref) => resourceNotices.get(ref.externalId) ?? null,
    memoryUsage: dockerMemoryUsage,
    async recover() {
      if (!bakedAgentd || !env.RUNNER_NETWORK) return [];
      const found = new Map<string, Set<string>>();
      for (const network of new Set(
        [networkName, env.RUNNER_LEGACY_NETWORK].filter((value): value is string => Boolean(value)),
      )) {
        const ids = await docker(
          "ps",
          "-a",
          "--filter",
          "label=veltic.runner-instance=a87a1912-286c-4eaf-9736-a447530da880",
          "--filter",
          "label=veltic.egress-network",
          "--filter",
          `network=${network}`,
          "--format",
          "{{.ID}}",
        );
        for (const id of ids.split("\n").filter(Boolean)) {
          const networks = found.get(id) ?? new Set<string>();
          networks.add(network);
          found.set(id, networks);
        }
      }
      const recovered: Array<{ workspaceId: string; ref: SandboxRef }> = [];
      for (const [id, networks] of found) {
        const config = JSON.parse(await docker("inspect", "-f", "{{json .Config}}", id)) as {
          Labels: Record<string, string>;
          Env: string[];
        };
        const workspaceId = config.Labels["veltic.workspace"];
        const token = config.Env.find((value) => value.startsWith("VELTIC_EGRESS_ADMIN_TOKEN="))?.slice(
          "VELTIC_EGRESS_ADMIN_TOKEN=".length,
        );
        if (!workspaceId || !token) throw new Error("An owned runner container is missing its workspace scope.");
        if (
          env.RUNNER_LEGACY_NETWORK &&
          env.RUNNER_LEGACY_NETWORK !== networkName &&
          networks.has(env.RUNNER_LEGACY_NETWORK)
        ) {
          const name = (await docker("inspect", "-f", "{{.Name}}", id)).replace(/^\//, "");
          await docker("stop", "-t", "5", name.replace(/-egress$/, "")).catch(tolerateMissing);
          await docker("stop", "-t", "5", id);
          if (!networks.has(networkName)) await docker("network", "connect", networkName, id);
          await docker("network", "disconnect", env.RUNNER_LEGACY_NETWORK, id);
        }
        recovered.push({
          workspaceId,
          ref: { driver: "docker", externalId: id, url: await urlOf(id), headers: { "x-veltic-egress-token": token } },
        });
      }
      return recovered;
    },
    async create(scope: SandboxScope, token: string): Promise<SandboxRef> {
      const image = configured ?? (await ensureLocalImage());
      const sourceMount = bakedAgentd ? [] : ["-v", `${agentdBundleDirectory()}:/opt/veltic:ro`];
      const name = `veltic-ws-${scope.workspaceId.slice(-12)}`;
      const network = `${name}-net`;
      const proxy = `${name}-egress`;
      const adminToken = randomBytes(32).toString("base64url");
      const reportToken = randomBytes(32).toString("base64url");
      await docker(
        "network",
        "create",
        "--internal",
        ...instanceLabels,
        "--opt",
        "com.docker.network.bridge.gateway_mode_ipv4=isolated",
        "--opt",
        "com.docker.network.bridge.gateway_mode_ipv6=isolated",
        "--label",
        `veltic.workspace=${scope.workspaceId}`,
        network,
      );
      let proxyId: string | undefined;
      try {
        proxyId = await docker(
          "create",
          "--name",
          proxy,
          ...instanceLabels,
          "--label",
          `veltic.workspace=${scope.workspaceId}`,
          "--label",
          `veltic.owner=${scope.ownerUserId}`,
          "--label",
          `veltic.account=${scope.accountId}`,
          "--label",
          `veltic.egress-network=${network}`,
          "--network",
          networkName,
          "--add-host",
          "host.docker.internal:host-gateway",
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "--sysctl",
          "net.ipv4.ip_forward=0",
          "--sysctl",
          "net.ipv6.conf.all.forwarding=0",
          "--memory",
          "192m",
          "--memory-swap",
          "192m",
          /* If the host runs out of memory, the kernel kills workspace processes before Veltic's
             own services (Compose gives those a negative score). */
          "--oom-score-adj",
          "500",
          "--cpus",
          "0.25",
          "--pids-limit",
          "128",
          ...(env.RUNNER_NETWORK ? [] : ["-p", "127.0.0.1::8080"]),
          "-e",
          "VELTIC_EGRESS_MODE=proxy",
          "-e",
          "VELTIC_EGRESS_INTERCEPT=1",
          "-e",
          `VELTIC_EGRESS_ADMIN_TOKEN=${adminToken}`,
          "-e",
          `VELTIC_EGRESS_REPORT_TOKEN=${reportToken}`,
          ...(scope.expiresAt === undefined ? [] : ["-e", `VELTIC_SANDBOX_EXPIRES_AT=${scope.expiresAt}`]),
          "-e",
          `VELTIC_EGRESS_POLICY=${egressEnvironment(scope.egress).VELTIC_EGRESS_POLICY}`,
          ...sourceMount,
          image,
          "node",
          "/opt/veltic/egressinit.mjs",
        );
        await docker("network", "connect", "--alias", "egress", network, proxyId);
        await docker("start", proxyId);
        const url = await urlOf(proxy);
        const caPem = await proxyCa(url, adminToken);
        const proxyIp = await docker(
          "inspect",
          "-f",
          `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`,
          proxyId,
        );
        await docker(
          "run",
          "-d",
          "--name",
          name,
          ...instanceLabels,
          "--label",
          `veltic.workspace=${scope.workspaceId}`,
          "--label",
          `veltic.owner=${scope.ownerUserId}`,
          "--label",
          `veltic.account=${scope.accountId}`,
          "--network",
          network,
          "--network-alias",
          "workspace",
          "--add-host",
          "host.docker.internal:host-gateway",
          "--cap-drop",
          "ALL",
          "--cap-add",
          "NET_ADMIN",
          "--cap-add",
          "SETUID",
          "--cap-add",
          "SETGID",
          "--cap-add",
          "SETPCAP",
          "--cap-add",
          "CHOWN",
          "--cap-add",
          "DAC_OVERRIDE",
          "--security-opt",
          "no-new-privileges",
          ...(runtime ? ["--runtime", runtime] : []),
          "--pids-limit",
          String(pids),
          "--memory",
          `${memoryMb}m`,
          "--memory-swap",
          `${memoryMb}m`,
          "--oom-score-adj",
          "1000",
          "--cpus",
          String(cpus),
          "-e",
          `VELTIC_AGENTD_TOKEN=${token}`,
          "-e",
          `VELTIC_EGRESS_REPORT_TOKEN=${reportToken}`,
          "-e",
          "VELTIC_EGRESS_MODE=workspace",
          "-e",
          `VELTIC_EGRESS_PROXY_IP=${proxyIp}`,
          "-e",
          `VELTIC_EGRESS_CA_PEM=${caPem}`,
          ...(scope.expiresAt === undefined ? [] : ["-e", `VELTIC_SANDBOX_EXPIRES_AT=${scope.expiresAt}`]),
          ...sourceMount,
          "-v",
          `${name}:/workspace`,
          "-w",
          "/workspace",
          image,
          "node",
          "/opt/veltic/egressinit.mjs",
        );
        return {
          driver: "docker",
          externalId: proxy,
          url,
          headers: { "x-veltic-egress-token": adminToken },
        };
      } catch (error) {
        await docker("rm", "-f", name).catch(() => "");
        if (proxyId) await docker("rm", "-f", proxyId).catch(() => "");
        await docker("network", "rm", network).catch(() => "");
        throw error;
      }
    },
    async start(ref) {
      const name = await docker("inspect", "-f", "{{.Name}}", ref.externalId);
      if (!name.endsWith("-egress"))
        throw new Error("This Docker workspace predates enforced egress; restore it into a new sandbox.");
      /* The proxy first: the workspace network is internal with no gateway, so Docker hands out
         addresses in start order. Creation gave the proxy the first address, which the workspace
         holds as VELTIC_EGRESS_PROXY_IP; starting the workspace first would take that address and
         cut it off from its proxy (Git checkpoints, final backups, installs). */
      await docker("start", ref.externalId);
      await docker("start", name.replace(/^\//, "").replace(/-egress$/, ""));
      const notice = await enforceResources(ref, true);
      if (notice) throw new Error(notice);
      return { ...ref, url: await urlOf(ref.externalId) };
    },
    async stop(ref) {
      const name = await docker("inspect", "-f", "{{.Name}}", ref.externalId);
      if (name.endsWith("-egress")) await docker("stop", "-t", "5", name.replace(/^\//, "").replace(/-egress$/, ""));
      await docker("stop", "-t", "5", ref.externalId);
    },
    async destroy(ref, options) {
      const name =
        (await docker("inspect", "-f", "{{.Name}}", ref.externalId).catch(tolerateMissing)) || ref.externalId;
      const network = await docker(
        "inspect",
        "-f",
        '{{index .Config.Labels "veltic.egress-network"}}',
        ref.externalId,
      ).catch(tolerateMissing);
      const workspace = name.endsWith("-egress") ? name.replace(/^\//, "").replace(/-egress$/, "") : ref.externalId;
      const volumes = await docker(
        "inspect",
        "-f",
        '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}',
        workspace,
      ).catch(tolerateMissing);
      if (workspace !== ref.externalId) await docker("rm", "-f", workspace).catch(tolerateMissing);
      await docker("rm", "-f", ref.externalId).catch(tolerateMissing);
      const removedNetworkName =
        network && network !== "<no value>" ? network : name.endsWith("-egress") ? `${workspace}-net` : null;
      if (removedNetworkName) await docker("network", "rm", removedNetworkName).catch(tolerateMissing);
      const volumeNames = new Set([...volumes.split(" "), ...(workspace.startsWith("veltic-ws-") ? [workspace] : [])]);
      if (options?.retainVolume) return;
      for (const volume of [...volumeNames].filter((v) => v.startsWith("veltic-ws-")))
        await docker("volume", "rm", "-f", volume).catch(tolerateMissing);
    },
    async status(ref) {
      try {
        const state = await docker("inspect", "-f", "{{.State.Status}}", ref.externalId);
        const name = await docker("inspect", "-f", "{{.Name}}", ref.externalId);
        if (name.endsWith("-egress")) {
          const workspaceState = await docker(
            "inspect",
            "-f",
            "{{.State.Status}}",
            name.replace(/^\//, "").replace(/-egress$/, ""),
          );
          if (workspaceState !== "running") return "stopped";
        }
        return state === "running" ? "running" : "stopped";
      } catch (error) {
        if (missing(error)) return "missing";
        throw error;
      }
    },
  };
}

/* Resolve mutable registry tags once per runner boot; containers and state pin this content. */
export async function pullRunnerImage(image: string) {
  try {
    await run("docker", ["pull", image], { timeout: 20 * 60_000, maxBuffer: 20_000_000 });
  } catch (error) {
    // Offline hosts and locally built images keep working; a missing image still fails.
    const local = await docker("image", "inspect", "-f", "{{.Id}}", image).catch(() => "");
    if (!local) throw error;
    console.warn(`[runner] couldn't pull ${image}; using the local copy ${local.slice(0, 19)}`);
    return local;
  }
  return docker("image", "inspect", "-f", "{{.Id}}", image);
}
