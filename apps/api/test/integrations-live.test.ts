import { schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callBroker } from "../src/domains/integrations/mcp.ts";
import { jiraApi, type Credential } from "../src/domains/integrations/credential/clients.ts";
import { deliverOutbound, projectCredentialInstalls } from "../src/domains/integrations/credential/deliver.ts";
import { providerHttp } from "../src/domains/integrations/credential/egress.ts";
import { sealCredential } from "../src/domains/integrations/credential/ops.ts";
import { loadIds } from "./fixtures/index.ts";
import { startProviderFake } from "./integration-provider-fake.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* Live contract tests: Veltic's Linear, Jira, Notion, Slack and Teams code paths against
   the real services. Skipped unless INTEGRATIONS_LIVE=1, and each provider's block runs
   only when its variables are set. Everything else runs in a throwaway test database
   cloned from the seeded template, so point TEST_DATABASE_URL at a disposable Postgres.

     INTEGRATIONS_LIVE=1 IT_LINEAR_API_KEY=... IT_LINEAR_ISSUE=ENG-1 VITEST_MAX_WORKERS=1 \
       pnpm -F @veltic/api exec vitest run test/integrations-live.test.ts --reporter=verbose

   INTEGRATIONS_LIVE=fake runs the same steps against the built-in test provider.

   Safe against a real workspace: it reads, imports only the item named below into the
   throwaway board, and writes only (a) a link on the named Linear or Jira issue, which it
   removes again, and (b) two Slack or Teams messages: "Veltic connected" for project
   "Veltic contract test", then "Veltic contract test: safe to ignore moved to Done".
   Wrong-credential checks use random values. A pass/fail table is printed at the end;
   credentials never appear in it.

   Owner checklist. Free plans suffice for Linear, Jira, Notion and Slack. Teams needs a
   Microsoft 365 work or school tenant with Teams and Workflows (a Business trial or an
   existing tenant); there is no free option to rely on.
   - Linear (Free plan): Settings → Account → Security & access → New API key, Read and
     Write (Write is only for the link back), limited to a test team if you like.
     IT_LINEAR_API_KEY=lin_api_..., IT_LINEAR_ISSUE=<identifier of a test issue, e.g. TST-1>.
   - Jira Cloud (Free plan): id.atlassian.com/manage-profile/security/api-tokens → Create
     API token (without scopes), or Create API token with scopes: Jira, read:jira-user,
     read:jira-work, write:jira-work. IT_JIRA_SITE=<you>.atlassian.net,
     IT_JIRA_EMAIL=<the Atlassian account email>, IT_JIRA_API_TOKEN=..., IT_JIRA_ISSUE=<key
     of a test issue, e.g. KAN-1>. The account needs Browse projects and Link issues.
   - Notion (Free plan, workspace owner): app.notion.com/developers/connections → New
     integration (internal) with Read content only → Configuration → copy the API token.
     On a test page and a test database: ••• → Add connections → your integration.
     IT_NOTION_TOKEN=ntn_..., IT_NOTION_PAGE=<page id from its URL>, optional
     IT_NOTION_DATABASE=<database id from its URL>.
   - Slack (Free plan): api.slack.com/apps → Create New App → From scratch → Incoming
     Webhooks → Activate → Add New Webhook to Workspace → pick a test channel.
     IT_SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
   - Microsoft Teams (Microsoft 365 tenant): in a test channel, ••• → Workflows → Send
     webhook alerts to a channel (trigger "When a Teams webhook request is received",
     who can trigger: Anyone) → Save → copy the webhook link.
     IT_TEAMS_WEBHOOK_URL=https://<env>.environment.api.powerplatform.com/... */

const env = process.env;
/* INTEGRATIONS_LIVE=fake runs this same suite against the built-in test provider, to
   check the suite itself without credentials. */
const fakeRun = env.INTEGRATIONS_LIVE === "fake";
const enabled = env.INTEGRATIONS_LIVE === "1" || fakeRun;
if (fakeRun)
  Object.assign(env, {
    IT_LINEAR_API_KEY: "lin_api_fixtureKeyForLiveSuite01",
    IT_LINEAR_ISSUE: "ENG-101",
    IT_JIRA_SITE: "acme.atlassian.net",
    IT_JIRA_EMAIL: "owner@example.com",
    IT_JIRA_API_TOKEN: "atlassian-scoped-fixture-live01",
    IT_JIRA_ISSUE: "KAN-7",
    IT_NOTION_TOKEN: "ntn_fixture_live_suite_0001",
    IT_NOTION_PAGE: "2b0c1f6e-0000-4000-8000-0000000000a1",
    IT_NOTION_DATABASE: "2b0c1f6e-0000-4000-8000-0000000000db",
    IT_SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T000FAKE/B000FAKE/fixturelivesuite01",
    IT_TEAMS_WEBHOOK_URL:
      "https://default0fixture.0f.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/live/triggers/manual/paths/invoke?api-version=1&sv=1.0&sig=fixturelive",
  });
const has = (...names: string[]) => enabled && names.every((name) => Boolean(env[name]?.trim()));
const configured = {
  linear: has("IT_LINEAR_API_KEY", "IT_LINEAR_ISSUE"),
  jira: has("IT_JIRA_SITE", "IT_JIRA_EMAIL", "IT_JIRA_API_TOKEN", "IT_JIRA_ISSUE"),
  notion: has("IT_NOTION_TOKEN", "IT_NOTION_PAGE"),
  slack: has("IT_SLACK_WEBHOOK_URL"),
  teams: has("IT_TEAMS_WEBHOOK_URL"),
};
type Provider = keyof typeof configured;

const secrets = () =>
  Object.entries(env)
    .filter(([name, value]) => name.startsWith("IT_") && value && value.length >= 8)
    .map(([, value]) => value!);
const redact = (text: string) => secrets().reduce((out, secret) => out.split(secret).join("[redacted]"), text);

const results: Array<{ provider: string; step: string; outcome: string; detail: string }> = [];
const step = (provider: Provider, name: string, run: () => Promise<string | void>) =>
  // oxlint-disable-next-line vitest/expect-expect -- every step body asserts
  it(`${provider}: ${name}`, { timeout: 90_000 }, async () => {
    try {
      const detail = await run();
      results.push({ provider, step: name, outcome: "pass", detail: detail ?? "" });
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ");
      results.push({ provider, step: name, outcome: "FAIL", detail: message.slice(0, 160) });
      // oxlint-disable-next-line preserve-caught-error -- the cause is left out: only the redacted message may be printed
      throw new Error(message);
    }
  });

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId = "";
const saved = { MODEL_MODE: env.MODEL_MODE, INTEGRATIONS_FAKE_ORIGIN: env.INTEGRATIONS_FAKE_ORIGIN };
const cleanups: Array<() => Promise<void>> = [];
let fake: Awaited<ReturnType<typeof startProviderFake>> | undefined;

const m = (name: string, input: Record<string, unknown>) =>
  trpc(ctx.app, pawel, "mutation", name, { idempotencyKey: key(), ...input });
const q = (name: string, input: Record<string, unknown>) => trpc(ctx.app, pawel, "query", name, input);
const ok = <T>(res: { code?: string; message?: string; data: T }) => {
  expect(res.code, res.message).toBeUndefined();
  return res.data;
};
const http = () => providerHttp();
const random = (length: number) =>
  randomBytes(length)
    .toString("base64url")
    .replace(/[^A-Za-z0-9]/g, "x")
    .slice(0, length);

const installRow = async (id: string) =>
  (await ctx.db.select().from(schema.integrationInstalls).where(eq(schema.integrationInstalls.id, id)))[0]!;
const credentialRow = async (id: string) =>
  (
    await ctx.db.select().from(schema.integrationCredentials).where(eq(schema.integrationCredentials.installId, id))
  )[0]!;

/* The steps every connection shares: refuse a wrong credential with a message, connect,
   then later report a credential that stopped working as needing a new one. */
function connectSteps(
  provider: Provider,
  scope: "personal" | "project",
  real: () => Credential,
  wrong: () => Credential,
) {
  const state = { installId: "", revision: 0 };
  step(provider, "wrong credential is refused with a message", async () => {
    const res = await m("integrations.connectWithCredential", { projectId: ids.lumen, scope, credential: wrong() });
    expect(res.code).toBe("BAD_REQUEST");
    expect(res.message).toMatch(/rejected|refused/);
    return res.message!.slice(0, 80);
  });
  step(provider, "validates and saves the credential", async () => {
    const install = ok(
      await m("integrations.connectWithCredential", { projectId: ids.lumen, scope, credential: real() }),
    ) as { id: string; revision: number; status: string };
    expect(install.status).toBe("connected");
    Object.assign(state, { installId: install.id, revision: install.revision });
    return "connected";
  });
  return state;
}

function failingStep(
  provider: Provider,
  state: { installId: string },
  wrong: () => Credential,
  real?: () => Credential,
) {
  step(provider, "a credential that stops working needs a new one", async () => {
    const install = await installRow(state.installId);
    await ctx.db
      .update(schema.integrationCredentials)
      .set({ encrypted: sealCredential(install, wrong()) })
      .where(eq(schema.integrationCredentials.installId, install.id));
    const checked = ok(
      await m("integrations.checkConnection", { installId: install.id, expectedRevision: install.revision }),
    ) as { status: string; revision: number; checkMessage: string };
    expect(checked.status).toBe("failing");
    if (!real) return "failing";
    const rotated = ok(
      await m("integrations.rotateCredential", {
        installId: install.id,
        expectedRevision: checked.revision,
        credential: real(),
      }),
    ) as { status: string };
    expect(rotated.status).toBe("connected");
    return "failing, then connected after replacing it";
  });
}

function disconnectStep(provider: Provider, state: { installId: string }) {
  step(provider, "disconnect erases the credential", async () => {
    const install = await installRow(state.installId);
    const removed = ok(
      await m("integrations.removeConnection", { installId: install.id, expectedRevision: install.revision }),
    ) as { status: string };
    expect(removed.status).toBe("disconnected");
    expect((await credentialRow(install.id)).encrypted).toBeNull();
    return "disconnected";
  });
}

/* Import one explicitly named item, then deliver its link back through the outbox. */
function importSteps(provider: "linear" | "jira" | "notion", state: { installId: string }, itemRef: () => string) {
  const imported = { externalId: "", taskId: "", taskKey: "", title: "" };
  step(provider, "imports the named item into a board task", async () => {
    const [row] = ok(
      await m("integrations.importItems", { installId: state.installId, externalIds: [itemRef()] }),
    ) as Array<{ externalId: string; taskId: string; taskKey: string; created: boolean }>;
    expect(row!.created).toBe(true);
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, row!.taskId));
    expect(task!.description).toContain("Imported from");
    Object.assign(imported, { taskId: row!.taskId, taskKey: row!.taskKey, title: task!.title });
    const [ref] = await ctx.db
      .select()
      .from(schema.integrationExternalRefs)
      .where(eq(schema.integrationExternalRefs.taskId, row!.taskId));
    imported.externalId = ref!.externalId;
    return `task ${row!.taskKey}, ${task!.description.length} characters of description`;
  });
  step(provider, "finds the imported item by search", async () => {
    const query = provider === "notion" ? imported.title : itemRef();
    const items = ok(await q("integrations.searchItems", { installId: state.installId, query })) as Array<{
      externalId: string;
      taskId: string | null;
    }>;
    const found = items.find((item) => item.externalId === imported.externalId);
    expect(found, "the item is in the search results").toBeTruthy();
    expect(found!.taskId).toBe(imported.taskId);
    const open = ok(await q("integrations.searchItems", { installId: state.installId, query: "" })) as unknown[];
    return `${items.length} match(es); ${open.length} item(s) listed without a query`;
  });
  return imported;
}

function linkBackStep(
  provider: "linear" | "jira",
  state: { installId: string },
  imported: { taskId: string },
  verifyAndRemove: (url: string, taskId: string) => Promise<string>,
) {
  step(provider, "writes the link back on the issue, then removes it", async () => {
    const [outbound] = await ctx.db
      .select()
      .from(schema.integrationOutboundCalls)
      .where(
        and(
          eq(schema.integrationOutboundCalls.installId, state.installId),
          eq(schema.integrationOutboundCalls.taskId, imported.taskId),
        ),
      );
    expect(outbound, "an outbound link back was queued").toBeTruthy();
    await deliverOutbound(ctx.db, accountId, outbound!.id);
    const [sent] = await ctx.db
      .select()
      .from(schema.integrationOutboundCalls)
      .where(eq(schema.integrationOutboundCalls.id, outbound!.id));
    expect(sent!.status, sent!.lastError).toBe("sent");
    return verifyAndRemove(String((sent!.payload as { url: string }).url), imported.taskId);
  });
}

function agentToolSteps(provider: "linear" | "jira" | "notion", imported: { externalId: string }, query: () => string) {
  step(provider, "read-only agent tools search and read through the broker", async () => {
    const servers = ok(await q("integrations.mcpServers", { workspaceId: ids.pawelLumen })) as Array<{
      provider: string;
    }>;
    expect(servers.map((server) => server.provider)).toContain(provider);
    const minted = ok(
      await m("integrations.createMcpToken", { workspaceId: ids.pawelLumen, providers: [provider] }),
    ) as { token: string };
    const listed = await callBroker(ctx.db, { provider, bearer: minted.token, call: { tool: "tools/list" } });
    expect((listed.body.tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual([
      "search_items",
      "get_item",
    ]);
    const searched = await callBroker(ctx.db, {
      provider,
      bearer: minted.token,
      call: { tool: "search_items", arguments: { query: query() } },
    });
    expect(searched.body.isError, JSON.stringify(searched.body).slice(0, 300)).toBeUndefined();
    const read = await callBroker(ctx.db, {
      provider,
      bearer: minted.token,
      call: { tool: "get_item", arguments: { id: imported.externalId } },
    });
    expect(read.body.isError, JSON.stringify(read.body).slice(0, 300)).toBeUndefined();
    const item = (read.body.result as { item: { externalId: string; markdown: string } }).item;
    expect(item.externalId).toBe(imported.externalId);
    return `search and get_item answered (${item.markdown.length} characters)`;
  });
}

/* Slack or Teams: one notification for a task created and finished in the throwaway board. */
function notifySteps(provider: "slack" | "teams", state: { installId: string }) {
  step(provider, "posts one test notification through the outbox", async () => {
    const task = ok(
      await m("board.createTask", {
        projectId: ids.lumen,
        title: "Veltic contract test: safe to ignore",
        repos: [],
      }),
    ) as { id: string; revision: number };
    ok(await m("board.moveTask", { taskId: task.id, to: "done", expectedRevision: task.revision }));
    await projectCredentialInstalls(ctx.db, accountId);
    const rows = await ctx.db
      .select()
      .from(schema.integrationOutboundCalls)
      .where(
        and(
          eq(schema.integrationOutboundCalls.installId, state.installId),
          eq(schema.integrationOutboundCalls.taskId, task.id),
        ),
      );
    expect(rows).toHaveLength(1);
    await deliverOutbound(ctx.db, accountId, rows[0]!.id);
    const [sent] = await ctx.db
      .select()
      .from(schema.integrationOutboundCalls)
      .where(eq(schema.integrationOutboundCalls.id, rows[0]!.id));
    expect(sent!.status, sent!.lastError).toBe("sent");
    return "delivered";
  });
}

describe.runIf(enabled)("integrations against the real services", () => {
  beforeAll(async () => {
    if (fakeRun) {
      fake = await startProviderFake();
      env.INTEGRATIONS_FAKE_ORIGIN = fake.origin;
    } else delete env.INTEGRATIONS_FAKE_ORIGIN;
    env.INTEGRATION_BROKER_ORIGIN ??= "https://veltic.example";
    ctx = await startApp();
    pawel = await signIn(ctx.app, "pawel");
    ids = await loadIds(ctx.app, pawel, await signIn(ctx.app, "sarah"));
    accountId = (await q("account.me", {})).data.accountId;
    // Messages name the project, so they read as a test wherever they land.
    await ctx.db.update(schema.projects).set({ name: "Veltic contract test" }).where(eq(schema.projects.id, ids.lumen));
    env.MODEL_MODE = "live";
  });
  afterAll(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete env[name];
      else env[name] = value;
    await ctx?.stop();
    await fake?.close();
    const rows = [
      ...results,
      ...(Object.keys(configured) as Provider[])
        .filter((provider) => !configured[provider])
        .map((provider) => ({ provider, step: "all", outcome: "skipped", detail: "not configured" })),
    ];
    const width = (field: keyof (typeof rows)[number]) =>
      Math.max(field.length, ...rows.map((row) => row[field].length));
    const line = (row: Record<string, string>) =>
      (["provider", "step", "outcome", "detail"] as const).map((field) => row[field]!.padEnd(width(field))).join(" | ");
    // oxlint-disable-next-line no-console -- the pass/fail table is this suite's report
    console.log(
      [
        "",
        line({ provider: "provider", step: "step", outcome: "outcome", detail: "detail" }),
        ...rows.map(line),
        "",
      ].join("\n"),
    );
  });

  describe.runIf(configured.linear)("Linear", () => {
    const issue = () => env.IT_LINEAR_ISSUE!.trim().toUpperCase();
    const real = (): Credential => ({ provider: "linear", apiKey: env.IT_LINEAR_API_KEY!.trim() });
    const wrong = (): Credential => ({ provider: "linear", apiKey: `lin_api_invalid${random(32)}` });
    const graphql = async (query: string, variables: Record<string, unknown>) => {
      const response = await http()({
        provider: "linear",
        url: "https://api.linear.app/graphql",
        method: "POST",
        headers: { authorization: env.IT_LINEAR_API_KEY!.trim() },
        body: { query, variables },
      });
      expect(response.status, response.text.slice(0, 200)).toBe(200);
      return response.data as { data?: Record<string, { nodes?: Array<{ id: string }>; success?: boolean }> };
    };
    const removeLinks = async (url: string) => {
      const found = await graphql("query($url: String!) { attachmentsForURL(url: $url) { nodes { id } } }", { url });
      const nodes = found.data?.attachmentsForURL?.nodes ?? [];
      for (const node of nodes)
        await graphql("mutation($id: String!) { attachmentDelete(id: $id) { success } }", { id: node.id });
      return nodes.length;
    };
    const state = connectSteps("linear", "personal", real, wrong);
    const imported = importSteps("linear", state, issue);
    linkBackStep("linear", state, imported, async (url) => {
      cleanups.push(async () => void (await removeLinks(url)));
      const removed = await removeLinks(url);
      assert.ok(removed > 0, "the link back was on the issue");
      assert.equal(await removeLinks(url), 0, "the link back is gone");
      return `attachment created and ${removed} removed`;
    });
    agentToolSteps("linear", imported, issue);
    failingStep("linear", state, wrong, real);
    disconnectStep("linear", state);
  });

  describe.runIf(configured.jira)("Jira", () => {
    const issue = () => env.IT_JIRA_ISSUE!.trim().toUpperCase();
    const real = (): Credential => ({
      provider: "jira",
      site: env.IT_JIRA_SITE!.trim(),
      email: env.IT_JIRA_EMAIL!.trim(),
      apiToken: env.IT_JIRA_API_TOKEN!.trim(),
    });
    const wrong = (): Credential => ({
      ...(real() as Extract<Credential, { provider: "jira" }>),
      apiToken: `invalid${random(40)}`,
    });
    const remoteLink = async (method: "GET" | "DELETE", globalId: string) => {
      const credential = real() as Extract<Credential, { provider: "jira" }>;
      const base = await jiraApi(http(), credential);
      return http()({
        provider: "jira",
        url: `${base}/rest/api/3/issue/${encodeURIComponent(issue())}/remotelink?globalId=${encodeURIComponent(globalId)}`,
        method,
        headers: {
          authorization: `Basic ${Buffer.from(`${credential.email}:${credential.apiToken}`).toString("base64")}`,
        },
      });
    };
    const state = connectSteps("jira", "personal", real, wrong);
    const imported = importSteps("jira", state, issue);
    linkBackStep("jira", state, imported, async (_url, taskId) => {
      const globalId = `veltic-task=${taskId}`;
      cleanups.push(async () => void (await remoteLink("DELETE", globalId)));
      const found = await remoteLink("GET", globalId);
      assert.equal(found.status, 200, found.text.slice(0, 200));
      const removed = await remoteLink("DELETE", globalId);
      assert.equal(removed.status, 204, removed.text.slice(0, 200));
      assert.equal((await remoteLink("GET", globalId)).status, 404, "the remote link is gone");
      return "remote link created, read and deleted";
    });
    agentToolSteps("jira", imported, issue);
    failingStep("jira", state, wrong, real);
    disconnectStep("jira", state);
  });

  describe.runIf(configured.notion)("Notion", () => {
    const page = () => env.IT_NOTION_PAGE!.trim();
    const real = (): Credential => ({ provider: "notion", token: env.IT_NOTION_TOKEN!.trim() });
    const wrong = (): Credential => ({ provider: "notion", token: `ntn_invalid${random(38)}` });
    const state = connectSteps("notion", "personal", real, wrong);
    const imported = importSteps("notion", state, page);
    if (env.IT_NOTION_DATABASE?.trim())
      step("notion", "lists the named database's rows", async () => {
        const rows = ok(
          await q("integrations.searchItems", {
            installId: state.installId,
            query: "",
            parentId: env.IT_NOTION_DATABASE!.trim(),
          }),
        ) as Array<{ kind: string }>;
        assert.ok(
          rows.every((row) => row.kind === "page"),
          "database rows are pages",
        );
        const found = ok(await q("integrations.searchItems", { installId: state.installId, query: "" })) as Array<{
          kind: string;
        }>;
        return `${rows.length} row(s); search lists ${found.filter((row) => row.kind === "database").length} data source(s)`;
      });
    agentToolSteps("notion", imported, () => imported.title);
    failingStep("notion", state, wrong, real);
    disconnectStep("notion", state);
  });

  describe.runIf(configured.slack)("Slack", () => {
    const url = () => env.IT_SLACK_WEBHOOK_URL!.trim();
    const real = (): Credential => ({ provider: "slack", webhookUrl: url() });
    const wrong = (): Credential => {
      const parts = url().split("/");
      parts[parts.length - 1] = `invalid${random(17)}`;
      return { provider: "slack", webhookUrl: parts.join("/") };
    };
    const state = connectSteps("slack", "project", real, wrong);
    notifySteps("slack", state);
    failingStep("slack", state, wrong);
    disconnectStep("slack", state);
  });

  describe.runIf(configured.teams)("Microsoft Teams", () => {
    const url = () => env.IT_TEAMS_WEBHOOK_URL!.trim();
    const real = (): Credential => ({ provider: "teams", webhookUrl: url() });
    const wrong = (): Credential => {
      const parsed = new URL(url());
      parsed.searchParams.set("sig", `invalid${random(36)}`);
      return { provider: "teams", webhookUrl: parsed.toString() };
    };
    const state = connectSteps("teams", "project", real, wrong);
    notifySteps("teams", state);
    failingStep("teams", state, wrong);
    disconnectStep("teams", state);
  });
});
