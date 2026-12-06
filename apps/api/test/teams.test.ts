import { schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadIds } from "./fixtures/env.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, viewer: Session, guest: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string;
const q = async (s: Session, name: string, input: object = {}) => trpc(ctx.app, s, "query", name, input);
const m = async (s: Session, name: string, input: object) =>
  trpc(ctx.app, s, "mutation", name, { ...input, idempotencyKey: key() });
const orgRevision = async () => (await q(pawel, "teams.spendVisibility")).data.revision as number;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, viewer, guest, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "viewer"),
    signIn(ctx.app, "guest"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  accountId = (await q(pawel, "account.me")).data.accountId;
});
afterAll(() => ctx?.stop());

describe("roles and project privacy", () => {
  it("lets Viewers read and comment but blocks agents, task edits, merges and settings over both transports", async () => {
    expect((await q(viewer, "board.listTasks", { projectId: ids.lumen })).status).toBe(200);
    const task = (await q(viewer, "board.listTasks", { projectId: ids.lumen })).data[0];
    expect(
      (await m(viewer, "board.moveTask", { taskId: task.id, to: "doing", expectedRevision: task.revision })).code,
    ).toBe("NOT_FOUND");
    const fixture = {
      projectId: ids.lumen,
      name: "Forbidden",
      source: "veltic",
      model: "GPT-6 Astra",
      task: "Review",
      repos: ["lumen-web"],
      mode: "build",
      limit: 10,
      idle: "keep",
      target: "managed",
    };
    const { agentFixtures } = await import("./fixtures/agents.ts");
    const inputs = await agentFixtures({ ...ctx, pawel, ids });
    expect((await m(viewer, "agents.start", { ...inputs["agents.start"], projectId: ids.lumen })).code).toBe(
      "NOT_FOUND",
    );
    const response = await v1(ctx.app, viewer, "POST", `/v1/tasks/${task.id}/move`, {
      body: { to: "doing" },
      headers: { "idempotency-key": key(), "if-match": String(task.revision) },
    });
    expect(response.status).toBe(404);
    expect(
      (
        await m(viewer, "settings.updateProjectSettings", {
          projectId: ids.lumen,
          patch: { name: fixture.name },
          expectedRevision: 0,
        })
      ).code,
    ).toBe("NOT_FOUND");
  });
  it("keeps Guests within assigned projects and shared member lists", async () => {
    const listed = await q(guest, "projects.list");
    expect(listed.data.map((p: { key: string }) => p.key)).toEqual(["LUM"]);
    expect((await q(guest, "board.listTasks", { projectId: ids.ferryman })).code).toBe("NOT_FOUND");
    expect((await q(guest, "settings.orgSettings")).code).toBe("NOT_FOUND");
    expect((await q(guest, "teams.members")).code).toBe("NOT_FOUND");
    expect((await q(guest, "teams.spendVisibility")).data.showMemberSpend).toBe(true);
    expect((await q(guest, "account.me")).data.people.map((p: { id: string }) => p.id)).not.toContain("user_olga");
    expect((await q(viewer, "agents.get", { workspaceId: ids.pawelLumen })).code).toBe("NOT_FOUND");
  });
});

describe("teams and membership", () => {
  it("creates, edits, grants, revokes and deletes teams with revisions and idempotency", async () => {
    const input = {
      name: "Delivery",
      settings: { monthlyBudget: 120, modelPolicy: { kindsOff: ["api"], labsOff: [] } },
      expectedRevision: await orgRevision(),
      idempotencyKey: key(),
    };
    const created = await trpc(ctx.app, pawel, "mutation", "teams.create", input);
    expect(created.status, created.message).toBe(200);
    expect((await trpc(ctx.app, pawel, "mutation", "teams.create", input)).data).toEqual(created.data);
    const teamId = created.data.id;
    expect((await m(sarah, "teams.update", { teamId, name: "No", expectedRevision: 0 })).code).toBe("NOT_FOUND");
    expect(
      (await m(pawel, "teams.setMember", { teamId, userId: "user_sarah", present: true, expectedRevision: 0 })).data
        .revision,
    ).toBe(1);
    expect(
      (await m(pawel, "teams.setProject", { teamId, projectId: ids.ferryman, present: true, expectedRevision: 1 })).data
        .revision,
    ).toBe(2);
    expect((await q(sarah, "projects.list")).data.map((p: { key: string }) => p.key)).toContain("FRY");
    expect((await q(sarah, "repos.list", { projectId: ids.ferryman })).status).toBe(200);
    expect((await q(sarah, "agents.get", { workspaceId: ids.pawelFerryman })).code).toBe("NOT_FOUND");
    expect((await m(pawel, "teams.update", { teamId, name: "Old", expectedRevision: 0 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    expect(
      (
        await m(pawel, "teams.update", {
          teamId,
          name: "Shipping",
          settings: { monthlyBudget: 99 },
          expectedRevision: 2,
        })
      ).data,
    ).toMatchObject({ name: "Shipping", revision: 3 });
    expect(
      (await m(pawel, "teams.setMember", { teamId, userId: "user_sarah", present: false, expectedRevision: 3 })).data
        .revision,
    ).toBe(4);
    expect((await q(sarah, "board.listTasks", { projectId: ids.ferryman })).code).toBe("NOT_FOUND");
    expect(
      (await m(pawel, "teams.setProject", { teamId, projectId: ids.ferryman, present: false, expectedRevision: 4 }))
        .data.projects,
    ).toEqual([]);
    expect((await m(olga, "teams.delete", { teamId, expectedRevision: 5 })).code).toBe("NOT_FOUND");
    expect((await m(pawel, "teams.delete", { teamId, expectedRevision: 5 })).status).toBe(200);
    expect((await q(pawel, "teams.list")).data.map((t: { id: string }) => t.id)).not.toContain(teamId);
  });
  it("limits viewer grants, manages direct membership and removes organization membership", async () => {
    let revision = (await q(pawel, "settings.projectSettings", { projectId: ids.ferryman })).data.revision;
    expect(
      (
        await m(pawel, "teams.setProjectMember", {
          projectId: ids.ferryman,
          userId: "user_viewer",
          role: "member",
          present: true,
          expectedRevision: revision,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await m(pawel, "teams.setProjectMember", {
          projectId: ids.ferryman,
          userId: "user_viewer",
          role: "viewer",
          present: true,
          expectedRevision: revision,
        })
      ).status,
    ).toBe(200);
    expect((await q(viewer, "board.listTasks", { projectId: ids.ferryman })).status).toBe(200);
    revision += 1;
    expect(
      (
        await m(pawel, "teams.setProjectMember", {
          projectId: ids.ferryman,
          userId: "user_viewer",
          role: "viewer",
          present: false,
          expectedRevision: revision,
        })
      ).status,
    ).toBe(200);
    expect((await q(viewer, "board.listTasks", { projectId: ids.ferryman })).code).toBe("NOT_FOUND");
    const removed = await m(pawel, "teams.removeMember", { userId: "user_guest", expectedRevision: 0 });
    expect(removed.status).toBe(200);
    expect((await q(guest, "projects.list")).code).toBe("UNAUTHORIZED");
  });
});

describe("spend visibility and audit", () => {
  it("returns dated spend totals and limits without any private agent fields", async () => {
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.sarahLumen));
    const body = workspace!.body as Record<string, unknown> & { usage: { model: number; compute: number } };
    const previousTotal = (await q(pawel, "teams.spend")).data.total;
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: { ...body, usage: { ...body.usage, model: body.usage.model + 7 } } })
      .where(eq(schema.agentWorkspaces.id, ids.sarahLumen));
    const changed = await m(pawel, "teams.updateMember", {
      userId: "user_sarah",
      role: "billing",
      monthlyLimit: 150,
      expectedRevision: 0,
    });
    expect(changed.data).toMatchObject({ role: "billing", monthlyLimit: 150, revision: 1 });
    expect(
      (await m(pawel, "teams.updateMember", { userId: "user_sarah", role: "member", expectedRevision: 0 })).code,
    ).toBe("PRECONDITION_FAILED");
    const spend = await q(sarah, "teams.spend");
    expect(spend.status, spend.message).toBe(200);
    expect(spend.data.members.find((r: { id: string }) => r.id === "user_sarah")).toMatchObject({ limit: 150 });
    expect(spend.data.total - previousTotal).toBeCloseTo(7);
    expect(JSON.stringify(spend.data)).not.toMatch(/workspace|agent|prompt|activity|sarah-webhooks|email-signin/);
    expect((await q(sarah, "agents.get", { workspaceId: ids.pawelLumen })).code).toBe("NOT_FOUND");
    expect((await q(viewer, "teams.spend")).code).toBe("NOT_FOUND");
    expect((await q(viewer, "teams.spendVisibility")).data.showMemberSpend).toBe(true);
    expect(
      (await m(pawel, "teams.setSpendVisibility", { showMemberSpend: false, expectedRevision: await orgRevision() }))
        .data.showMemberSpend,
    ).toBe(false);
    expect((await q(sarah, "teams.spend")).code).toBe("NOT_FOUND");
    expect((await q(viewer, "teams.spendVisibility")).data.showMemberSpend).toBe(false);
  });
  it("lists only classified shared action metadata with stable filtered cursor pages", async () => {
    await m(pawel, "agents.pause", { workspaceId: ids.pawelFerryman, expectedRevision: 0 });
    const audit = await q(pawel, "teams.audit", { limit: 2 });
    expect(audit.status).toBe(200);
    expect(audit.data.items).toHaveLength(2);
    expect(audit.data.nextCursor).toBeTypeOf("string");
    const second = await q(pawel, "teams.audit", { limit: 2, cursor: audit.data.nextCursor });
    expect(
      second.data.items.every((r: { id: string }) => !audit.data.items.some((p: { id: string }) => r.id === p.id)),
    ).toBe(true);
    const all = await q(pawel, "teams.audit", {
      actor: "user_pawel",
      from: new Date(0).toISOString(),
      to: new Date(Date.now() + 1000).toISOString(),
      limit: 100,
    });
    expect(all.data.items.some((r: { kind: string }) => r.kind === "teams.create")).toBe(true);
    expect(JSON.stringify(all.data)).not.toMatch(/agents.pause|result|workspace|prompt|email-signin/);
    const filtered = await q(pawel, "teams.audit", { projectId: ids.ferryman, kind: "teams.setProjectMember" });
    expect(filtered.data.items.length).toBeGreaterThan(0);
    expect(filtered.data.items.every((r: { projectId: string }) => r.projectId === ids.ferryman)).toBe(true);
    expect((await q(sarah, "teams.audit")).code).toBe("NOT_FOUND");
    expect((await q(olga, "teams.audit")).data.items).toEqual([]);
    const [stored] = await ctx.db
      .select()
      .from(schema.operations)
      .where(and(eq(schema.operations.accountId, accountId), eq(schema.operations.name, "agents.pause")));
    expect(stored?.scope).toBe("owner");
  });
});
