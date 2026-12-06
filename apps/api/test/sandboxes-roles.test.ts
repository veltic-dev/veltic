import { schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

const readers = ["viewer", "guest"] as const;
type Reader = (typeof readers)[number];
type Workspace = typeof schema.agentWorkspaces.$inferSelect;
let ctx: Awaited<ReturnType<typeof startApp>>;
let sessions: Record<Reader | "pawel" | "sarah", Session>;
let workspaces: Record<Reader, Workspace>;
let otherWorkspace: Workspace;
const query = (who: Session, name: string, input: object = {}) => trpc(ctx.app, who, "query", name, input);
const mutate = (who: Session, name: string, input: object) =>
  trpc(ctx.app, who, "mutation", name, { ...input, idempotencyKey: key() });

beforeAll(async () => {
  ctx = await startApp();
  const [pawel, sarah, viewer, guest] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "viewer"),
    signIn(ctx.app, "guest"),
  ]);
  sessions = { pawel, sarah, viewer, guest };
  otherWorkspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, "email-signin"))
  )[0]!;
  workspaces = {} as Record<Reader, Workspace>;
  for (const who of readers) {
    const [workspace] = await ctx.db
      .insert(schema.agentWorkspaces)
      .values({
        accountId: otherWorkspace.accountId,
        projectId: otherWorkspace.projectId,
        ownerUserId: `user_${who}`,
        slug: `${who}-retained-workspace`,
        name: `${who} retained workspace`,
        status: "stopped",
      })
      .returning();
    workspaces[who] = workspace!;
    const scope = { accountId: workspace!.accountId, ownerUserId: workspace!.ownerUserId, workspaceId: workspace!.id };
    await ctx.db.insert(schema.sandboxWorkspaceSettings).values({
      ...scope,
      allowances: [`${who}.example.com`],
      databases: [{ name: "app", kind: "sqlite", target: `${who}/app.sqlite` }],
    });
    const [backup] = await ctx.db
      .insert(schema.sandboxBackups)
      .values({ ...scope, status: "succeeded" })
      .returning();
    await ctx.db.insert(schema.sandboxRestores).values({
      ...scope,
      backupId: backup!.id,
      status: "succeeded",
      report: { marker: `${who}-restore` },
    });
  }
});
afterAll(() => ctx?.stop());

it.each(readers)("lets a %s read retained private sandbox data while refusing mutations", async (who) => {
  const session = sessions[who];
  const workspace = workspaces[who];
  const input = { workspaceId: workspace.id };
  const settings = await query(session, "sandboxes.settings", input);
  expect(settings.status, settings.message).toBe(200);
  expect(settings.data).toMatchObject({
    allowances: [`${who}.example.com`],
    databases: [{ name: "app", target: `${who}/app.sqlite` }],
    revision: 0,
  });
  const backups = await query(session, "sandboxes.backups", input);
  expect(backups.status, backups.message).toBe(200);
  expect(backups.data).toEqual([expect.objectContaining({ workspaceId: workspace.id, status: "succeeded" })]);
  const restores = await query(session, "sandboxes.restores", input);
  expect(restores.status, restores.message).toBe(200);
  expect(restores.data).toEqual([expect.objectContaining({ report: { marker: `${who}-restore` } })]);

  for (const [name, path, patch] of [
    ["allow", "allow", { hostname: "added.example.com" }],
    ["declareData", "databases", { databases: [] }],
    ["backup", "backups", {}],
    ["restore", "restore", {}],
  ] as const) {
    const denied = await mutate(session, `sandboxes.${name}`, { ...input, expectedRevision: 0, ...patch });
    expect(denied.code, name).toBe("NOT_FOUND");
    const http = await v1(ctx.app, session, "POST", `/v1/workspaces/${workspace.id}/sandbox/${path}`, {
      body: patch,
      headers: { "idempotency-key": key(), "if-match": "0" },
    });
    expect(http.status, name).toBe(404);
  }
  expect((await query(session, "sandboxes.settings", input)).data).toEqual(settings.data);
  expect((await query(session, "sandboxes.backups", input)).data).toEqual(backups.data);
  expect((await query(session, "sandboxes.restores", input)).data).toEqual(restores.data);
});

it.each(readers)("keeps other project members' sandbox data private from a %s", async (who) => {
  const otherReader = who === "viewer" ? "guest" : "viewer";
  for (const workspace of [otherWorkspace, workspaces[otherReader]]) {
    for (const name of ["settings", "backups", "restores"]) {
      expect((await query(sessions[who], `sandboxes.${name}`, { workspaceId: workspace.id })).code, name).toBe(
        "NOT_FOUND",
      );
      const http = await v1(ctx.app, sessions[who], "GET", `/v1/workspaces/${workspace.id}/sandbox/${name}`);
      expect(http.status, name).toBe(404);
    }
  }
});

it("lets an organization Admin update network policy while denying Members, Viewers and Guests", async () => {
  const before = await query(sessions.pawel, "sandboxes.policy");
  const input = {
    expectedRevision: before.data.revision,
    policy: { allowedHosts: ["admin.example.com"], allowWorkspaceExtensions: false },
  };
  for (const who of ["sarah", ...readers] as const)
    expect((await mutate(sessions[who], "sandboxes.setPolicy", input)).code, who).toBe("NOT_FOUND");
  expect((await query(sessions.viewer, "sandboxes.policy")).status).toBe(200);
  expect((await query(sessions.guest, "sandboxes.policy")).code).toBe("NOT_FOUND");
  expect((await query(sessions.pawel, "sandboxes.policy")).data).toEqual(before.data);

  const membership = and(
    eq(schema.accountMembers.accountId, otherWorkspace.accountId),
    eq(schema.accountMembers.userId, "user_sarah"),
  );
  await ctx.db.update(schema.accountMembers).set({ role: "admin" }).where(membership);
  try {
    const updated = await mutate(sessions.sarah, "sandboxes.setPolicy", input);
    expect(updated.status, updated.message).toBe(200);
    expect(updated.data).toMatchObject({ ...input.policy, revision: before.data.revision + 1 });
    expect((await query(sessions.pawel, "sandboxes.policy")).data).toEqual(updated.data);
    expect(
      (await query(sessions.sarah, "sandboxes.settings", { workspaceId: otherWorkspace.id })).code,
    ).toBe("NOT_FOUND");
  } finally {
    await ctx.db.update(schema.accountMembers).set({ role: "member" }).where(membership);
  }
});

it.each(readers)("lets a %s read shared review checks without running checks or merging", async (who) => {
  const [review] = await ctx.db
    .select()
    .from(schema.sharedChanges)
    .where(and(eq(schema.sharedChanges.projectId, otherWorkspace.projectId), eq(schema.sharedChanges.status, "review")));
  expect(review).toBeDefined();
  const shared = await query(sessions[who], "board.getReview", { shareId: review!.id });
  expect(shared.status, shared.message).toBe(200);
  expect(shared.data.checks.length).toBeGreaterThan(0);
  expect(shared.data.source).toBeNull();
  for (const name of ["runChecks", "merge"])
    expect(
      (await mutate(sessions[who], `board.${name}`, { shareId: review!.id, expectedRevision: review!.revision })).code,
      name,
    ).toBe("NOT_FOUND");
});
