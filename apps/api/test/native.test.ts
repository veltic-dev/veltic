import { readTicket } from "@veltic/agents";
import { runDueJobs, schema } from "@veltic/db";
import { Agentd, type WorkspaceHealth } from "@veltic/sandbox";
import type { NativeState, ProjectRole, WorkspaceBody } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { liveSecret } from "../src/live.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let original: typeof schema.agentWorkspaces.$inferSelect;
const health: WorkspaceHealth = {
  ok: true,
  root: "/Users/builder/Library/Developer/Veltic/workspaces/native-test",
  agentdDir: "/Users/builder/Library/Application Support/Veltic Host/agentd",
  os: "darwin",
  arch: "arm64",
  host: true,
  apple: { xcode: "Xcode 27.0", axe: true, serveSim: true },
  android: null,
};
const device = { udid: "workspace-owned-device", name: "Veltic native-test", runtime: "iOS 27.0", state: "Booted" };
const image = {
  image: Buffer.from("native screen").toString("base64"),
  mimeType: "image/jpeg",
  url: `simulator://${device.udid}`,
  screen: { width: 402, height: 874 },
  viewport: { width: 368, height: 800 },
};
let state: NativeState;
const workspaceHealth = vi.spyOn(Agentd.prototype, "workspaceHealth");
const appleState = vi.spyOn(Agentd.prototype, "appleState");
const screenshot = vi.spyOn(Agentd.prototype, "simulator");
const buildStart = vi.spyOn(Agentd.prototype, "appleBuildStart");
const row = async () =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen)))[0]!;
const jobs = () => ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "agents.nativeBuild"));
const query = (name: string, input: object = {}, who: Session | null = pawel) =>
  trpc(ctx.app, who, "query", name, { workspaceId: ids.pawelLumen, ...input });
const mutate = (name: string, input: object = {}, who: Session | null = pawel) =>
  trpc(ctx.app, who, "mutation", name, { workspaceId: ids.pawelLumen, idempotencyKey: key(), ...input });
const queueBuild = async (extra: object = {}) =>
  mutate("agents.nativeBuild", { expectedRevision: (await row()).revision, ...extra });
const drain = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000));

async function withProjectRole(userId: string, role: ProjectRole, run: () => Promise<void>) {
  const where = and(
    eq(schema.projectMembers.accountId, original.accountId),
    eq(schema.projectMembers.projectId, original.projectId),
    eq(schema.projectMembers.userId, userId),
  );
  const [membership] = await ctx.db.select().from(schema.projectMembers).where(where);
  const teamMembership = and(
    eq(schema.teamMembers.accountId, original.accountId),
    eq(schema.teamMembers.userId, userId),
  );
  const teams = await ctx.db.select().from(schema.teamMembers).where(teamMembership);
  await ctx.db.delete(schema.teamMembers).where(teamMembership);
  await ctx.db.update(schema.projectMembers).set({ role }).where(where);
  try {
    await run();
  } finally {
    await ctx.db.update(schema.projectMembers).set({ role: membership!.role }).where(where);
    if (teams.length) await ctx.db.insert(schema.teamMembers).values(teams);
  }
}

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  original = structuredClone(await row());
});
beforeEach(async () => {
  state = {
    available: true,
    message: "",
    devices: [device],
    projects: [{ path: "native/App.xcodeproj", kind: "project", schemes: ["App"] }],
    build: { status: "idle", summary: "No native build has run yet.", lines: [] },
    stream: null,
  };
  workspaceHealth.mockReset().mockResolvedValue(health);
  appleState.mockReset().mockImplementation(async () => structuredClone(state));
  screenshot.mockReset().mockResolvedValue({ summary: "Simulator captured", device, ...image });
  buildStart.mockReset().mockResolvedValue({ accepted: true });
  const body: WorkspaceBody = {
    ...(structuredClone(original.body) as WorkspaceBody),
    engine: "live",
    live: { turn: "idle", steps: 0 },
  };
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body, status: "done", revision: original.revision })
    .where(eq(schema.agentWorkspaces.id, original.id));
  await ctx.db.delete(schema.jobs).where(eq(schema.jobs.kind, "agents.nativeBuild"));
  await ctx.db
    .insert(schema.sandboxes)
    .values({
      workspaceId: original.id,
      accountId: original.accountId,
      ownerUserId: original.ownerUserId,
      driver: "host",
      externalId: "native-test",
      url: "http://127.0.0.1:1",
      state: "running",
    })
    .onConflictDoUpdate({ target: schema.sandboxes.workspaceId, set: { state: "running" } });
});
afterAll(async () => {
  vi.restoreAllMocks();
  await ctx?.stop();
});

describe("native workspace access", () => {
  it.each(["viewer", "guest"] as const)("lets the %s owner read while blocking device mutations and operation replay", async (role) => {
    const input = { action: "tap", platform: "android", x: 20, y: 40, idempotencyKey: key() };
    expect((await mutate("agents.simulator", { ...input, platform: "ios" })).code).toBeUndefined();
    screenshot.mockClear();
    workspaceHealth.mockClear();
    await withProjectRole(original.ownerUserId, role, async () => {
      expect((await mutate("agents.simulator", { ...input, platform: "ios" })).code).toBe("NOT_FOUND");
      expect((await mutate("agents.simulator", { ...input, idempotencyKey: key() })).code).toBe("NOT_FOUND");
      expect((await queueBuild({ platform: "android" })).code).toBe("NOT_FOUND");
      expect(workspaceHealth).not.toHaveBeenCalled();
      expect(screenshot).not.toHaveBeenCalled();
      expect(await jobs()).toHaveLength(0);
      expect((await query("agents.nativeState")).code).toBeUndefined();
      expect((await query("agents.nativeScreenshot")).code).toBeUndefined();
    });
  });

  it("keeps device access private even for another project Admin", async () => {
    await withProjectRole("user_sarah", "admin", async () => {
      expect((await query("agents.nativeState", {}, sarah)).code).toBe("NOT_FOUND");
      expect((await query("agents.nativeScreenshot", { platform: "android" }, sarah)).code).toBe("NOT_FOUND");
      expect((await mutate("agents.simulator", { platform: "android", action: "boot" }, sarah)).code).toBe("NOT_FOUND");
      expect(workspaceHealth).not.toHaveBeenCalled();
    });
  });

  it("keeps seeded mock workspaces as concepts without contacting agentd", async () => {
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: original.body })
      .where(eq(schema.agentWorkspaces.id, original.id));
    const result = await query("agents.nativeState");
    expect(result.code).toBeUndefined();
    expect(result.data).toMatchObject({
      available: false,
      message: "Native previews are interactive concepts in this workspace.",
      devices: [],
      build: { status: "idle" },
    });
    expect((await queueBuild()).code).toBe("BAD_REQUEST");
    expect(workspaceHealth).not.toHaveBeenCalled();
    expect(appleState).not.toHaveBeenCalled();
    expect(buildStart).not.toHaveBeenCalled();
  });

  it("requires workspace ownership before querying health, screens, controls, builds or preview tickets", async () => {
    const operations = [
      { kind: "query" as const, name: "agents.nativeState", input: {} },
      { kind: "query" as const, name: "agents.nativeScreenshot", input: {} },
      { kind: "query" as const, name: "agents.livePreview", input: { service: "native" } },
      {
        kind: "mutation" as const,
        name: "agents.simulator",
        input: { action: "tap", x: 20, y: 40, idempotencyKey: key() },
      },
      {
        kind: "mutation" as const,
        name: "agents.nativeBuild",
        input: { expectedRevision: original.revision, idempotencyKey: key() },
      },
    ];
    for (const who of [null, sarah, olga]) {
      for (const operation of operations) {
        const result = await trpc(ctx.app, who, operation.kind, operation.name, {
          workspaceId: original.id,
          ...operation.input,
        });
        expect(result.code, operation.name).toBe(who ? "NOT_FOUND" : "UNAUTHORIZED");
      }
    }
    expect(workspaceHealth).not.toHaveBeenCalled();
    expect(appleState).not.toHaveBeenCalled();
    expect(screenshot).not.toHaveBeenCalled();
    expect(buildStart).not.toHaveBeenCalled();
  });

  it("reports missing Xcode and stopped compute as setup states", async () => {
    workspaceHealth.mockResolvedValueOnce({ ...health, os: "linux", apple: null });
    expect((await query("agents.nativeState")).data).toMatchObject({
      available: false,
      message: expect.stringContaining("Needs a Mac with Xcode"),
    });
    workspaceHealth.mockResolvedValueOnce({ ...health, apple: { ...health.apple!, xcode: null } });
    expect((await query("agents.nativeScreenshot")).code).toBe("BAD_REQUEST");
    await ctx.db
      .update(schema.sandboxes)
      .set({ state: "stopped" })
      .where(eq(schema.sandboxes.workspaceId, original.id));
    expect((await query("agents.nativeState")).data).toMatchObject({
      available: false,
      message: "Start the workspace to connect its native preview.",
    });
    expect(appleState).not.toHaveBeenCalled();
    expect(screenshot).not.toHaveBeenCalled();
  });

  it("returns real screens and sends input only to the selected workspace device", async () => {
    const captured = await query("agents.nativeScreenshot", { device: device.udid });
    expect(captured.data).toMatchObject({ image: image.image, screen: image.screen, viewport: image.viewport });
    expect(screenshot).toHaveBeenLastCalledWith({ action: "screenshot", device: device.udid });
    const input = { action: "tap", device: device.udid, x: 20, y: 40, idempotencyKey: key() };
    const tapped = await mutate("agents.simulator", input);
    expect(tapped.code).toBeUndefined();
    expect((await mutate("agents.simulator", input)).data).toEqual(tapped.data);
    expect(screenshot).toHaveBeenLastCalledWith({ action: "tap", device: device.udid, x: 20, y: 40 });
    const foreign = await v1(ctx.app, { token: sarah.token }, "GET", `/v1/workspaces/${original.id}/native/screenshot`);
    expect(foreign.status).toBe(404);
    expect(screenshot).toHaveBeenCalledTimes(2);
  });
});

describe("native build intent", () => {
  it.each(["viewer", "guest"] as const)("fails a queued build if its owner becomes a %s", async (role) => {
    expect((await queueBuild()).data).toEqual({ accepted: true });
    workspaceHealth.mockClear();
    await withProjectRole(original.ownerUserId, role, async () => {
      expect(await drain()).toBe(1);
      expect(buildStart).not.toHaveBeenCalled();
      expect(workspaceHealth).not.toHaveBeenCalled();
      expect((await row()).body).toMatchObject({ nativeBuildRequest: { status: "failed" } });
      expect((await query("agents.nativeState")).data).toMatchObject({ build: { status: "failed" } });
    });
  });

  it("queues an idempotent build at the expected revision, then starts it through a durable job", async () => {
    const input = {
      expectedRevision: original.revision,
      idempotencyKey: key(),
      cwd: "native",
      scheme: "App",
      device: device.udid,
    };
    const accepted = await mutate("agents.nativeBuild", input);
    expect(accepted.data).toEqual({ accepted: true });
    expect((await mutate("agents.nativeBuild", input)).data).toEqual(accepted.data);
    expect(await jobs()).toHaveLength(1);
    expect(buildStart).not.toHaveBeenCalled();
    const queued = await row();
    const request = (queued.body as WorkspaceBody).nativeBuildRequest!;
    expect(queued.revision).toBe(original.revision + 1);
    expect(request.status).toBe("pending");
    expect((await query("agents.nativeState")).data).toMatchObject({
      build: { id: request.id, status: "running", summary: "Build queued" },
    });
    expect((await queueBuild()).code).toBe("CONFLICT");
    expect(await drain()).toBe(1);
    expect(buildStart).toHaveBeenCalledExactlyOnceWith({
      id: request.id,
      cwd: "native",
      scheme: "App",
      device: device.udid,
    });
    expect((await row()).body).toMatchObject({ nativeBuildRequest: { id: request.id, status: "started" } });
    expect((await jobs())[0]).toMatchObject({ status: "done", attempts: 1 });
    state.build = {
      id: request.id,
      status: "failed",
      summary: "App.swift:12: missing argument",
      lines: ["error: missing argument"],
    };
    expect((await query("agents.nativeState")).data).toMatchObject({
      build: { status: "failed", summary: "App.swift:12: missing argument" },
    });
  });

  it("rejects stale revisions without queuing or starting a build", async () => {
    const result = await mutate("agents.nativeBuild", { expectedRevision: original.revision + 1 });
    expect(result.code).toBe("PRECONDITION_FAILED");
    expect(await jobs()).toHaveLength(0);
    expect(buildStart).not.toHaveBeenCalled();
    expect(workspaceHealth).not.toHaveBeenCalled();
  });

  it("retains a launch failure after the job finishes and the client reconnects", async () => {
    expect((await queueBuild()).data).toEqual({ accepted: true });
    buildStart.mockRejectedValueOnce(new Error("Xcode first launch must be completed on this Mac."));
    expect(await drain()).toBe(1);
    expect((await row()).body).toMatchObject({
      nativeBuildRequest: { status: "failed", message: "Xcode first launch must be completed on this Mac." },
    });
    expect((await query("agents.nativeState")).data).toMatchObject({
      build: { status: "failed", summary: "Xcode first launch must be completed on this Mac." },
    });
    expect((await query("agents.nativeState")).data).toMatchObject({ build: { status: "failed" } });
  });
});

describe("native preview tickets", () => {
  it("authorizes the declared simulator viewer port and ignores caller-supplied ports", async () => {
    state.stream = { port: 4102, udid: device.udid };
    const preview = await query("agents.livePreview", { service: "native", port: 54329 });
    expect(preview.code).toBeUndefined();
    const token = new URL(preview.data.url).searchParams.get("__vt");
    const ticket = readTicket(liveSecret(), token)!;
    expect(ticket).toMatchObject({ w: original.id, u: original.ownerUserId, p: 4102 });
    expect(ticket.e).toBeGreaterThan(Date.now());
    expect(ticket.e).toBeLessThanOrEqual(Date.now() + 10 * 60_000);
    expect(readTicket(liveSecret(), `${token}tampered`)).toBeNull();
  });

  it("does not issue a stream ticket when the viewer is unavailable", async () => {
    expect((await query("agents.livePreview", { service: "native" })).data).toMatchObject({
      url: null,
      message: expect.stringContaining("refreshing screenshots"),
    });
    expect((await query("agents.livePreview", { service: "native" }, sarah)).code).toBe("NOT_FOUND");
    expect(
      await ctx.db
        .select()
        .from(schema.jobs)
        .where(and(eq(schema.jobs.kind, "agents.nativeBuild"), eq(schema.jobs.status, "pending"))),
    ).toHaveLength(0);
  });
});
