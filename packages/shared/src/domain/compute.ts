import { z } from "zod";

/* What managed sandbox compute costs: Fly.io list prices on 2026-10-11 (fly.io/docs/about/pricing).
   Machines bill by the second while running; a stopped or suspended Machine bills only its root
   filesystem, and a volume bills its provisioned size either way. Prices below are for the
   lowest-priced regions (iad, ewr); other regions add Fly's markup. */
export const SANDBOX_SIZE = { cpus: 2, memoryMb: 2048, volumeGB: 3, rootfsGB: 4.8 };
const FLY = { sharedCpuMonthly: 0.69, ramGBMonthly: 6, storageGBMonthly: 0.15, hoursPerMonth: 720 };
const REGION_MARKUP: Record<string, number> = {
  iad: 1,
  ewr: 1,
  ams: 1.038461538,
  lhr: 1.134615385,
  cdg: 1.134615385,
  fra: 1.153846154,
  arn: 1.153846154,
  lax: 1.199519231,
  sjc: 1.192307692,
  ord: 1.25,
  dfw: 1.25,
  sin: 1.269230769,
  jnb: 1.302884615,
  gru: 1.615384615,
};

export interface SandboxRates {
  /* Compute for an hour the sandbox runs. */
  hourly: number;
  /* Storage a month, running or not: the volume plus, while stopped, the root filesystem. */
  storageMonthly: number;
}
export function sandboxRates(target: {
  driver: string;
  region?: string | undefined;
  cpus?: number | undefined;
  memoryMb?: number | undefined;
}): SandboxRates {
  if (target.driver !== "fly") return { hourly: 0, storageMonthly: 0 };
  const markup = REGION_MARKUP[target.region ?? ""] ?? 1.15;
  const cpus = target.cpus ?? SANDBOX_SIZE.cpus;
  const ramGB = (target.memoryMb ?? SANDBOX_SIZE.memoryMb) / 1024;
  const monthly = (cpus * FLY.sharedCpuMonthly + ramGB * FLY.ramGBMonthly) * markup;
  return {
    hourly: monthly / FLY.hoursPerMonth,
    storageMonthly: (SANDBOX_SIZE.volumeGB + SANDBOX_SIZE.rootfsGB) * FLY.storageGBMonthly,
  };
}

/* ---------- This instance's compute, as the server is really configured ---------- */
export const sandboxIsolation = z.enum(["none", "vm", "container", "gvisor"]);
export type SandboxIsolation = z.infer<typeof sandboxIsolation>;
export const computeDriverName = z.enum(["mock", "docker", "fly", "runner"]);
export const builtInComputeStatus = z.enum(["configured", "connected", "offline", "not_configured", "revoked"]);
/* The built-in execution target (reference id "managed"): which driver runs it, who operates
   it, what it costs and how workspaces are isolated. In live mode "Veltic Cloud" and Veltic
   compute prices appear only when the operator declares this instance to be Veltic's managed
   cloud; mock mode keeps the demo's simulated pool and illustrative rate. */
export const builtInCompute = z.object({
  mode: z.enum(["mock", "live"]),
  driver: computeDriverName,
  managedCloud: z.boolean(),
  name: z.string(),
  operator: z.enum(["veltic", "instance", "simulated"]),
  operatorLabel: z.string(),
  location: z.string(),
  cost: z.object({
    basis: z.enum(["veltic", "provider", "none", "simulated"]),
    hourly: z.number().nonnegative().nullable(),
    label: z.string(),
    note: z.string(),
  }),
  isolation: sandboxIsolation.nullable(),
  status: builtInComputeStatus,
  /* The simulated cloud and server connection flows exist only in mock mode. */
  concepts: z.boolean(),
});
export type BuiltInCompute = z.infer<typeof builtInCompute>;

export const ISOLATION_LABELS: Record<SandboxIsolation, string> = {
  none: "No isolation: runs as you on the device",
  vm: "Virtual machine per workspace",
  container: "Container per workspace, sharing the host kernel",
  gvisor: "gVisor container per workspace",
};
export const isolationLabel = (isolation: SandboxIsolation | null | undefined) =>
  isolation ? ISOLATION_LABELS[isolation] : "Isolation not reported yet";

export const infrastructureView = z.object({
  controlPlane: z.object({
    kind: z.enum(["managed", "selfhost", "local"]),
    name: z.string(),
    detail: z.string(),
    version: z.string(),
    /* The caller operates this instance (Organization → Instance). */
    operator: z.boolean(),
  }),
  compute: builtInCompute,
  /* Content-free instance runner health, present when the driver is the runner. The
     instance-wide workspace count and image digest are for instance operators only. */
  runner: z
    .object({
      status: z.enum(["not_configured", "revoked", "connected", "offline"]),
      lastSeenAt: z.string().nullable(),
      isolation: sandboxIsolation.nullable(),
      workspaceCount: z.number().int().nonnegative().nullable(),
      sandboxImageDigest: z.string().nullable(),
    })
    .nullable(),
  hosts: z.object({
    enabled: z.boolean(),
    devices: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        os: z.string(),
        status: z.enum(["online", "offline", "paused", "revoked"]),
        isolation: sandboxIsolation.nullable(),
      }),
    ),
  }),
  /* The caller's own workspaces by placement. Never another member's. */
  placement: z.array(
    z.object({
      kind: z.enum(["builtin", "host", "target"]),
      id: z.string(),
      name: z.string(),
      total: z.number().int().nonnegative(),
      running: z.number().int().nonnegative(),
    }),
  ),
});
export type InfrastructureView = z.infer<typeof infrastructureView>;

type Env = Record<string, string | undefined>;
/* The operator declares this instance to be Veltic's own managed cloud. Nothing else may call
   itself Veltic Cloud or quote Veltic compute prices in live mode. Mock mode is the
   deterministic demo of the managed product. */
export const managedCloud = (env: Env) => env.VELTIC_MANAGED_CLOUD === "on";
export function computeDriver(env: Env): z.infer<typeof computeDriverName> {
  if (env.MODEL_MODE !== "live") return "mock";
  const name = env.SANDBOX_DRIVER ?? "docker";
  return name === "fly" || name === "runner" ? name : "docker";
}
/* The built-in target's name, for messages that can't wait for runner health. */
export function builtInComputeName(env: Env) {
  if (managedCloud(env)) return "Veltic Cloud";
  return {
    mock: "Veltic Cloud",
    docker: "Docker on this server",
    fly: "Fly.io Machines",
    runner: "This server's runner",
  }[computeDriver(env)];
}
