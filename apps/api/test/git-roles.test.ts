import { schema } from "@veltic/db";
import { issueWorkspaceToken } from "@veltic/gitsvc";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let sarah: Session, viewer: Session, guest: Session;
let workspace: typeof schema.agentWorkspaces.$inferSelect;
let repo: typeof schema.repositories.$inferSelect;
const sarahId = "user_sarah";
const projectMember = () =>
  and(eq(schema.projectMembers.projectId, workspace.projectId), eq(schema.projectMembers.userId, sarahId));
const accountMember = () =>
  and(eq(schema.accountMembers.accountId, workspace.accountId), eq(schema.accountMembers.userId, sarahId));
const scope = () => ({ repoId: repo.id, workspaceId: workspace.id, expectedRevision: workspace.revision });
const issue = (idempotencyKey = key()) =>
  trpc(ctx.app, sarah, "mutation", "git.issueToken", { ...scope(), idempotencyKey });
const advertise = (token: string, service: "git-upload-pack" | "git-receive-pack", privateRepo = true) =>
  ctx.app.inject({
    url: `/git/${repo.id}${privateRepo ? `/w/${workspace.id}` : ""}.git/info/refs?service=${service}`,
    headers: { authorization: `Bearer ${token}` },
  });
const receive = (token: string) =>
  ctx.app.inject({
    method: "POST",
    url: `/git/${repo.id}/w/${workspace.id}.git/git-receive-pack`,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/x-git-receive-pack-request" },
    payload: Buffer.from("0000"),
  });

beforeAll(async () => {
  ctx = await startApp();
  [sarah, viewer, guest] = await Promise.all([
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "viewer"),
    signIn(ctx.app, "guest"),
  ]);
  workspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, "sarah-webhooks"))
  )[0]!;
  const slug = (workspace.body as { repos: string[] }).repos[0]!;
  repo = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, slug)))[0]!;
  await ctx.db
    .delete(schema.teamMembers)
    .where(and(eq(schema.teamMembers.accountId, workspace.accountId), eq(schema.teamMembers.userId, sarahId)));
});
afterAll(() => ctx?.stop());

it("lets project Viewers and Guests read published Git without opening another member's workspace", async () => {
  for (const session of [viewer, guest]) {
    const repository = await trpc(ctx.app, session, "query", "repos.get", { repoId: repo.id });
    expect(repository.status, repository.message).toBe(200);
    const inspected = await trpc(ctx.app, session, "query", "git.inspect", {
      repoId: repo.id,
      kind: "file",
      file: "README.md",
    });
    expect(inspected.status, inspected.message).toBe(200);
    expect((await advertise(session.token, "git-upload-pack", false)).statusCode).toBe(200);
    expect((await advertise(session.token, "git-upload-pack")).statusCode).toBe(404);
    expect(
      (await trpc(ctx.app, session, "mutation", "git.issueToken", { ...scope(), idempotencyKey: key() })).code,
    ).toBe("NOT_FOUND");
  }
});

it.each(["organization Viewer", "project Viewer", "Guest"])(
  "blocks existing Git credentials and mutation replay after becoming %s while retaining reads",
  async (role) => {
    const idempotencyKey = key();
    const issued = await issue(idempotencyKey);
    expect(issued.status, issued.message).toBe(200);
    expect((await advertise(issued.data.token, "git-receive-pack")).statusCode).toBe(200);
    if (role === "project Viewer")
      await ctx.db.update(schema.projectMembers).set({ role: "viewer" }).where(projectMember());
    else
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: "viewer", guest: role === "Guest" })
        .where(accountMember());
    try {
      expect((await advertise(issued.data.token, "git-upload-pack")).statusCode).toBe(200);
      expect((await advertise(issued.data.token, "git-upload-pack", false)).statusCode).toBe(200);
      expect((await advertise(sarah.token, "git-upload-pack", false)).statusCode).toBe(200);
      expect((await advertise(issued.data.token, "git-receive-pack")).statusCode).toBe(404);
      expect((await receive(issued.data.token)).statusCode).toBe(404);
      expect((await issue()).code).toBe("NOT_FOUND");
      expect((await issue(idempotencyKey)).code).toBe("NOT_FOUND");
      expect(
        (await trpc(ctx.app, sarah, "mutation", "git.revokeTokens", { ...scope(), idempotencyKey: key() })).code,
      ).toBe("NOT_FOUND");
      await expect(
        issueWorkspaceToken(ctx.db, { accountId: workspace.accountId, userId: sarahId }, repo.id, workspace.id),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      await ctx.db.update(schema.accountMembers).set({ role: "member", guest: false }).where(accountMember());
      await ctx.db.update(schema.projectMembers).set({ role: "member" }).where(projectMember());
    }
    expect((await advertise(issued.data.token, "git-receive-pack")).statusCode).toBe(200);
  },
);

it("uses team roles for Git writes and revokes existing credentials when the last team grant disappears", async () => {
  const [team] = await ctx.db
    .insert(schema.teams)
    .values({ accountId: workspace.accountId, name: `Git roles ${key()}` })
    .returning();
  await ctx.db.insert(schema.teamMembers).values({ accountId: workspace.accountId, teamId: team!.id, userId: sarahId });
  await ctx.db.insert(schema.teamProjects).values({
    accountId: workspace.accountId,
    teamId: team!.id,
    projectId: workspace.projectId,
    role: "member",
  });
  await ctx.db.delete(schema.projectMembers).where(projectMember());
  try {
    const issued = await issue();
    expect(issued.status, issued.message).toBe(200);
    expect((await advertise(issued.data.token, "git-receive-pack")).statusCode).toBe(200);
    await ctx.db.update(schema.teamProjects).set({ role: "viewer" }).where(eq(schema.teamProjects.teamId, team!.id));
    expect((await advertise(issued.data.token, "git-upload-pack")).statusCode).toBe(200);
    expect((await advertise(sarah.token, "git-upload-pack", false)).statusCode).toBe(200);
    expect((await receive(issued.data.token)).statusCode).toBe(404);
    expect((await issue()).code).toBe("NOT_FOUND");
    await ctx.db.delete(schema.teamProjects).where(eq(schema.teamProjects.teamId, team!.id));
    expect((await advertise(issued.data.token, "git-upload-pack")).statusCode).toBe(404);
    expect((await advertise(sarah.token, "git-upload-pack", false)).statusCode).toBe(404);
  } finally {
    await ctx.db.delete(schema.teams).where(eq(schema.teams.id, team!.id));
    await ctx.db.insert(schema.projectMembers).values({
      accountId: workspace.accountId,
      projectId: workspace.projectId,
      userId: sarahId,
      role: "member",
    });
  }
});
