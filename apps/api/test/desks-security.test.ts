import { productOps } from "../src/domains/product.ts";
import { deskOps } from "../src/domains/desks.ts";
import { schema } from "@veltic/db";
import { DESK_TEMPLATES, deskDefinition, productFinding, type DeskBrief, type DeskDefinition } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deskRunView, filteredBrief } from "../src/domains/desks/briefs.ts";
import { routeDeskFindings, type CoveredProduct } from "../src/domains/desks/execution.ts";
import { runSecurityDesk, type OsvAdvisory, type SecurityClients } from "../src/domains/product/security.ts";
import type { ProductFinding } from "@veltic/shared";
import { cloneDatabase } from "./database.ts";

let ctx: Awaited<ReturnType<typeof cloneDatabase>>;
let accountId: string, ownerUserId: string, sarahId: string;
beforeAll(async () => {
  ctx = await cloneDatabase();
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  ownerUserId = account!.ownerUserId;
  const [sarah] = await ctx.db.select().from(schema.user).where(eq(schema.user.email, "sarah@lumen.dev"));
  const people = sarah ? [sarah] : await ctx.db.select().from(schema.user);
  sarahId = people.find((person) => person.email.startsWith("sarah"))!.id;
});
afterAll(() => ctx?.drop());

async function project(name = "Security product", members = [ownerUserId, sarahId]) {
  const slug = `security-${randomUUID()}`;
  const [row] = await ctx.db
    .insert(schema.projects)
    .values({ accountId, slug, key: slug.slice(-8).toUpperCase(), name })
    .returning();
  await ctx.db
    .insert(schema.projectMembers)
    .values(members.map((userId) => ({ accountId, projectId: row!.id, userId, role: "admin" as const })));
  return row!;
}
async function fixture(
  options: { organization?: boolean; draft?: boolean; definition?: Partial<DeskDefinition> } = {},
) {
  const product = await project();
  const definition = deskDefinition.parse({
    ...DESK_TEMPLATES.find((template) => template.id === "security")!.definition,
    coverage: { projectIds: [product.id] },
    ...options.definition,
  });
  const serviceUserId = `test-desk-${randomUUID()}`;
  await ctx.db
    .insert(schema.user)
    .values({ id: serviceUserId, name: "Security desk", email: `${serviceUserId}@service.invalid` });
  const [agent] = await ctx.db
    .insert(schema.productAgents)
    .values({
      accountId,
      scope: options.organization ? "organization" : "project",
      projectId: options.organization ? null : product.id,
      coverage: definition.coverage,
      serviceUserId,
      kind: "market",
      name: "Security desk",
      settings: definition.settings,
    })
    .returning();
  const [version] = await ctx.db
    .insert(schema.deskVersions)
    .values({ accountId, deskId: agent!.id, number: 1, authorUserId: ownerUserId, definition })
    .returning();
  const [active] = await ctx.db
    .update(schema.productAgents)
    .set({ activeVersionId: version!.id })
    .where(eq(schema.productAgents.id, agent!.id))
    .returning();
  const [run] = await ctx.db
    .insert(schema.productAgentRuns)
    .values({
      accountId,
      agentId: active!.id,
      projectId: active!.projectId,
      settings: definition.settings,
      versionId: version!.id,
      scheduledFor: new Date(),
      draft: options.draft ? ownerUserId : null,
    })
    .returning();
  return {
    agent: active!,
    run: run!,
    definition,
    product: { projectId: product.id, name: product.name } satisfies CoveredProduct,
  };
}
const finding = (fingerprint: string, severity: ProductFinding["severity"]): ProductFinding => ({
  fingerprint,
  severity,
  title: `Dependency ${fingerprint}`,
  problem: "The pinned published dependency matches a retrieved security advisory.",
  evidence: [
    { kind: "code", path: "web/package-lock.json", note: "Pinned dependency found at the published main revision." },
  ],
  confidence: 0.99,
  proposedChange: "Upgrade to fixed version 2.0.0 and regenerate the lockfile.",
  predictedMetric: "No affected pinned version.",
});

async function deterministicFindings(projectId: string) {
  const advisories: OsvAdvisory[] = [
    { id: "MAL-test", affected: [{ package: { ecosystem: "npm", name: "malicious-fixture" } }] },
    {
      id: "GHSA-high",
      database_specific: { severity: "HIGH" },
      affected: [
        {
          package: { ecosystem: "npm", name: "high-fixture" },
          ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "2.0.0" }] }],
        },
      ],
    },
    {
      id: "GHSA-medium",
      database_specific: { severity: "MODERATE" },
      affected: [{ package: { ecosystem: "npm", name: "medium-fixture" } }],
    },
  ];
  const source: SecurityClients = {
    queryBatch: async (queries) => ({
      results: queries.map((query) => ({
        vulns: advisories
          .filter((advisory) => advisory.affected?.some((affected) => affected.package?.name === query.package.name))
          .map((advisory) => ({ id: advisory.id })),
      })),
    }),
    getAdvisory: async (id) => advisories.find((advisory) => advisory.id === id)!,
  };
  return runSecurityDesk({
    projectId,
    clients: source,
    repositories: [
      {
        id: randomUUID(),
        slug: "web",
        name: "Published web",
        sha: "published-main",
        files: {
          "package-lock.json": JSON.stringify({
            lockfileVersion: 3,
            packages: Object.fromEntries(
              ["malicious-fixture", "high-fixture", "medium-fixture"].map((name) => [
                `node_modules/${name}`,
                { version: "1.0.0" },
              ]),
            ),
          }),
        },
      },
    ],
  });
}

describe("Security desk routing and brief boundaries", () => {
  it("routes deterministic p0/p1 findings to To do with source links and other findings to suggestions", async () => {
    const { agent, run, definition, product } = await fixture();
    const result = await deterministicFindings(product.projectId!);
    expect(result.findings.map((item) => item.severity)).toEqual(["p0", "p1", "p2"]);
    expect(result.findings[0]).toMatchObject({ title: "Malicious package malicious-fixture", severity: "p0" });
    const items = await ctx.db.transaction((db) =>
      routeDeskFindings(db, agent, run, definition, product, result.findings),
    );
    expect(items.map((item) => item.destination)).toEqual(["tasks", "tasks", "suggestions"]);
    expect(items.every((item) => item.change === "new" && item.suggestionId)).toBe(true);
    expect(items[0]!.finding.security).toMatchObject({
      kind: "advisory",
      package: "malicious-fixture",
      ecosystem: "npm",
      versions: ["1.0.0"],
      advisoryId: "MAL-test",
    });
    expect(items[0]!.finding.security).not.toHaveProperty("affectedRanges");
    const tasks = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, product.projectId!));
    expect(tasks).toHaveLength(2);
    expect(tasks.every((task) => task.status === "todo")).toBe(true);
    expect(tasks.map((task) => task.description).join("\n")).toContain(
      `From Security desk: /desks/${agent.id}/briefs/${run.id}`,
    );
    const suggestions = await ctx.db
      .select()
      .from(schema.productSuggestions)
      .where(eq(schema.productSuggestions.agentId, agent.id));
    expect(suggestions.filter((suggestion) => suggestion.status === "accepted")).toHaveLength(2);
    expect(suggestions.filter((suggestion) => suggestion.status === "new")).toHaveLength(1);
    expect(
      await ctx.db.select().from(schema.accountMembers).where(eq(schema.accountMembers.userId, agent.serviceUserId)),
    ).toEqual([]);
    expect(
      await ctx.db.select().from(schema.projectMembers).where(eq(schema.projectMembers.userId, agent.serviceUserId)),
    ).toEqual([]);
  });

  it("retains destinations and links when repeated and resurfaces severity or fixes without duplicating a task", async () => {
    const { agent, run, definition, product } = await fixture();
    const firstFinding = finding("existing-advisory", "p1");
    const [first] = await ctx.db.transaction((db) =>
      routeDeskFindings(db, agent, run, definition, product, [firstFinding]),
    );
    const [repeat] = await ctx.db.transaction((db) =>
      routeDeskFindings(db, agent, run, definition, product, [firstFinding]),
    );
    expect(repeat).toMatchObject({
      change: "repeated",
      destination: "tasks",
      taskId: first!.taskId,
      suggestionId: first!.suggestionId,
    });
    const changed = {
      ...firstFinding,
      severity: "p0" as const,
      proposedChange: "Upgrade to the newly fixed version 3.0.0.",
    };
    const [updated] = await ctx.db.transaction((db) =>
      routeDeskFindings(db, agent, run, definition, product, [changed]),
    );
    expect(updated).toMatchObject({
      change: "updated",
      changeReason: "severity raised",
      taskId: first!.taskId,
      suggestionId: first!.suggestionId,
    });
    expect(await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, product.projectId!))).toHaveLength(
      1,
    );
    const [suggestion] = await ctx.db
      .select()
      .from(schema.productSuggestions)
      .where(eq(schema.productSuggestions.id, first!.suggestionId!));
    expect(suggestion).toMatchObject({ severity: "p0", proposedChange: changed.proposedChange, status: "accepted" });
  });

  it("preserves only safe structured security fields through the finding and brief boundaries", async () => {
    const { agent, run, definition, product } = await fixture();
    const location = { repositoryId: randomUUID(), path: "apps/api/src/config.ts", line: 12 };
    const security = {
      kind: "secret" as const,
      package: "fixture",
      ecosystem: "npm" as const,
      versions: ["1.0.0"],
      advisoryId: "GHSA-fixture",
      aliases: ["CVE-fixture"],
      fixedVersions: ["2.0.0"],
      locations: [location],
    };
    const raw = {
      ...finding("safe-security-metadata", "p1"),
      value: "PRIVATE-SECRET-VALUE",
      security: {
        ...security,
        value: "PRIVATE-SECRET-VALUE",
        raw: "PRIVATE-SECRET-VALUE",
        affectedRanges: [{ value: "PRIVATE-SECRET-VALUE" }],
        locations: [{ ...location, value: "PRIVATE-SECRET-VALUE", snippet: "PRIVATE-SECRET-VALUE" }],
      },
    };
    const parsed = productFinding.parse(raw);
    expect(parsed.security).toEqual(security);
    expect(JSON.stringify(parsed)).not.toContain("PRIVATE-SECRET-VALUE");
    const [routed] = await ctx.db.transaction((db) => routeDeskFindings(db, agent, run, definition, product, [raw]));
    expect(routed!.finding.security).toEqual(security);
    expect(JSON.stringify(routed)).not.toContain("PRIVATE-SECRET-VALUE");
  });

  it("explains an updated finding when a fixed version becomes available", async () => {
    const { agent, run, definition, product } = await fixture();
    const original = {
      ...finding("new-fixed-version", "p2"),
      security: { kind: "advisory" as const, package: "fixture", versions: ["1.0.0"], fixedVersions: [] as string[] },
    };
    await ctx.db.transaction((db) => routeDeskFindings(db, agent, run, definition, product, [original]));
    const fixed = {
      ...original,
      proposedChange: "Upgrade to fixed version 2.0.0.",
      security: { ...original.security, fixedVersions: ["2.0.0"] },
    };
    const [updated] = await ctx.db.transaction((db) => routeDeskFindings(db, agent, run, definition, product, [fixed]));
    expect(updated).toMatchObject({
      change: "updated",
      changeReason: "fix now available",
      finding: { security: { fixedVersions: ["2.0.0"] } },
    });
  });

  it("honors routing overrides and keeps external and draft findings brief only", async () => {
    const { agent, run, definition, product } = await fixture({
      definition: {
        routing: {
          to: "brief",
          rules: [{ when: { severityAtLeast: "p2", engine: "security" }, to: "suggestions" }],
          maxItems: 5,
        },
      },
    });
    const items = await ctx.db.transaction((db) =>
      routeDeskFindings(db, agent, run, definition, product, [finding("rule-hit", "p2"), finding("rule-miss", "p3")]),
    );
    expect(items.map((item) => item.destination)).toEqual(["suggestions", "brief"]);
    const external = await ctx.db.transaction((db) =>
      routeDeskFindings(db, agent, run, definition, { name: "External product", url: "https://example.com" }, [
        finding("external", "p0"),
      ]),
    );
    expect(external[0]).toMatchObject({ destination: "brief", change: "new" });
    const draft = await fixture({ draft: true });
    const draftItems = await ctx.db.transaction((db) =>
      routeDeskFindings(db, draft.agent, draft.run, draft.definition, draft.product, [finding("draft-only", "p0")]),
    );
    expect(draftItems[0]?.destination).toBe("brief");
    expect(
      await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, draft.product.projectId!)),
    ).toEqual([]);
    expect(
      await ctx.db
        .select()
        .from(schema.productSuggestions)
        .where(eq(schema.productSuggestions.agentId, draft.agent.id)),
    ).toEqual([]);
    expect(
      await ctx.db
        .select()
        .from(schema.productAgentMemory)
        .where(eq(schema.productAgentMemory.agentId, draft.agent.id)),
    ).toEqual([]);
  });

  it("filters organization security brief items, source records and summary counts by project membership", async () => {
    const { agent, run, definition, product } = await fixture({ organization: true });
    const hidden = await project("Restricted product", [ownerUserId]);
    const items = await ctx.db.transaction(async (db) => [
      ...(await routeDeskFindings(db, agent, run, definition, product, [finding("visible-advisory", "p2")])),
      ...(await routeDeskFindings(db, agent, run, definition, { projectId: hidden.id, name: hidden.name }, [
        finding("restricted-advisory", "p2"),
      ])),
      ...(await routeDeskFindings(
        db,
        agent,
        run,
        definition,
        { name: "External product", url: "https://example.com" },
        [finding("external-advisory", "p1")],
      )),
    ]);
    const brief: DeskBrief = {
      runId: run.id,
      deskId: agent.id,
      deskName: agent.name,
      versionId: run.versionId,
      draft: false,
      label: "Brief",
      headline: "Restricted product vulnerability summary must be filtered.",
      items,
      omitted: 9,
      checked: [
        { projectId: product.projectId, product: product.name, summary: "Visible checks", sourcesCount: 2 },
        { projectId: hidden.id, product: hidden.name, summary: "Restricted checks", sourcesCount: 20 },
        { product: "External product", summary: "External checks", sourcesCount: 1 },
      ],
      costUsd: 0,
      sourcesCount: 23,
      createdAt: new Date().toISOString(),
    };
    const [stored] = await ctx.db
      .update(schema.productAgentRuns)
      .set({
        brief,
        summary: brief.headline,
        inputs: [
          { kind: "advisory", key: "visible", projectId: product.projectId, data: { id: "visible-advisory" } },
          { kind: "advisory", key: "restricted", projectId: hidden.id, data: { id: "restricted-advisory" } },
        ],
        status: "succeeded",
        completedAt: new Date(),
      })
      .where(eq(schema.productAgentRuns.id, run.id))
      .returning();
    const actor = { db: ctx.db, accountId, userId: sarahId };
    const visible = await filteredBrief(actor, agent, stored!);
    expect(visible.items.map((item) => item.finding.fingerprint)).toEqual(["visible-advisory", "external-advisory"]);
    expect(visible.checked.map((check) => check.product)).toEqual([product.name, "External product"]);
    expect(visible).toMatchObject({ omitted: 0, sourcesCount: 3 });
    expect(JSON.stringify(visible)).not.toContain("restricted-advisory");
    expect(JSON.stringify(visible)).not.toContain("Restricted");
    const view = await deskRunView(actor, agent, stored!);
    expect(view.inputs.map((input) => input.key)).toEqual(["visible"]);
    expect(view.summary).not.toContain("Restricted");
    const [member] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    expect(member).toBeDefined();
  });
  it("keeps organization suggestion rejection memory in the desk scope and lets its editor forget it", async () => {
    const f = await fixture({
      organization: true,
      definition: { routing: { to: "suggestions", rules: [], maxItems: 5 } },
    });
    const items = await ctx.db.transaction((db) =>
      routeDeskFindings(db, f.agent, f.run, f.definition, { projectId: f.product.projectId!, name: f.product.name }, [
        finding("org-rejection", "p2"),
      ]),
    );
    const suggestionId = items[0]!.suggestionId!;
    const [suggestion] = await ctx.db
      .select()
      .from(schema.productSuggestions)
      .where(eq(schema.productSuggestions.id, suggestionId));
    await ctx.db.transaction((db) =>
      productOps.reject.run(
        { db, accountId, userId: ownerUserId },
        { suggestionId, expectedRevision: suggestion!.revision, reason: "Outside the roadmap" },
      ),
    );
    const [memory] = await ctx.db
      .select()
      .from(schema.productAgentMemory)
      .where(
        and(
          eq(schema.productAgentMemory.agentId, f.agent.id),
          eq(schema.productAgentMemory.key, `product:${f.product.projectId!}:rejected:org-rejection`),
        ),
      );
    expect(memory).toMatchObject({ projectId: null });
    const [agent] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, f.agent.id));
    await ctx.db.transaction((db) =>
      deskOps.forget.run(
        { db, accountId, userId: ownerUserId },
        { deskId: f.agent.id, expectedRevision: agent!.revision, memoryId: memory!.id },
      ),
    );
    const [forgotten] = await ctx.db
      .select()
      .from(schema.productSuggestions)
      .where(eq(schema.productSuggestions.id, suggestionId));
    expect(forgotten!.rejectReason).toBeNull();
  });
});
