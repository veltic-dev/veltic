import { schema } from "@veltic/db";
import { hydrateRepository } from "@veltic/gitsvc";
import { mcpToolSchemas, type AccessTokenScope } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rubricJobs } from "../src/domains/rubrics.ts";
import { loadIds } from "./fixtures/env.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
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

async function create(
  session = pawel,
  scopes: AccessTokenScope[] = ["read", "tasks:write", "agents:write"],
  expiry = "30",
) {
  const result = await trpc(ctx.app, session, "mutation", "accessTokens.create", {
    name: "MCP test",
    scopes,
    expiry,
    idempotencyKey: key(),
  });
  expect(result.status).toBe(200);
  return result.data as { token: string; metadata: { id: string; revision: number; expiresAt: string | null } };
}
const mcpSessions = new Map<string, string>();
async function rpc(
  token: string,
  method: string,
  params?: object,
  id: string | number | null = key(),
  headers: Record<string, string> = {},
) {
  if (method !== "initialize" && !headers["mcp-session-id"] && !mcpSessions.has(token))
    await rpc(token, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
  const res = await ctx.app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(method !== "initialize" && mcpSessions.has(token) ? { "mcp-session-id": mcpSessions.get(token)! } : {}),
      ...headers,
    },
    payload: { jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) },
  });
  if (method === "initialize" && typeof res.headers["mcp-session-id"] === "string")
    mcpSessions.set(token, res.headers["mcp-session-id"]);
  const messages =
    res.body.startsWith("event:") || res.body.startsWith("data:")
      ? res.body
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => JSON.parse(line.slice(6)))
      : res.body
        ? [res.json()]
        : [];
  return {
    status: res.statusCode,
    body: messages.find((message) => message.id === id) ?? messages.at(-1),
    headers: res.headers,
  };
}
const call = async (token: string, name: string, args: object = {}, id?: string | number) =>
  (await rpc(token, "tools/call", { name, arguments: args }, id)).body?.result;
const data = async (token: string, name: string, args: object = {}) => {
  const result = await call(token, name, args);
  expect(result?.isError, result?.content?.[0]?.text).not.toBe(true);
  return result?.structuredContent?.data;
};

describe("personal access tokens", () => {
  it("shows the value once, stores only a hash and metadata, records use, and revokes", async () => {
    const input = { name: "Lifecycle", scopes: ["read"], expiry: "90", idempotencyKey: key() };
    const first = (await trpc(ctx.app, pawel, "mutation", "accessTokens.create", input)).data;
    expect(first.token).toMatch(/^vlt_pat_[A-Za-z0-9_-]{43}$/);
    const retry = (await trpc(ctx.app, pawel, "mutation", "accessTokens.create", input)).data;
    expect(retry).toEqual({ token: null, metadata: first.metadata });
    const [stored] = await ctx.db
      .select()
      .from(schema.accessTokens)
      .where(eq(schema.accessTokens.id, first.metadata.id));
    expect(stored?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(first.token);
    const operations = await ctx.db
      .select()
      .from(schema.operations)
      .where(eq(schema.operations.idempotencyKey, input.idempotencyKey));
    expect(JSON.stringify(operations)).not.toContain(first.token);
    expect(first.metadata.lastUsedAt).toBeNull();
    expect(new Date(first.metadata.expiresAt).getTime() - new Date(first.metadata.createdAt).getTime()).toBeCloseTo(
      90 * 86400000,
      -3,
    );
    expect((await v1(ctx.app, { token: first.token }, "GET", "/v1/projects")).status).toBe(200);
    const listed = (await trpc(ctx.app, pawel, "query", "accessTokens.list", {})).data;
    expect(listed.find((row: { id: string }) => row.id === first.metadata.id).lastUsedAt).toEqual(expect.any(String));
    expect(JSON.stringify(listed)).not.toContain(first.token);
    const revoked = await trpc(ctx.app, pawel, "mutation", "accessTokens.revoke", {
      tokenId: first.metadata.id,
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(revoked.data).toMatchObject({ revision: 1, revokedAt: expect.any(String) });
    expect((await v1(ctx.app, { token: first.token }, "GET", "/v1/projects")).status).toBe(401);
    expect((await rpc(first.token, "tools/list")).status).toBe(401);
  });

  it("enforces expiry and supports tokens with no expiry", async () => {
    const token = await create(pawel, ["read"], "none");
    expect(token.metadata.expiresAt).toBeNull();
    await ctx.db
      .update(schema.accessTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.accessTokens.id, token.metadata.id));
    expect((await rpc(token.token, "tools/list")).status).toBe(401);
    expect((await v1(ctx.app, { token: token.token }, "GET", "/v1/projects")).status).toBe(401);
  });

  it("does not authorize tRPC, settings, secret reads or token administration", async () => {
    const { token } = await create();
    const res = await ctx.app.inject({
      method: "GET",
      url: "/trpc/projects.list?input=%7B%7D",
      headers: { authorization: `Bearer ${token}`, cookie: pawel.cookie },
    });
    expect(res.statusCode).toBe(401);
    for (const path of ["/v1/access-tokens", "/v1/organization/settings", "/v1/secrets"]) {
      expect((await v1(ctx.app, { token }, "GET", path)).status, path).toBe(401);
    }
    expect(
      (
        await v1(ctx.app, { token }, "POST", "/v1/access-tokens", {
          body: { name: "Escalation", expiry: "none", scopes: ["read"] },
          headers: { "idempotency-key": key() },
        })
      ).status,
    ).toBe(401);
    expect((await rpc(pawel.token, "tools/list")).status).toBe(401);
  });

  it("checks scopes on /v1 and MCP, including writes retried after scope removal", async () => {
    const { token, metadata } = await create(pawel, ["read"]);
    const denied = await call(token, "move_task", { taskId: ids.lum24, status: "doing", expectedRevision: 0 });
    expect(denied).toMatchObject({ isError: true, structuredContent: { error: { code: "UNAUTHORIZED" } } });
    expect(
      (
        await v1(ctx.app, { token }, "POST", `/v1/tasks/${ids.lum24}/move`, {
          body: { to: "doing" },
          headers: { "idempotency-key": key(), "if-match": "0" },
        })
      ).status,
    ).toBe(401);
    const full = await create();
    const args = { projectId: ids.lumen, title: "Scoped retry" };
    const id = key();
    expect((await call(full.token, "create_task", args, id)).isError).not.toBe(true);
    await ctx.db
      .update(schema.accessTokens)
      .set({ scopes: ["read"] })
      .where(eq(schema.accessTokens.id, full.metadata.id));
    expect(await call(full.token, "create_task", args, id)).toMatchObject({ isError: true });
    expect(metadata.id).toEqual(expect.any(String));
  });
});

describe("MCP Streamable HTTP", () => {
  it("namespaces retries by access token and signed MCP session instead of colliding JSON-RPC ids", async () => {
    const firstToken = await create();
    const secondToken = await create();
    const args = { projectId: ids.lumen, title: "Investigate flaky test with session scope" };
    const first = await call(firstToken.token, "create_task", args, 2);
    const originalSession = mcpSessions.get(firstToken.token)!;
    expect(originalSession).toEqual(expect.any(String));
    expect((await call(firstToken.token, "create_task", args, 2)).structuredContent.data.id).toBe(
      first.structuredContent.data.id,
    );
    const second = await call(secondToken.token, "create_task", args, 2);
    expect(second.structuredContent.data.id).not.toBe(first.structuredContent.data.id);
    await rpc(firstToken.token, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "another-client", version: "1" },
    });
    expect(mcpSessions.get(firstToken.token)).not.toBe(originalSession);
    const third = await call(firstToken.token, "create_task", args, 2);
    expect(third.structuredContent.data.id).not.toBe(first.structuredContent.data.id);
    const retry = await rpc(firstToken.token, "tools/call", { name: "create_task", arguments: args }, 2, {
      "mcp-session-id": originalSession,
    });
    expect(retry.body.result.structuredContent.data.id).toBe(first.structuredContent.data.id);
    expect(await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.title, args.title))).toHaveLength(3);
    expect((await rpc(secondToken.token, "tools/list", {}, 3, { "mcp-session-id": originalSession })).status).toBe(400);
    expect(
      (await rpc(firstToken.token, "tools/list", {}, 3, { "mcp-session-id": `${originalSession.slice(0, -2)}!!` }))
        .status,
    ).toBe(400);
  });

  it("accepts explicit write idempotency keys across JSON-RPC retries and rejects changed payloads", async () => {
    const { token } = await create();
    const args = { projectId: ids.lumen, title: "Explicit MCP retry", idempotencyKey: key() };
    const first = await call(token, "create_task", args, 10);
    expect(first.isError, JSON.stringify(first)).not.toBe(true);
    expect(await call(token, "create_task", args, 11)).toEqual(first);
    expect(await call(token, "create_task", { ...args, title: "Changed payload" }, 12)).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "IDEMPOTENCY_MISMATCH" } },
    });
  });

  it("uses each call's validated request id inside a legacy JSON-RPC batch", async () => {
    const { token } = await create();
    await rpc(token, "tools/list");
    const payload = ["batch-one", "batch-two"].map((id) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "create_task", arguments: { projectId: ids.lumen, title: "Batched task" } },
    }));
    const response = await ctx.app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-session-id": mcpSessions.get(token)!,
      },
      payload,
    });
    expect(response.statusCode).toBe(200);
    const messages = response.body
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .flatMap((line) => JSON.parse(line.slice(6)));
    expect(messages).toHaveLength(2);
    expect(new Set(messages.map((message) => message.result.structuredContent.data.id)).size).toBe(2);
    const retry = await call(token, "create_task", payload[0]!.params.arguments, "batch-one");
    expect(retry.structuredContent.data.id).toBe(
      messages.find((message) => message.id === "batch-one").result.structuredContent.data.id,
    );
  });

  it("initializes, lists and calls every tool, with durable idempotency and revision errors", async () => {
    const { token } = await create();
    const initialized = await rpc(
      token,
      "initialize",
      { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      1,
    );
    expect(initialized.status).toBe(200);
    expect(initialized.body.result).toMatchObject({
      serverInfo: { name: "veltic" },
      capabilities: { tools: expect.any(Object) },
    });
    expect((await rpc(token, "notifications/initialized", {}, null)).status).toBe(202);
    const listed = await rpc(token, "tools/list", {}, 2);
    expect(listed.body.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(
      Object.keys(mcpToolSchemas).sort(),
    );
    expect(await data(token, "list_projects")).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: ids.lumen })]),
    );
    expect(await data(token, "list_tasks", { projectId: ids.lumen, query: "LUM-24" })).toEqual([
      expect.objectContaining({ id: ids.lum24 }),
    ]);
    expect(await data(token, "get_task", { taskKey: "LUM-24" })).toMatchObject({
      task: { id: ids.lum24, description: expect.any(String), rubric: null },
      comments: expect.any(Array),
      reviews: expect.any(Array),
    });
    const args = { projectId: ids.lumen, title: "MCP task", description: "An external coding tool task" };
    const requestId = key();
    const first = await call(token, "create_task", args, requestId);
    const retried = await call(
      token,
      "create_task",
      { description: args.description, title: args.title, projectId: args.projectId },
      requestId,
    );
    expect(first.isError).not.toBe(true);
    expect(retried).toEqual(first);
    const task = first.structuredContent.data;
    const moveArgs = { taskId: task.id, status: "doing", expectedRevision: 0 };
    const moveId = key();
    const moved = await call(token, "move_task", moveArgs, moveId);
    expect(moved.structuredContent.data).toMatchObject({ status: "doing", revision: 1 });
    expect(await call(token, "move_task", moveArgs, moveId)).toEqual(moved);
    expect(await call(token, "move_task", { taskId: task.id, status: "done", expectedRevision: 0 })).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "STALE_REVISION", currentRevision: 1 } },
    });
    const commentId = key();
    const commentArgs = { taskId: task.id, text: "I am taking this task." };
    const comment = await call(token, "comment_on_task", commentArgs, commentId);
    expect(comment.isError).not.toBe(true);
    expect(await call(token, "comment_on_task", commentArgs, commentId)).toEqual(comment);
    expect((await data(token, "get_task", { taskId: task.id })).comments).toHaveLength(1);
    const mine = await data(token, "list_my_agents", { projectId: ids.lumen });
    expect(mine.map((agent: { id: string }) => agent.id)).toContain(ids.pawelLumen);
    expect(mine.map((agent: { id: string }) => agent.id)).not.toContain(ids.sarahLumen);
    const agent = await data(token, "get_agent", { agentId: ids.pawelFerryman });
    expect(agent).toMatchObject({
      id: ids.pawelFerryman,
      plan: expect.any(Array),
      messages: expect.any(Array),
      openQuestion: { seq: expect.any(Number) },
    });
    const answerArgs = {
      agentId: agent.id,
      seq: agent.openQuestion.seq,
      answer: "Reject invalid rows",
      expectedRevision: agent.revision,
    };
    expect(await call(token, "answer_agent_question", { ...answerArgs, expectedRevision: 999 })).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "STALE_REVISION", currentRevision: agent.revision } },
    });
    const answerId = key();
    const answered = await call(token, "answer_agent_question", answerArgs, answerId);
    expect(answered.isError, answered.content?.[0]?.text).not.toBe(true);
    expect(await call(token, "answer_agent_question", answerArgs, answerId)).toEqual(answered);
    const startId = key();
    const startArgs = { projectId: ids.lumen, taskId: task.id, prompt: "Implement this task", limitUsd: 2 };
    const started = await call(token, "start_agent", startArgs, startId);
    expect(started.isError, started.content?.[0]?.text).not.toBe(true);
    expect(started.structuredContent.data).toMatchObject({ projectId: ids.lumen, taskId: task.id, limitUsd: 2 });
    expect(await call(token, "start_agent", startArgs, startId)).toEqual(started);
    expect(await data(token, "get_morning_brief")).toMatchObject({ briefs: expect.any(Array) });
    expect((await rpc(token, "unknown/method")).body.error.code).toBe(-32601);
    expect(await call(token, "get_task", {})).toMatchObject({ isError: true });
  });

  it("returns task criteria and the latest snapshot verdicts, with optional companion review summaries", async () => {
    const criteria = ["The selected file is published", "The check passes"];
    const found = (
      await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web"))
    )[0]!;
    const repo = await hydrateRepository(ctx.db, found);
    const created = await trpc(ctx.app, pawel, "mutation", "board.createTask", {
      projectId: ids.lumen,
      title: "MCP rubric context",
      rubric: criteria,
      repos: [repo.slug],
      idempotencyKey: key(),
    });
    expect(created.status, created.message).toBe(200);
    const task = created.data;
    const [source] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    const workspaceId = randomUUID();
    await ctx.db.insert(schema.agentWorkspaces).values({
      ...source!,
      id: workspaceId,
      slug: `mcp-rubric-${workspaceId}`,
      taskId: task.id,
      body: {
        ...(source!.body as object),
        engine: "mock",
        repos: [repo.slug],
        baseSha: { [repo.slug]: repo.sha },
        files: { [repo.slug]: { "selected.txt": "Published code.\n", "private.txt": "Unshared workspace content" } },
        fileManifest: {},
      },
    });
    const shared = await trpc(ctx.app, pawel, "mutation", "board.shareChanges", {
      workspaceId,
      taskId: task.id,
      files: [{ repo: repo.slug, file: "selected.txt" }],
      idempotencyKey: key(),
    });
    expect(shared.status, shared.message).toBe(200);
    const { token } = await create(sarah, ["read"]);
    const pending = await data(token, "get_task", { taskId: task.id });
    expect(pending.task.rubric).toEqual(criteria);
    expect(pending.reviews[0].checks).toContainEqual(
      expect.objectContaining({
        candidate: shared.data.candidate,
        rubric: expect.objectContaining({ criteria, state: "pending", grade: null }),
      }),
    );
    const [job] = (await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "rubric.grade"))).filter(
      (entry) => (entry.payload as { shareId: string }).shareId === shared.data.id,
    );
    await ctx.db.transaction((tx) =>
      rubricJobs()["rubric.grade"]!(
        tx,
        {
          accountId: job!.accountId,
          payload: job!.payload as Record<string, unknown>,
        },
        ctx.db,
      ),
    );
    const completed = await data(token, "get_task", { taskKey: task.key.toLowerCase() });
    const check = completed.reviews[0].checks.find((entry: { rubric?: unknown }) => entry.rubric);
    expect(check).toMatchObject({
      candidate: shared.data.candidate,
      outdated: false,
      name: "Done when · 2 of 2 met",
      rubric: {
        criteria,
        state: "completed",
        grade: {
          criteria: [
            { index: 0, verdict: "met", reason: expect.any(String), evidence: expect.any(Array) },
            { index: 1, verdict: "met", reason: expect.any(String), evidence: expect.any(Array) },
          ],
        },
      },
    });
    expect(JSON.stringify(completed)).not.toContain("Unshared workspace content");
    expect(JSON.stringify(completed)).not.toContain(workspaceId);
    const home = await v1(ctx.app, sarah, "GET", "/v1/companion/home");
    expect(home.status).toBe(200);
    expect(home.body.needsYou).toContainEqual(
      expect.objectContaining({
        kind: "review",
        reviewId: shared.data.id,
        rubricSummary: "Done when · 2 of 2 met",
      }),
    );
    const regraded = await trpc(ctx.app, pawel, "mutation", "rubrics.regrade", {
      shareId: shared.data.id,
      expectedRevision: completed.reviews[0].revision,
      idempotencyKey: key(),
    });
    expect(regraded.status, regraded.message).toBe(200);
    const latest = await data(token, "get_task", { taskId: task.id });
    const latestCheck = latest.reviews[0].checks.find((entry: { rubric?: unknown }) => entry.rubric);
    expect(latestCheck.rubric).toMatchObject({ state: "pending", grade: null, criteria });
    expect(latestCheck.rubric.runId).not.toBe(check.rubric.runId);
    const foreign = await create(olga, ["read"]);
    expect(await call(foreign.token, "get_task", { taskId: task.id })).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "NOT_FOUND" } },
    });
    expect(JSON.stringify((await v1(ctx.app, olga, "GET", "/v1/companion/home")).body)).not.toContain(shared.data.id);
  });

  it("enforces private ownership, account and project membership through tokens", async () => {
    const her = await create(sarah);
    const other = await create(olga);
    for (const token of [her.token, other.token]) {
      expect(await call(token, "get_agent", { agentId: ids.pawelLumen })).toMatchObject({
        isError: true,
        structuredContent: { error: { code: "NOT_FOUND" } },
      });
      expect(await call(token, "get_task", { taskId: ids.fry12 })).toMatchObject({
        isError: true,
        structuredContent: { error: { code: "NOT_FOUND" } },
      });
      expect(await call(token, "get_task", { taskKey: "FRY-12" })).toMatchObject({
        isError: true,
        structuredContent: { error: { code: "NOT_FOUND" } },
      });
      expect(await call(token, "list_tasks", { projectId: ids.ferryman })).toMatchObject({ isError: true });
      expect(await call(token, "list_my_agents", { projectId: ids.ferryman })).toMatchObject({ isError: true });
      expect(await call(token, "start_agent", { projectId: ids.ferryman, prompt: "Read private work" })).toMatchObject({
        isError: true,
      });
      expect((await v1(ctx.app, { token }, "GET", `/v1/workspaces/${ids.pawelLumen}`)).status).toBe(404);
    }
    expect((await data(her.token, "list_projects")).map((project: { id: string }) => project.id)).toEqual([ids.lumen]);
    expect((await data(her.token, "list_my_agents")).map((agent: { id: string }) => agent.id)).toEqual([
      ids.sarahLumen,
    ]);
    expect(
      (await data(her.token, "list_tasks")).some((task: { projectId: string }) => task.projectId === ids.ferryman),
    ).toBe(false);
    const hers = (await trpc(ctx.app, sarah, "query", "accessTokens.list", {})).data;
    expect(hers.map((row: { id: string }) => row.id)).toEqual(expect.arrayContaining([her.metadata.id]));
    expect(hers.map((row: { id: string }) => row.id)).not.toContain(other.metadata.id);
    expect(
      (
        await trpc(ctx.app, sarah, "mutation", "accessTokens.revoke", {
          tokenId: other.metadata.id,
          expectedRevision: 0,
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("NOT_FOUND");
  });

  it("uses the normal start budget and blocks another member's agent answers", async () => {
    const { token } = await create(sarah);
    expect(
      await call(token, "answer_agent_question", {
        agentId: ids.pawelFerryman,
        seq: 3,
        answer: "Continue",
        expectedRevision: 0,
      }),
    ).toMatchObject({ isError: true, structuredContent: { error: { code: "NOT_FOUND" } } });
    const condition = and(
      eq(schema.accountMembers.userId, "user_sarah"),
      eq(
        schema.accountMembers.accountId,
        (await ctx.db.select().from(schema.projects).where(eq(schema.projects.id, ids.lumen)))[0]!.accountId,
      ),
    );
    const [member] = await ctx.db.select().from(schema.accountMembers).where(condition);
    try {
      await ctx.db.update(schema.accountMembers).set({ monthlyLimit: 0 }).where(condition);
      const result = await call(token, "start_agent", {
        projectId: ids.lumen,
        prompt: "This should stop at the budget",
      });
      expect(result).toMatchObject({
        isError: true,
        structuredContent: { error: { code: "BAD_REQUEST", message: expect.stringContaining("monthly budget") } },
      });
    } finally {
      await ctx.db.update(schema.accountMembers).set({ monthlyLimit: member!.monthlyLimit }).where(condition);
    }
  });

  it("rechecks project and organization membership after a token was issued", async () => {
    const { token } = await create(sarah);
    const condition = and(
      eq(schema.projectMembers.projectId, ids.lumen),
      eq(schema.projectMembers.userId, "user_sarah"),
    );
    const memberships = await ctx.db.select().from(schema.projectMembers).where(condition);
    const teamCondition = eq(schema.teamMembers.userId, "user_sarah");
    const teamMemberships = await ctx.db.select().from(schema.teamMembers).where(teamCondition);
    const args = { projectId: ids.lumen, title: "Revocation retry" };
    const requestId = key();
    expect((await call(token, "create_task", args, requestId)).isError).not.toBe(true);
    try {
      await ctx.db.delete(schema.projectMembers).where(condition);
      await ctx.db.delete(schema.teamMembers).where(teamCondition);
      expect(await data(token, "list_projects")).toEqual([]);
      expect(await call(token, "create_task", args, requestId)).toMatchObject({
        isError: true,
        structuredContent: { error: { code: "NOT_FOUND" } },
      });
      expect(await call(token, "get_agent", { agentId: ids.sarahLumen })).toMatchObject({ isError: true });
    } finally {
      await ctx.db.insert(schema.projectMembers).values(memberships);
      await ctx.db.insert(schema.teamMembers).values(teamMemberships);
    }
    const accountCondition = eq(schema.accountMembers.userId, "user_sarah");
    const accountMemberships = await ctx.db.select().from(schema.accountMembers).where(accountCondition);
    try {
      await ctx.db.delete(schema.accountMembers).where(accountCondition);
      expect((await rpc(token, "tools/list")).status).toBe(401);
    } finally {
      await ctx.db.insert(schema.accountMembers).values(accountMemberships);
    }
  });

  it("validates origins and hosts, and does not open legacy session streams", async () => {
    const { token } = await create();
    expect((await rpc(token, "tools/list", {}, 4, { origin: "https://attacker.example" })).status).toBe(403);
    expect((await rpc(token, "tools/list", {}, 4, { host: "attacker.example" })).status).toBe(403);
    for (const method of ["GET", "DELETE"] as const) {
      const result = await ctx.app.inject({
        method,
        url: "/mcp",
        headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
      });
      expect(result.statusCode).toBe(405);
    }
  });
});
