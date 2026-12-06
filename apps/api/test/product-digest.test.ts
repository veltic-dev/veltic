import { schema } from "@veltic/db";
import { productAgentSettings, type AskReply } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { askData } from "../src/domains/ask/data.ts";
import { context } from "../src/domains/ask/live.ts";
import { intentOf } from "../src/domains/ask/understand.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string;
const TITLES = {
  critical: "Checkout crashes before payment",
  label: "Email field has no accessible label",
  narrow: "Continue button overflows at 390 px",
  console: "Dashboard logs a console error",
  empty: "Empty projects screen gives no next step",
  minor: "Settings hint could be clearer",
  ferryman: "Ferryman import loses uploaded rows",
  foreign: "Orbit search loses every result",
  old: "Archived issue outside this week",
  future: "Future issue has not happened yet",
};

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  const projects = await ctx.db.select().from(schema.projects);
  const lumen = projects.find((p) => p.id === ids.lumen)!;
  const ferryman = projects.find((p) => p.id === ids.ferryman)!;
  const orbit = projects.find((p) => p.slug === "orbit")!;
  accountId = lumen.accountId;
  await ctx.db.delete(schema.productSuggestions).where(eq(schema.productSuggestions.projectId, lumen.id));
  const agents = await Promise.all(
    [lumen, ferryman, orbit].map(async (project) => {
      const serviceUserId = `digest_${project.slug}`;
      await ctx.db
        .insert(schema.user)
        .values({ id: serviceUserId, name: "Digest service", email: `${serviceUserId}@example.com` });
      const [agent] = await ctx.db
        .insert(schema.productAgents)
        .values({
          accountId: project.accountId,
          projectId: project.id,
          serviceUserId,
          name: "Preview Walkthrough",
          kind: "walkthrough",
          settings: productAgentSettings.parse({}),
        })
        .returning();
      return agent!;
    }),
  );
  const recent = new Date(Date.now() - 60 * 60 * 1000);
  const drafts = [
    { agent: agents[0]!, title: TITLES.critical, severity: "p0", confidence: 0.7 },
    { agent: agents[0]!, title: TITLES.label, severity: "p1", confidence: 0.99, status: "accepted", taskId: ids.lum24 },
    { agent: agents[0]!, title: TITLES.narrow, severity: "p1", confidence: 0.91 },
    { agent: agents[0]!, title: TITLES.console, severity: "p2", confidence: 0.99, status: "rejected" },
    { agent: agents[0]!, title: TITLES.empty, severity: "p2", confidence: 0.8, status: "snoozed" },
    { agent: agents[0]!, title: TITLES.minor, severity: "p3", confidence: 1 },
    { agent: agents[1]!, title: TITLES.ferryman, severity: "p0", confidence: 0.95 },
    { agent: agents[2]!, title: TITLES.foreign, severity: "p0", confidence: 1 },
    {
      agent: agents[0]!,
      title: TITLES.old,
      severity: "p0",
      confidence: 1,
      createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
    },
    {
      agent: agents[0]!,
      title: TITLES.future,
      severity: "p0",
      confidence: 1,
      createdAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  ] as const;
  await ctx.db.insert(schema.productSuggestions).values(
    drafts.map((draft) => ({
      accountId: draft.agent.accountId,
      projectId: draft.agent.projectId!,
      agentId: draft.agent.id,
      fingerprint: draft.title,
      title: draft.title,
      problem: `Verified finding: ${draft.title}`,
      evidence: [{ kind: "code" as const, path: "src/app.tsx", note: "Confirmed in the published app." }],
      severity: draft.severity,
      confidence: draft.confidence,
      status: "status" in draft ? draft.status : ("new" as const),
      taskId: "taskId" in draft ? draft.taskId : null,
      proposedChange: "Fix the verified issue.",
      predictedMetric: "More successful journeys.",
      createdAt: "createdAt" in draft ? draft.createdAt : recent,
    })),
  );
});
afterAll(() => ctx?.stop());

async function ask(question: string, session: Session | null = pawel, projectId: string | null = null) {
  return trpc(ctx.app, session, "mutation", "ask.ask", { question, projectId, history: [], idempotencyKey: key() });
}
async function digest(session = pawel, projectId: string | null = null) {
  const result = await ask("What did the agents find this week?", session, projectId);
  expect(result.code).toBeUndefined();
  return result.data as AskReply;
}

describe("Ask Veltic project agent digest", () => {
  it("recognizes the weekly findings question without changing private agent recaps", () => {
    expect(intentOf("What did the agents find this week?")).toBe("suggestions");
    expect(intentOf("What suggestions are new in Lumen?")).toBe("suggestions");
    expect(intentOf("Show me the weekly digest")).toBe("suggestions");
    expect(intentOf("What did my agents do overnight?")).toBe("recap");
  });

  it("counts this week's suggestions and returns the top five by severity then confidence", async () => {
    const reply = await digest(pawel, ids.lumen);
    expect(reply.text).toContain("6 suggestions");
    expect(reply.text).toContain("3 new, 1 accepted, 1 rejected, 1 snoozed");
    const lines = reply.text.split("\n").filter((line) => line.startsWith("- "));
    expect(lines).toHaveLength(5);
    for (const [i, title] of [TITLES.critical, TITLES.label, TITLES.narrow, TITLES.console, TITLES.empty].entries())
      expect(lines[i]).toContain(title);
    expect(reply.text).not.toContain(TITLES.minor);
    expect(reply.text).not.toContain(TITLES.old);
    expect(reply.text).not.toContain(TITLES.future);
    expect(reply.live).toBe(false);
    expect(Object.values(reply.refs).some((r) => r.id === ids.lum24)).toBe(true);
  });

  it("combines only the asker's projects and keeps the portfolio digest to five", async () => {
    const reply = await digest();
    expect(reply.text).toContain("7 suggestions across your projects");
    expect(reply.text.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(5);
    expect(reply.text.indexOf(TITLES.ferryman)).toBeLessThan(reply.text.indexOf(TITLES.critical));
    expect(reply.text).not.toContain(TITLES.foreign);
  });

  it("narrows to the project named in the question", async () => {
    const result = await ask("What did the agents find this week in Ferryman?");
    const reply = result.data as AskReply;
    expect(reply.text).toContain("1 suggestion in");
    expect(reply.text).toContain(TITLES.ferryman);
    expect(reply.text).not.toContain(TITLES.critical);
  });

  it("lets another project member read shared findings without exposing private agents", async () => {
    const reply = await digest(sarah);
    expect(reply.text).toContain("6 suggestions");
    expect(reply.text).toContain(TITLES.critical);
    expect(reply.text).not.toContain(TITLES.ferryman);
    expect(Object.values(reply.refs).some((r) => r.kind === "agent")).toBe(false);
    expect(Object.values(reply.refs).some((r) => r.projectId === ids.ferryman)).toBe(false);
  });

  it("isolates another account's findings", async () => {
    const reply = await digest(olga);
    expect(reply.text).toContain("1 suggestion across your projects");
    expect(reply.text).toContain(TITLES.foreign);
    expect(reply.text).not.toContain(TITLES.critical);
    expect(reply.text).not.toContain(TITLES.ferryman);
  });

  it("rejects signed-out and non-member requests", async () => {
    expect((await ask("What did the agents find this week?", null)).code).toBe("UNAUTHORIZED");
    expect((await ask("What did the agents find this week?", sarah, ids.ferryman)).code).toBe("NOT_FOUND");
    expect((await ask("What did the agents find this week?", olga, ids.lumen)).code).toBe("NOT_FOUND");
  });

  it("feeds the same scoped digest to the live model context", async () => {
    const data = await askData({ db: ctx.db, accountId, userId: "user_sarah" });
    const text = context(data, ids.lumen);
    expect(text).toContain("6 suggestions: 3 new, 1 accepted, 1 rejected, 1 snoozed");
    expect(text).toContain(TITLES.critical);
    expect(text).not.toContain(TITLES.ferryman);
    expect(text).not.toContain(TITLES.foreign);
    expect(text).not.toContain(TITLES.old);
    expect(text).not.toContain(TITLES.minor);
  });

  it("never creates work or changes a task when reading a digest", async () => {
    const tasks = () =>
      ctx.db
        .select({ id: schema.tasks.id, status: schema.tasks.status, revision: schema.tasks.revision })
        .from(schema.tasks)
        .where(eq(schema.tasks.projectId, ids.lumen))
        .orderBy(schema.tasks.id);
    const before = await tasks();
    const workspaces = await ctx.db.select({ id: schema.agentWorkspaces.id }).from(schema.agentWorkspaces);
    await digest(pawel, ids.lumen);
    expect(await tasks()).toEqual(before);
    expect(await ctx.db.select({ id: schema.agentWorkspaces.id }).from(schema.agentWorkspaces)).toEqual(workspaces);
  });

  it("says when a project has no findings this week", async () => {
    const [project] = await ctx.db
      .insert(schema.projects)
      .values({ accountId, slug: "digest-empty", key: "DIG", name: "Empty digest" })
      .returning();
    await ctx.db.insert(schema.projectMembers).values({ accountId, projectId: project!.id, userId: "user_pawel" });
    const reply = await digest(pawel, project!.id);
    expect(reply.text).toContain("found no suggestions");
    expect(reply.text).toContain("in the last 7 days");
    expect(reply.plan).toBeNull();
  });
});
