import { requireAction, schedule, schema, type Executor } from "@veltic/db";
import { agentdFor, hasAndroidSdk, type Agentd } from "@veltic/sandbox";
import {
  VelticError,
  type AuthContext,
  type NativeBuildInput,
  type NativePlatform,
  type NativeState,
  type SimulatorInput,
} from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { forEngine, own } from "./store.ts";
import { redactWorkspaceData } from "./redaction.ts";
import { workspaceMetadata } from "./workspace-view.ts";

type Context = AuthContext & { db: Executor; secret: string };
const NEEDS_NATIVE =
  "Needs a Mac with Xcode for iOS, or a host with the Android SDK for Android. Run this workspace on a compatible device with Veltic Host.";
const unavailable = (message: string): NativeState => ({
  available: false,
  message,
  devices: [],
  projects: [],
  build: { status: "idle", summary: "No native build has run yet.", lines: [] },
  stream: null,
});

async function client(db: Executor, workspaceId: string, secret: string): Promise<Agentd | null> {
  const [box] = await db.select().from(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, workspaceId));
  if (!box || box.state !== "running") return null;
  return agentdFor(
    { driver: box.driver, externalId: box.externalId, url: box.url, headers: box.headers as Record<string, string> },
    workspaceId,
    secret,
  );
}
const appleReady = (health: Awaited<ReturnType<Agentd["workspaceHealth"]>>) =>
  health.os === "darwin" && !!health.apple?.xcode;
/* The workspace's agentd, gated on the tooling the requested platform needs: Xcode on a
   Mac for ios and macos, the Android SDK on any host for android. */
async function nativeClient(ctx: Context, workspaceId: string, platform?: NativePlatform) {
  const row = await workspaceMetadata(ctx.db, ctx, workspaceId);
  if (row.engine !== "live")
    throw new VelticError("BAD_REQUEST", "Native execution needs a live workspace on a host with native tooling.");
  const agentd = await client(ctx.db, workspaceId, ctx.secret);
  if (!agentd) throw new VelticError("BAD_REQUEST", "Start this workspace on your host before using native tools.");
  const health = await agentd.workspaceHealth();
  if (platform === "android") {
    if (!hasAndroidSdk(health))
      throw new VelticError(
        "BAD_REQUEST",
        "Needs a host with the Android SDK, an emulator system image and Java. Run this workspace on a device with the Android SDK through Veltic Host.",
      );
    return { agentd, row, platform: "android" as const };
  }
  if (platform === "ios" || platform === "macos" || appleReady(health)) {
    if (!appleReady(health))
      throw new VelticError("BAD_REQUEST", "Needs a Mac with Xcode. Run this workspace on your Mac with Veltic Host.");
    return { agentd, row, platform: platform ?? ("ios" as const) };
  }
  if (hasAndroidSdk(health)) return { agentd, row, platform: "android" as const };
  throw new VelticError("BAD_REQUEST", "Needs a Mac with Xcode. Run this workspace on your Mac with Veltic Host.");
}
/* One merged view when a host offers both toolchains; a single state passes through. */
function mergeStates(apple: NativeState | null, android: NativeState | null): NativeState {
  if (!apple) return android!;
  if (!android) return apple;
  const builds = [apple.build, android.build];
  const build = builds.find((b) => b.status === "running") ?? builds.find((b) => b.status !== "idle") ?? apple.build;
  return {
    available: apple.available || android.available,
    message: apple.available || android.available ? "" : [apple.message, android.message].filter(Boolean).join(" "),
    devices: [
      ...apple.devices.map((d) => ({ ...d, platform: d.platform ?? ("ios" as const) })),
      ...android.devices.map((d) => ({ ...d, platform: d.platform ?? ("android" as const) })),
    ],
    projects: [
      ...apple.projects.map((p) => ({ ...p, platform: p.platform ?? ("ios" as const) })),
      ...android.projects.map((p) => ({ ...p, platform: p.platform ?? ("android" as const) })),
    ],
    build,
    stream: apple.stream,
  };
}
export async function nativeState(ctx: Context, input: { workspaceId: string }) {
  const row = await workspaceMetadata(ctx.db, ctx, input.workspaceId);
  const body = row;
  if (body.engine !== "live") return unavailable("Native previews are interactive concepts in this workspace.");
  const agentd = await client(ctx.db, row.id, ctx.secret);
  if (!agentd) return unavailable("Start the workspace to connect its native preview.");
  const health = await agentd.workspaceHealth();
  const appleOk = appleReady(health);
  const androidOk = hasAndroidSdk(health);
  if (!appleOk && !androidOk) return unavailable(NEEDS_NATIVE);
  const [appleState, androidState] = await Promise.all([
    appleOk ? agentd.appleState() : Promise.resolve(null),
    androidOk ? agentd.androidState().catch(() => null) : Promise.resolve(null),
  ]);
  if (!appleState && !androidState) return unavailable(NEEDS_NATIVE);
  const state = mergeStates(appleState, androidState);
  const request = body.nativeBuildRequest;
  if (request && request.id !== state.build.id) {
    if (request.status === "pending")
      state.build = {
        id: request.id,
        status: "running",
        summary: "Build queued",
        lines: ["Build queued on your Mac."],
      };
    if (request.status === "failed")
      state.build = {
        id: request.id,
        status: "failed",
        summary: request.message ?? "Build could not start.",
        lines: [request.message ?? "Build could not start."],
      };
  }
  return redactWorkspaceData(ctx.db, row, state);
}
export async function nativeScreenshot(
  ctx: Context,
  input: { workspaceId: string; device?: string; platform?: NativePlatform },
) {
  const { agentd, platform, row } = await nativeClient(ctx, input.workspaceId, input.platform);
  return redactWorkspaceData(
    ctx.db,
    row,
    await agentd.simulator({
      action: "screenshot",
      ...(input.device ? { device: input.device } : {}),
      ...(input.platform ? { platform: input.platform } : platform === "android" ? { platform } : {}),
    }),
  );
}
export async function simulator(ctx: Context, input: SimulatorInput & { workspaceId: string }) {
  await requireAction(ctx.db, ctx, "workspace.write", { workspaceId: input.workspaceId });
  const { agentd, platform, row } = await nativeClient(ctx, input.workspaceId, input.platform);
  const { workspaceId: _workspaceId, ...action } = input;
  return redactWorkspaceData(
    ctx.db,
    row,
    await agentd.simulator(platform === "android" && !action.platform ? { ...action, platform } : action),
  );
}
export async function nativeBuild(
  ctx: Context,
  input: NativeBuildInput & { workspaceId: string; expectedRevision: number },
) {
  await requireAction(ctx.db, ctx, "workspace.write", { workspaceId: input.workspaceId });
  const d = await own(ctx.db, ctx, input.workspaceId, input.expectedRevision);
  const { platform } = await nativeClient(ctx, input.workspaceId, input.platform);
  if (d.status === "stopped" || d.status === "failed")
    throw new VelticError("BAD_REQUEST", "Start the workspace before building the app.");
  const agentd = (await client(ctx.db, d.id, ctx.secret))!;
  const state = platform === "android" ? await agentd.androidState() : await agentd.appleState();
  if (state.build.status === "running" || d.body.nativeBuildRequest?.status === "pending")
    throw new VelticError("IN_PROGRESS", "A native build is already queued or running.");
  const { workspaceId, expectedRevision: _revision, ...build } = input;
  const id = randomUUID();
  d.body.nativeBuildRequest = { id, status: "pending" };
  d.event(
    platform === "android" ? "Native build queued on your Android host." : "Native build queued on your Mac.",
    "system",
  );
  await d.commit(ctx.db);
  await schedule(ctx.db, {
    accountId: ctx.accountId,
    kind: "agents.nativeBuild",
    payload: { workspaceId, ownerUserId: ctx.userId, id, build },
  });
  return { accepted: true as const };
}
export async function runNativeBuild(
  db: Executor,
  accountId: string,
  payload: Record<string, unknown>,
  secret: string,
) {
  const workspaceId = String(payload.workspaceId);
  const d = await forEngine(db, accountId, workspaceId);
  if (!d || d.body.nativeBuildRequest?.id !== payload.id) return;
  const request = d.body.nativeBuildRequest;
  if (!request) return;
  try {
    const build = payload.build as NativeBuildInput;
    await requireAction(db, { accountId, userId: String(payload.ownerUserId) }, "workspace.write", { workspaceId });
    const { agentd, platform } = await nativeClient(
      { db, accountId, userId: String(payload.ownerUserId), secret },
      workspaceId,
      build.platform,
    );
    if (d.status === "stopped" || d.status === "failed")
      throw new Error("The workspace stopped before the build could start.");
    if (platform === "android") await agentd.androidBuildStart({ ...build, id: String(payload.id) });
    else await agentd.appleBuildStart({ ...build, id: String(payload.id) });
    request.status = "started";
  } catch (error) {
    request.status = "failed";
    request.message = error instanceof Error ? error.message : String(error);
    d.event(request.message, "system");
  }
  await d.commit(db, { bump: false });
}
export async function nativePreviewPort(db: Executor, workspaceId: string, secret: string) {
  const agentd = await client(db, workspaceId, secret);
  if (!agentd) return null;
  const health = await agentd.workspaceHealth();
  if (health.os !== "darwin" || !health.apple?.xcode) return null;
  return (await agentd.appleState()).stream?.port ?? null;
}
