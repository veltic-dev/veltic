import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { projectId, signIn, workspaceId } from "./helpers.ts";

test("an earlier direct-network notice updates in place live and after reconnect", async ({ page }) => {
  await signIn(page, "Pawel");
  const seed = await workspaceId(page, "email-signin");
  const database = new pg.Client({ connectionString: DATABASE_URL });
  await database.connect();
  let workspace: string | undefined;
  const text = (count: number) => `Blocked direct DNS (UDP 53) to 1.1.1.1 · ${count} times`;
  try {
    workspace = (
      await database.query(
        `insert into agent_workspaces (account_id, project_id, owner_user_id, task_id, slug, name, status, model, body)
       select account_id, project_id, owner_user_id, task_id, $2, 'Direct network notices', 'done', model, body
       from agent_workspaces where id = $1 returning id`,
        [seed, `network-notice-${crypto.randomUUID()}`],
      )
    ).rows[0].id;
    await database.query(
      `insert into agent_events (account_id, workspace_id, owner_user_id, seq, kind, text, data)
       select account_id, id, owner_user_id, 1, 'system', $2, $3::jsonb from agent_workspaces where id = $1`,
      [
        workspace,
        text(7),
        JSON.stringify({
          count: 7,
          egress: false,
          networkError: false,
          destination: { protocol: "UDP", port: 53, address: "1.1.1.1" },
        }),
      ],
    );
    await database.query(
      `insert into agent_events (account_id, workspace_id, owner_user_id, seq, kind, text)
       select account_id, id, owner_user_id, 2, 'agent', 'The app is ready to review.' from agent_workspaces where id = $1`,
      [workspace],
    );
    await page.goto(`/agents/${workspace}`);
    await expect(page.getByText(text(7), { exact: true }).filter({ visible: true })).toHaveCount(1);
    await expect(page.getByText("The app is ready to review.", { exact: true })).toBeVisible();
    await database.query(
      "update agent_events set text = $2, data = jsonb_set(data, '{count}', '12') where workspace_id = $1 and seq = 1",
      [workspace, text(12)],
    );
    await expect(page.getByText(text(12), { exact: true }).filter({ visible: true })).toHaveCount(1, { timeout: 5000 });
    await expect(page.getByText(text(7), { exact: true })).toHaveCount(0);
    await page.evaluate(
      (id) => window.dispatchEvent(new CustomEvent("veltic:connection-lost", { detail: id })),
      workspace,
    );
    await expect(page.getByRole("button", { name: "Reconnect", exact: true })).toBeVisible();
    await database.query(
      "update agent_events set text = $2, data = jsonb_set(data, '{count}', '19') where workspace_id = $1 and seq = 1",
      [workspace, text(19)],
    );
    await page.getByRole("button", { name: "Reconnect", exact: true }).click();
    await expect(page.getByText(text(19), { exact: true }).filter({ visible: true })).toHaveCount(1, { timeout: 5000 });
    await expect(page.getByText(text(12), { exact: true })).toHaveCount(0);
  } finally {
    if (workspace) await database.query("delete from agent_workspaces where id = $1", [workspace]);
    await database.end();
  }
});

test("a resync checkpoint refetches account settings", async ({ page }) => {
  let account: { socket: WebSocketRoute; id: number | string; cursor: string } | undefined;
  await page.routeWebSocket(/\/trpc$/, (socket) => {
    const server = socket.connectToServer();
    const scopes = new Map<number | string, string>();
    socket.onMessage((message) => {
      if (message.toString() !== "PONG")
        for (const frame of [JSON.parse(message.toString())].flat())
          if (frame.method === "subscription") scopes.set(frame.id, frame.params.input.scope);
      server.send(message);
    });
    server.onMessage((message) => {
      if (message.toString() !== "PING")
        for (const frame of [JSON.parse(message.toString())].flat())
          if (scopes.get(frame.id) === "account" && frame.result?.type === "data")
            account = { socket, id: frame.id, cursor: frame.result.data.id };
      socket.send(message);
    });
  });
  await signIn(page, "Pawel");
  account = undefined;
  await page.goto("/settings/organization/general");
  await expect(page.getByLabel("Organization name", { exact: true })).toBeVisible();
  await expect.poll(() => account?.cursor).toBeDefined();
  await page.waitForLoadState("networkidle");
  const refreshed = page.waitForResponse((response) => response.url().includes("settings.orgSettings"));
  account!.socket.send(
    JSON.stringify({
      id: account!.id,
      result: {
        type: "data",
        data: {
          id: account!.cursor,
          data: { cursor: account!.cursor, topic: "resync", sourceSeq: null },
        },
      },
    }),
  );
  expect((await refreshed).ok()).toBe(true);
});

test("realtime connects on every lazy route and the settings dialog route", async ({ page }) => {
  const ready = new Set<string>();
  let navigation = 0;
  page.on("websocket", (socket) => {
    const generation = navigation;
    const scopes = new Map<number | string, string>();
    socket.on("framesent", ({ payload }) => {
      for (const frame of [JSON.parse(payload.toString())].flat())
        if (frame.method === "subscription" && frame.params.path === "realtime.events")
          scopes.set(frame.id, frame.params.input.scope);
    });
    socket.on("framereceived", ({ payload }) => {
      if (generation !== navigation) return;
      for (const frame of [JSON.parse(payload.toString())].flat())
        if (frame.result?.type === "data" && frame.result.data?.data?.topic === "ready") {
          const scope = scopes.get(frame.id);
          if (scope) ready.add(scope);
        }
    });
  });
  await signIn(page, "Pawel");
  const project = await projectId(page, "lumen");
  const workspace = await workspaceId(page, "email-signin");
  const repos = await (await page.request.get(`/v1/projects/${project}/repositories`)).json();
  const routes = [
    ["/", ["account"]],
    ["/agents", ["account"]],
    [`/projects/${project}`, ["account", "project"]],
    [`/projects/${project}/agents`, ["account", "project"]],
    [`/projects/${project}/repositories`, ["account", "project"]],
    [`/repositories/${repos[0].id}`, ["account", "project"]],
    [`/agents/${workspace}`, ["account", "project", "workspace"]],
    [`/settings/project/defaults?id=${project}`, ["account"]],
  ] as const;
  for (const [route, scopes] of routes) {
    navigation += 1;
    ready.clear();
    await page.goto(route);
    await expect.poll(() => [...ready].sort(), { message: route }).toEqual([...scopes].sort());
  }
});

test("an isolated preview write refreshes its lazy workspace through realtime", async ({ page }) => {
  await signIn(page, "Pawel");
  const workspace = await workspaceId(page, "email-signin");
  await page.goto(`/agents/${workspace}`);
  await expect(page.getByRole("tablist", { name: "Inspect workspace" })).toBeVisible();
  const preview = await page.context().newPage();
  try {
    await preview.goto(`/preview-app/w/${workspace}`);
    expect(new URL(preview.url()).hostname).toBe(`${workspace}.preview.localhost`);
    expect(new URL(preview.url()).origin).not.toBe(new URL(page.url()).origin);
    const note = `Preview realtime ${crypto.randomUUID()}`;
    const refreshed = page.waitForResponse(
      async (response) =>
        response.url().includes("/trpc/") &&
        response.url().includes("agents.get") &&
        (await response.text()).includes(note),
      { timeout: 5000 },
    );
    const status = await preview.evaluate(async (value) => {
      const response = await fetch("/preview-app/api/data", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note: value }),
      });
      return response.status;
    }, note);
    expect(status).toBe(200);
    expect((await refreshed).ok()).toBe(true);
  } finally {
    await preview.close();
  }
});

async function createTask(page: Page, project: string, title: string) {
  const response = await page.request.post(`/v1/projects/${project}/tasks`, {
    headers: { "idempotency-key": crypto.randomUUID() },
    data: { title, repos: [] },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test("Sarah's change reaches Pawel's open board through a subscription", async ({ page, browser }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const sarahContext = await browser.newContext();
  try {
    const sarah = await sarahContext.newPage();
    await signIn(sarah, "Sarah");
    await page.goto(`/projects/${lumen}`);
    await expect(page.getByRole("heading", { name: "Board", exact: true })).toBeVisible();
    await expect(page.getByRole("article").first()).toBeVisible();
    const title = `Sarah realtime ${crypto.randomUUID()}`;
    await createTask(sarah, lumen, title);
    await expect(page.getByRole("article").filter({ hasText: title })).toBeVisible({ timeout: 5000 });
  } finally {
    await sarahContext.close();
  }
});

test("a removed member's open board stops receiving events", async ({ page, browser }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const database = new pg.Client({ connectionString: DATABASE_URL });
  await database.connect();
  const inherited = (await database.query("delete from team_members where user_id = 'user_sarah' returning *")).rows;
  const direct = (
    await database.query("select * from project_members where project_id = $1 and user_id = 'user_sarah'", [lumen])
  ).rows;
  const sarahContext = await browser.newContext();
  try {
    const sarah = await sarahContext.newPage();
    const dataFrames: string[] = [];
    sarah.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => {
        const text = payload.toString();
        if (text.includes('"type":"data"')) dataFrames.push(text);
      }),
    );
    await signIn(sarah, "Sarah");
    await sarah.goto(`/projects/${lumen}`);
    await expect(sarah.getByRole("heading", { name: "Board", exact: true })).toBeVisible();
    await sarah.getByRole("article").first().click();
    await expect(sarah.getByRole("dialog")).toBeVisible();
    const removal = await page.request.post(`/v1/projects/${lumen}/members/user_sarah/remove`, {
      headers: { "idempotency-key": crypto.randomUUID() },
      data: {},
    });
    expect(removal.ok(), await removal.text()).toBe(true);
    await expect(sarah.getByRole("heading", { name: "Project unavailable" })).toBeVisible({ timeout: 5000 });
    await expect(sarah.getByRole("dialog")).toHaveCount(0);
    const count = dataFrames.filter(
      (frame) => frame.includes('"topic":"tasks"') || frame.includes('"topic":"task_events"'),
    ).length;
    const title = `After removal ${crypto.randomUUID()}`;
    await page.goto(`/projects/${lumen}`);
    await createTask(page, lumen, title);
    await expect(page.getByRole("article").filter({ hasText: title })).toBeVisible({ timeout: 5000 });
    expect(
      dataFrames.filter((frame) => frame.includes('"topic":"tasks"') || frame.includes('"topic":"task_events"')),
    ).toHaveLength(count);
    await expect(sarah.getByText(title)).toHaveCount(0);
  } finally {
    await sarahContext.close();
    for (const row of direct)
      await database.query(
        "insert into project_members (account_id, project_id, user_id, role) values ($1, $2, $3, $4) on conflict do nothing",
        [row.account_id, row.project_id, row.user_id, row.role],
      );
    for (const row of inherited)
      await database.query(
        "insert into team_members (account_id, team_id, user_id) values ($1, $2, $3) on conflict do nothing",
        [row.account_id, row.team_id, row.user_id],
      );
    await database.end();
  }
});
