import { schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import type { OrganizationRole, ProjectRole, TeamSettings } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentFixtures } from "./fixtures/agents.ts";
import { loadIds } from "./fixtures/env.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, viewer: Session, guest: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string;
let startInput: Record<string, unknown>;
const query = (who: Session, name: string, input: object = {}) => trpc(ctx.app, who, "query", name, input);
const mutate = (who: Session, name: string, input: object) =>
  trpc(ctx.app, who, "mutation", name, { ...input, idempotencyKey: key() });
const setSarahRole = (role: OrganizationRole) =>
  ctx.db
    .update(schema.accountMembers)
    .set({ role })
    .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, viewer, guest] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "viewer"),
    signIn(ctx.app, "guest"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  accountId = (await query(pawel, "account.me")).data.accountId;
  startInput = (await agentFixtures({ ...ctx, pawel, ids }))["agents.start"]!;
});
afterAll(() => ctx?.stop());

async function withTeam(
  userId: string,
  projectId: string,
  role: ProjectRole,
  settings: TeamSettings,
  run: (team: { id: string; name: string }) => Promise<void>,
) {
  const [team] = await ctx.db
    .insert(schema.teams)
    .values({ accountId, name: `Access ${key()}`, settings })
    .returning();
  await ctx.db.insert(schema.teamMembers).values({ accountId, teamId: team!.id, userId });
  await ctx.db.insert(schema.teamProjects).values({ accountId, teamId: team!.id, projectId, role });
  try {
    await run(team!);
  } finally {
    await ctx.db.delete(schema.teams).where(eq(schema.teams.id, team!.id));
  }
}

describe("organization administration and billing", () => {
  it("lets Admin manage identity while reserving billing changes for Billing and Owner", async () => {
    await setSarahRole("admin");
    try {
      const org = (await query(sarah, "settings.orgSettings")).data;
      const changed = await mutate(sarah, "settings.updateOrgSettings", {
        patch: { name: "Administration test" },
        expectedRevision: org.revision,
      });
      expect(changed.status, changed.message).toBe(200);
      expect(changed.data.name).toBe("Administration test");
      expect(
        (
          await mutate(sarah, "settings.updateOrgSettings", {
            patch: { billingEmail: "billing@example.com" },
            expectedRevision: changed.data.revision,
          })
        ).code,
      ).toBe("NOT_FOUND");
      expect(
        (
          await mutate(sarah, "settings.updateOrgSettings", {
            patch: { name: "Mixed patch", billingEmail: "mixed@example.com" },
            expectedRevision: changed.data.revision,
          })
        ).code,
      ).toBe("NOT_FOUND");
    } finally {
      await setSarahRole("member");
    }
  });

  it("lets Billing change billing settings without granting organization or private workspace administration", async () => {
    await setSarahRole("billing");
    try {
      const org = (await query(sarah, "settings.orgSettings")).data;
      const changed = await mutate(sarah, "settings.updateOrgSettings", {
        patch: { billingEmail: "finance@example.com" },
        expectedRevision: org.revision,
      });
      expect(changed.status, changed.message).toBe(200);
      expect(changed.data.billing.email).toBe("finance@example.com");
      expect(
        (
          await mutate(sarah, "settings.updateOrgSettings", {
            patch: { name: "Billing cannot rename" },
            expectedRevision: changed.data.revision,
          })
        ).code,
      ).toBe("NOT_FOUND");
      expect((await query(sarah, "agents.get", { workspaceId: ids.pawelLumen })).code).toBe("NOT_FOUND");
    } finally {
      await setSarahRole("member");
    }
  });
});

describe("effective project roles", () => {
  it("exposes the current guest state and direct project role without organization member administration", async () => {
    expect((await query(guest, "account.me")).data).toMatchObject({ guest: true, role: "viewer" });
    expect((await query(pawel, "account.me")).data.guest).toBe(false);
    const projects = (await query(guest, "projects.list")).data;
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ id: ids.lumen, currentRole: "guest" });
    const members = (await query(guest, "board.listMembers", { projectId: ids.lumen })).data.members;
    expect(members.find((member: { userId: string }) => member.userId === "user_guest").role).toBe("guest");
    expect((await query(guest, "teams.members")).code).toBe("NOT_FOUND");
    for (const name of ["compute.profile", "compute.infrastructure"]) {
      expect((await query(guest, name)).code, name).toBe("NOT_FOUND");
      expect((await query(viewer, name)).status, name).toBe(200);
    }
  });

  it("lets a team-only Viewer read and comment but never start an agent", async () => {
    await withTeam("user_sarah", ids.ferryman, "viewer", {}, async () => {
      const projects = await query(sarah, "projects.list");
      expect(projects.data.map((project: { id: string }) => project.id)).toContain(ids.ferryman);
      expect(projects.data.find((project: { id: string }) => project.id === ids.ferryman).currentRole).toBe("viewer");
      const members = (await query(sarah, "board.listMembers", { projectId: ids.ferryman })).data.members;
      expect(members.find((member: { userId: string }) => member.userId === "user_sarah").role).toBe("viewer");
      expect((await query(sarah, "repos.list", { projectId: ids.ferryman })).status).toBe(200);
      const comment = await mutate(sarah, "board.commentOnTask", {
        taskId: ids.fry12,
        text: "The published task is clear.",
      });
      expect(comment.status, comment.message).toBe(200);
      expect((await mutate(sarah, "agents.start", startInput)).code).toBe("NOT_FOUND");
      expect(
        (
          await mutate(sarah, "board.moveTask", {
            taskId: ids.fry12,
            to: "doing",
            expectedRevision: 0,
          })
        ).code,
      ).toBe("NOT_FOUND");
    });
    expect((await query(sarah, "board.listTasks", { projectId: ids.ferryman })).code).toBe("NOT_FOUND");
  });

  it("clamps an organization Viewer's team Admin grant to read and comment permissions", async () => {
    await withTeam("user_viewer", ids.ferryman, "admin", {}, async () => {
      const projects = (await query(viewer, "projects.list")).data;
      expect(projects.find((project: { id: string }) => project.id === ids.ferryman).currentRole).toBe("viewer");
      expect((await query(viewer, "board.listTasks", { projectId: ids.ferryman })).status).toBe(200);
      expect(
        (
          await mutate(viewer, "board.commentOnTask", {
            taskId: ids.fry12,
            text: "A Viewer can comment through a team grant.",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await mutate(viewer, "teams.setProjectMember", {
            projectId: ids.ferryman,
            userId: "user_sarah",
            role: "member",
            present: true,
            expectedRevision: 0,
          })
        ).code,
      ).toBe("NOT_FOUND");
      expect((await mutate(viewer, "agents.start", startInput)).code).toBe("NOT_FOUND");
      const { projectId: _projectId, idempotencyKey: _idempotencyKey, ...body } = startInput;
      const response = await v1(ctx.app, viewer, "POST", `/v1/projects/${ids.ferryman}/workspaces`, {
        body,
        headers: { "idempotency-key": key() },
      });
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("NOT_FOUND");
    });
  });

  it("keeps an organization Viewer read-only when accepting a legacy project invitation", async () => {
    const invitation = await mutate(pawel, "board.inviteMember", {
      projectId: ids.ferryman,
      email: SEED_USERS.viewer.email,
    });
    expect(invitation.status, invitation.message).toBe(200);
    const invitationId = invitation.data.invitations.find(
      (row: { email: string }) => row.email === SEED_USERS.viewer.email,
    ).id;
    const accepted = await mutate(viewer, "board.respondToInvitation", { invitationId, accept: true });
    expect(accepted.status, accepted.message).toBe(200);
    try {
      const [member] = await ctx.db
        .select()
        .from(schema.projectMembers)
        .where(and(eq(schema.projectMembers.projectId, ids.ferryman), eq(schema.projectMembers.userId, "user_viewer")));
      expect(member?.role).toBe("viewer");
      expect((await mutate(viewer, "agents.start", startInput)).code).toBe("NOT_FOUND");
    } finally {
      await ctx.db
        .delete(schema.projectMembers)
        .where(and(eq(schema.projectMembers.projectId, ids.ferryman), eq(schema.projectMembers.userId, "user_viewer")));
    }
  });
});

describe("team model policy", () => {
  it("enforces the narrower policy when starting or changing a private agent", async () => {
    await withTeam(
      "user_sarah",
      ids.lumen,
      "member",
      { modelPolicy: { kindsOff: [], labsOff: ["openai"] } },
      async (team) => {
        const repos = (await query(sarah, "repos.list", { projectId: ids.lumen })).data;
        const started = await mutate(sarah, "agents.start", {
          ...startInput,
          projectId: ids.lumen,
          repoIds: repos.map((repo: { id: string }) => repo.id),
        });
        expect(started.status).toBe(400);
        expect(started.message).toContain(team.name);
        const workspace = (await query(sarah, "agents.get", { workspaceId: ids.sarahLumen })).data;
        const changed = await mutate(sarah, "agents.setAiAccess", {
          workspaceId: ids.sarahLumen,
          expectedRevision: workspace.revision,
          source: "veltic",
          model: "GPT-6 Luna",
        });
        expect(changed.status).toBe(400);
        expect(changed.message).toContain(team.name);
        expect((await query(sarah, "agents.get", { workspaceId: ids.sarahLumen })).data.model).toBe(workspace.model);
      },
    );
  });
});
