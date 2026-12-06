import { AGENTD_FILES } from "./agentd.ts";
import { randomBytes } from "node:crypto";
import { egressEnvironment } from "./egress.ts";
import { ensureFlyImage } from "./image.ts";
import type { SandboxDriver, SandboxLifecycleLog, SandboxRef, SandboxScope } from "./types.ts";

/* Fly Machines sandboxes: one Machine per workspace in the configured region, with a volume
   at /workspace so working files survive stop and start. Machines run Veltic's sandbox image
   from the app's registry, and agentd is injected as files, so starting a Machine brings both
   up to date. The control plane reaches a Machine through the app's public hostname, routed
   with fly-force-instance-id; agentd refuses anything without the token. */
const GUEST_DIR = "/opt/veltic";
/* Fly suspends Machines of up to 2 GB (memory saved; no CPU or RAM charges while suspended). */
const SUSPEND_LIMIT_MB = 2048;

export interface FlyConfig {
  token: string;
  app: string;
  region: string;
  /** An image to use instead of Veltic's sandbox image. */
  image: string | null;
  memoryMb: number;
  log?: SandboxLifecycleLog;
}
interface MachineConfig {
  image: string;
  files?: Array<{ guest_path: string; raw_value?: string }>;
  [key: string]: unknown;
}
class FlyApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
const missing = (error: unknown) => error instanceof FlyApiError && error.status === 404;
const agentdFiles = () =>
  Object.entries(AGENTD_FILES).map(([name, source]) => ({
    guest_path: `${GUEST_DIR}/${name}`,
    raw_value: Buffer.from(source).toString("base64"),
  }));
export function flyConfig(env = process.env): FlyConfig | null {
  if (!env.FLY_API_TOKEN || !env.FLY_SANDBOX_APP) return null;
  return {
    token: env.FLY_API_TOKEN,
    app: env.FLY_SANDBOX_APP,
    region: env.FLY_REGION ?? "cdg",
    image: env.SANDBOX_IMAGE ?? null,
    memoryMb: Number(env.FLY_SANDBOX_MEMORY_MB ?? 2048),
  };
}

export function flyDriver(config: FlyConfig): SandboxDriver {
  const workspaceIds = new Map<string, string>();
  const base = `https://api.machines.dev/v1/apps/${config.app}`;
  const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(90_000),
    });
    const text = await res.text();
    if (!res.ok)
      throw new FlyApiError(`Fly ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`, res.status);
    return (text ? JSON.parse(text) : {}) as T;
  };
  const refOf = (machineId: string, volumeId: string | null, adminToken: string, workspaceId?: string): SandboxRef => ({
    driver: "fly",
    externalId: machineId,
    volumeId,
    url: `https://${config.app}.fly.dev`,
    headers: { "fly-force-instance-id": machineId, "x-veltic-egress-token": adminToken },
    ...(workspaceId ? { workspaceId } : {}),
  });
  const logLifecycle = async (ref: SandboxRef, action: Parameters<SandboxLifecycleLog>[0]["action"]) => {
    if (!config.log) return;
    let workspaceId = ref.workspaceId ?? workspaceIds.get(ref.externalId);
    if (!workspaceId)
      try {
        const machine = await api<{ config: { metadata?: { veltic_workspace?: string } } }>(
          "GET",
          `/machines/${ref.externalId}`,
        );
        workspaceId = machine.config?.metadata?.veltic_workspace;
      } catch {
        /* An already-deleted legacy Machine may no longer have metadata to recover. */
      }
    if (workspaceId) workspaceIds.set(ref.externalId, workspaceId);
    config.log({ driver: "fly", action, machineId: ref.externalId, workspaceId: workspaceId ?? null });
  };
  const waitFor = (id: string, state: "started" | "stopped" | "suspended") =>
    api("GET", `/machines/${id}/wait?state=${state}&timeout=60`);
  const stop = async (ref: SandboxRef) => {
    await logLifecycle(ref, "stop");
    try {
      await api("POST", `/machines/${ref.externalId}/stop`);
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    await waitFor(ref.externalId, "stopped");
  };
  /* Suspending writes the VM's memory to Fly's storage, so the proxy forgets its brokered secrets
     first; the control plane sends them again after the next start. A proxy older than the broker
     (404) holds none. When the proxy can't confirm, the Machine stops instead. */
  const forgetSecrets = async (ref: SandboxRef) => {
    try {
      const res = await fetch(`${ref.url}/egress/secrets`, {
        method: "POST",
        headers: { ...ref.headers, "content-type": "application/json" },
        body: JSON.stringify({ secrets: [] }),
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok || res.status === 404;
    } catch {
      return false;
    }
  };
  /* A plain Node fallback cannot enforce egress and must never launch a workspace. */
  const image = async () => {
    if (config.image) return config.image;
    return ensureFlyImage(config.app, config.token);
  };
  return {
    name: "fly",
    async create(scope: SandboxScope, token: string) {
      const short = scope.workspaceId.replace(/-/g, "").slice(-12);
      const adminToken = randomBytes(32).toString("base64url");
      const sandboxImage = await image();
      const volume = await api<{ id: string }>("POST", "/volumes", {
        name: `ws_${short}`,
        region: config.region,
        size_gb: 3,
      });
      const machine = await api<{ id: string }>("POST", "/machines", {
        name: `ws-${short}`,
        region: config.region,
        config: {
          image: sandboxImage,
          env: {
            VELTIC_AGENTD_TOKEN: token,
            VELTIC_ROOT: "/workspace",
            VELTIC_EGRESS_ADMIN_TOKEN: adminToken,
            ...egressEnvironment(scope.egress),
            ...(scope.expiresAt === undefined ? {} : { VELTIC_SANDBOX_EXPIRES_AT: String(scope.expiresAt) }),
          },
          files: agentdFiles(),
          init: { cmd: ["node", `${GUEST_DIR}/egressinit.mjs`] },
          guest: { cpu_kind: "shared", cpus: 2, memory_mb: config.memoryMb },
          mounts: [{ volume: volume.id, path: "/workspace" }],
          services: [
            {
              protocol: "tcp",
              internal_port: 8080,
              autostop: "off",
              autostart: false,
              ports: [
                { port: 443, handlers: ["tls", "http"] },
                { port: 80, handlers: ["http"] },
              ],
            },
          ],
          restart: { policy: "on-failure", max_retries: 3 },
          metadata: { veltic_workspace: scope.workspaceId, veltic_owner: scope.ownerUserId },
        },
      });
      const ref = refOf(machine.id, volume.id, adminToken, scope.workspaceId);
      workspaceIds.set(machine.id, scope.workspaceId);
      await logLifecycle(ref, "create");
      await logLifecycle(ref, "start");
      await waitFor(machine.id, "started");
      return ref;
    },
    /* A Machine keeps the image and agentd it was created with, so starting one brings both up
       to date; the volume at /workspace keeps the working files. */
    async start(ref) {
      const machine = await api<{ state: string; config: MachineConfig }>("GET", `/machines/${ref.externalId}`);
      const workspaceId =
        ref.workspaceId ?? (machine.config.metadata as { veltic_workspace?: string } | undefined)?.veltic_workspace;
      if (workspaceId) workspaceIds.set(ref.externalId, workspaceId);
      if (machine.state === "suspending") await waitFor(ref.externalId, "suspended");
      const wanted = await image();
      const current = agentdFiles();
      const files = machine.config.files ?? [];
      const adminToken = ref.headers["x-veltic-egress-token"] ?? randomBytes(32).toString("base64url");
      const stale = current.some((f) => files.find((g) => g.guest_path === f.guest_path)?.raw_value !== f.raw_value);
      if (stale || machine.config.image !== wanted || !ref.headers["x-veltic-egress-token"])
        await api("POST", `/machines/${ref.externalId}`, {
          config: {
            ...machine.config,
            image: wanted,
            env: { ...(machine.config.env as object), VELTIC_EGRESS_ADMIN_TOKEN: adminToken },
            files: [...files.filter((f) => !f.guest_path.startsWith(`${GUEST_DIR}/`)), ...current],
            init: { ...(machine.config.init as object), cmd: ["node", `${GUEST_DIR}/egressinit.mjs`] },
          },
          skip_launch: true,
        });
      try {
        await logLifecycle(ref, "start");
        await api("POST", `/machines/${ref.externalId}/start`);
      } catch (error) {
        const liveState = await api<{ state: string }>("GET", `/machines/${ref.externalId}`);
        if (liveState.state !== "started") throw error;
      }
      await waitFor(ref.externalId, "started");
      return refOf(ref.externalId, ref.volumeId ?? null, adminToken, workspaceId);
    },
    stop,
    /* A suspended Machine resumes on start in about a second, its apps still running. Config
       changes (a new image or agentd) or a host move discard the snapshot, and it cold starts.
       Larger Machines, or a suspend that fails, stop instead. */
    async suspend(ref) {
      if (config.memoryMb > SUSPEND_LIMIT_MB || !(await forgetSecrets(ref))) return stop(ref);
      try {
        await logLifecycle(ref, "suspend");
        await api("POST", `/machines/${ref.externalId}/suspend`);
        await waitFor(ref.externalId, "suspended");
      } catch {
        await stop(ref);
      }
    },
    async destroy(ref) {
      await logLifecycle(ref, "destroy");
      try {
        await api("DELETE", `/machines/${ref.externalId}?force=true`);
      } catch (error) {
        if (!missing(error)) throw error;
      }
      if (ref.volumeId) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          await api("DELETE", `/volumes/${ref.volumeId}`);
        } catch (error) {
          if (!missing(error)) throw error;
        }
      }
      workspaceIds.delete(ref.externalId);
    },
    async status(ref) {
      try {
        const machine = await api<{ state: string }>("GET", `/machines/${ref.externalId}`);
        return machine.state === "started" ? "running" : machine.state === "destroyed" ? "missing" : "stopped";
      } catch (error) {
        if (missing(error)) return "missing";
        throw error;
      }
    },
  };
}
