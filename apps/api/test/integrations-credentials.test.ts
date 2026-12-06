import { runDueJobs, schedule, schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { callBroker } from "../src/domains/integrations/mcp.ts";
import { providerHttp } from "../src/domains/integrations/credential/egress.ts";
import { loadConfig } from "../src/env.ts";
import { hashToken } from "../src/domains/integrations/sim/sim.ts";
import { FAKE_JIRA_CLOUD_ID } from "../src/domains/integrations/credential/fake.ts";
import { startProviderFake } from "./integration-provider-fake.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* Credential connections against the built-in test provider served over HTTP: the real
   Linear, Jira, Notion, Slack and Teams clients, encrypted storage, scope privacy,
   imports through the board, link backs, project notifications with retries and the
   MCP broker's real tools. Live mode refuses every sample path. */

let ctx: Awaited<ReturnType<typeof startApp>>;
let fake: Awaited<ReturnType<typeof startProviderFake>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string;
const previousOrigin = process.env.INTEGRATIONS_FAKE_ORIGIN;

const LINEAR_KEY = "lin_api_fixtureKeyForTests0001";
const SLACK_URL = "https://hooks.slack.com/services/T000FAKE/B000FAKE/fixturesecret01";
const TEAMS_URL =
  "https://default0fixture.0f.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=fixture";

const m = (s: Session, name: string, input: Record<string, unknown>) =>
  trpc(ctx.app, s, "mutation", name, { idempotencyKey: key(), ...input });
const q = (s: Session, name: string, input: Record<string, unknown>) => trpc(ctx.app, s, "query", name, input);
const settle = async () => {
  for (let i = 0; i < 4; i++) await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60 * 60_000), 200);
};
const project = async () => {
  await schedule(ctx.db, { accountId, kind: "integrations.projector", payload: {} });
  await settle();
};
const installRow = async (id: string) =>
  (await ctx.db.select().from(schema.integrationInstalls).where(eq(schema.integrationInstalls.id, id)))[0]!;
const credentialRow = async (id: string) =>
  (
    await ctx.db.select().from(schema.integrationCredentials).where(eq(schema.integrationCredentials.installId, id))
  )[0]!;
const connect = async (s: Session, projectId: string, scope: string, credential: Record<string, unknown>) => {
  const res = await m(s, "integrations.connectWithCredential", { projectId, scope, credential });
  expect(res.code, JSON.stringify(res)).toBeUndefined();
  return res.data as { id: string; revision: number; status: string; credentialHint: string; scope: string };
};

beforeAll(async () => {
  fake = await startProviderFake();
  process.env.INTEGRATIONS_FAKE_ORIGIN = fake.origin;
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  accountId = (await q(pawel, "account.me", {})).data.accountId;
});
afterAll(async () => {
  if (previousOrigin === undefined) delete process.env.INTEGRATIONS_FAKE_ORIGIN;
  else process.env.INTEGRATIONS_FAKE_ORIGIN = previousOrigin;
  await ctx?.stop();
  await fake?.close();
});

describe("Linear project connection", () => {
  let installId = "";
  let revision = 0;

  it("checks the key with Linear before saving it encrypted, Admins only", async () => {
    const refused = await m(pawel, "integrations.connectWithCredential", {
      projectId: ids.lumen,
      scope: "project",
      credential: { provider: "linear", apiKey: "lin_api_invalid_fixture_key" },
    });
    expect(refused.code).toBe("BAD_REQUEST");
    expect(refused.message).toContain("Linear rejected");
    const member = await m(sarah, "integrations.connectWithCredential", {
      projectId: ids.lumen,
      scope: "project",
      credential: { provider: "linear", apiKey: LINEAR_KEY },
    });
    expect(member.code).toBe("NOT_FOUND");
    const install = await connect(pawel, ids.lumen, "project", { provider: "linear", apiKey: LINEAR_KEY });
    expect(install).toMatchObject({ status: "connected", scope: "project", credentialHint: "…0001", sample: false });
    expect(JSON.stringify(install)).not.toContain(LINEAR_KEY);
    const viewer = fake.requests.findLast(
      (r) => r.provider === "linear" && (r.body as { operationName?: string }).operationName === "VelticViewer",
    );
    expect(viewer?.headers.authorization).toBe(LINEAR_KEY);
    expect(viewer?.url).toBe("https://api.linear.app/graphql");
    const row = await installRow(install.id);
    const saved = await credentialRow(install.id);
    expect(JSON.stringify([row, saved])).not.toContain(LINEAR_KEY);
    expect(saved).toMatchObject({ scope: "project", ownerUserId: null, externalWorkspaceId: "fake-linear-org-acme" });
    expect(saved.encrypted?.ciphertext).toBeTruthy();
    expect(row.externalWorkspaceName).toBe("Acme (test provider)");
    const operations = await ctx.db.select().from(schema.operations);
    expect(JSON.stringify(operations)).not.toContain(LINEAR_KEY);
    const twice = await m(pawel, "integrations.connectWithCredential", {
      projectId: ids.lumen,
      scope: "project",
      credential: { provider: "linear", apiKey: LINEAR_KEY },
    });
    expect(twice.message).toContain("already connected");
    installId = install.id;
    revision = install.revision;
  });

  it("shows members the connection, never other accounts", async () => {
    const seen = (await q(sarah, "integrations.listInstalls", { projectId: ids.lumen })).data as Array<{ id: string }>;
    expect(seen.map((i) => i.id)).toContain(installId);
    expect((await q(olga, "integrations.searchItems", { installId, query: "" })).code).toBe("NOT_FOUND");
  });

  it("lets members search open issues and import them once, with a link back", async () => {
    const found = await q(sarah, "integrations.searchItems", { installId, query: "" });
    expect(found.data.map((i: { key: string }) => i.key)).toEqual(["ENG-101", "ENG-102"]);
    const byKey = await q(sarah, "integrations.searchItems", { installId, query: "eng-103" });
    expect(byKey.data.map((i: { key: string }) => i.key)).toEqual(["ENG-103"]);
    const csv = await q(sarah, "integrations.searchItems", { installId, query: "csv" });
    expect(csv.data).toHaveLength(1);
    const issue = found.data[0] as { externalId: string };
    const imported = await m(sarah, "integrations.importItems", { installId, externalIds: [issue.externalId] });
    expect(imported.code, JSON.stringify(imported)).toBeUndefined();
    const [first] = imported.data as Array<{ taskId: string; taskKey: string; created: boolean }>;
    expect(first!.created).toBe(true);
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, first!.taskId));
    expect(task).toMatchObject({ title: "Fix the checkout button on Safari", status: "todo", projectId: ids.lumen });
    expect(task!.description).toContain("The **Pay** button does nothing");
    expect(task!.description).toContain(
      "Imported from Linear ENG-101: https://linear.app/acme/issue/ENG-101/fix-the-checkout-button-on-safari",
    );
    expect(task!.extras).toMatchObject({ externalSource: "Linear", externalId: "ENG-101" });
    const again = await m(pawel, "integrations.importItems", { installId, externalIds: [issue.externalId] });
    expect(again.data).toEqual([{ ...first, created: false }]);
    const annotated = await q(sarah, "integrations.searchItems", { installId, query: "safari" });
    expect(annotated.data[0]).toMatchObject({ taskId: first!.taskId, taskKey: first!.taskKey });
    await settle();
    const link = fake.requests.find(
      (r) => r.provider === "linear" && (r.body as { operationName?: string }).operationName === "VelticLinkBack",
    );
    expect(link?.body).toMatchObject({
      variables: {
        issueId: issue.externalId,
        url: `${process.env.WEB_ORIGIN ?? "http://localhost:5180"}/projects/${ids.lumen}?task=${first!.taskId}`,
      },
    });
    const [outbound] = await ctx.db
      .select()
      .from(schema.integrationOutboundCalls)
      .where(eq(schema.integrationOutboundCalls.installId, installId));
    expect(outbound).toMatchObject({ status: "sent", attempts: 1, method: "attachmentLinkURL" });
  });

  it("rotates only to a key for the same workspace", async () => {
    const other = await m(pawel, "integrations.rotateCredential", {
      installId,
      expectedRevision: revision,
      credential: { provider: "linear", apiKey: "lin_api_other_workspace_key" },
    });
    expect(other.message).toContain("Globex");
    const stale = await m(pawel, "integrations.rotateCredential", {
      installId,
      expectedRevision: revision + 5,
      credential: { provider: "linear", apiKey: "lin_api_rotated_fixture_key" },
    });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    const memberRotate = await m(sarah, "integrations.rotateCredential", {
      installId,
      expectedRevision: revision,
      credential: { provider: "linear", apiKey: "lin_api_rotated_fixture_key" },
    });
    expect(memberRotate.code).toBe("NOT_FOUND");
    const rotated = await m(pawel, "integrations.rotateCredential", {
      installId,
      expectedRevision: revision,
      credential: { provider: "linear", apiKey: "lin_api_rotated_fixture_key" },
    });
    expect(rotated.data).toMatchObject({
      status: "connected",
      credentialHint: "…_key",
      checkMessage: "Connected as Rotated Key.",
    });
    revision = rotated.data.revision;
  });

  it("serves real read-only tools to project members' agents through the broker", async () => {
    const servers = await q(sarah, "integrations.mcpServers", { workspaceId: ids.sarahLumen });
    expect(servers.data).toMatchObject([{ provider: "linear", name: "Linear (via Veltic)" }]);
    const minted = await m(sarah, "integrations.createMcpToken", {
      workspaceId: ids.sarahLumen,
      providers: ["linear"],
    });
    expect(minted.code, JSON.stringify(minted)).toBeUndefined();
    const bearer = minted.data.token as string;
    const listed = await callBroker(ctx.db, { provider: "linear", bearer, call: { tool: "tools/list" } });
    expect((listed.body.tools as Array<{ name: string }>).map((t) => t.name)).toEqual(["search_items", "get_item"]);
    const searched = await callBroker(ctx.db, {
      provider: "linear",
      bearer,
      call: { tool: "search_items", arguments: { query: "csv" } },
    });
    expect(JSON.stringify(searched.body)).toContain("ENG-102");
    expect(JSON.stringify(searched.body)).not.toContain("lin_api_");
    const [stored] = await ctx.db
      .select()
      .from(schema.integrationMcpTokens)
      .where(eq(schema.integrationMcpTokens.tokenHash, hashToken(bearer)));
    expect(stored?.ownerUserId).toBe("user_sarah");
  });

  it("marks the connection failing when Linear rejects the key, and erases it on disconnect", async () => {
    fake.fail("linear", 401);
    const check = await m(pawel, "integrations.checkConnection", { installId, expectedRevision: revision });
    expect(check.data).toMatchObject({ status: "failing" });
    expect(check.data.checkMessage).toContain("Linear rejected");
    const blocked = await q(sarah, "integrations.searchItems", { installId, query: "" });
    expect(blocked.code).toBe("BAD_REQUEST");
    const ok = await m(pawel, "integrations.checkConnection", { installId, expectedRevision: check.data.revision });
    expect(ok.data).toMatchObject({ status: "connected" });
    const removed = await m(pawel, "integrations.removeConnection", { installId, expectedRevision: ok.data.revision });
    expect(removed.data).toMatchObject({ status: "disconnected", credentialHint: "" });
    expect((await credentialRow(installId)).encrypted).toBeNull();
    expect((await q(sarah, "integrations.searchItems", { installId, query: "" })).code).toBe("BAD_REQUEST");
    const servers = await q(sarah, "integrations.mcpServers", { workspaceId: ids.sarahLumen });
    expect(servers.data).toEqual([]);
  });
});

describe("personal connections", () => {
  it("keeps a personal Jira connection to its owner and links imported issues back", async () => {
    const install = await connect(sarah, ids.lumen, "personal", {
      provider: "jira",
      site: "https://acme.atlassian.net/",
      email: "sarah@example.com",
      apiToken: "atlassian-fixture-token-01",
    });
    expect(install).toMatchObject({ scope: "personal", credentialHint: "sarah@example.com …n-01" });
    const myself = fake.requests.find((r) => r.provider === "jira" && r.url.endsWith("/rest/api/3/myself"));
    expect(myself?.url).toBe("https://acme.atlassian.net/rest/api/3/myself");
    expect(myself?.headers.authorization).toBe(
      `Basic ${Buffer.from("sarah@example.com:atlassian-fixture-token-01").toString("base64")}`,
    );
    const pawelSees = (await q(pawel, "integrations.listInstalls", { projectId: ids.lumen })).data as Array<{
      id: string;
    }>;
    expect(pawelSees.map((i) => i.id)).not.toContain(install.id);
    for (const [name, input] of [
      ["integrations.searchItems", { installId: install.id, query: "" }],
      ["integrations.listEvents", { installId: install.id }],
    ] as const)
      expect((await q(pawel, name, input)).code, name).toBe("NOT_FOUND");
    expect(
      (await m(pawel, "integrations.removeConnection", { installId: install.id, expectedRevision: install.revision }))
        .code,
    ).toBe("NOT_FOUND");
    const found = await q(sarah, "integrations.searchItems", { installId: install.id, query: "vat" });
    expect(found.data).toMatchObject([
      { key: "KAN-8", status: "In Progress", url: "https://acme.atlassian.net/browse/KAN-8" },
    ]);
    const search = fake.requests.find((r) => r.url.endsWith("/rest/api/3/search/jql"));
    expect((search!.body as { jql: string }).jql).toBe('statusCategory != Done AND text ~ "vat" ORDER BY updated DESC');
    const imported = await m(sarah, "integrations.importItems", { installId: install.id, externalIds: ["10008"] });
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, imported.data[0].taskId));
    expect(task!.description).toContain("German invoices print 19%");
    await settle();
    const link = fake.requests.find((r) => r.url.endsWith("/rest/api/3/issue/KAN-8/remotelink"));
    expect(link?.body).toMatchObject({
      globalId: `veltic-task=${task!.id}`,
      object: { url: expect.stringContaining(task!.id) },
    });
    // The owner can disconnect their own personal connection without Admin rights.
    expect(
      (await m(sarah, "integrations.removeConnection", { installId: install.id, expectedRevision: install.revision }))
        .data,
    ).toMatchObject({ status: "disconnected" });
  });

  it("imports a Notion page or database row as task context", async () => {
    const install = await connect(pawel, ids.lumen, "personal", {
      provider: "notion",
      token: "ntn_fixture_token_0001",
    });
    const found = await q(pawel, "integrations.searchItems", { installId: install.id, query: "" });
    expect(found.data.map((i: { kind: string; title: string }) => `${i.kind}:${i.title}`)).toEqual([
      "page:Checkout redesign brief",
      "database:Product requests",
    ]);
    const database = found.data.find((i: { kind: string }) => i.kind === "database");
    const rows = await q(pawel, "integrations.searchItems", {
      installId: install.id,
      query: "",
      parentId: database.externalId,
    });
    expect(rows.data.map((i: { title: string }) => i.title)).toEqual(["Dark mode", "Export to Sheets"]);
    const page = found.data[0] as { externalId: string };
    const imported = await m(pawel, "integrations.importItems", {
      installId: install.id,
      externalIds: [page.externalId, rows.data[0].externalId],
    });
    expect(imported.data).toHaveLength(2);
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, imported.data[0].taskId));
    expect(task!.title).toBe("Checkout redesign brief");
    expect(task!.description).toContain(
      "## Goal\nOne page checkout with saved cards.\n- Keep the cart visible\n- [ ] Design review",
    );
    expect(task!.description).toContain("Imported from Notion: https://www.notion.so/");
    const notionHeaders = fake.requests.find((r) => r.provider === "notion")!.headers;
    expect(notionHeaders).toMatchObject({
      authorization: "Bearer ntn_fixture_token_0001",
      "notion-version": "2026-03-11",
    });
    expect(
      await ctx.db
        .select()
        .from(schema.integrationOutboundCalls)
        .where(eq(schema.integrationOutboundCalls.installId, install.id)),
    ).toEqual([]);

    // Search lists the database's data source; the database id from its URL works too.
    expect(fake.requests.find((r) => r.url.endsWith("/v1/search"))?.body).toMatchObject({ page_size: 25 });
    expect(fake.requests.some((r) => r.url.includes(`/v1/data_sources/${database.externalId}/query`))).toBe(true);
    const byDatabaseId = await q(pawel, "integrations.searchItems", {
      installId: install.id,
      query: "",
      parentId: "2b0c1f6e-0000-4000-8000-0000000000db",
    });
    expect(byDatabaseId.data.map((i: { title: string }) => i.title)).toEqual(["Dark mode", "Export to Sheets"]);
    // A page longer than one block list page is read through next_cursor.
    const long = await m(pawel, "integrations.importItems", {
      installId: install.id,
      externalIds: [rows.data[1].externalId],
    });
    const [longTask] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, long.data[0].taskId));
    expect(longTask!.description).toContain("Step 1\nStep 2");
    expect(longTask!.description).toContain("Step 120");
    fake.fail("notion", 429);
    const limited = await q(pawel, "integrations.searchItems", { installId: install.id, query: "" });
    expect(limited.message).toContain("rate limiting");
  });

  it("reaches Jira through the API gateway with a token that has scopes", async () => {
    const before = fake.requests.length;
    const install = await connect(sarah, ids.lumen, "personal", {
      provider: "jira",
      site: "acme",
      email: "sarah@example.com",
      apiToken: "atlassian-scoped-fixture-02",
    });
    expect(install).toMatchObject({ status: "connected" });
    expect(fake.requests.slice(before).map((r) => r.url)).toEqual([
      "https://acme.atlassian.net/rest/api/3/myself",
      "https://acme.atlassian.net/_edge/tenant_info",
      `https://api.atlassian.com/ex/jira/${FAKE_JIRA_CLOUD_ID}/rest/api/3/myself`,
    ]);
    const found = await q(sarah, "integrations.searchItems", { installId: install.id, query: "KAN-7" });
    expect(found.data).toMatchObject([{ key: "KAN-7", url: "https://acme.atlassian.net/browse/KAN-7" }]);
    expect(fake.requests.at(-1)!.url).toBe(
      `https://api.atlassian.com/ex/jira/${FAKE_JIRA_CLOUD_ID}/rest/api/3/search/jql`,
    );
    expect((await q(sarah, "integrations.searchItems", { installId: install.id, query: "KAN-404" })).data).toEqual([]);
    const refused = await m(pawel, "integrations.connectWithCredential", {
      projectId: ids.lumen,
      scope: "personal",
      credential: { provider: "jira", site: "acme", email: "sarah@example.com", apiToken: "atlassian-invalid-token" },
    });
    expect(refused.message).toContain("Jira rejected this email and API token");
  });

  it("refuses personal Slack or Teams connections", async () => {
    const res = await m(sarah, "integrations.connectWithCredential", {
      projectId: ids.lumen,
      scope: "personal",
      credential: { provider: "slack", webhookUrl: SLACK_URL },
    });
    expect(res.code).toBe("BAD_REQUEST");
  });
});

describe("imports under load", () => {
  const ENG = (n: number) => `7d1c5a40-0000-4000-8000-000000000${n}`;
  let shared: { id: string; revision: number };
  let personal: { id: string };
  const issueFetches = () =>
    fake.requests.filter(
      (r) => r.provider === "linear" && (r.body as { operationName?: string }).operationName === "VelticIssue",
    ).length;
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(check()).toBe(true);
  };
  const tasksFor = async (externalId: string) =>
    (await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, ids.ferryman))).filter(
      (task) => (task.extras as { externalId?: string }).externalId === externalId,
    );

  beforeAll(async () => {
    shared = await connect(pawel, ids.ferryman, "project", { provider: "linear", apiKey: LINEAR_KEY });
    personal = await connect(pawel, ids.ferryman, "personal", { provider: "linear", apiKey: LINEAR_KEY });
  });

  it("records a rejected credential although the import rolls back", async () => {
    fake.fail("linear", 401);
    const refused = await m(pawel, "integrations.importItems", { installId: shared.id, externalIds: [ENG(101)] });
    expect(refused.code).toBe("BAD_REQUEST");
    expect(refused.message).toContain("Linear rejected");
    expect(await tasksFor("ENG-101")).toEqual([]);
    expect((await installRow(shared.id)).status).toBe("failing");
    expect((await credentialRow(shared.id)).checkMessage).toContain("Linear rejected");
    const ok = await m(pawel, "integrations.checkConnection", {
      installId: shared.id,
      expectedRevision: shared.revision,
    });
    expect(ok.data).toMatchObject({ status: "connected" });
  });

  it("asks the provider for every item before taking the board lock", async () => {
    const before = issueFetches();
    const release = fake.hold("linear", 1);
    const importing = m(pawel, "integrations.importItems", {
      installId: shared.id,
      externalIds: [ENG(102), ENG(103)],
    });
    await waitFor(() => issueFetches() >= before + 2);
    const created = await Promise.race([
      m(pawel, "board.createTask", { projectId: ids.ferryman, title: "Planned while an import waits", repos: [] }),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 3000)),
    ]);
    release();
    expect(created).not.toBe("blocked");
    expect((created as { code?: string }).code).toBeUndefined();
    const imported = await importing;
    expect(imported.code, JSON.stringify(imported)).toBeUndefined();
    expect(imported.data.map((r: { created: boolean }) => r.created)).toEqual([true, true]);
  });

  it("creates one task and one link back when two connections import the same issue at once", async () => {
    const before = issueFetches();
    const release = fake.hold("linear");
    const racing = [shared.id, personal.id].map((installId) =>
      m(pawel, "integrations.importItems", { installId, externalIds: [ENG(101)] }),
    );
    await waitFor(() => issueFetches() >= before + 2);
    release();
    const [a, b] = await Promise.all(racing);
    expect(a!.code, JSON.stringify(a)).toBeUndefined();
    expect(b!.code, JSON.stringify(b)).toBeUndefined();
    expect(a!.data[0].taskId).toBe(b!.data[0].taskId);
    expect([a!.data[0].created, b!.data[0].created].sort()).toEqual([false, true]);
    expect(await tasksFor("ENG-101")).toHaveLength(1);
    const links = await ctx.db.select().from(schema.integrationOutboundCalls);
    expect(
      links.filter((row) => [shared.id, personal.id].includes(row.installId) && row.taskId === a!.data[0].taskId),
    ).toHaveLength(1);
  });
});

describe("Slack and Teams project notifications", () => {
  it("validates the webhook, then posts reviews, merges and finished tasks once each", async () => {
    const bad = await m(pawel, "integrations.connectWithCredential", {
      projectId: ids.lumen,
      scope: "project",
      credential: { provider: "slack", webhookUrl: "https://hooks.slack.com/services/T000/B000/INVALID" },
    });
    expect(bad.message).toContain("Slack refused the webhook");
    const notHttps = await m(pawel, "integrations.connectWithCredential", {
      projectId: ids.lumen,
      scope: "project",
      credential: { provider: "slack", webhookUrl: "https://example.com/services/a/b/c" },
    });
    expect(notHttps.code).toBe("BAD_REQUEST");
    const slack = await connect(pawel, ids.lumen, "project", { provider: "slack", webhookUrl: SLACK_URL });
    const teams = await connect(pawel, ids.lumen, "project", { provider: "teams", webhookUrl: TEAMS_URL });
    const hello = fake.requests.filter((r) => r.provider === "slack");
    expect(hello).toHaveLength(2);
    expect(hello[1]!.url).toBe(SLACK_URL);
    expect(JSON.stringify(hello[1]!.body)).toContain("Veltic will post");
    const teamsHello = fake.requests.find((r) => r.provider === "teams")!;
    expect(teamsHello.url).toBe(TEAMS_URL.replace(":443", ""));
    expect(teamsHello.body).toMatchObject({
      type: "message",
      attachments: [{ contentType: "application/vnd.microsoft.card.adaptive" }],
    });

    const tasks = (await q(pawel, "board.listTasks", { projectId: ids.lumen })).data as Array<{
      id: string;
      key: string;
      status: string;
      revision: number;
    }>;
    const open = tasks.filter((t) => t.status !== "done");
    const moved = await m(pawel, "board.moveTask", {
      taskId: open[0]!.id,
      to: "done",
      expectedRevision: open[0]!.revision,
    });
    expect(moved.code, JSON.stringify(moved)).toBeUndefined();
    await project();
    await project();
    const posted = fake.requests.filter(
      (r) => r.provider === "slack" && JSON.stringify(r.body).includes("moved to Done"),
    );
    expect(posted).toHaveLength(1);
    expect(JSON.stringify(posted[0]!.body)).toContain(`${open[0]!.key} `);
    expect(JSON.stringify(posted[0]!.body)).toContain(`?task=${open[0]!.id}`);
    expect(
      fake.requests.filter((r) => r.provider === "teams" && JSON.stringify(r.body).includes("moved to Done")),
    ).toHaveLength(1);
    const events = await q(pawel, "integrations.listEvents", { installId: slack.id });
    expect(events.data[0]).toMatchObject({ direction: "outbound", status: "sent", taskKey: open[0]!.key });

    // A transient failure is retried; a refused webhook fails at once and marks the connection.
    fake.fail("teams", 500);
    fake.fail("slack", 404);
    const second = open[1]!;
    await m(pawel, "board.moveTask", { taskId: second.id, to: "done", expectedRevision: second.revision });
    await project();
    const teamsRows = await ctx.db
      .select()
      .from(schema.integrationOutboundCalls)
      .where(eq(schema.integrationOutboundCalls.installId, teams.id));
    expect(teamsRows.find((r) => r.taskId === second.id)).toMatchObject({ status: "sent", attempts: 2 });
    const slackRows = await ctx.db
      .select()
      .from(schema.integrationOutboundCalls)
      .where(eq(schema.integrationOutboundCalls.installId, slack.id));
    expect(slackRows.find((r) => r.taskId === second.id)).toMatchObject({ status: "failed", attempts: 1 });
    expect((await installRow(slack.id)).status).toBe("failing");
    const listed = (await q(pawel, "integrations.listInstalls", { projectId: ids.lumen })).data as Array<{
      id: string;
      status: string;
    }>;
    expect(listed.find((i) => i.id === slack.id)?.status).toBe("failing");
    const fixed = await m(pawel, "integrations.rotateCredential", {
      installId: slack.id,
      expectedRevision: slack.revision,
      credential: { provider: "slack", webhookUrl: SLACK_URL.replace("01", "02") },
    });
    expect(fixed.data).toMatchObject({ status: "connected" });
    const tested = await m(pawel, "integrations.checkConnection", {
      installId: teams.id,
      expectedRevision: teams.revision,
    });
    expect(tested.data).toMatchObject({ status: "connected" });
  });
});

describe("live mode", () => {
  it("refuses the test provider origin in production instead of sending credentials to it", async () => {
    const env = { NODE_ENV: "production", MODEL_MODE: "live", INTEGRATIONS_FAKE_ORIGIN: fake.origin };
    expect(() => providerHttp(env)).toThrow("refused in production");
    expect(() =>
      loadConfig({
        ...env,
        DATABASE_URL: "postgres://test@localhost/unused",
        BETTER_AUTH_SECRET: "production-test-secret-long-enough",
        API_ORIGIN: "https://app.veltic.test",
        WEB_ORIGIN: "https://app.veltic.test",
      }),
    ).toThrow("INTEGRATIONS_FAKE_ORIGIN");
    const before = fake.requests.length;
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const refused = await m(pawel, "integrations.connectWithCredential", {
        projectId: ids.ferryman,
        scope: "personal",
        credential: { provider: "notion", token: "ntn_production_guard_0001" },
      });
      expect(refused.code).toBe("BAD_REQUEST");
      expect(refused.message).toContain("refused in production");
    } finally {
      process.env.NODE_ENV = previous;
    }
    expect(fake.requests.length).toBe(before);
  });

  it("only reaches public HTTPS addresses", async () => {
    const live = providerHttp({ MODEL_MODE: "live" });
    for (const url of [
      "https://127.0.0.1/rest/api/3/myself",
      "https://localhost/v1/users/me",
      "http://api.linear.app/graphql",
    ])
      await expect(live({ provider: "jira", url, method: "GET" })).rejects.toThrow(/https address|public address/);
  });

  it("refuses sample installs, simulated events and their webhooks", async () => {
    const sample = await m(pawel, "integrations.connect", { projectId: ids.ferryman, provider: "linear" });
    expect(sample.code, JSON.stringify(sample)).toBeUndefined();
    const previous = process.env.MODEL_MODE;
    process.env.MODEL_MODE = "live";
    try {
      expect((await m(pawel, "integrations.connect", { projectId: ids.ferryman, provider: "jira" })).message).toContain(
        "mock mode",
      );
      const listed = (await q(pawel, "integrations.listInstalls", { projectId: ids.ferryman })).data as Array<{
        id: string;
      }>;
      expect(listed.map((i) => i.id)).not.toContain(sample.data.id);
      expect(
        (await m(pawel, "integrations.simulate", { installId: sample.data.id, scenario: "linear_issue_delegated" }))
          .code,
      ).toBe("NOT_FOUND");
      const providers = (await q(pawel, "integrations.listProviders", {})).data as Array<{ simulated: boolean }>;
      expect(providers.every((p) => !p.simulated)).toBe(true);
      const hook = await ctx.app.inject({
        method: "POST",
        url: `/hooks/linear/${sample.data.id}`,
        headers: { "content-type": "application/json" },
        payload: "{}",
      });
      expect(hook.statusCode).toBe(404);
    } finally {
      if (previous === undefined) delete process.env.MODEL_MODE;
      else process.env.MODEL_MODE = previous;
    }
  });
});
