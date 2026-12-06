import { schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { signIn, startApp, trpc, v1, key, WEB, type Session } from "./helpers.ts";
import { cleanupDeviceCodes } from "../src/native-signin.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let origin: string;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  origin = await ctx.app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(() => ctx?.stop());
let requestIp = 0;
async function requestCode(ip = `192.0.2.${++requestIp}`) {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/code",
    payload: { client_id: "veltic-ios" },
    remoteAddress: ip,
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete: string;
    expires_in: number;
    interval: number;
  };
}
async function decide(session: Session, code: string, decision = "approve") {
  const verified = await ctx.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${code}`,
    headers: { cookie: session.cookie },
  });
  expect(verified.statusCode).toBe(200);
  return ctx.app.inject({
    method: "POST",
    url: `/api/auth/device/${decision}`,
    payload: { userCode: code },
    headers: { cookie: session.cookie, origin: WEB },
  });
}
const poll = (device_code: string, client_id = "veltic-ios") =>
  ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/token",
    payload: { device_code, client_id, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
  });
async function phone(session: Session) {
  const code = await requestCode();
  expect((await decide(session, code.user_code)).statusCode).toBe(200);
  const token = await poll(code.device_code);
  expect(token.statusCode, token.body).toBe(200);
  expect(token.json()).toMatchObject({ token_type: "Bearer" });
  return token.json().access_token as string;
}

it("issues ten-minute codes for the iPhone client with complete web verification URLs", async () => {
  const code = await requestCode();
  expect(code).toMatchObject({
    expires_in: 600,
    interval: 5,
    verification_uri: `${WEB}/device`,
    verification_uri_complete: `${WEB}/device?user_code=${code.user_code}`,
  });
  expect(code.user_code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  const bad = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/code",
    payload: { client_id: "other-app" },
  });
  expect(bad.statusCode).toBe(400);
  expect(bad.json().error).toBe("invalid_client");
  expect((await poll(code.device_code, "other-app")).statusCode).toBe(400);
});
it("binds device requests to their IP and time, limits issuance, and cleans expired codes", async () => {
  const started = Date.now();
  const code = await requestCode("203.0.113.65");
  const [stored] = await ctx.db
    .select()
    .from(schema.deviceCode)
    .where(eq(schema.deviceCode.deviceCode, code.device_code));
  expect(stored?.requestedIp).toBe("203.0.113.65");
  expect(stored!.requestedAt!.getTime()).toBeGreaterThanOrEqual(started);
  const verification = await ctx.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${code.user_code}`,
    headers: { cookie: pawel.cookie },
  });
  expect(verification.json()).toMatchObject({
    requestedIp: "203.0.113.65",
    requestedAt: stored!.requestedAt!.toISOString(),
  });
  for (let count = 1; count < 10; count++) await requestCode("203.0.113.65");
  const limited = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/code",
    remoteAddress: "203.0.113.65",
    payload: { client_id: "veltic-ios" },
  });
  expect(limited.statusCode).toBe(429);
  expect(limited.json().error).toBe("slow_down");
  await requestCode("203.0.113.66");
  await ctx.db
    .update(schema.deviceCode)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.deviceCode.deviceCode, code.device_code));
  await cleanupDeviceCodes(ctx.db);
  expect(
    await ctx.db.select().from(schema.deviceCode).where(eq(schema.deviceCode.deviceCode, code.device_code)),
  ).toHaveLength(0);
});

it("restricts iPhone sessions on tRPC and v1 across every sensitive operation group", async () => {
  const token = await phone(pawel);
  const [session] = await ctx.db.select().from(schema.session).where(eq(schema.session.token, token));
  const denied: Array<{ name: string; path: string; mutation?: boolean; input: Record<string, unknown> }> = [
    {
      name: "accessTokens.create",
      path: "/access-tokens",
      mutation: true,
      input: { name: "Escalation", scopes: ["read"], expiry: "30" },
    },
    {
      name: "settings.saveProviderKey",
      path: "/me/provider-keys/save",
      mutation: true,
      input: { provider: "anthropic", key: "sk-test-example", expectedRevision: 0 },
    },
    {
      name: "secrets.set",
      path: "/secrets/set",
      mutation: true,
      input: { scope: "personal", name: "PHONE_KEY", value: "private-value", mode: "app", hosts: [] },
    },
    { name: "observability.get", path: "/organization/observability", input: {} },
    { name: "settings.orgSettings", path: "/organization/settings", input: {} },
    { name: "hosts.createPairing", path: "/hosts/pairings", mutation: true, input: {} },
    {
      name: "sessions.revokeOthers",
      path: `/me/sessions/${session!.id}/revoke-others`,
      mutation: true,
      input: { sessionId: session!.id, expectedRevision: 0 },
    },
  ];
  for (const target of denied) {
    const input = { ...target.input, ...(target.mutation ? { idempotencyKey: key() } : {}) };
    const response = await ctx.app.inject({
      method: target.mutation ? "POST" : "GET",
      url: target.mutation
        ? `/trpc/${target.name}`
        : `/trpc/${target.name}?input=${encodeURIComponent(JSON.stringify(input))}`,
      headers: { authorization: `Bearer ${token}`, ...(target.mutation ? { "content-type": "application/json" } : {}) },
      ...(target.mutation ? { payload: input } : {}),
    });
    expect(response.statusCode, `${target.name}: ${response.body}`).toBe(401);
    const { sessionId: _sessionId, expectedRevision: _revision, ...body } = target.input;
    expect(
      (
        await v1(
          ctx.app,
          { token },
          target.mutation ? "POST" : "GET",
          `/v1${target.path}`,
          target.mutation ? { body, headers: { "idempotency-key": key(), "if-match": "0" } } : {},
        )
      ).status,
      target.name,
    ).toBe(401);
  }
  for (const path of ["/device/code", "/revoke-other-sessions"]) {
    const response = await ctx.app.inject({
      method: "POST",
      url: `/api/auth${path}`,
      headers: { authorization: `Bearer ${token}`, origin: WEB },
      payload: path === "/device/code" ? { client_id: "veltic-ios" } : {},
    });
    expect(response.statusCode, response.body).toBe(403);
  }
  expect((await v1(ctx.app, { token }, "GET", "/v1/me")).status).toBe(200);
  expect((await v1(ctx.app, { token }, "GET", "/v1/me/sessions")).status).toBe(200);
  const cachedInput = { name: "Browser-only cached token", scopes: ["read"], expiry: "30", idempotencyKey: key() };
  expect((await trpc(ctx.app, pawel, "mutation", "accessTokens.create", cachedInput)).status).toBe(200);
  const replay = await ctx.app.inject({
    method: "POST",
    url: "/trpc/accessTokens.create",
    headers: { authorization: `Bearer ${token}` },
    payload: cachedInput,
  });
  expect(replay.statusCode).toBe(401);
  const ask = await ctx.app.inject({
    method: "POST",
    url: "/ask/chat",
    headers: { authorization: `Bearer ${token}`, origin: WEB },
    payload: {
      threadId: key(),
      runId: key(),
      messages: [{ role: "user", content: "Which agents need my attention?" }],
      forwardedProps: { projectId: null, history: [] },
    },
  });
  expect(ask.statusCode, ask.body).toBe(200);
  expect(ask.body).toContain("ask.reply");
  const signedOut = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/sign-out",
    headers: { authorization: `Bearer ${token}`, origin: WEB },
    payload: {},
  });
  expect(signedOut.statusCode).toBe(200);
});
it("handles pending, slow polling, denial, expiry, and used codes", async () => {
  const pending = await requestCode();
  expect((await poll(pending.device_code)).json().error).toBe("authorization_pending");
  expect((await poll(pending.device_code)).json().error).toBe("slow_down");
  const denied = await requestCode();
  expect((await decide(pawel, denied.user_code, "deny")).statusCode).toBe(200);
  expect((await poll(denied.device_code)).json().error).toBe("access_denied");
  const expired = await requestCode();
  await ctx.db
    .update(schema.deviceCode)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.deviceCode.deviceCode, expired.device_code));
  expect((await poll(expired.device_code)).json().error).toBe("expired_token");
  const used = await requestCode();
  expect((await decide(pawel, used.user_code)).statusCode).toBe(200);
  expect((await poll(used.device_code)).statusCode).toBe(200);
  expect((await poll(used.device_code)).json().error).toBe("invalid_grant");
});
it("requires an authenticated owner to approve, and refuses untrusted origins", async () => {
  const code = await requestCode();
  expect(
    (
      await ctx.app.inject({
        method: "POST",
        url: "/api/auth/device/approve",
        payload: { userCode: code.user_code },
        headers: { origin: WEB },
      })
    ).statusCode,
  ).toBe(401);
  await ctx.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${code.user_code}`,
    headers: { cookie: pawel.cookie },
  });
  expect((await decide(sarah, code.user_code)).statusCode).toBe(403);
  expect(
    (
      await ctx.app.inject({
        method: "POST",
        url: "/api/auth/device/approve",
        payload: { userCode: code.user_code },
        headers: { cookie: pawel.cookie, origin: "https://other.invalid" },
      })
    ).statusCode,
  ).toBe(403);
});
it("uses the device-issued database session on me and the owner-scoped companion Home", async () => {
  const token = await phone(pawel);
  const me = await v1(ctx.app, { token }, "GET", "/v1/me");
  expect(me.status).toBe(200);
  expect(me.body).toMatchObject({
    name: "Pawel",
    accountName: "Larkspur",
    projects: expect.arrayContaining([
      expect.objectContaining({ key: "LUM", mark: expect.any(String), color: expect.any(String) }),
    ]),
  });
  const home = await v1(ctx.app, { token }, "GET", "/v1/companion/home");
  expect(home.status, JSON.stringify(home.body)).toBe(200);
  expect(
    home.body.needsYou.some(
      (n: { kind: string; seq: number; workspaceRevision: number }) =>
        n.kind === "question" && n.seq > 0 && n.workspaceRevision >= 0,
    ),
  ).toBe(true);
  for (const need of home.body.needsYou) expect(Number.isFinite(Date.parse(need.occurredAt))).toBe(true);
  expect(home.body.brief.items.length).toBeLessThanOrEqual(5);
  const own = await trpc(ctx.app, pawel, "query", "companion.home", {});
  expect(home.body).toEqual(own.data);
});
it("never includes another owner's agents or non-member projects in a phone's Home", async () => {
  const mine = await v1(ctx.app, { token: await phone(pawel) }, "GET", "/v1/companion/home");
  const hers = await v1(ctx.app, { token: await phone(sarah) }, "GET", "/v1/companion/home");
  const foreign = await v1(ctx.app, { token: await phone(olga) }, "GET", "/v1/companion/home");
  const mineIds = mine.body.needsYou
    .flatMap((n: { agent: { id: string } | null }) => (n.agent ? [n.agent.id] : []))
    .concat(mine.body.workingNow.map((w: { id: string }) => w.id));
  expect(JSON.stringify(hers.body)).not.toContain("Ferryman");
  for (const id of mineIds) {
    expect(JSON.stringify(hers.body)).not.toContain(id);
    expect(JSON.stringify(foreign.body)).not.toContain(id);
  }
  expect(JSON.stringify(foreign.body)).not.toContain("Lumen");
});
it("lists safe session metadata, revokes a phone token and closes its bearer SSE stream", async () => {
  const token = await phone(pawel);
  const response = await fetch(`${origin}/v1/events?scope=account`, {
    headers: { authorization: `Bearer ${token}`, "Last-Event-ID": "0" },
    signal: AbortSignal.timeout(10000),
  });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  let text = new TextDecoder().decode((await reader.read()).value);
  const sessions = await trpc(ctx.app, pawel, "query", "sessions.list", {});
  const [stored] = await ctx.db.select().from(schema.session).where(eq(schema.session.token, token));
  expect(sessions.data).toContainEqual(expect.objectContaining({ id: stored!.id, name: "Veltic for iPhone" }));
  expect(JSON.stringify(sessions.data)).not.toContain(token);
  const own = await v1(ctx.app, { token }, "GET", "/v1/me/sessions");
  expect(own.body).toContainEqual(expect.objectContaining({ id: stored!.id, name: "This iPhone", current: true }));
  const revoke = { sessionId: stored!.id, expectedRevision: 0, idempotencyKey: key() };
  expect((await trpc(ctx.app, sarah, "mutation", "sessions.revoke", revoke)).code).toBe("NOT_FOUND");
  expect((await trpc(ctx.app, pawel, "mutation", "sessions.revoke", revoke)).status).toBe(200);
  expect((await v1(ctx.app, { token }, "GET", "/v1/me")).status).toBe(401);
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += new TextDecoder().decode(chunk.value);
  }
  expect(text).toContain("event: revoked");
  expect((await trpc(ctx.app, pawel, "mutation", "sessions.revoke", revoke)).status).toBe(200);
});
it("signs out other sessions with an idempotent revision check", async () => {
  const owner = await signIn(ctx.app, "pawel");
  const token = await phone(owner);
  const sessions = (await trpc(ctx.app, owner, "query", "sessions.list", {})).data as Array<{
    id: string;
    current: boolean;
    revision: number;
  }>;
  const current = sessions.find((s) => s.current)!;
  expect(
    (
      await trpc(ctx.app, owner, "mutation", "sessions.revokeOthers", {
        sessionId: current.id,
        expectedRevision: current.revision + 1,
        idempotencyKey: key(),
      })
    ).code,
  ).toBe("PRECONDITION_FAILED");
  const input = { sessionId: current.id, expectedRevision: current.revision, idempotencyKey: key() };
  expect((await trpc(ctx.app, owner, "mutation", "sessions.revokeOthers", input)).status).toBe(200);
  expect((await trpc(ctx.app, owner, "mutation", "sessions.revokeOthers", input)).status).toBe(200);
  expect((await v1(ctx.app, { token }, "GET", "/v1/companion/home")).status).toBe(401);
  expect((await v1(ctx.app, owner, "GET", "/v1/me")).status).toBe(200);
});

it("documents native operations, RFC polling errors and revision headers", async () => {
  const doc = (await ctx.app.inject({ method: "GET", url: "/v1/openapi.json" })).json();
  expect(
    doc.paths["/api/auth/device/token"].post.responses["400"].content["application/json"].schema.properties.error.enum,
  ).toEqual(expect.arrayContaining(["authorization_pending", "slow_down", "expired_token", "access_denied"]));
  const operations = [
    ["get", "/v1/companion/home", "companion.home"],
    ["post", "/v1/workspaces/{workspaceId}/questions/{seq}/answer", "agents.answer"],
    ["post", "/v1/workspaces/{workspaceId}/messages", "agents.send"],
    ["post", "/v1/workspaces/{workspaceId}/pause", "agents.pause"],
    ["post", "/v1/workspaces/{workspaceId}/resume", "agents.resume"],
    ["post", "/v1/projects/{projectId}/workspaces", "agents.start"],
    ["post", "/v1/tasks/{taskId}/move", "board.moveTask"],
    ["get", "/v1/workspaces", "agents.listMine"],
    ["get", "/v1/workspaces/{workspaceId}/events", "agents.events"],
    ["get", "/v1/projects/{projectId}/tasks", "board.listTasks"],
  ];
  for (const [method, path, operationId] of operations) expect(doc.paths[path!][method!].operationId).toBe(operationId);
  const parameters = doc.paths["/v1/workspaces/{workspaceId}/questions/{seq}/answer"].post.parameters;
  expect(parameters).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ in: "header", name: "if-match" }),
      expect.objectContaining({ in: "header", name: "idempotency-key", required: true }),
    ]),
  );
});
it("retains the organization selected in the approving browser", async () => {
  const browser = await signIn(ctx.app, "pawel");
  const me = (await v1(ctx.app, browser, "GET", "/v1/me")).body;
  const other = (await v1(ctx.app, olga, "GET", "/v1/me")).body;
  await ctx.db.insert(schema.accountMembers).values({ accountId: other.accountId, userId: me.userId, role: "member" });
  await ctx.db
    .update(schema.session)
    .set({ activeAccountId: other.accountId })
    .where(eq(schema.session.token, decodeURIComponent(browser.token).split(".")[0]!));
  try {
    const token = await phone(browser);
    expect((await v1(ctx.app, { token }, "GET", "/v1/me")).body).toMatchObject({
      accountId: other.accountId,
      name: "Pawel",
    });
  } finally {
    await ctx.db
      .delete(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, other.accountId), eq(schema.accountMembers.userId, me.userId)));
  }
});
it("answers with the question sequence and workspace revision, and rejects stale or repeated decisions", async () => {
  const token = await phone(await signIn(ctx.app, "pawel"));
  const home = (await v1(ctx.app, { token }, "GET", "/v1/companion/home")).body;
  const question = home.needsYou.find(
    (n: { kind: string; requiresSecureInput: boolean }) => n.kind === "question" && !n.requiresSecureInput,
  );
  expect(question).toBeDefined();
  const path = `/v1/workspaces/${question.agent.id}/questions/${question.seq}/answer`;
  const body = { answer: question.options[0] || "Continue with the first option." };
  expect(
    (
      await v1(ctx.app, { token }, "POST", path, {
        body,
        headers: { "idempotency-key": key(), "if-match": String(question.workspaceRevision + 1) },
      })
    ).status,
  ).toBe(412);
  const headers = { "idempotency-key": key(), "if-match": String(question.workspaceRevision) };
  const answer = await v1(ctx.app, { token }, "POST", path, { body, headers });
  expect(answer.status).toBe(200);
  expect((await v1(ctx.app, { token }, "POST", path, { body, headers })).body).toEqual(answer.body);
  expect(
    (
      await v1(ctx.app, { token }, "POST", path, {
        body,
        headers: { "idempotency-key": key(), "if-match": String(answer.body.revision) },
      })
    ).status,
  ).toBe(412);
});

it("keeps older unanswered questions visible after long transcripts and orders attention", async () => {
  const browser = await signIn(ctx.app, "pawel");
  const me = (await v1(ctx.app, browser, "GET", "/v1/me")).body;
  const workspaces = (await v1(ctx.app, browser, "GET", "/v1/workspaces")).body as Array<{
    id: string;
    projectId: string;
  }>;
  const target = workspaces[0]!;
  const [stored] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, target.id));
  const history = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, target.id));
  const seq = Math.max(0, ...history.map((event) => event.seq));
  await ctx.db.insert(schema.agentEvents).values([
    ...Array.from({ length: 501 }, (_, index) => ({
      accountId: me.accountId,
      ownerUserId: me.userId,
      workspaceId: target.id,
      seq: seq + index + 1,
      kind: "agent",
      text: "Progress",
    })),
    {
      accountId: me.accountId,
      ownerUserId: me.userId,
      workspaceId: target.id,
      seq: seq + 502,
      kind: "question",
      text: "An older unresolved key request",
      data: { kind: "secret", options: ["Do not expose as quick reply"] },
    },
    {
      accountId: me.accountId,
      ownerUserId: me.userId,
      workspaceId: target.id,
      seq: seq + 503,
      kind: "question",
      text: "A newer answered question",
      data: { options: ["Continue"] },
    },
  ]);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status: "waiting",
      body: {
        ...(stored!.body as object),
        question: "An older unresolved key request",
        answered: { [seq + 503]: "Continue" },
      },
    })
    .where(eq(schema.agentWorkspaces.id, target.id));
  try {
    const home = await v1(ctx.app, browser, "GET", "/v1/companion/home");
    expect(home.status).toBe(200);
    expect(home.body.needsYou).toContainEqual(
      expect.objectContaining({
        text: "An older unresolved key request",
        seq: seq + 502,
        requiresSecureInput: true,
        options: [],
      }),
    );
    const order = { question: 0, failure: 1, limit: 2, review: 3 };
    const priorities = home.body.needsYou.map((need: { kind: keyof typeof order }) => order[need.kind]);
    expect(priorities).toEqual([...priorities].sort((a: number, b: number) => a - b));
  } finally {
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ status: stored!.status, body: stored!.body })
      .where(eq(schema.agentWorkspaces.id, target.id));
  }
});
it("hides a workspace from its owner after project membership is removed, including stale Today pins", async () => {
  const browser = await signIn(ctx.app, "sarah");
  const me = (await v1(ctx.app, browser, "GET", "/v1/me")).body;
  const workspaces = (await v1(ctx.app, browser, "GET", "/v1/workspaces")).body as Array<{
    id: string;
    projectId: string;
  }>;
  const projectId = workspaces[0]!.projectId;
  await v1(ctx.app, browser, "POST", "/v1/me/prefs", {
    body: { patch: { today: [projectId] } },
    headers: { "idempotency-key": key(), "if-match": String(me.prefsRevision) },
  });
  const removed = await ctx.db
    .delete(schema.projectMembers)
    .where(and(eq(schema.projectMembers.projectId, projectId), eq(schema.projectMembers.userId, me.userId)))
    .returning();
  const teams = await ctx.db
    .delete(schema.teamMembers)
    .where(and(eq(schema.teamMembers.accountId, me.accountId), eq(schema.teamMembers.userId, me.userId)))
    .returning();
  try {
    const home = await v1(ctx.app, { token: await phone(browser) }, "GET", "/v1/companion/home");
    expect(home.status).toBe(200);
    for (const workspace of workspaces) expect(JSON.stringify(home.body)).not.toContain(workspace.id);
    expect(home.body.today).toEqual([]);
  } finally {
    if (removed.length) await ctx.db.insert(schema.projectMembers).values(removed);
    if (teams.length) await ctx.db.insert(schema.teamMembers).values(teams);
  }
});
