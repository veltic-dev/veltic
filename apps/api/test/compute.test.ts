import { schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import type { InfrastructureView } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { builtInCompute } from "../src/domains/compute.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => ctx?.stop());

describe("the built-in compute profile follows the server's configuration", () => {
  it("keeps the deterministic managed demo in mock mode, marked simulated", async () => {
    expect(await builtInCompute({ MODEL_MODE: "mock" })).toMatchObject({
      mode: "mock",
      driver: "mock",
      name: "Veltic Cloud",
      operator: "simulated",
      cost: { basis: "simulated" },
      concepts: true,
    });
  });

  it("names local Docker and states no Veltic charge and container isolation", async () => {
    const docker = await builtInCompute({ MODEL_MODE: "live" });
    expect(docker).toMatchObject({
      driver: "docker",
      name: "Docker on this server",
      operator: "instance",
      cost: { basis: "none", label: "No Veltic charge" },
      isolation: "container",
      concepts: false,
    });
    expect(JSON.stringify(docker)).not.toMatch(/Veltic Cloud|\/h/);
    expect(
      await builtInCompute({ MODEL_MODE: "live", SANDBOX_DRIVER: "docker", RUNNER_RUNTIME: "runsc" }),
    ).toMatchObject({ isolation: "gvisor" });
  });

  it("bills a self-operated Fly.io app to its provider and quotes a price only for Veltic Cloud", async () => {
    const own = await builtInCompute({ MODEL_MODE: "live", SANDBOX_DRIVER: "fly", FLY_REGION: "fra" });
    expect(own).toMatchObject({
      name: "Fly.io Machines",
      location: "Fly.io · region fra",
      cost: { basis: "provider", label: "Billed by Fly.io" },
      isolation: "vm",
      managedCloud: false,
    });
    expect(own.name).not.toContain("Veltic");
    const managed = await builtInCompute({
      MODEL_MODE: "live",
      SANDBOX_DRIVER: "fly",
      FLY_REGION: "fra",
      VELTIC_MANAGED_CLOUD: "on",
    });
    expect(managed).toMatchObject({ name: "Veltic Cloud", operator: "veltic", cost: { basis: "veltic" } });
    expect(managed.cost.label).toMatch(/^\$0\.\d\d\/h while active$/);
  });

  it("reports the instance runner's real enrollment state", async () => {
    expect(await builtInCompute({ MODEL_MODE: "live", SANDBOX_DRIVER: "runner" })).toMatchObject({
      driver: "runner",
      name: "This server's runner",
      cost: { basis: "none" },
      status: "not_configured",
      isolation: null,
    });
  });
});

describe("compute.infrastructure", () => {
  const view = async (session: Session) =>
    (await trpc(ctx.app, session, "query", "compute.infrastructure", {})).data as InfrastructureView;
  const ownCount = async (userId: string) =>
    (
      await ctx.db
        .select({ id: schema.agentWorkspaces.id })
        .from(schema.agentWorkspaces)
        .where(eq(schema.agentWorkspaces.ownerUserId, userId))
    ).length;

  it("counts only the caller's own workspaces and hides instance-wide runner details", async () => {
    const mine = await view(pawel);
    const total = mine.placement.reduce((sum, place) => sum + place.total, 0);
    expect(total).toBe(await ownCount(SEED_USERS.pawel.id));
    expect(mine).toMatchObject({ controlPlane: { kind: "local", operator: false }, runner: null });
    const theirs = await view(sarah);
    expect(theirs.placement.reduce((sum, place) => sum + place.total, 0)).toBe(await ownCount(SEED_USERS.sarah.id));
    expect(JSON.stringify(theirs)).not.toContain("Ferryman");
    expect(JSON.stringify(await view(olga))).not.toMatch(/Lumen|Ferryman/);
  });

  it("lists only the caller's paired devices", async () => {
    const [account] = await ctx.db
      .select({ id: schema.accounts.id })
      .from(schema.accounts)
      .where(eq(schema.accounts.slug, "larkspur"));
    await ctx.db.insert(schema.hosts).values({
      accountId: account!.id,
      ownerUserId: SEED_USERS.pawel.id,
      name: "Pawel's studio Mac",
      os: "macos",
      arch: "arm64",
      osVersion: "macOS 27.0",
      version: "0.1.0",
    });
    expect((await view(pawel)).hosts.devices.map((d) => d.name)).toContain("Pawel's studio Mac");
    expect((await view(sarah)).hosts.devices.map((d) => d.name)).not.toContain("Pawel's studio Mac");
    expect((await view(pawel)).placement.some((p) => p.kind === "host" && p.name === "Pawel's studio Mac")).toBe(true);
    await ctx.db
      .delete(schema.hosts)
      .where(and(eq(schema.hosts.ownerUserId, SEED_USERS.pawel.id), eq(schema.hosts.name, "Pawel's studio Mac")));
  });
});

describe("live mode never offers simulated cloud or server targets", () => {
  it("lists only the real built-in target and refuses concept connections", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("SANDBOX_DRIVER", "docker");
    const targets = (await trpc(ctx.app, pawel, "query", "settings.listTargets", {})).data as Array<{
      id: string;
      name: string;
      rate: string;
    }>;
    expect(targets.map((t) => t.id)).toEqual(["managed"]);
    expect(targets[0]).toMatchObject({ name: "Docker on this server", rate: "No Veltic charge" });
    const started = await trpc(ctx.app, pawel, "mutation", "settings.startTarget", {
      provider: "vps",
      values: {},
      idempotencyKey: key(),
    });
    expect(started.code).toBe("BAD_REQUEST");
    expect((await trpc(ctx.app, pawel, "query", "compute.profile", {})).data).toMatchObject({
      driver: "docker",
      concepts: false,
    });
  });
});
