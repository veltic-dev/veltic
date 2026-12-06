import { runDueJobs, schema } from "@veltic/db";
import { productAgentSettings, type ProductFinding } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { fireProductRelease, nextCadence, recoverProductRuns, reserveRun } from "../src/domains/product/jobs.ts";
import { storeFindings } from "../src/domains/product/store.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let accountId: string, userId: string, sarahId: string;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  const [owner] = account
    ? [account]
    : await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.name, "Larkspur"));
  accountId = owner!.id;
  userId = owner!.ownerUserId;
  const [person] = await ctx.db
    .select()
    .from(schema.user)
    .where(sql`${schema.user.email} like 'sarah%'`);
  sarahId = person!.id;
});
afterAll(() => ctx?.stop());
const call = (name: string, input: object, session = pawel) =>
  trpc(ctx.app, session, "mutation", `product.${name}`, { ...input, idempotencyKey: key() });
const read = (name: string, input: object, session = pawel) =>
  trpc(ctx.app, session, "query", `product.${name}`, input);
async function project() {
  const slug = `product-${randomUUID()}`;
  const [createdProject] = await ctx.db
    .insert(schema.projects)
    .values({ accountId, slug, key: slug.slice(-8).toUpperCase(), name: "Product test" })
    .returning();
  await ctx.db.insert(schema.projectMembers).values(
    [userId, sarahId].map((id) => ({
      accountId,
      projectId: createdProject!.id,
      userId: id,
      role: id === userId ? ("admin" as const) : ("member" as const),
    })),
  );
  const [repo] = await ctx.db
    .insert(schema.repositories)
    .values({
      accountId,
      projectId: createdProject!.id,
      slug: `web-${slug}`,
      name: "Published app",
      branch: "main",
      sha: "abc123",
      files: { "src/App.tsx": "export default function App(){return <main>Published app</main>}" },
    })
    .returning();
  return { id: createdProject!.id, repoId: repo!.id };
}
async function create(
  options: { perRun?: number; monthlyCap?: number; kind?: "walkthrough" | "competitors" | "market" } = {},
) {
  const p = await project();
  const result = await call("create", {
    projectId: p.id,
    name: "Product checker",
    kind: options.kind ?? "walkthrough",
    settings: productAgentSettings.parse({ perRun: options.perRun ?? 1, monthlyCap: options.monthlyCap ?? 10 }),
  });
  expect(result.status, result.message).toBe(200);
  return { ...result.data, repoId: p.repoId };
}
const drain = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 5000));
async function row(agentId: string) {
  return (await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, agentId)))[0]!;
}
async function suggestions(projectId: string) {
  return (await read("suggestions", { projectId })).data as Array<{
    id: string;
    fingerprint: string;
    revision: number;
    status: string;
    taskId: string | null;
    title: string;
    evidence: ProductFinding["evidence"];
  }>;
}

describe("project agents and suggestions", () => {
  it("reuses the initial scheduled run and deduplicates Run now while a run is queued", async () => {
    const agent = await create();
    const input = { agentId: agent.id, expectedRevision: agent.revision };
    const first = await call("run", input);
    const second = await call("run", input);
    expect(first.status).toBe(200);
    expect(second.data.id).toBe(first.data.id);
    await drain();
    const runs = await read("runs", { agentId: agent.id });
    expect(runs.data).toHaveLength(1);
    expect(runs.data[0].id).toBe(first.data.id);
    const latest = { ...input, expectedRevision: (await row(agent.id)).revision };
    const [again, duplicate] = await Promise.all([call("run", latest), call("run", latest)]);
    expect(again.status, again.message).toBe(200);
    expect(duplicate.status, duplicate.message).toBe(200);
    expect(again.data.id).toBe(duplicate.data.id);
    expect(again.data.id).not.toBe(first.data.id);
  });
  it("uses a service identity without private memberships and defaults to a $10 cap", async () => {
    const agent = await create();
    expect(agent.settings.monthlyCap).toBe(10);
    expect(agent.serviceUserId).not.toBe(userId);
    expect(
      await ctx.db.select().from(schema.accountMembers).where(eq(schema.accountMembers.userId, agent.serviceUserId)),
    ).toEqual([]);
    expect(
      await ctx.db
        .select()
        .from(schema.agentWorkspaces)
        .where(eq(schema.agentWorkspaces.ownerUserId, agent.serviceUserId)),
    ).toEqual([]);
    expect((await read("agents", { projectId: agent.projectId }, sarah)).data).toHaveLength(1);
    expect(
      (
        await call(
          "create",
          { projectId: agent.projectId, name: "No", kind: "market", settings: productAgentSettings.parse({}) },
          sarah,
        )
      ).code,
    ).toBe("NOT_FOUND");
  });
  it("runs deterministic walkthroughs, preserves the owner's definition, stores shared shots and never creates a task", async () => {
    const agent = await create();
    const before = await row(agent.id);
    await drain();
    const found = await suggestions(agent.projectId);
    expect(found).toHaveLength(4);
    for (const term of [/390 px/, /label/, /console/, /empty state/])
      expect(found.some((s) => term.test(s.title))).toBe(true);
    expect(found.every((s) => s.status === "new" && !s.taskId)).toBe(true);
    expect(await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, agent.projectId))).toEqual([]);
    const stored = await row(agent.id);
    expect(stored.settings).toEqual(before.settings);
    expect(stored.activeVersionId).toBe(before.activeVersionId);
    expect(
      await ctx.db.select().from(schema.deskVersions).where(eq(schema.deskVersions.deskId, agent.id)),
    ).toHaveLength(1);
    const runs = await read("runs", { agentId: agent.id }, sarah);
    expect(runs.data[0]).toMatchObject({ status: "succeeded", costUsd: 0.04 });
    const shotId = found.find((s) => /390 px/.test(s.title))!.evidence.find((e) => e.shotId)!.shotId;
    expect((await read("shot", { shotId }, sarah)).data).toMatchObject({ viewport: 390, mimeType: "image/svg+xml" });
    const changed = await call("update", {
      agentId: agent.id,
      expectedRevision: stored.revision,
      name: "Edited",
      settings: { ...stored.settings, journeys: [{ name: "Keyboard", path: "/", steps: ["press Tab"] }] },
      status: "paused",
      reason: "Review settings",
    });
    expect(changed.data).toMatchObject({ status: "paused", pauseReason: "Review settings" });
    expect(
      (
        await call("update", {
          agentId: agent.id,
          expectedRevision: 0,
          name: "Stale",
          settings: stored.settings,
          status: "active",
        })
      ).code,
    ).toBe("PRECONDITION_FAILED");
    expect((await call("run", { agentId: agent.id, expectedRevision: changed.data.revision })).code).toBe(
      "BAD_REQUEST",
    );
    expect((await call("delete", { agentId: agent.id, expectedRevision: changed.data.revision })).data).toEqual({
      deleted: true,
    });
    expect((await read("agents", { projectId: agent.projectId })).data).toEqual([]);
    expect((await read("suggestions", { projectId: agent.projectId })).data[0]).toMatchObject({
      agentName: "Edited",
      agentKind: "walkthrough",
    });
  });
  it("proposes editable journeys for an existing agent or new-agent draft without saving or running", async () => {
    const agent = await create();
    await ctx.db
      .update(schema.repositories)
      .set({
        files: {
          "src/routes.tsx": 'export const routes = [{path: "/signup"}, {path: "/settings"}];',
        },
      })
      .where(eq(schema.repositories.id, agent.repoId));
    const before = await row(agent.id);
    const input = { agentId: agent.id, expectedRevision: before.revision, idempotencyKey: key() };
    expect((await trpc(ctx.app, sarah, "mutation", "product.proposeJourneys", input)).code).toBe("NOT_FOUND");
    expect((await call("proposeJourneys", { ...input, expectedRevision: before.revision + 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    const proposed = await trpc(ctx.app, pawel, "mutation", "product.proposeJourneys", input);
    expect(proposed.status, proposed.message).toBe(200);
    expect(proposed.data.journeys.map((journey: { path: string }) => journey.path)).toEqual(["/signup", "/settings"]);
    expect((await trpc(ctx.app, pawel, "mutation", "product.proposeJourneys", input)).data).toEqual(proposed.data);
    const [projectRow] = await ctx.db.select().from(schema.projects).where(eq(schema.projects.id, agent.projectId));
    const draft = await call("proposeJourneys", { projectId: agent.projectId, expectedRevision: projectRow!.revision });
    expect(draft.data).toEqual(proposed.data);
    expect(
      (await call("proposeJourneys", { projectId: agent.projectId, expectedRevision: projectRow!.revision + 1 })).code,
    ).toBe("PRECONDITION_FAILED");
    expect((await call("proposeJourneys", { ...input, projectId: agent.projectId })).code).toBe("BAD_REQUEST");
    expect(await row(agent.id)).toEqual(before);
    expect((await read("runs", { agentId: agent.id })).data).toEqual([]);
    const membership = and(
      eq(schema.projectMembers.projectId, agent.projectId),
      eq(schema.projectMembers.userId, userId),
    );
    await ctx.db.update(schema.projectMembers).set({ role: "member" }).where(membership);
    try {
      expect((await trpc(ctx.app, pawel, "mutation", "product.proposeJourneys", input)).code).toBe("NOT_FOUND");
    } finally {
      await ctx.db.update(schema.projectMembers).set({ role: "admin" }).where(membership);
    }
  });
  it("rejects journey proposals for other agent kinds or projects without a published repository", async () => {
    const research = await create({ kind: "competitors" });
    expect((await call("proposeJourneys", { agentId: research.id, expectedRevision: research.revision })).code).toBe(
      "BAD_REQUEST",
    );
    const agent = await create();
    await ctx.db.delete(schema.repositories).where(eq(schema.repositories.id, agent.repoId));
    expect((await call("proposeJourneys", { agentId: agent.id, expectedRevision: agent.revision })).message).toBe(
      "Add a published repository before proposing journeys.",
    );
  });
  it("hides every shared definition, finding, shot and memory from non-members and other accounts", async () => {
    const agent = await create();
    await drain();
    const found = await suggestions(agent.projectId);
    const [outsider] = await ctx.db
      .select()
      .from(schema.user)
      .where(sql`${schema.user.email} like 'olga%'`);
    expect(outsider).toBeDefined();
    for (const [name, input] of [
      ["agents", { projectId: agent.projectId }],
      ["runs", { agentId: agent.id }],
      ["memory", { agentId: agent.id }],
      ["scorecard", { agentId: agent.id }],
      ["suggestions", { projectId: agent.projectId }],
      ["shot", { shotId: found[0]!.evidence.find((e) => e.shotId)!.shotId }],
    ] as const)
      expect((await read(name, input, olga)).code).toBe("NOT_FOUND");
    await ctx.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, agent.projectId), eq(schema.projectMembers.userId, sarahId)));
    expect((await read("suggestions", { projectId: agent.projectId }, sarah)).code).toBe("NOT_FOUND");
  });
  it("lets Viewers read all shared results but forbids triage, prototypes and management", async () => {
    const agent = await create();
    await drain();
    const found = (await suggestions(agent.projectId))[0]!;
    await ctx.db.execute(
      sql`update account_members set role = 'viewer' where account_id = ${accountId} and user_id = ${sarahId}`,
    );
    try {
      for (const [name, input] of [
        ["agents", { projectId: agent.projectId }],
        ["runs", { agentId: agent.id }],
        ["memory", { agentId: agent.id }],
        ["scorecard", { agentId: agent.id }],
        ["suggestions", { projectId: agent.projectId }],
      ] as const)
        expect((await read(name, input, sarah)).status).toBe(200);
      for (const name of ["accept", "reject", "snooze", "prototype"])
        expect(
          (
            await call(
              name,
              {
                suggestionId: found.id,
                expectedRevision: found.revision,
                reason: "No",
                until: new Date(Date.now() + 86400_000).toISOString(),
              },
              sarah,
            )
          ).code,
        ).toBe("NOT_FOUND");
      expect(
        (await call("delete", { agentId: agent.id, expectedRevision: (await row(agent.id)).revision }, sarah)).code,
      ).toBe("NOT_FOUND");
    } finally {
      await ctx.db.execute(
        sql`update account_members set role = 'member' where account_id = ${accountId} and user_id = ${sarahId}`,
      );
    }
  });
  it.each(["viewer", "guest"] as const)(
    "lets project %s roles read shared results and blocks every write",
    async (role) => {
      const agent = await create();
      await drain();
      const found = (await suggestions(agent.projectId))[0]!;
      await ctx.db
        .update(schema.projectMembers)
        .set({ role })
        .where(and(eq(schema.projectMembers.projectId, agent.projectId), eq(schema.projectMembers.userId, sarahId)));
      const shotId = found.evidence.find((e) => e.shotId)!.shotId!;
      for (const [name, input] of [
        ["agents", { projectId: agent.projectId }],
        ["runs", { agentId: agent.id }],
        ["memory", { agentId: agent.id }],
        ["scorecard", { agentId: agent.id }],
        ["suggestions", { projectId: agent.projectId }],
        ["impacts", { projectId: agent.projectId }],
        ["shot", { shotId }],
      ] as const)
        expect((await read(name, input, sarah)).status, name).toBe(200);
      expect((await v1(ctx.app, sarah, "GET", `/v1/product-shots/${shotId}`)).status).toBe(200);
      for (const name of ["accept", "reject", "snooze", "prototype"]) {
        expect(
          (
            await call(
              name,
              {
                suggestionId: found.id,
                expectedRevision: found.revision,
                reason: "No",
                until: new Date(Date.now() + 86400_000).toISOString(),
              },
              sarah,
            )
          ).code,
          name,
        ).toBe("NOT_FOUND");
      }
      for (const [name, input] of [
        ["create", { projectId: agent.projectId, name: "No", kind: "walkthrough", settings: agent.settings }],
        ["update", { agentId: agent.id, expectedRevision: 0, name: "No", settings: agent.settings, status: "paused" }],
        ["delete", { agentId: agent.id, expectedRevision: 0 }],
        ["run", { agentId: agent.id, expectedRevision: 0 }],
      ] as const)
        expect((await call(name, input, sarah)).code, name).toBe("NOT_FOUND");
      expect(
        (
          await v1(ctx.app, sarah, "POST", `/v1/suggestions/${found.id}/accept`, {
            body: {},
            headers: { "idempotency-key": key(), "if-match": String(found.revision) },
          })
        ).status,
      ).toBe(404);
      expect(await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, agent.projectId))).toEqual([]);
    },
  );
  it("inherits team Member and Admin roles without granting account owners project Admin", async () => {
    const agent = await create();
    await drain();
    await ctx.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, agent.projectId), eq(schema.projectMembers.userId, sarahId)));
    const [team] = await ctx.db.insert(schema.teams).values({ accountId, name: "Product reviewers" }).returning();
    await ctx.db.insert(schema.teamMembers).values({ accountId, teamId: team!.id, userId: sarahId });
    await ctx.db
      .insert(schema.teamProjects)
      .values({ accountId, teamId: team!.id, projectId: agent.projectId, role: "member" });
    expect((await read("agents", { projectId: agent.projectId }, sarah)).status).toBe(200);
    const found = (await suggestions(agent.projectId))[0]!;
    expect(
      (
        await call(
          "reject",
          { suggestionId: found.id, expectedRevision: found.revision, reason: "Already planned" },
          sarah,
        )
      ).status,
    ).toBe(200);
    const input = { projectId: agent.projectId, name: "Team checker", kind: "walkthrough", settings: agent.settings };
    expect((await call("create", input, sarah)).code).toBe("NOT_FOUND");
    await ctx.db.update(schema.teamProjects).set({ role: "admin" }).where(eq(schema.teamProjects.teamId, team!.id));
    const created = await call("create", input, sarah);
    expect(created.status, created.message).toBe(200);
    const deletion = { agentId: created.data.id, expectedRevision: 0, idempotencyKey: key() };
    const deleted = await trpc(ctx.app, sarah, "mutation", "product.delete", deletion);
    expect(deleted.data).toEqual({ deleted: true });
    expect((await trpc(ctx.app, sarah, "mutation", "product.delete", deletion)).data).toEqual(deleted.data);
    await ctx.db
      .update(schema.projectMembers)
      .set({ role: "member" })
      .where(and(eq(schema.projectMembers.projectId, agent.projectId), eq(schema.projectMembers.userId, userId)));
    expect((await call("create", input)).code).toBe("NOT_FOUND");
    await ctx.db.delete(schema.teamMembers).where(eq(schema.teamMembers.teamId, team!.id));
    expect((await read("suggestions", { projectId: agent.projectId }, sarah)).code).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, sarah, "mutation", "product.delete", deletion)).code).toBe("NOT_FOUND");
  });
  it("rechecks Admin and Member permissions on cached mutations and records shared audit scope", async () => {
    const agent = await create();
    await drain();
    const membership = and(
      eq(schema.projectMembers.projectId, agent.projectId),
      eq(schema.projectMembers.userId, sarahId),
    );
    await ctx.db.update(schema.projectMembers).set({ role: "admin" }).where(membership);
    const input = {
      projectId: agent.projectId,
      name: "Another checker",
      kind: "walkthrough",
      settings: agent.settings,
      idempotencyKey: key(),
    };
    expect((await trpc(ctx.app, sarah, "mutation", "product.create", input)).status).toBe(200);
    await ctx.db.update(schema.projectMembers).set({ role: "member" }).where(membership);
    expect((await trpc(ctx.app, sarah, "mutation", "product.create", input)).code).toBe("NOT_FOUND");
    const found = (await suggestions(agent.projectId))[0]!;
    const accept = { suggestionId: found.id, expectedRevision: found.revision, idempotencyKey: key() };
    expect((await trpc(ctx.app, sarah, "mutation", "product.accept", accept)).status).toBe(200);
    await ctx.db.update(schema.projectMembers).set({ role: "viewer" }).where(membership);
    expect((await trpc(ctx.app, sarah, "mutation", "product.accept", accept)).code).toBe("NOT_FOUND");
    expect(
      (
        await v1(ctx.app, sarah, "POST", `/v1/suggestions/${found.id}/accept`, {
          body: {},
          headers: { "idempotency-key": accept.idempotencyKey, "if-match": String(found.revision) },
        })
      ).status,
    ).toBe(404);
    await ctx.db.delete(schema.projectMembers).where(membership);
    expect((await trpc(ctx.app, sarah, "mutation", "product.accept", accept)).code).toBe("NOT_FOUND");
    const [operation] = await ctx.db
      .select()
      .from(schema.operations)
      .where(eq(schema.operations.idempotencyKey, accept.idempotencyKey));
    expect(operation).toMatchObject({ scope: "project", projectId: agent.projectId });
    const audit = await trpc(ctx.app, pawel, "query", "teams.audit", {
      projectId: agent.projectId,
      kind: "product.accept",
    });
    expect(audit.data.items).toHaveLength(1);
    expect(JSON.stringify(audit.data)).not.toContain(found.title);
  });
  it("Accept is idempotent, creates one board task, and Prototype starts only the member's own agent", async () => {
    const agent = await create();
    await drain();
    const suggestion = (await suggestions(agent.projectId))[0]!;
    const input = { suggestionId: suggestion.id, expectedRevision: suggestion.revision, idempotencyKey: key() };
    const accepted = await trpc(ctx.app, sarah, "mutation", "product.accept", input);
    expect(accepted.status, accepted.message).toBe(200);
    expect((await trpc(ctx.app, sarah, "mutation", "product.accept", input)).data).toEqual(accepted.data);
    const tasks = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, agent.projectId));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.status).toBe("todo");
    const prototype = await call(
      "prototype",
      {
        suggestionId: suggestion.id,
        expectedRevision: accepted.data.revision,
        limit: 2,
        source: "veltic",
        model: "DeepSeek V4.1 Flash",
        name: "Phone layout prototype",
        prompt: "Keep the primary action inside the phone viewport.",
      },
      sarah,
    );
    expect(prototype.status, prototype.message).toBe(200);
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, prototype.data.workspace.id));
    expect(workspace).toMatchObject({
      ownerUserId: sarahId,
      taskId: accepted.data.taskId,
      model: "DeepSeek V4.1 Flash",
      name: "Phone layout prototype",
    });
    expect(workspace!.body).toMatchObject({ firstPrompt: "Keep the primary action inside the phone viewport." });
    expect((await read("scorecard", { agentId: agent.id })).data).toMatchObject({
      accepted: 1,
      actedOn: 1,
      rejected: 0,
      acceptedRate: 0.25,
      actedOnRate: 0.25,
    });
    expect((await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: workspace!.id })).code).toBe("NOT_FOUND");
  });
  it("remembers rejections and requires two independent new pieces before resurfacing", async () => {
    const agent = await create();
    await drain();
    let suggestion = (await suggestions(agent.projectId))[0]!;
    expect(
      (
        await call("reject", {
          suggestionId: suggestion.id,
          expectedRevision: suggestion.revision,
          reason: "Outside current scope",
          revisitCondition: "Two new reports",
        })
      ).status,
    ).toBe(200);
    const memory = (await read("memory", { agentId: agent.id }, sarah)).data;
    expect(memory.some((m: { key: string }) => m.key === `rejected:${suggestion.fingerprint}`)).toBe(true);
    const source = (
      await ctx.db.select().from(schema.productSuggestions).where(eq(schema.productSuggestions.id, suggestion.id))
    )[0]!;
    const finding = { ...source, checkDate: undefined } as ProductFinding;
    const storedAgent = await row(agent.id);
    await ctx.db.transaction((db) =>
      storeFindings(db, storedAgent, [
        {
          ...finding,
          evidence: [
            ...finding.evidence,
            { kind: "url", url: "https://one.example/report", note: "Independent report one" },
          ],
        },
      ]),
    );
    expect((await suggestions(agent.projectId))[0]!.status).toBe("rejected");
    await ctx.db.transaction((db) =>
      storeFindings(db, storedAgent, [
        {
          ...finding,
          evidence: [
            ...finding.evidence,
            { kind: "url", url: "https://one.example/report", note: "Independent report one" },
            { kind: "url", url: "https://two.example/report", note: "Independent report two" },
          ],
        },
      ]),
    );
    suggestion = (await suggestions(agent.projectId)).find((s) => s.id === source.id)!;
    expect(suggestion.status).toBe("new");
  });
  it("snoozes until a date and restores the suggestion via a revision-bound job", async () => {
    const agent = await create();
    await drain();
    const suggestion = (await suggestions(agent.projectId))[0]!;
    const until = new Date(Date.now() + 86400_000).toISOString();
    expect((await call("snooze", { suggestionId: suggestion.id, expectedRevision: 0, until })).data).toMatchObject({
      status: "snoozed",
      snoozedUntil: until,
    });
    const [job] = await ctx.db
      .select()
      .from(schema.jobs)
      .where(
        and(eq(schema.jobs.kind, "product.unsnooze"), sql`${schema.jobs.payload}->>'suggestionId' = ${suggestion.id}`),
      );
    expect(job!.runAt.toISOString()).toBe(until);
    await ctx.db.transaction((db) =>
      jobHandlers["product.unsnooze"]!(db, { accountId, payload: job!.payload as Record<string, unknown> }),
    );
    expect((await suggestions(agent.projectId)).find((s) => s.id === suggestion.id)!.status).toBe("new");
  });
  it("snoozes until new evidence without scheduling a date or reopening on duplicate findings", async () => {
    const agent = await create();
    await drain();
    const suggestion = (await suggestions(agent.projectId))[0]!;
    const snoozed = await call("snooze", {
      suggestionId: suggestion.id,
      expectedRevision: suggestion.revision,
      until: null,
    });
    expect(snoozed.data).toMatchObject({ status: "snoozed", snoozedUntil: null });
    const pending = await ctx.db
      .select()
      .from(schema.jobs)
      .where(
        and(eq(schema.jobs.kind, "product.unsnooze"), sql`${schema.jobs.payload}->>'suggestionId' = ${suggestion.id}`),
      );
    expect(pending).toHaveLength(0);
    const [source] = await ctx.db
      .select()
      .from(schema.productSuggestions)
      .where(eq(schema.productSuggestions.id, suggestion.id));
    const finding = { ...source!, checkDate: undefined } as ProductFinding;
    const stored = await row(agent.id);
    await ctx.db.transaction((db) => storeFindings(db, stored, [finding]));
    expect((await suggestions(agent.projectId)).find((s) => s.id === suggestion.id)!.status).toBe("snoozed");
    await ctx.db.transaction((db) =>
      storeFindings(db, stored, [
        {
          ...finding,
          evidence: [
            ...finding.evidence,
            { kind: "url", url: "https://example.com/new-report", note: "New independent report" },
          ],
        },
      ]),
    );
    expect((await suggestions(agent.projectId)).find((s) => s.id === suggestion.id)!.status).toBe("new");
  });
  it("lets only Admins forget a rejection, checks revisions and permits the same finding again", async () => {
    const agent = await create();
    await drain();
    const suggestion = (await suggestions(agent.projectId))[0]!;
    await call("reject", {
      suggestionId: suggestion.id,
      expectedRevision: suggestion.revision,
      reason: "Outside our focus",
    });
    const memory = (await read("memory", { agentId: agent.id })).data.find(
      (m: { key: string }) => m.key === `rejected:${suggestion.fingerprint}`,
    );
    const stored = await row(agent.id);
    const input = { agentId: agent.id, memoryId: memory.id, expectedRevision: stored.revision, idempotencyKey: key() };
    expect((await trpc(ctx.app, sarah, "mutation", "product.forget", input)).code).toBe("NOT_FOUND");
    expect((await call("forget", { ...input, expectedRevision: stored.revision + 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    const forgotten = await trpc(ctx.app, pawel, "mutation", "product.forget", input);
    expect(forgotten.status, forgotten.message).toBe(200);
    expect(forgotten.data.revision).toBe(stored.revision + 1);
    expect((await trpc(ctx.app, pawel, "mutation", "product.forget", input)).data).toEqual(forgotten.data);
    expect((await read("memory", { agentId: agent.id })).data.some((m: { id: string }) => m.id === memory.id)).toBe(
      false,
    );
    const [source] = await ctx.db
      .select()
      .from(schema.productSuggestions)
      .where(eq(schema.productSuggestions.id, suggestion.id));
    await ctx.db.transaction((db) =>
      storeFindings(db, stored, [{ ...source!, checkDate: undefined } as ProductFinding]),
    );
    expect((await suggestions(agent.projectId)).find((s) => s.id === suggestion.id)!.status).toBe("new");
    const membership = and(
      eq(schema.projectMembers.projectId, agent.projectId),
      eq(schema.projectMembers.userId, userId),
    );
    await ctx.db.update(schema.projectMembers).set({ role: "member" }).where(membership);
    try {
      expect((await trpc(ctx.app, pawel, "mutation", "product.forget", input)).code).toBe("NOT_FOUND");
    } finally {
      await ctx.db.update(schema.projectMembers).set({ role: "admin" }).where(membership);
    }
  });
  it("links run suggestions and schedules opted-in walkthroughs once per release event", async () => {
    const agent = await create();
    await drain();
    const runs = (await read("runs", { agentId: agent.id })).data;
    expect(runs[0].suggestionIds).toHaveLength(4);
    expect((await read("scorecard", { agentId: agent.id })).data.runs[0].suggestionIds).toEqual(runs[0].suggestionIds);
    const stored = await row(agent.id);
    await call("update", {
      agentId: agent.id,
      expectedRevision: stored.revision,
      name: stored.name,
      settings: { ...stored.settings, onRelease: true },
      status: "active",
    });
    const event = {
      accountId,
      projectId: agent.projectId,
      sourceEventId: "release:v1",
      releasedAt: new Date(Date.now() + 100).toISOString(),
    };
    await ctx.db.transaction(async (db) => {
      await fireProductRelease(db, event);
      await fireProductRelease(db, event);
    });
    await drain();
    expect((await read("runs", { agentId: agent.id })).data).toHaveLength(2);
    await ctx.db.transaction((db) => jobHandlers["product.release"]!(db, { accountId: randomUUID(), payload: event }));
    expect((await read("runs", { agentId: agent.id })).data).toHaveLength(2);
  });
  it("deduplicates scheduled windows and fingerprints across successive runs", async () => {
    const agent = await create();
    await drain();
    const stored = await row(agent.id);
    const when = new Date();
    const runs = await ctx.db.transaction(async (db) =>
      Promise.all([reserveRun(db, stored, when), reserveRun(db, stored, when)]),
    );
    expect(runs[0]!.id).toBe(runs[1]!.id);
    await drain();
    expect(await suggestions(agent.projectId)).toHaveLength(4);
  });
  it("serializes reservations, never overspends, and pauses only the automation at the cap", async () => {
    const agent = await create({ perRun: 0.04, monthlyCap: 0.05 });
    await drain();
    const current = await row(agent.id);
    const responses = await Promise.all([
      call("run", { agentId: agent.id, expectedRevision: current.revision }),
      call("run", { agentId: agent.id, expectedRevision: current.revision }),
    ]);
    expect(responses.every((r) => r.status === 200)).toBe(true);
    await drain();
    const card = (await read("scorecard", { agentId: agent.id })).data;
    expect(card.monthlySpentUsd).toBeCloseTo(0.05, 8);
    expect(card.monthlyReservedUsd).toBe(0);
    expect(await row(agent.id)).toMatchObject({ status: "paused", pauseReason: "Stopped at limit" });
  });
  it("records one missed window after downtime and schedules the future without replay", async () => {
    const agent = await create();
    const past = new Date(Date.now() - 30 * 86400_000);
    await ctx.db.update(schema.productAgents).set({ nextRunAt: past }).where(eq(schema.productAgents.id, agent.id));
    await ctx.db.transaction((db) =>
      jobHandlers["product.tick"]!(db, { accountId, payload: { agentId: agent.id, scheduledFor: past.toISOString() } }),
    );
    const runs = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.agentId, agent.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "missed", costUsd: 0 });
    expect((await row(agent.id)).nextRunAt!.getTime()).toBeGreaterThan(Date.now());
  });
  it("halves cadence below 10% acted on across 10 suggestions and exposes the reason", async () => {
    const agent = await create();
    await drain();
    const stored = await row(agent.id);
    const original = (
      await ctx.db.select().from(schema.productSuggestions).where(eq(schema.productSuggestions.agentId, agent.id))
    )[0]!;
    const additional = Array.from(
      { length: 7 },
      (_, i) =>
        ({
          ...original,
          fingerprint: `extra-${i}`,
          title: `Independent issue ${i}`,
          checkDate: undefined,
        }) as ProductFinding,
    );
    await ctx.db.transaction((db) => storeFindings(db, stored, additional));
    const card = (await read("scorecard", { agentId: agent.id })).data;
    expect(card).toMatchObject({ suggestions: 11, actedOnRate: 0, cadenceMultiplier: 2 });
    expect(card.reason).toContain("half as often");
  });
  it("rejects limits smaller than spend and held run reservations", async () => {
    const agent = await create();
    const stored = await row(agent.id);
    await ctx.db.transaction((db) => reserveRun(db, stored, new Date()));
    const input = { agentId: agent.id, expectedRevision: stored.revision, name: stored.name, status: "active" };
    expect((await call("update", { ...input, settings: { ...stored.settings, monthlyCap: 0.01 } })).code).toBe(
      "BAD_REQUEST",
    );
    expect((await call("update", { ...input, settings: { ...stored.settings, perRun: 0.01 } })).code).toBe(
      "BAD_REQUEST",
    );
    expect((await row(agent.id)).settings).toEqual(stored.settings);
  });
  it("keeps an Admin pause when a stale run tries to throttle", async () => {
    const agent = await create();
    await drain();
    const stored = await row(agent.id);
    const [source] = await ctx.db
      .select()
      .from(schema.productSuggestions)
      .where(eq(schema.productSuggestions.agentId, agent.id));
    expect(
      (
        await call("update", {
          agentId: agent.id,
          expectedRevision: stored.revision,
          name: stored.name,
          settings: stored.settings,
          status: "paused",
          reason: "Admin paused",
        })
      ).status,
    ).toBe(200);
    const additional = Array.from(
      { length: 7 },
      (_, i) =>
        ({ ...source!, fingerprint: `stale-${i}`, title: `Stale issue ${i}`, checkDate: undefined }) as ProductFinding,
    );
    await ctx.db.transaction((db) => storeFindings(db, stored, additional));
    expect(await row(agent.id)).toMatchObject({
      status: "paused",
      pauseReason: "Admin paused",
      revision: stored.revision + 1,
      cadenceMultiplier: 1,
    });
  });
  it("blocks project model policy before reserving budget", async () => {
    const agent = await create();
    const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId));
    await ctx.db
      .update(schema.accounts)
      .set({ settings: { ...(account!.settings as object), models: { kindsOff: ["managed"], labsOff: ["deepseek"] } } })
      .where(eq(schema.accounts.id, accountId));
    try {
      const stored = await row(agent.id);
      const run = await ctx.db.transaction((db) => reserveRun(db, stored, new Date()));
      expect(run).toMatchObject({ status: "stopped", reservedUsd: 0, summary: "Model blocked by organization policy" });
    } finally {
      await ctx.db
        .update(schema.accounts)
        .set({ settings: account!.settings })
        .where(eq(schema.accounts.id, accountId));
    }
  });
  it("retains reservations for interrupted live claims without replay", async () => {
    const agent = await create();
    const stored = await row(agent.id);
    const run = await ctx.db.transaction((db) => reserveRun(db, stored, new Date()));
    await ctx.db
      .update(schema.productAgentRuns)
      .set({ status: "running", costUsd: 0.1, leaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.productAgentRuns.id, run.id));
    await recoverProductRuns(ctx.db);
    const card = await read("scorecard", { agentId: agent.id });
    expect(card.data).toMatchObject({ monthlySpentUsd: 0.1, monthlyReservedUsd: 0.9 });
    expect(card.data.runs[0]).toMatchObject({ status: "uncertain" });
    await drain();
    expect((await read("runs", { agentId: agent.id })).data[0].status).toBe("uncertain");
  });
  it("keeps daily wall-clock cadence through DST", async () => {
    const agent = await create();
    const stored = await row(agent.id);
    stored.settings = { ...stored.settings, cadence: "daily", timezone: "Europe/Warsaw" };
    expect(nextCadence(stored, new Date("2026-10-24T07:00:00Z")).toISOString()).toBe("2026-10-25T08:00:00.000Z");
  });
  it("uses the selected weekday and time and keeps local time through DST", async () => {
    const agent = await create();
    const stored = await row(agent.id);
    stored.settings = { ...stored.settings, cadence: "weekly", timezone: "Europe/Warsaw", dayOfWeek: 1, time: "09:30" };
    expect(nextCadence(stored, new Date("2026-10-23T10:00:00Z")).toISOString()).toBe("2026-10-26T08:30:00.000Z");
    stored.cadenceMultiplier = 2;
    expect(nextCadence(stored, new Date("2026-10-23T10:00:00Z")).toISOString()).toBe("2026-11-02T08:30:00.000Z");
    stored.cadenceMultiplier = 1;
    stored.settings.cadence = "daily";
    expect(nextCadence(stored, new Date("2026-10-24T07:30:00Z")).toISOString()).toBe("2026-10-25T08:30:00.000Z");
    stored.settings.time = "02:30";
    expect(nextCadence(stored, new Date("2026-03-28T10:00:00Z")).toISOString()).toBe("2026-03-29T01:30:00.000Z");
  });
  it("schedules one impact check per merged review and writes a public verdict", async () => {
    const agent = await create();
    await drain();
    const suggestion = (await suggestions(agent.projectId))[0]!;
    const accepted = await call("accept", { suggestionId: suggestion.id, expectedRevision: 0 });
    const [baseline] = await ctx.db
      .select()
      .from(schema.productAgentMemory)
      .where(
        and(
          eq(schema.productAgentMemory.agentId, agent.id),
          eq(schema.productAgentMemory.key, `check:${suggestion.fingerprint}`),
        ),
      );
    const originalSettings = productAgentSettings.parse(baseline!.value);
    const current = await row(agent.id);
    expect(
      (
        await call("update", {
          agentId: agent.id,
          expectedRevision: current.revision,
          name: current.name,
          settings: {
            ...current.settings,
            journeys: [{ name: "Different journey", path: "/different", steps: ["press Tab"] }],
          },
          status: "active",
        })
      ).status,
    ).toBe(200);
    const [share] = await ctx.db
      .insert(schema.sharedChanges)
      .values({
        accountId,
        projectId: agent.projectId,
        taskId: accepted.data.taskId,
        authorUserId: userId,
        status: "merged",
      })
      .returning();
    await ctx.db.transaction(async (db) => {
      for (let i = 0; i < 2; i++)
        await jobHandlers["product.merged"]!(db, { accountId, payload: { shareId: share!.id } });
    });
    const checks = await ctx.db
      .select()
      .from(schema.productImpactChecks)
      .where(eq(schema.productImpactChecks.taskId, accepted.data.taskId));
    expect(checks).toHaveLength(1);
    await drain();
    const impactRun = (await read("runs", { agentId: agent.id })).data[0];
    const [impactRow] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, impactRun.id));
    expect(impactRow!.settings.journeys).toEqual(originalSettings.journeys);
    expect((await row(agent.id)).settings.journeys[0]!.path).toBe("/different");
    const events = await ctx.db
      .select()
      .from(schema.taskEvents)
      .where(and(eq(schema.taskEvents.taskId, accepted.data.taskId), eq(schema.taskEvents.kind, "suggestion-impact")));
    expect(events).toHaveLength(1);
    expect((await read("impacts", { projectId: agent.projectId, taskId: accepted.data.taskId }, sarah)).data).toEqual([
      expect.objectContaining({
        suggestionId: suggestion.id,
        taskId: accepted.data.taskId,
        verdict: "still happening",
      }),
    ]);
    expect(events[0]!.data).toMatchObject({ suggestionId: suggestion.id, verdict: "still happening" });
    expect(JSON.stringify(events[0]!.data)).not.toContain("workspace");
  });
  it.each(["competitors", "market"] as const)("provides deterministic %s findings without network", async (kind) => {
    const agent = await create({ kind });
    await drain();
    expect(await suggestions(agent.projectId)).toHaveLength(1);
    expect((await read("runs", { agentId: agent.id })).data[0]).toMatchObject({ status: "succeeded", costUsd: 0.03 });
  });
});
