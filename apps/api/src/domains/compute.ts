import { projectAccessCondition, schema } from "@veltic/db";
import {
  builtInComputeName as sharedBuiltInComputeName,
  computeDriver as sharedComputeDriver,
  managedCloud as sharedManagedCloud,
  computeTargetOf,
  contracts,
  sandboxRates,
  type BuiltInCompute,
  type InfrastructureView,
  type SandboxIsolation,
} from "@veltic/shared";
import { and, asc, eq } from "drizzle-orm";
import { getHostHub } from "../hosts/hub.ts";
import { authorizeInstance } from "../instance-access.ts";
import { op, type OpCtx } from "../op.ts";
import { asQuery, t } from "../procedures.ts";
import { instanceRunnerStatus } from "../runner/operator.ts";

const { agentWorkspaces, hosts, targets } = schema;

const managedCloud = (env = process.env) => sharedManagedCloud(env);
const computeDriver = (env = process.env) => sharedComputeDriver(env);
export const builtInComputeName = (env = process.env) => sharedBuiltInComputeName(env);

const money = (value: number) => `$${value.toFixed(2)}`;
const isolationOf = (driver: BuiltInCompute["driver"], env: NodeJS.ProcessEnv): SandboxIsolation | null =>
  driver === "fly" ? "vm" : driver === "docker" ? (env.RUNNER_RUNTIME === "runsc" ? "gvisor" : "container") : null;

export async function builtInCompute(env = process.env): Promise<BuiltInCompute> {
  const driver = computeDriver(env);
  const mode = env.MODEL_MODE === "live" ? ("live" as const) : ("mock" as const);
  const managed = managedCloud(env);
  const name = builtInComputeName(env);
  const region = env.FLY_REGION ?? "cdg";
  const hourly =
    driver === "fly"
      ? sandboxRates({ driver, region, memoryMb: Number(env.FLY_SANDBOX_MEMORY_MB) || undefined }).hourly
      : 0;
  const base = { mode, driver, managedCloud: managed, name, concepts: mode === "mock" };
  if (driver === "mock")
    return {
      ...base,
      operator: "simulated",
      operatorLabel: "Simulated in mock mode",
      location: "Simulated sandbox pool",
      cost: {
        basis: "simulated",
        hourly: 0.08,
        label: "$0.08/h while active",
        note: "Illustrative mock-mode rate; nothing runs or is billed",
      },
      isolation: null,
      status: "configured",
    };
  if (driver === "runner") {
    const runner = await instanceRunnerStatus(getHostHub());
    return {
      ...base,
      operator: managed ? "veltic" : "instance",
      operatorLabel: managed ? "Operated by Veltic" : "Operated by this server's administrator",
      location: "Self-hosted · this installation's Docker runner",
      cost: managed
        ? { basis: "veltic", hourly: 0, label: "No compute charge", note: "Runs on Veltic's runner" }
        : { basis: "none", hourly: 0, label: "No Veltic charge", note: "Runs on this server's own hardware" },
      isolation: runner.isolation,
      status: runner.status === "connected" ? "connected" : runner.status,
    };
  }
  if (driver === "fly")
    return {
      ...base,
      operator: managed ? "veltic" : "instance",
      operatorLabel: managed ? "Operated by Veltic" : "Operated by this server's administrator",
      location: `Fly.io · region ${region}`,
      cost: managed
        ? { basis: "veltic", hourly, label: `${money(hourly)}/h while active`, note: "Billed with your Veltic usage" }
        : {
            basis: "provider",
            hourly,
            label: "Billed by Fly.io",
            note: `About ${money(hourly)}/h per running workspace at Fly.io list prices, paid by this server's operator`,
          },
      isolation: isolationOf(driver, env),
      status: "configured",
    };
  return {
    ...base,
    operator: managed ? "veltic" : "instance",
    operatorLabel: managed ? "Operated by Veltic" : "Operated by this server's administrator",
    location: "Local Docker on the API's machine",
    cost: managed
      ? { basis: "veltic", hourly: 0, label: "No compute charge", note: "Runs on Veltic's Docker host" }
      : { basis: "none", hourly: 0, label: "No Veltic charge", note: "Runs on this server's own hardware" },
    isolation: isolationOf(driver, env),
    status: "configured",
  };
}

function controlPlane(env: NodeJS.ProcessEnv): Omit<InfrastructureView["controlPlane"], "operator"> {
  const raw = env.VELTIC_VERSION ?? env.COMMIT_SHA ?? "development";
  const version = /^[a-zA-Z0-9._+/-]{1,180}$/.test(raw) ? raw : "unknown";
  if (managedCloud(env)) return { kind: "managed", name: "Veltic Cloud", detail: "Operated by Veltic", version };
  if (env.VELTIC_DOMAIN)
    return {
      kind: "selfhost",
      name: "Self-hosted installation",
      detail: `${env.VELTIC_DOMAIN} · operated by this server's administrator`,
      version,
    };
  return {
    kind: "local",
    name: "Development server",
    detail: env.NODE_ENV === "production" ? "Operated by this server's administrator" : "Running from a checkout",
    version,
  };
}

async function isOperator(ctx: OpCtx) {
  try {
    await authorizeInstance(ctx);
    return true;
  } catch {
    return false;
  }
}

async function infrastructure(ctx: OpCtx): Promise<InfrastructureView> {
  const env = process.env;
  const operator = await isOperator(ctx);
  const compute = await builtInCompute(env);
  const hub = getHostHub();
  const runner = compute.driver === "runner" ? await instanceRunnerStatus(hub) : null;
  const devices = await ctx.db
    .select({
      id: hosts.id,
      name: hosts.name,
      os: hosts.os,
      capabilities: hosts.capabilities,
      revokedAt: hosts.revokedAt,
    })
    .from(hosts)
    .where(and(eq(hosts.accountId, ctx.accountId), eq(hosts.ownerUserId, ctx.userId)))
    .orderBy(asc(hosts.createdAt));
  const concepts = compute.concepts
    ? await ctx.db
        .select({ id: targets.id, name: targets.name })
        .from(targets)
        .where(and(eq(targets.accountId, ctx.accountId), eq(targets.ownerUserId, ctx.userId)))
        .orderBy(asc(targets.createdAt))
    : [];
  const workspaces = await ctx.db
    .select({ status: agentWorkspaces.status, body: agentWorkspaces.body })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, ctx.accountId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        projectAccessCondition(ctx, agentWorkspaces.projectId),
      ),
    );
  const placements = new Map<string, InfrastructureView["placement"][number]>();
  placements.set("managed", { kind: "builtin", id: "managed", name: compute.name, total: 0, running: 0 });
  for (const device of devices)
    placements.set(device.id, { kind: "host", id: device.id, name: device.name, total: 0, running: 0 });
  for (const target of concepts)
    placements.set(target.id, {
      kind: "target",
      id: target.id,
      name: `${target.name} (simulated)`,
      total: 0,
      running: 0,
    });
  for (const workspace of workspaces) {
    const ref = computeTargetOf(workspace.body as Record<string, unknown>);
    const place = placements.get(ref.id) ?? placements.get("managed")!;
    place.total += 1;
    if (["running", "starting"].includes(workspace.status)) place.running += 1;
  }
  return {
    controlPlane: { ...controlPlane(env), operator },
    compute,
    runner: runner && {
      status: runner.status,
      lastSeenAt: runner.lastSeenAt,
      isolation: runner.isolation,
      workspaceCount: operator ? runner.workspaceCount : null,
      sandboxImageDigest: operator ? runner.sandboxImageDigest : null,
    },
    hosts: {
      enabled: hub?.connection.enabled ?? false,
      devices: devices.map((device) => {
        const live = hub?.state(device.id);
        return {
          id: device.id,
          name: device.name,
          os: device.os,
          status: device.revokedAt ? "revoked" : !live ? "offline" : live.paused ? "paused" : "online",
          isolation: (live?.capabilities ?? device.capabilities)?.isolation ?? null,
        };
      }),
    },
    placement: [...placements.values()],
  };
}

export const computeOps = {
  profile: op(contracts.computeProfile, () => builtInCompute()),
  infrastructure: op(contracts.computeInfrastructure, (ctx) => infrastructure(ctx)),
};

export const computeRouter = t.router({
  profile: asQuery(computeOps.profile),
  infrastructure: asQuery(computeOps.infrastructure),
});
