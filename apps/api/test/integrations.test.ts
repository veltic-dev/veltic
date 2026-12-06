import { runDueJobs, schedule, schema } from "@veltic/db";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { buildSimPayload, signDelivery, simState } from "../src/domains/integrations/sim/sim.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* Integrations with simulated providers: signed ingress, account linking, the
   mentioner-owned agent flows, the outbound projector, button re-authorization and
   the MCP broker. Everything runs in mock mode against the fakes. */

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

const settle = async () => {
  for (let i = 0; i < 4; i++) await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000), 200);
};
/* The projector also runs on its periodic chain in real time; tests ask for a run. */
const projectNow = async (accountId: string) => {
  await schedule(ctx.db, { accountId, kind: "integrations.projector", payload: {} });
  await settle();
};
const m = (s: Session, name: string, input: Record<string, unknown>) =>
  trpc(ctx.app, s, "mutation", name, { idempotencyKey: key(), ...input });
const q = <T>(s: Session, name: string, input: Record<string, unknown>) =>
  trpc(ctx.app, s, "query", name, input).then((r) => r.data as T);

interface Install {
  id: string;
  revision: number;
  provider: string;
  sample: boolean;
  status: string;
  scopes: string[];
}
const connect = async (projectId: string, provider: string, s: Session = pawel) => {
  const res = await m(s, "integrations.connect", { projectId, provider });
  expect(res.code, JSON.stringify(res)).toBeUndefined();
  return res.data as Install;
};
const link = async (installId: string, s: Session = pawel) => {
  const res = await m(s, "integrations.linkAccount", { installId });
  expect(res.code, JSON.stringify(res)).toBeUndefined();
  return res.data as { externalUserId: string };
};
const simulate = async (installId: string, scenario: string, s: Session = pawel, asGuest = false) => {
  const res = await m(s, "integrations.simulate", { installId, scenario, asGuest });
  expect(res.code, JSON.stringify(res)).toBeUndefined();
  await settle();
  return res.data as { deliveryId: string; accepted: boolean };
};
const outbound = (installId: string) =>
  ctx.db
    .select()
    .from(schema.integrationOutboundCalls)
    .where(eq(schema.integrationOutboundCalls.installId, installId))
    .orderBy(desc(schema.integrationOutboundCalls.createdAt));
const outboundJson = async (installId: string) => JSON.stringify(await outbound(installId));
const taskCount = async (projectId: string) =>
  (await ctx.db.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.projectId, projectId))).length;
const refsFor = (installId: string) =>
  ctx.db
    .select()
    .from(schema.integrationExternalRefs)
    .where(eq(schema.integrationExternalRefs.installId, installId));
const taskById = async (taskId: string) => {
  const [row] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
  return row!;
};

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

describe("providers and installs", () => {
  it("lists five simulated providers and connects a clearly labelled sample install", async () => {
    const providers = await q<Array<{ id: string; simulated: boolean }>>(pawel, "integrations.listProviders", {});
    expect(providers.map((p) => p.id)).toEqual(["linear", "slack", "jira", "notion", "teams"]);
    expect(providers.every((p) => p.simulated)).toBe(true);
    const install = await connect(ids.lumen, "linear");
    expect(install.sample).toBe(true);
    expect(install.scopes).toContain("app:assignable");
    const [row] = await ctx.db
      .select()
      .from(schema.integrationInstalls)
      .where(eq(schema.integrationInstalls.id, install.id));
    expect(row!.tokenRef).toBe("");
    const again = await connect(ids.lumen, "linear");
    expect(again.id).toBe(install.id);
  });

  it("only a project Admin installs; disconnect is revision checked", async () => {
    const refused = await m(sarah, "integrations.connect", { projectId: ids.lumen, provider: "notion" });
    expect(refused.code).toBe("NOT_FOUND");
    const install = await connect(ids.lumen, "notion");
    const stale = await m(pawel, "integrations.disconnect", { installId: install.id, expectedRevision: 99 });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    const done = await m(pawel, "integrations.disconnect", {
      installId: install.id,
      expectedRevision: install.revision,
    });
    expect(done.data).toMatchObject({ status: "disconnected" });
    const back = await connect(ids.lumen, "notion");
    expect(back.status).toBe("connected");
    expect(back.id).toBe(install.id);
  });

  it("hides a private project's installs from non-members and other accounts", async () => {
    const install = await connect(ids.ferryman, "slack");
    for (const who of [sarah, olga]) {
      expect((await trpc(ctx.app, who, "query", "integrations.listEvents", { installId: install.id })).code).toBe(
        "NOT_FOUND",
      );
      expect((await trpc(ctx.app, who, "query", "integrations.listInstalls", { projectId: ids.ferryman })).code).toBe(
        "NOT_FOUND",
      );
    }
  });
});

describe("webhook ingress", () => {
  const post = (provider: string, installId: string, headers: Record<string, string>, rawBody: string) =>
    ctx.app.inject({ method: "POST", url: `/hooks/${provider}/${installId}`, headers, payload: rawBody });

  it("accepts correctly signed deliveries, deduplicates, and rejects bad or stale ones for each provider", async () => {
    const scenarios = {
      linear: "linear_issue_delegated",
      slack: "slack_mention",
      jira: "jira_item_assigned",
      notion: "notion_page_shared",
      teams: "teams_mention",
    } as const;
    for (const [provider, scenario] of Object.entries(scenarios)) {
      const install = await connect(ids.lumen, provider);
      const deliveryId = `test-${provider}-1`;
      const payload = buildSimPayload(scenario, {
        externalUserId: "someone-unlinked",
        externalUserName: "Someone",
        deliveryId,
        channelId: "",
        channelName: "",
        sessionId: "",
        taskId: "",
        taskRevision: 0,
        shareId: "",
        shareRevision: 0,
        pendingActionId: "",
        now: new Date(),
      });
      const signed = signDelivery(provider as never, payload, deliveryId);
      const ok = await post(provider, install.id, signed.headers, signed.rawBody);
      expect(ok.statusCode, `${provider} signed`).toBe(200);
      const duplicate = await post(provider, install.id, signed.headers, signed.rawBody);
      expect(duplicate.statusCode, `${provider} duplicate`).toBe(200);
      expect(duplicate.json()).toMatchObject({ duplicate: true });
      /* JWT providers authenticate the caller, not the body bytes; a forged token
         is their bad-signature case. HMAC providers reject a tampered body. */
      const rejected =
        provider === "jira" || provider === "teams"
          ? await post(provider, install.id, { ...signed.headers, authorization: "Bearer forged.jwt.token" }, signed.rawBody)
          : await post(provider, install.id, signed.headers, signed.rawBody.replace("someone-unlinked", "mallory"));
      expect(rejected.statusCode, `${provider} bad signature`).toBe(401);
      const stalePayload = buildSimPayload(scenario, {
        externalUserId: "someone-unlinked",
        externalUserName: "Someone",
        deliveryId: `test-${provider}-stale`,
        channelId: "",
        channelName: "",
        sessionId: "",
        taskId: "",
        taskRevision: 0,
        shareId: "",
        shareRevision: 0,
        pendingActionId: "",
        now: new Date(Date.now() - 60 * 60_000),
      });
      const staleSigned = signDelivery(provider as never, stalePayload, `test-${provider}-stale`, new Date(Date.now() - 60 * 60_000));
      const stale = await post(provider, install.id, staleSigned.headers, staleSigned.rawBody);
      expect(stale.statusCode, `${provider} stale`).toBe(401);
      const rows = await ctx.db
        .select()
        .from(schema.integrationInboundEvents)
        .where(eq(schema.integrationInboundEvents.installId, install.id));
      expect(rows.filter((r) => r.deliveryId === deliveryId), `${provider} dedupe`).toHaveLength(1);
    }
    await settle();
  });
});

describe("linear flow", () => {
  let install: Install;
  let workspaceId = "";
  let taskId = "";

  it("asks an unlinked delegate to link, then does nothing else", async () => {
    install = await connect(ids.lumen, "linear");
    const before = await taskCount(ids.lumen);
    await simulate(install.id, "linear_issue_delegated");
    expect(await taskCount(ids.lumen)).toBe(before);
    const calls = await outbound(install.id);
    const auth = calls.find((c) => JSON.stringify(c.payload).includes('"signal":"auth"'));
    expect(auth?.method).toBe("agentActivityCreate");
    expect(JSON.stringify(auth!.payload)).toContain("/integrations/");
  });

  it("creates the linked person's task and private agent, posts thought and externalUrls", async () => {
    await link(install.id);
    const before = await taskCount(ids.lumen);
    await simulate(install.id, "linear_issue_delegated");
    expect(await taskCount(ids.lumen)).toBe(before + 1);
    const ref = (await refsFor(install.id)).find((r) => r.kind === "task_issue")!;
    taskId = ref.taskId!;
    expect(ref.externalKey).toBe("ENG-1042");
    const task = await taskById(taskId);
    expect(task.status).toBe("doing");
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.taskId, taskId));
    workspaceId = workspace!.id;
    const [pawelUser] = await ctx.db.select().from(schema.user).where(eq(schema.user.email, "pawel@example.com"));
    expect(workspace!.ownerUserId).toBe(pawelUser!.id);
    const body = workspace!.body as { integrationMcpServers?: Array<{ name: string }> };
    expect(body.integrationMcpServers?.map((s) => s.name)).toContain("Linear (via Veltic)");
    const calls = await outbound(install.id);
    expect(calls.some((c) => c.method === "agentActivityCreate" && JSON.stringify(c.payload).includes("thought"))).toBe(true);
    const session = calls.find((c) => c.method === "agentSessionUpdate")!;
    expect(JSON.stringify(session.payload)).toContain("externalUrls");
    expect(JSON.stringify(session.payload)).toContain(taskId);
  });

  it("does not create a second task when the same issue is delegated again", async () => {
    const before = await taskCount(ids.lumen);
    await simulate(install.id, "linear_issue_delegated");
    expect(await taskCount(ids.lumen)).toBe(before);
  });

  it("pauses the agent on a stop signal", async () => {
    await settle();
    const before = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspaceId));
    expect(["running", "waiting", "starting"]).toContain(before[0]!.status);
    await simulate(install.id, "linear_stop");
    const [after] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspaceId));
    /* After settling, the mock engine is waiting, so the stop pauses it. */
    const [inbound] = await ctx.db
      .select()
      .from(schema.integrationInboundEvents)
      .where(and(eq(schema.integrationInboundEvents.installId, install.id), eq(schema.integrationInboundEvents.kind, "stop")))
      .orderBy(desc(schema.integrationInboundEvents.createdAt))
      .limit(1);
    expect(inbound!.status).toBe("processed");
    expect(after!.status).toBe("paused");
    void taskId;
  });
});

describe("slack flow", () => {
  let install: Install;
  let firstTaskId = "";

  it("confirms before creating anything, then creates the task and starts the agent", async () => {
    install = await connect(ids.lumen, "slack");
    await m(pawel, "integrations.mapChannel", {
      installId: install.id,
      externalChannelId: "C_SIM_LUMEN",
      externalChannelName: "lumen",
    });
    await link(install.id);
    const before = await taskCount(ids.lumen);
    await simulate(install.id, "slack_mention");
    expect(await taskCount(ids.lumen)).toBe(before);
    const calls = await outbound(install.id);
    const ephemeral = calls.find((c) => c.method === "chat.postEphemeral")!;
    expect(JSON.stringify(ephemeral.payload)).toContain("veltic_confirm");
    expect(JSON.stringify(ephemeral.payload)).toContain("Lumen");
    const [pending] = await ctx.db
      .select()
      .from(schema.integrationPendingActions)
      .where(eq(schema.integrationPendingActions.installId, install.id));
    expect(pending!.status).toBe("pending");
    expect((pending!.payload as { messagesRead: number }).messagesRead).toBeLessThanOrEqual(15);
    await simulate(install.id, "slack_confirm");
    expect(await taskCount(ids.lumen)).toBe(before + 1);
    const ref = (await refsFor(install.id)).find((r) => r.kind === "task_thread")!;
    firstTaskId = ref.taskId!;
    const after = await outbound(install.id);
    expect(after.some((c) => c.method === "chat.postMessage" && JSON.stringify(c.payload).includes("started in Veltic"))).toBe(true);
  });

  it("ignores an approve click from another linked member, and a stale one from the owner", async () => {
    await link(install.id, sarah);
    await simulate(install.id, "slack_approve", sarah);
    expect((await taskById(firstTaskId)).status).toBe("doing");
    const task = await taskById(firstTaskId);
    const stalePayload = buildSimPayload("slack_approve", {
      externalUserId: (await q<Array<{ externalUserId: string }>>(pawel, "integrations.myLinks", {})).find(
        (l) => l.externalUserId.startsWith("U_SIM"),
      )!.externalUserId,
      externalUserName: "Pawel",
      deliveryId: "test-slack-stale-approve",
      channelId: "C_SIM_LUMEN",
      channelName: "lumen",
      sessionId: "",
      taskId: task.id,
      taskRevision: task.revision + 5,
      shareId: "",
      shareRevision: 0,
      pendingActionId: "",
      now: new Date(),
    });
    const signed = signDelivery("slack", stalePayload, "test-slack-stale-approve");
    const res = await ctx.app.inject({
      method: "POST",
      url: `/hooks/slack/${install.id}`,
      headers: signed.headers,
      payload: signed.rawBody,
    });
    expect(res.statusCode).toBe(200);
    await settle();
    expect((await taskById(firstTaskId)).status).toBe("doing");
  });

  it("approves as the owner with the right revision, and requests changes on a second task", async () => {
    await simulate(install.id, "slack_approve");
    expect((await taskById(firstTaskId)).status).toBe("done");
    await simulate(install.id, "slack_mention");
    await simulate(install.id, "slack_confirm");
    const second = (await refsFor(install.id)).filter((r) => r.taskId && r.taskId !== firstTaskId)[0]!;
    const secondRow = await taskById(second.taskId!);
    await m(pawel, "board.moveTask", { taskId: secondRow.id, to: "review", expectedRevision: secondRow.revision });
    const fresh = await taskById(second.taskId!);
    await simulate(install.id, "slack_request_changes");
    const after = await taskById(fresh.id);
    expect(after.status).toBe("doing");
    const comments = await ctx.db
      .select()
      .from(schema.taskComments)
      .where(eq(schema.taskComments.taskId, fresh.id));
    expect(comments.some((c) => c.text.includes("Changes requested from Slack"))).toBe(true);
  });
});

describe("jira flow", () => {
  it("returns AUTH_REQUIRED unlinked, keeps output private until shared, then comments publicly", async () => {
    const install = await connect(ids.lumen, "jira");
    const before = await taskCount(ids.lumen);
    await simulate(install.id, "jira_item_assigned");
    expect(await taskCount(ids.lumen)).toBe(before);
    let calls = await outbound(install.id);
    expect(calls.some((c) => JSON.stringify(c.payload).includes("auth-required"))).toBe(true);
    await link(install.id);
    await simulate(install.id, "jira_item_assigned");
    expect(await taskCount(ids.lumen)).toBe(before + 1);
    calls = await outbound(install.id);
    expect(calls.some((c) => c.method === "devops/developmentInfo")).toBe(true);
    const started = calls.find((c) => c.method === "agentConnector/message" && JSON.stringify(c.payload).includes("Started"))!;
    expect(JSON.stringify(started.payload)).toContain('"visibility":"private"');
    await simulate(install.id, "jira_share");
    const ref = (await refsFor(install.id)).find((r) => r.taskId)!;
    expect((ref.data as { shared?: boolean }).shared).toBe(true);
    calls = await outbound(install.id);
    expect(calls.some((c) => c.method.startsWith("rest/api/3/issue/"))).toBe(true);
  });
});

describe("notion flow", () => {
  it("imports a shared page only on an explicit member action, with a back link", async () => {
    const install = await connect(ids.lumen, "notion");
    const before = await taskCount(ids.lumen);
    await simulate(install.id, "notion_page_shared");
    expect(await taskCount(ids.lumen)).toBe(before);
    const imported = await m(pawel, "integrations.importNotionPage", {
      installId: install.id,
      externalPageId: "notion-page-spec-1",
    });
    expect(imported.code, JSON.stringify(imported)).toBeUndefined();
    const task = imported.data as { id: string; description: string };
    expect(task.description).toContain("# Analytics export spec");
    expect(task.description).toContain("notion.example");
    expect(await outboundJson(install.id)).toContain("Imported as Veltic task");
    const again = await m(pawel, "integrations.importNotionPage", {
      installId: install.id,
      externalPageId: "notion-page-spec-1",
    });
    expect((again.data as { id: string }).id).toBe(task.id);
    expect(await taskCount(ids.lumen)).toBe(before + 1);
  });
});

describe("teams flow", () => {
  it("links in a personal chat first, then keeps one card per task updated in place", async () => {
    const install = await connect(ids.lumen, "teams");
    const before = await taskCount(ids.lumen);
    await simulate(install.id, "teams_mention");
    expect(await taskCount(ids.lumen)).toBe(before);
    let calls = await outbound(install.id);
    expect(calls.some((c) => JSON.stringify(c.payload).includes("personal:"))).toBe(true);
    await link(install.id);
    await link(install.id, sarah);
    await simulate(install.id, "teams_mention");
    expect(await taskCount(ids.lumen)).toBe(before + 1);
    const ref = (await refsFor(install.id)).find((r) => r.kind === "task_card")!;
    calls = await outbound(install.id);
    expect(calls.some((c) => c.method === "conversations.activities.create")).toBe(true);
    /* Board movement projects onto the same card activity. */
    const task = await taskById(ref.taskId!);
    await m(pawel, "board.moveTask", { taskId: task.id, to: "review", expectedRevision: task.revision });
    await projectNow(task.accountId);
    calls = await outbound(install.id);
    const updates = calls.filter((c) => c.method === "conversations.activities.update");
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.every((c) => (c.payload as { activityId?: string }).activityId === ref.externalId)).toBe(true);
    /* Approvals are for the owner only. */
    await simulate(install.id, "teams_approve", sarah);
    expect((await taskById(task.id)).status).toBe("review");
    await simulate(install.id, "teams_approve");
    expect((await taskById(task.id)).status).toBe("done");
  });
});

describe("outbound projector and reviews", () => {
  it("mirrors a shared review and approved plan headlines, idempotently", async () => {
    const install = await connect(ids.lumen, "linear");
    const ref = (await refsFor(install.id)).find((r) => r.kind === "task_issue")!;
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.taskId, ref.taskId!));
    /* Build approval is what lets plan headlines leave Veltic. */
    await m(pawel, "agents.resume", { workspaceId: workspace!.id, expectedRevision: workspace!.revision });
    await settle();
    const [planned] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspace!.id));
    const built = await m(pawel, "agents.build", {
      workspaceId: workspace!.id,
      expectedRevision: planned!.revision,
    });
    expect(built.code, JSON.stringify(built)).toBeUndefined();
    await settle();
    const shareable = await q<{ files: Array<{ repo: string; file: string; selected: boolean }> }>(
      pawel,
      "board.shareableChanges",
      { workspaceId: workspace!.id },
    );
    const files = shareable.files.filter((f) => f.selected);
    expect(files.length).toBeGreaterThan(0);
    const shared = await m(pawel, "board.shareChanges", { workspaceId: workspace!.id, taskId: ref.taskId, files });
    expect(shared.code, JSON.stringify(shared)).toBeUndefined();
    await projectNow(workspace!.accountId);
    const calls = await outbound(install.id);
    const attachments = calls.filter((c) => c.method === "attachmentCreate");
    expect(attachments.length).toBeGreaterThan(0);
    expect(JSON.stringify(attachments[0]!.payload)).toContain("/reviews/");
    const responses = calls.filter(
      (c) => c.method === "agentActivityCreate" && JSON.stringify(c.payload).includes('"type":"response"'),
    );
    expect(responses.length).toBeGreaterThan(0);
    const planCalls = calls.filter((c) => JSON.stringify(c.payload).includes("Plan for"));
    expect(planCalls.length).toBeGreaterThan(0);
    /* Running the projector again sends nothing twice. */
    const before = calls.length;
    await projectNow(workspace!.accountId);
    await projectNow(workspace!.accountId);
    const after = await outbound(install.id);
    const byDedupe = new Set(after.map((c) => c.dedupeKey));
    expect(byDedupe.size).toBe(after.length);
    expect(after.filter((c) => c.method === "attachmentCreate").length).toBe(attachments.length);
    void before;
  });

  it("never lets private agent text reach any fake provider call", async () => {
    const secret = "PRIVATE_MARKER_DO_NOT_LEAK_9182";
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.ownerUserId, (await ctx.db.select().from(schema.user).where(eq(schema.user.email, "pawel@example.com")))[0]!.id))
      .orderBy(desc(schema.agentWorkspaces.createdAt))
      .limit(1);
    await m(pawel, "agents.send", { workspaceId: workspace!.id, message: `Note to self ${secret}` });
    await settle();
    const calls = await ctx.db.select().from(schema.integrationOutboundCalls);
    const everything = JSON.stringify(calls.map((c) => c.payload));
    expect(everything).not.toContain(secret);
    expect(everything).not.toContain("External text from");
    expect(everything).not.toContain('"usage"');
    expect(everything).not.toContain('"files"');
    const installs = await ctx.db.select().from(schema.integrationInstalls);
    for (const install of installs) {
      const sim = JSON.stringify(simState(install.id).calls.map((c) => c.payload));
      expect(sim).not.toContain(secret);
      const events = await q<Array<{ summary: string }>>(pawel, "integrations.listEvents", { installId: install.id }).catch(
        () => [],
      );
      expect(JSON.stringify(events)).not.toContain(secret);
    }
  });
});

describe("mcp broker", () => {
  it("gives a sandbox a per-run token and keeps the upstream token server-side", async () => {
    const install = await connect(ids.lumen, "linear");
    const servers = await q<Array<{ name: string; provider: string }>>(pawel, "integrations.mcpServers", {
      workspaceId: ids.pawelLumen,
    });
    expect(servers.map((s) => s.name)).toContain("Linear (via Veltic)");
    const minted = await m(pawel, "integrations.createMcpToken", {
      workspaceId: ids.pawelLumen,
      providers: ["linear"],
    });
    const view = minted.data as { id: string; token: string; revision: number; expiresAt: string };
    expect(view.token.startsWith("vmcp_")).toBe(true);
    expect(Date.parse(view.expiresAt)).toBeLessThan(Date.now() + 61 * 60_000);
    const call = (token: string, tool: string) =>
      ctx.app.inject({
        method: "POST",
        url: "/integrations/mcp/linear",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        payload: JSON.stringify({ tool }),
      });
    const listed = await call(view.token, "tools/list");
    expect(listed.statusCode).toBe(200);
    const used = await call(view.token, "list_issues");
    expect(used.statusCode).toBe(200);
    expect(used.body).toContain("ENG-1042");
    expect(used.body).not.toContain("sim-upstream-token-ref");
    expect(used.body).not.toContain(view.token);
    expect(simState(install.id).upstreamCalls.some((c) => c.upstreamTokenRef === "sim-upstream-token-ref")).toBe(true);
    const wrongProvider = await ctx.app.inject({
      method: "POST",
      url: "/integrations/mcp/slack",
      headers: { authorization: `Bearer ${view.token}`, "content-type": "application/json" },
      payload: JSON.stringify({ tool: "list_channels" }),
    });
    expect(wrongProvider.statusCode).toBe(403);
    const revoked = await m(pawel, "integrations.revokeMcpToken", {
      tokenId: view.id,
      expectedRevision: view.revision,
    });
    expect(revoked.data).toMatchObject({ revoked: true, token: "" });
    expect((await call(view.token, "list_issues")).statusCode).toBe(401);
    expect((await call("vmcp_forged", "list_issues")).statusCode).toBe(401);
  });

  it("refuses to mint a token for someone else's workspace or an unlinked provider", async () => {
    const foreign = await m(sarah, "integrations.createMcpToken", {
      workspaceId: ids.pawelLumen,
      providers: ["linear"],
    });
    expect(foreign.code).toBe("NOT_FOUND");
    const unlinked = await m(olga, "integrations.createMcpToken", {
      workspaceId: ids.pawelLumen,
      providers: ["linear"],
    });
    expect(unlinked.code).toBe("NOT_FOUND");
  });
});
