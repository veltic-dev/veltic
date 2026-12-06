import { setThemeInstant } from "./helpers.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";
import { revealSettingsDetail, projectId, signIn } from "./helpers.ts";

const shots = "/tmp/veltic-deleg/shots/ui-3-r3";
async function capture(page: Page, name: string, target?: Locator) {
  const screenshots = Boolean(process.env.UI3_SCREENSHOTS);
  if (screenshots) await mkdir(shots, { recursive: true });
  const viewport = page.viewportSize()!;
  const originalTheme = (await page.locator("html").getAttribute("data-theme")) ?? "dark";
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, 390, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    if (!screenshots || ![1280, 390].includes(width)) continue;
    for (const theme of ["dark", "light"]) {
      await setThemeInstant(page, theme);
      if (target)
        await target.evaluate((element) => {
          let container = element.parentElement;
          while (container && !/auto|scroll/.test(getComputedStyle(container).overflowY))
            container = container.parentElement;
          if (!container) return;
          container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top - 16;
          for (let parent = container.parentElement; parent; parent = parent.parentElement) parent.scrollTop = 0;
        });
      await page.screenshot({ animations: "disabled", path: `${shots}/${name}-${width}-${theme}.png` });
    }
  }
  await page.setViewportSize(viewport);
  await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), originalTheme);
}

async function api<T>(page: Page, path: string, body?: unknown): Promise<T> {
  const response = await page.request.fetch(`/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    ...(body === undefined ? {} : { data: body }),
  });
  if (!response.ok()) throw new Error(`${response.status()}: ${await response.text()}`);
  return response.json() as Promise<T>;
}
async function sql<T>(fn: (db: pg.Client) => Promise<T>) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
const fixtureTables = [
  "teammate_handoffs",
  "run_summaries",
  "shared_changes",
  "agent_workspaces",
  "tasks",
  "integration_account_links",
  "integration_installs",
] as const;
const baselineIds = new Map<string, string[]>();
test.beforeAll(async () =>
  sql(async (db) => {
    for (const table of fixtureTables)
      baselineIds.set(
        table,
        (await db.query(`select id from ${table}`)).rows.map((row) => row.id),
      );
  }),
);
test.afterAll(async () =>
  sql(async (db) => {
    for (const table of fixtureTables)
      await db.query(`delete from ${table} where not (id = any($1::uuid[]))`, [baselineIds.get(table) ?? []]);
  }),
);

async function fixture(page: Page, suffix: string) {
  const project = await projectId(page, "lumen");
  const task = await api<{ id: string }>(page, `/projects/${project}/tasks`, {
    title: `UI3 ${suffix}`,
    repos: ["lumen-web"],
  });
  const workspace = await sql(
    async (db) =>
      (
        await db.query(
          `insert into agent_workspaces (account_id, project_id, owner_user_id, task_id, slug, name, status, model, body)
    select account_id, project_id, owner_user_id, $1, $2, $3, 'stopped', model, body from agent_workspaces where slug = 'email-signin' returning *`,
          [task.id, `ui3-${suffix.toLowerCase()}`, `Private UI3 ${suffix}`],
        )
      ).rows[0],
  );
  await sql(async (db) => {
    const repo = (
      await db.query("select slug, sha, files from repositories where project_id = $1 and slug = 'lumen-web'", [
        project,
      ])
    ).rows[0];
    const state = {
      ...workspace.body,
      repos: [repo.slug],
      computeTarget: { kind: "managed", id: "managed" },
      usage: { model: 0.3, compute: 0.12, limit: 10 },
      seen: { [workspace.owner_user_id]: 4 },
      baseSha: { [repo.slug]: repo.sha },
      baseFiles: { [repo.slug]: repo.files },
      files: { [repo.slug]: { ...repo.files, [`src/ui3-${suffix}.ts`]: `export const ui3 = "${suffix}";` } },
    };
    await db.query("update agent_workspaces set body = $2 where id = $1", [workspace.id, JSON.stringify(state)]);
    const facts = [
      ["plan", { plan: ["Update the sign-in form", "Check invalid and successful sign-ins"] }],
      ["command", { command: "pnpm typecheck" }],
      ["command", { command: "pnpm test" }],
      ["check", { checkName: "Typecheck", checkStatus: "passed" }],
    ];
    for (const [index, [kind, data]] of facts.entries()) {
      await db.query(
        `insert into agent_events (account_id, workspace_id, owner_user_id, seq, kind, text, data)
        select account_id, id, owner_user_id, $2, $3, 'Private output stays private', $4::jsonb
        from agent_workspaces where id = $1`,
        [workspace.id, index + 1, kind, JSON.stringify(data)],
      );
    }
  });
  return { project, task: task.id, workspace: workspace.id as string };
}
const dialog = (page: Page) => page.getByRole("dialog");
async function openSettings(page: Page, scope: string, section: string, id: string) {
  await page.goto(`/settings/${scope}/${section}?id=${id}`);
  await revealSettingsDetail(page);
  await expect(dialog(page)).toBeVisible();
}
async function signOut(page: Page, name: string) {
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `Account menu for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  /* The app opens sign-in only after the session ends; a request sent earlier still carries it. */
  await expect(page).toHaveURL(/\/sign-in(\?|$)/);
}

test("project integrations link personal tools, map a channel and receive sample events", async ({ page }) => {
  await signIn(page, "Pawel");
  const project = await projectId(page, "lumen");
  await openSettings(page, "project", "integrations", project);
  const linear = dialog(page).getByRole("region", { name: "Linear integration", exact: true });
  await linear.getByRole("button", { name: "Use sample workspace", exact: true }).click();
  await expect(linear).toContainText("Connected to Sample workspace");
  await linear.getByRole("button", { name: "Link", exact: true }).click();
  await expect(linear).toContainText("You're linked as @pawel");
  await capture(page, "integrations");
  const slack = dialog(page).getByRole("region", { name: "Slack integration", exact: true });
  await slack.getByRole("button", { name: "Use sample workspace", exact: true }).click();
  await slack.getByRole("button", { name: "Choose channel" }).click();
  await slack.getByLabel("Channel", { exact: true }).fill("lumen");
  await capture(page, "integration-channel", slack.getByLabel("Channel", { exact: true }));
  await slack.getByRole("button", { name: "Save channel" }).click();
  await expect(slack).toContainText("Posts in #lumen");
  await linear.getByRole("button", { name: "More Linear options" }).click();
  await linear.getByRole("button", { name: "Simulate an event…" }).click();
  await linear.getByRole("button", { name: "Simulate event", exact: true }).click();
  await expect(linear).toContainText("Received a delegated issue");
  await expect(linear).not.toContainText("agentActivityCreate");
  await expect(linear).not.toContainText("linear_issue_delegated");
  await expect(linear.locator("time").first()).toHaveAttribute("title", /.+/);
  await capture(page, "integration-events", linear.getByText("Recent events", { exact: true }));
  await expect(dialog(page)).toContainText("Your prompts, files and terminals never leave Veltic.");
  const own = await fixture(page, "tools");
  await openSettings(page, "agent", "context", own.workspace);
  await expect(dialog(page)).toContainText("Tools: Linear");
  await expect(dialog(page)).toContainText("(through Veltic)");
  await capture(page, "agent-tools", dialog(page).getByText(/Tools: Linear/));
});

test("review publishing edits an approved summary and displays SHA-bound checks", async ({ page }) => {
  await signIn(page, "Pawel");
  const own = await fixture(page, "summary");
  await page.goto(`/agents/${own.workspace}`);
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "How it was built" })).toBeVisible();
  await dialog(page).getByLabel("Plan", { exact: true }).fill("Publish only the selected login files.");
  await expect(dialog(page)).toContainText("Cost $0.42 · model $0.30 · compute $0.12");
  await expect(dialog(page).getByRole("spinbutton")).toHaveCount(0);
  await expect(dialog(page).getByRole("textbox")).toHaveCount(1);
  await expect(dialog(page).getByRole("region", { name: "Checks", exact: true })).toContainText("Typecheck · passed");
  await expect(dialog(page)).not.toContainText("unknown");
  await dialog(page).getByRole("button", { name: "Remove command: pnpm test", exact: true }).click();
  await expect(dialog(page).getByText("pnpm test", { exact: true })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "+ Add a note", exact: true }).click();
  await dialog(page).getByLabel("Decisions", { exact: true }).fill("Keep the existing login route.");
  await expect(dialog(page).getByRole("switch", { name: "Attach to the review" })).toBeChecked();
  await capture(page, "run-summary", dialog(page).getByRole("heading", { name: "How it was built" }));
  await dialog(page).getByRole("button", { name: "Share for review" }).click();
  await expect(dialog(page)).toBeHidden();
  const reviews = await api<Array<{ id: string; taskId: string }>>(page, `/projects/${own.project}/shared-changes`);
  const review = reviews.find((r) => r.taskId === own.task)!;
  await sql(async (db) => {
    await db.query(`update shared_changes set body = jsonb_set(body, '{checkRuns}', $2::jsonb) where id = $1`, [
      review.id,
      JSON.stringify([
        {
          name: "Typecheck",
          command: "pnpm typecheck",
          status: "passed",
          result: "passed",
          output: "pnpm typecheck\nNo type errors",
          candidate: "older-candidate",
          snapshotShas: { "lumen-web": "a1b2c3d4567890123456789012345678901234567" },
        },
      ]),
    ]);
  });
  await signOut(page, "Pawel");
  await signIn(page, "Sarah");
  await page.goto(`/projects/${own.project}?task=${own.task}`);
  await dialog(page).getByText("How it was built", { exact: true }).click();
  await expect(dialog(page)).toContainText("Publish only the selected login files.");
  await expect(dialog(page)).not.toContainText("Cost $");
  await expect(dialog(page).getByRole("region", { name: "Checks", exact: true })).toContainText("Typecheck · passed");
  await expect(dialog(page)).not.toContainText("Private UI3 summary");
  await dialog(page)
    .getByText(/1 of 1 check passed/)
    .click();
  const checkRow = dialog(page)
    .getByText(/Typecheck · passed · a1b2c3d/)
    .first();
  await checkRow.click();
  await expect(dialog(page).getByRole("button", { name: "Start my agent", exact: true })).toBeVisible();
  await expect(dialog(page)).toContainText("lumen-web @ a1b2c3d");
  await expect(dialog(page)).toContainText("pnpm typecheck");
  await capture(page, "review-checks", checkRow);
  await capture(page, "review-summary-and-checks", dialog(page).getByText("How it was built", { exact: true }));
  await expect(dialog(page).getByRole("button", { name: /Start from .*handoff/ })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Start my agent", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Start agent", exact: true })).toBeVisible();
  await expect(dialog(page).getByRole("textbox", { name: "Name", exact: true })).toHaveValue("UI3 summary");
  await capture(page, "task-start-agent", dialog(page).getByRole("button", { name: "Start agent", exact: true }));
});

test("handoff updates the recipient's Needs you and starts a separate private agent", async ({ page, browser }) => {
  test.setTimeout(45_000);
  await signIn(page, "Pawel");
  const own = await fixture(page, "handoff");
  const other = await browser.newContext();
  const recipient = await other.newPage();
  await signIn(recipient, "Sarah");
  await page.goto(`/agents/${own.workspace}`);
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await capture(page, "workspace-handoff-menu");
  await dialog(page).getByRole("button", { name: "Hand off to a teammate…" }).click();
  await dialog(page).getByRole("button", { name: "Continue", exact: true }).click();
  await dialog(page).getByLabel("To", { exact: true }).selectOption({ label: "Sarah" });
  await dialog(page).getByLabel("Plan", { exact: true }).fill("Continue the selected login change.");
  await capture(page, "handoff-send", dialog(page).getByLabel("To", { exact: true }));
  await capture(
    page,
    "handoff-send-footer",
    dialog(page).getByText(
      "They start their own agent with these files. Your conversation and terminals stay private.",
      { exact: true },
    ),
  );
  await dialog(page).getByRole("button", { name: "Hand off", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await recipient.goto(`/projects/${own.project}?task=${own.task}`);
  const handoffStart = dialog(recipient).getByRole("button", {
    name: "Start from Pawel's handoff",
    exact: true,
  });
  await expect(handoffStart).toBeVisible();
  await expect(dialog(recipient).getByRole("button", { name: "Start my agent", exact: true })).toBeVisible();
  await capture(recipient, "handoff-task-action", handoffStart);
  await handoffStart.click();
  await expect(dialog(recipient).getByRole("button", { name: "Start agent", exact: true })).toBeVisible();
  await recipient.keyboard.press("Escape");
  await recipient.goto("/");
  const item = recipient
    .getByRole("region", { name: "Needs your attention" })
    .getByText("Pawel handed you UI3 handoff", { exact: true });
  await expect(item).toBeVisible();
  await capture(recipient, "handoff-needs-you", item);
  await recipient.getByRole("button", { name: /Start my agent.*Pawel handed you UI3 handoff/ }).click();
  await expect(dialog(recipient)).toContainText("Continue the selected login change.");
  await expect(dialog(recipient)).not.toContainText("Private UI3 handoff");
  await capture(recipient, "handoff-received");
  await dialog(recipient).getByRole("button", { name: "Start my agent", exact: true }).click();
  await dialog(recipient).getByLabel("Name", { exact: true }).fill("My UI3 continuation");
  await capture(recipient, "handoff-start");
  await recipient.route(
    "**/trpc/collaboration.startHandoff**",
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.fulfill({ status: 502, contentType: "application/json", body: "[]" });
    },
    { times: 1 },
  );
  await dialog(recipient).getByRole("button", { name: "Start agent", exact: true }).click();
  await expect
    .poll(async () =>
      (await api<Array<{ status: string }>>(recipient, `/projects/${own.project}/teammate-handoffs`)).some(
        (h) => h.status === "accepted",
      ),
    )
    .toBe(true);
  await expect(recipient.getByTestId("notification")).toBeVisible();
  await dialog(recipient).getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(recipient).toHaveURL(/\/agents\//);
  await expect(recipient.getByRole("heading", { name: "My UI3 continuation", exact: true }).first()).toBeVisible();
  const mine = await api<Array<{ id: string; name: string }>>(recipient, "/workspaces");
  expect(mine.some((w) => w.id === own.workspace)).toBe(false);
  const privateAccess = await recipient.request.get(`/v1/workspaces/${own.workspace}`);
  expect(privateAccess.status()).toBe(404);
  await other.close();
});

test("runtime allows a blocked host, backs up declared app data and confirms restore", async ({ page }) => {
  test.setTimeout(45_000);
  await signIn(page, "Pawel");
  const own = await fixture(page, "runtime");
  await sql(async (db) => {
    await db.query(
      `insert into agent_events (account_id, workspace_id, owner_user_id, seq, kind, text, data) select account_id, id, owner_user_id, 5, 'system', 'blocked: api.stripe.com', '{"egress": true}' from agent_workspaces where id = $1`,
      [own.workspace],
    );
    for (const seq of [6, 7, 8])
      await db.query(
        `insert into agent_events (account_id, workspace_id, owner_user_id, seq, kind, text, data)
       select account_id, id, owner_user_id, $2, 'system', 'blocked: docs.example.com', '{"egress": true}'
       from agent_workspaces where id = $1`,
        [own.workspace, seq],
      );
    await db.query(
      `insert into agent_events (account_id, workspace_id, owner_user_id, seq, kind, text, data)
       select account_id, id, owner_user_id, 9, 'system', 'blocked: api.example.com', '{"egress": true, "reason": "Host needs an allowance"}'
       from agent_workspaces where id = $1`,
      [own.workspace],
    );
  });
  await page.goto(`/agents/${own.workspace}`);
  const notice = page.getByRole("group", { name: "Blocked request to api.stripe.com" });
  await expect(notice).toBeVisible();
  await capture(page, "blocked-host", notice);
  await notice.getByRole("button", { name: "Allow for this agent" }).click();
  await expect(notice).toContainText("Allowed for this agent");
  const repeated = page.getByRole("group", { name: "Blocked request to docs.example.com" });
  await expect(repeated).toHaveCount(1);
  await expect(repeated).toContainText("Blocked 3 requests");
  const second = page.getByRole("group", { name: "Blocked request to api.example.com" });
  await expect(second).toContainText("Host needs an allowance");
  await second.getByRole("button", { name: "Allow for this agent" }).click();
  await expect(second).toContainText("Allowed for this agent");
  await openSettings(page, "agent", "runtime", own.workspace);
  const runtime = dialog(page).getByRole("region", { name: "Network and app data" });
  await expect(runtime).toContainText("api.stripe.com");
  await expect(runtime).toContainText("3× · now");
  await runtime.getByRole("button", { name: "Remove allowance for api.stripe.com", exact: true }).click();
  await expect(runtime.getByRole("button", { name: "Remove allowance for api.stripe.com", exact: true })).toHaveCount(
    0,
  );
  await expect(runtime.getByRole("button", { name: "Allow: api.stripe.com", exact: true })).toBeVisible();
  await runtime.getByLabel("Allow a host", { exact: true }).fill("api.stripe.com");
  await runtime.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(runtime.getByRole("button", { name: "Remove allowance for api.stripe.com", exact: true })).toBeVisible();
  await capture(page, "runtime-network", runtime.getByRole("heading", { name: "Network", exact: true }));
  await runtime.getByRole("button", { name: "Declare a database" }).click();
  await runtime.getByLabel("Database name", { exact: true }).fill("app");
  await runtime.getByLabel("Database file", { exact: true }).fill("data/app.sqlite");
  await capture(page, "app-data-declaration", runtime.getByLabel("Database name", { exact: true }));
  await runtime.getByRole("button", { name: "Save database" }).click();
  await expect(runtime).toContainText("SQLite");
  await runtime.getByRole("button", { name: "Back up now" }).click();
  await expect(runtime.getByRole("button", { name: /Restore…/ })).toBeEnabled();
  await capture(page, "app-data-backups", runtime.getByRole("heading", { name: "App data", exact: true }));
  await runtime.getByRole("button", { name: /Restore…/ }).click();
  await expect(runtime.getByRole("group", { name: "Confirm restore" })).toContainText(
    "This replaces your current working files and app",
  );
  await capture(page, "app-data-restore", runtime.getByRole("group", { name: "Confirm restore" }));
  await runtime.getByRole("button", { name: "Cancel restore" }).click();
  await expect(runtime.getByRole("group", { name: "Confirm restore" })).toBeHidden();
  await expect(runtime.getByRole("button", { name: /Restore…/ })).toBeFocused();
  await runtime.getByRole("button", { name: /Restore…/ }).click();
  await runtime.getByRole("button", { name: "Replace with backup" }).click();
  await expect(runtime).toContainText("Restore complete");
  await capture(page, "app-data-restored", runtime.getByText(/Restore complete/));
  for (const width of [320, 390, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await signOut(page, "Pawel");
  await signIn(page, "Sarah");
  await page.goto(`/settings/agent/runtime?id=${own.workspace}`);
  await revealSettingsDetail(page);
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByTestId("notification")).toContainText("These settings are not available");
});

test("integration settings explain read-only access and recover from a failed load", async ({ page }) => {
  await signIn(page, "Pawel");
  const project = await projectId(page, "lumen");
  await page.route("**/trpc/**", async (route) => {
    if (!route.request().url().includes("integrations.listProviders")) return route.continue();
    await route.fulfill({ status: 503, contentType: "application/json", body: "[]" });
  });
  await openSettings(page, "project", "integrations", project);
  await expect(dialog(page)).toContainText("Integrations couldn't load.");
  await capture(page, "integrations-error");
  await expect(dialog(page)).toContainText("Your prompts, files and terminals never leave Veltic.");
  await page.unroute("**/trpc/**");
  await dialog(page)
    .getByRole("alert")
    .filter({ hasText: "Integrations couldn't load." })
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(dialog(page).getByRole("region", { name: "Linear integration", exact: true })).toBeVisible();
  await signOut(page, "Pawel");
  const signedIn = await page.request.post("/api/auth/sign-in/email", {
    data: { email: "viewer@example.com", password: "veltic-dev-password" },
    headers: { origin: WEB },
  });
  expect(signedIn.ok()).toBe(true);
  await openSettings(page, "project", "integrations", project);
  await expect(dialog(page)).toContainText("Admins connect project integrations.");
  await capture(page, "integrations-read-only");
  await expect(dialog(page).getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
  await expect(dialog(page).getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0);
  await expect(dialog(page).getByRole("button", { name: "Link", exact: true })).toHaveCount(0);
  for (const width of [320, 390, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});

test("legacy check notices show an honest empty state in both the draft and approved summary", async ({ page }) => {
  await signIn(page, "Pawel");
  const own = await fixture(page, "legacy-check");
  await sql(async (db) => {
    await db.query("update agent_events set data = '{}'::jsonb where workspace_id = $1 and kind = 'check'", [
      own.workspace,
    ]);
  });
  await page.goto(`/agents/${own.workspace}`);
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog(page).getByRole("region", { name: "Checks", exact: true })).toContainText("No checks ran yet");
  await expect(dialog(page)).not.toContainText("unknown");
  await dialog(page).getByRole("button", { name: "Share for review", exact: true }).click();
  await expect(dialog(page)).toBeHidden();
  await page.goto(`/projects/${own.project}?task=${own.task}`);
  await dialog(page).getByText("How it was built", { exact: true }).click();
  await expect(dialog(page).getByRole("region", { name: "Checks", exact: true })).toContainText("No checks ran yet");
  await expect(dialog(page)).not.toContainText("unknown");
});

test("the build summary can be left off a published review", async ({ page }) => {
  await signIn(page, "Pawel");
  const own = await fixture(page, "no-summary");
  await sql(async (db) => {
    await db.query("delete from agent_events where workspace_id = $1", [own.workspace]);
  });
  await page.goto(`/agents/${own.workspace}`);
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog(page)).toContainText("No checks ran");
  await expect(dialog(page).getByRole("textbox")).toHaveCount(0);
  await expect(dialog(page).getByRole("button", { name: "+ Add a note", exact: true })).toBeVisible();
  await capture(page, "run-summary-empty");
  await dialog(page).getByRole("switch", { name: "Attach to the review" }).uncheck();
  await dialog(page).getByRole("button", { name: "Share for review" }).click();
  await expect(dialog(page)).toBeHidden();
  await page.goto(`/projects/${own.project}?task=${own.task}`);
  await expect(dialog(page).getByRole("heading", { name: "Snapshot from Pawel" })).toBeVisible();
  await expect(dialog(page).getByText("How it was built", { exact: true })).toHaveCount(0);
});

test("a changed workspace must be reviewed again and new files stay unselected", async ({ page }) => {
  await signIn(page, "Pawel");
  const own = await fixture(page, "stale-summary");
  await page.goto(`/agents/${own.workspace}`);
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  const files = dialog(page).getByRole("checkbox");
  for (const file of await files.all()) await file.uncheck();
  await files.first().check();
  await dialog(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "How it was built" })).toBeVisible();
  await sql(async (db) => {
    await db.query(
      `update agent_workspaces set body = jsonb_set(body, '{files,lumen-web,AAA-private.txt}', '"private new file"'::jsonb), updated_at = updated_at + interval '1 second' where id = $1`,
      [own.workspace],
    );
  });
  await dialog(page).getByRole("button", { name: "Share for review" }).click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await expect(dialog(page).getByRole("checkbox", { name: /AAA-private.txt/ })).not.toBeChecked();
  await dialog(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "How it was built" })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Share for review" }).click();
  await expect(dialog(page)).toBeHidden();
  await page.goto(`/projects/${own.project}?task=${own.task}`);
  await expect(dialog(page)).not.toContainText("AAA-private.txt");
});
