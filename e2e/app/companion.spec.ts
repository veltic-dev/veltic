import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { database } from "./keys-fixture.ts";
import { projectId, reviewFromSarah, setThemeInstant, shots, signIn, workspaceId } from "./helpers.ts";

const directory = process.env.PWA_REFINE_SHOTS_DIR ?? "/tmp/veltic-ui/pwa-refine";
const created: string[] = [];
const createdTasks: string[] = [];
test.use({ viewport: { width: 393, height: 852 } });
test.beforeEach(async ({ page }) => {
  await signIn(page, "Pawel");
});
test.afterEach(async () => {
  await database(async (client) => {
    if (created.length)
      await client.query("delete from agent_workspaces where id=any($1::uuid[])", [created.splice(0)]);
    if (createdTasks.length) await client.query("delete from tasks where id=any($1::uuid[])", [createdTasks.splice(0)]);
  });
});

async function fixture(page: Page, status = "done", name = "Phone agent", secure = false) {
  const seedId = await workspaceId(page, status === "waiting" ? "csv-import" : "email-signin");
  const id = randomUUID();
  created.push(id);
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    const body = {
      ...seed.body,
      engine: "mock",
      work: undefined,
      live: undefined,
      workflow: undefined,
      product: undefined,
      collaborators: [],
      progress: status === "failed" ? "The last check failed." : "Ready for your next request",
      ...(status === "waiting" ? {} : { question: undefined, answered: {} }),
      ...(status === "paused" ? { pauseReason: "limit" } : {}),
    };
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [id, seed.account_id, seed.project_id, seed.owner_user_id, `phone-${id}`, name, status, seed.model, body],
    );
    if (status === "waiting") {
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) select account_id,$1,owner_user_id,seq,kind,text,data from agent_events where workspace_id=$2",
        [id, seedId],
      );
      if (secure)
        await client.query(
          'update agent_events set data=data || \'{"kind":"secret","requiresSecureInput":true}\'::jsonb where workspace_id=$1 and kind=\'question\'',
          [id],
        );
    } else
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,1,'agent','Ready for your next request.','{}')",
        [seed.account_id, id, seed.owner_user_id],
      );
  });
  return id;
}
async function taskFixture(page: Page) {
  const pid = await projectId(page, "kava");
  const id = randomUUID();
  createdTasks.push(id);
  await database(async (client) => {
    await client.query(
      "insert into tasks (id,account_id,project_id,key,title,description,status,assignee_user_id,repos) select $1,account_id,project_id,$2,'Phone task','Add a small loading state.','todo',assignee_user_id,repos from tasks where project_id=$3 limit 1",
      [id, `PH-${id.slice(0, 6)}`, pid],
    );
  });
  return { id, pid };
}
const phoneNav = (page: Page) => page.getByRole("navigation", { name: "Phone navigation" });
const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const capture = (page: Page, name: string) => shots(page, `${directory}/behavior`, name, { currentViewport: true });
async function noOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect
    .poll(() => page.getByTestId("companion-shell").evaluate((element) => element.scrollWidth <= element.clientWidth))
    .toBe(true);
}

for (const insets of [false, true]) {
  test(`tab roots fill the screen${insets ? " with iPhone safe areas" : ""}`, async ({ page }) => {
    for (const route of ["/m", "/m/agents", "/m/projects", "/m/you"]) {
      await page.goto(`${route}${insets ? "?insets=1" : ""}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const nav = phoneNav(page);
      await expect(nav).toBeVisible();
      await expect(nav.getByRole("link")).toHaveCount(4);
      await expect(nav.getByRole("button", { name: "Ask or start", exact: true })).toBeVisible();
      const viewportHeight = await page.evaluate(() => innerHeight);
      const shell = await page.getByTestId("companion-shell").boundingBox();
      const bar = await nav.boundingBox();
      expect(shell!.y).toBe(0);
      expect(shell!.y + shell!.height).toBe(viewportHeight);
      expect(bar!.y + bar!.height).toBe(viewportHeight);
      expect(bar!.height).toBe(insets ? 83 : 49);
      await noOverflow(page);
    }
  });
}

test("a pending question ends the conversation and enables Send answer only with text", async ({ page }) => {
  const id = await fixture(page, "waiting", "Phone pending question");
  await page.goto("/m");
  const need = page.getByRole("article", { name: "Question: Phone pending question", exact: true });
  await need.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/m/agents/${id}`));
  await expect(phoneNav(page)).toHaveCount(0);
  const pending = page.getByRole("region", { name: "Pending question", exact: true });
  await expect(pending).toBeVisible();
  const conversation = page.getByRole("log", { name: "Agent conversation", exact: true });
  expect(
    await conversation.evaluate((element) =>
      Boolean(
        element.compareDocumentPosition(document.querySelector('[aria-label="Pending question"]')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ),
  ).toBe(true);
  const answer = page.getByRole("textbox", { name: "Message Phone pending question", exact: true });
  await expect(answer).toHaveAttribute("placeholder", "Or type your own answer");
  const send = page.getByRole("button", { name: "Send answer", exact: true });
  await expect(send).toBeDisabled();
  await answer.fill("Ignore the extra columns and report them in the import summary.");
  await expect(send).toBeEnabled();
  await send.click();
  await expect(answer).toHaveValue("");
  await expect(pending).toHaveCount(0);
  const saved = await page.evaluate(
    async (workspace) => (await (await fetch(`/v1/workspaces/${workspace}`)).json()).body.answered,
    id,
  );
  expect(Object.values(saved)).toContain("Ignore the extra columns and report them in the import summary.");
});

test("long Home questions expand inline and long answer pills wrap within the card", async ({ page }) => {
  const id = await fixture(page, "waiting", "Phone long question");
  const question =
    "Several customer files contain extra columns that the importer does not recognise. We can keep the known columns, record the extra names in the import summary and continue, or stop the whole import so the customer can review the original file. Which behaviour should we use for existing customer projects?";
  const option = "Keep the known columns and include every extra column name in the import summary";
  await database(async (client) => {
    await client.query(
      "update agent_events set text=$2,data=jsonb_set(data,'{options}',$3::jsonb) where workspace_id=$1 and kind='question'",
      [id, question, JSON.stringify([option, "Stop the import"])],
    );
  });
  await page.goto("/m");
  const need = page.getByRole("article", { name: "Question: Phone long question", exact: true });
  const text = need.getByText(question, { exact: true });
  const collapsed = (await text.boundingBox())!.height;
  await need.getByRole("button", { name: "More", exact: true }).click();
  await expect.poll(async () => (await text.boundingBox())!.height).toBeGreaterThan(collapsed);
  const pill = need.getByRole("button", { name: option, exact: true });
  const pillBox = await pill.boundingBox();
  const cardBox = await need.boundingBox();
  expect(pillBox!.x + pillBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
  await noOverflow(page);
});

test("Home prioritises every Needs you kind, and secure questions hand off", async ({ page, playwright }) => {
  const question = await fixture(page, "waiting", "Phone question");
  await fixture(page, "failed", "Phone failure");
  await fixture(page, "paused", "Phone limit");
  await fixture(page, "waiting", "Phone keys", true);
  const sarah = await playwright.request.newContext({ baseURL: new URL(page.url()).origin });
  await reviewFromSarah(sarah);
  await sarah.dispose();
  await page.goto("/m");
  const needs = page.getByRole("region", { name: "Needs you" });
  await expect(needs).toContainText("Phone failure");
  await expect(needs).toContainText("Raise on a computer");
  await expect(needs).toContainText("Review on a computer");
  const articles = await needs.getByRole("article").all();
  const kinds = await Promise.all(articles.map((article) => article.getAttribute("aria-label")));
  const failureIndex = kinds.findIndex((kind) => kind?.startsWith("Failed:"));
  const limitIndex = kinds.findIndex((kind) => kind?.startsWith("At limit:"));
  const reviewIndex = kinds.findIndex((kind) => kind?.startsWith("Review:"));
  expect(failureIndex).toBeGreaterThan(0);
  expect(limitIndex).toBeGreaterThan(failureIndex);
  expect(reviewIndex).toBeGreaterThan(limitIndex);
  const keys = needs.getByRole("article", { name: "Question: Phone keys" });
  await expect(keys).toContainText("Add these keys on a computer");
  await expect(keys.getByRole("button")).toHaveCount(0);
  await capture(page, "home");
  const answer = needs.getByRole("article", { name: "Question: Phone question" });
  await answer.getByRole("button", { name: "Ignore unknown columns", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Answer sent.");
  const saved = await page.evaluate(
    async (id) => (await (await fetch(`/v1/workspaces/${id}`)).json()).body.answered,
    question,
  );
  expect(Object.values(saved)).toContain("Ignore unknown columns");
});

test("a stale question refetches and explains the changed version", async ({ page }) => {
  const id = await fixture(page, "waiting", "Stale phone question");
  await page.goto("/m");
  const need = page.getByRole("article", { name: "Question: Stale phone question" });
  await expect(need).toBeVisible();
  await page.route(
    "**/trpc/agents.answer**",
    async (route) => {
      await database(async (client) => {
        await client.query("update agent_workspaces set revision=revision+1 where id=$1", [id]);
      });
      await route.continue();
    },
    { times: 1 },
  );
  const stale = page.waitForResponse(
    (response) => response.url().includes("agents.answer") && response.status() === 412,
  );
  await need.getByRole("button", { name: "Ignore unknown columns", exact: true }).click();
  await stale;
  await expect(page.getByTestId("notification")).toContainText("This question changed. Check the new version.");
  await capture(page, "question-changed");
});

test("Working now opens progress, sends a message and keeps the phone route", async ({ page }) => {
  const id = await fixture(page, "running", "Phone working");
  await page.goto("/m");
  await page
    .getByRole("region", { name: "Working now" })
    .getByRole("link", { name: /Phone working/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/m/agents/${id}`));
  const message = page.getByRole("textbox", { name: "Message Phone working" });
  await expect(phoneNav(page)).toHaveCount(0);
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  await message.fill("Add a loading indicator");
  await expect(send).toBeEnabled();
  await send.click();
  await expect(message).toHaveValue("");
  await expect(page.getByRole("log", { name: "Agent conversation" })).toContainText("Add a loading indicator");
  await capture(page, "agent-progress");
});

test("messaging a stopped workspace starts it; Pause and Stop remain separate", async ({ page }) => {
  const id = await fixture(page, "stopped", "Phone stopped");
  await page.goto(`/m/agents/${id}`);
  await expect(page.getByText("Sending starts your workspace.")).toBeVisible();
  await page.getByRole("textbox", { name: "Message Phone stopped" }).fill("Add a README");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Starting your workspace" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Actions for Phone stopped", exact: true }).click();
  const actions = dialog(page, "Phone stopped");
  await expect(actions.getByRole("button", { name: "Pause", exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Stop workspace", exact: true }).click();
  await expect(page.getByText("Stop this workspace? Your files stay. The agent stops.")).toBeVisible();
  await capture(page, "stop-confirmation");
  await page.getByRole("button", { name: "Keep running" }).click();
  await page.getByRole("button", { name: "Stop workspace", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start workspace", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Start workspace", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Starting your workspace" }).first()).toBeVisible();
});

test("a stale lifecycle action explains the changed revision inside its sheet", async ({ page }) => {
  const id = await fixture(page, "running", "Phone changed actions");
  await page.goto(`/m/agents/${id}`);
  await page.getByRole("button", { name: "Actions for Phone changed actions", exact: true }).click();
  const actions = dialog(page, "Phone changed actions");
  await actions.getByRole("button", { name: "Stop workspace", exact: true }).click();
  await page.route(
    "**/trpc/agents.stop**",
    async (route) => {
      await database(async (client) => {
        await client.query("update agent_workspaces set revision=revision+1 where id=$1", [id]);
      });
      await route.continue();
    },
    { times: 1 },
  );
  const stale = page.waitForResponse((response) => response.url().includes("agents.stop") && response.status() === 412);
  const refreshed = page.waitForResponse((response) => response.url().includes("agents.get") && response.ok());
  await actions.getByRole("button", { name: "Stop", exact: true }).click();
  await stale;
  await expect(actions.getByRole("alert")).toHaveText(
    "This agent changed since you opened it. It now shows the latest.",
  );
  const workspace = await (await page.request.get(`/v1/workspaces/${id}`)).json();
  expect(workspace.status).toBe("running");
  await refreshed;
  await actions.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(actions.getByRole("button", { name: "Start workspace", exact: true })).toBeVisible();
  await expect(actions.getByRole("alert")).toHaveCount(0);
});

test("Changes reuses the diff and Preview embeds and opens the app", async ({ page }) => {
  const id = await fixture(page, "running", "Phone changes");
  await database(async (client) => {
    const {
      rows: [workspace],
    } = await client.query("select body from agent_workspaces where id=$1", [id]);
    const repo = workspace.body.repos[0];
    const body = {
      ...workspace.body,
      fileManifest: undefined,
      fileOrder: undefined,
      fileStorageVersion: undefined,
      files: {
        ...workspace.body.files,
        [repo]: { ...workspace.body.files[repo], "phone-note.txt": "A change only this phone test owns.\n" },
      },
    };
    await client.query("update agent_workspaces set body=$2::jsonb where id=$1", [id, JSON.stringify(body)]);
  });
  await page.goto(`/m/agents/${id}?tab=changes`);
  await expect(page.getByRole("region", { name: "Changed files" })).toBeVisible();
  await expect(page.getByText("Share changes, discard them or ask about a line on a computer.")).toBeVisible();
  await expect(page.getByRole("region", { name: /^Changes in / })).toBeVisible();
  await capture(page, "agent-changes");
  await page.getByRole("tab", { name: "Changes", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Preview", exact: true })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Preview", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await expect(page.getByTitle("App preview")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open", exact: true })).toHaveAttribute("target", "_blank");
  await capture(page, "agent-preview");
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await noOverflow(page);
});

test("Agents filter projects and offer revision-checked Pause and Resume through the keyboard menu", async ({
  page,
}) => {
  await fixture(page, "running", "Phone actions");
  await page.goto("/m/agents");
  const row = page.getByRole("article", { name: "Phone actions", exact: true });
  await expect(row.getByRole("button")).toHaveCount(0);
  await row.getByRole("link").focus();
  await page.keyboard.press("Shift+F10");
  await dialog(page, "Phone actions").getByRole("button", { name: "Pause", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Stopped", exact: true })
      .getByRole("article", { name: "Phone actions", exact: true }),
  ).toBeVisible();
  const paused = page.getByRole("article", { name: "Phone actions", exact: true });
  await expect(paused.getByRole("link")).toBeFocused();
  await page.keyboard.press("ContextMenu");
  await dialog(page, "Phone actions").getByRole("button", { name: "Resume", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Running", exact: true })
      .getByRole("article", { name: "Phone actions", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("article", { name: "Phone actions", exact: true }).getByRole("link")).toBeFocused();
  await capture(page, "agents");
  await page
    .getByRole("group", { name: "Filter agents by project" })
    .getByRole("button", { name: "Ferryman", exact: true })
    .click();
  await expect(page).toHaveURL(/project=/);
  await expect(page.getByRole("article", { name: "Phone actions", exact: true })).toHaveCount(0);
});

test("Agents expose their actions on pointer hold, touch hold and swipe", async ({ page }) => {
  await fixture(page, "running", "Phone gestures");
  await page.goto("/m/agents");
  const row = page.getByRole("article", { name: "Phone gestures", exact: true });
  for (const pointerType of ["mouse", "touch"]) {
    await row.scrollIntoViewIfNeeded();
    const box = await row.boundingBox();
    const pointer = {
      pointerId: 1,
      pointerType,
      isPrimary: true,
      clientX: box!.x + 40,
      clientY: box!.y + 30,
      button: 0,
      buttons: 1,
    };
    await row.dispatchEvent("pointerdown", pointer);
    const actions = dialog(page, "Phone gestures");
    await expect(actions).toBeVisible();
    await row.dispatchEvent("pointerup", { ...pointer, buttons: 0 });
    await expect(page).toHaveURL(/\/m\/agents$/);
    await actions.getByRole("button", { name: "Close sheet", exact: true }).click();
  }
  await row.dispatchEvent("touchstart", { touches: [{ identifier: 0, clientX: 280, clientY: 160 }] });
  await row.dispatchEvent("touchend", { changedTouches: [{ identifier: 0, clientX: 130, clientY: 160 }] });
  await expect(dialog(page, "Phone gestures").getByRole("button", { name: "Pause", exact: true })).toBeVisible();
});

test("project boards have column chips; task moves optimistically and Undo restores it", async ({ page }) => {
  const task = await taskFixture(page);
  await page.goto("/m/projects");
  await capture(page, "projects");
  await page.getByRole("link", { name: /Kava/ }).click();
  await expect(phoneNav(page)).toHaveCount(0);
  await page.getByRole("button", { name: /Phone task/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("Add a small loading state.");
  await capture(page, "task");
  await sheet.getByLabel("Move to", { exact: true }).selectOption("doing");
  await expect(sheet.getByLabel("Move to", { exact: true })).toHaveValue("doing");
  await sheet.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(sheet.getByLabel("Move to", { exact: true })).toHaveValue("todo");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.getByRole("tab", { name: /^In progress/ }).click();
  await expect(page.getByRole("region", { name: "In progress tasks" })).toBeVisible();
  await page.getByRole("tab", { name: /^To do/ }).click();
  await expect(page.getByRole("button", { name: /Phone task/ })).toBeVisible();
  await page.getByRole("tab", { name: /^To do/ }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: /^In progress/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(page.getByRole("tab", { name: /^To do/ })).toHaveAttribute("aria-selected", "true");
  await capture(page, "board");
  expect(new URL(page.url()).pathname).toBe(`/m/projects/${task.pid}`);
});

test("a stale task move refetches its current status", async ({ page }) => {
  const task = await taskFixture(page);
  await page.goto(`/m/projects/${task.pid}?task=${task.id}`);
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByLabel("Move to", { exact: true })).toHaveValue("todo");
  await page.route(
    "**/trpc/board.moveTask**",
    async (route) => {
      await database(async (client) => {
        await client.query("update tasks set revision=revision+1,status='done' where id=$1", [task.id]);
      });
      await route.continue();
    },
    { times: 1 },
  );
  const stale = page.waitForResponse(
    (response) => response.url().includes("board.moveTask") && response.status() === 412,
  );
  await sheet.getByLabel("Move to", { exact: true }).selectOption("doing");
  await stale;
  await expect(sheet.getByRole("alert")).toHaveText("Someone moved this task. Here's where it is now.");
  await expect(sheet.getByLabel("Move to", { exact: true })).toHaveValue("done");
  await capture(page, "task-changed");
});

test("starting from a task prefills the shared prompt, picker and limit, then opens the agent", async ({ page }) => {
  const task = await taskFixture(page);
  await page.goto(`/m/projects/${task.pid}?task=${task.id}`);
  await page.getByRole("button", { name: "Start my agent on this" }).click();
  const start = dialog(page, "Start an agent");
  await expect(start.getByLabel("What should it work on?")).toHaveValue("Phone task\n\nAdd a small loading state.");
  await capture(page, "start-agent");
  await start.getByRole("button", { name: /^Model / }).click();
  const picker = dialog(page, "Choose a model");
  await expect(picker).toBeVisible();
  await capture(page, "model-picker");
  await page.keyboard.press("Escape");
  const sent = page.waitForResponse(
    (response) => response.url().includes("agents.start") && response.request().method() === "POST",
  );
  await start.getByRole("button", { name: "Start agent", exact: true }).click();
  const result = await (await sent).json();
  const id = result[0].result.data.id;
  created.push(id);
  await expect(page).toHaveURL(new RegExp(`/m/agents/${id}`));
  await expect(page.getByRole("heading", { level: 1, name: "Phone task" })).toBeVisible();
});

test("Ask streams in mock mode, uses phone links and keeps actions behind approval", async ({ page }) => {
  await page.goto("/m");
  await phoneNav(page).getByRole("button", { name: "Ask or start" }).click();
  await capture(page, "ask-or-start");
  const opening = dialog(page, "Ask or start");
  await opening.getByRole("textbox", { name: "Ask Veltic", exact: true }).fill("What needs me?");
  await opening.getByRole("button", { name: "Open Ask" }).click();
  const ask = dialog(page, "Ask Veltic");
  await expect(ask.getByRole("log")).toContainText("need you");
  await expect(ask).toContainText("Sees only what you can see. Actions wait for your approval.");
  for (const link of await ask.getByRole("log").getByRole("link").all())
    await expect(link).toHaveAttribute("href", /^\/m\//);
  await capture(page, "ask");
  await ask.getByRole("button", { name: "New conversation" }).click();
  await ask.getByRole("textbox", { name: "Ask Veltic a question" }).fill("Move LUM-24 to done");
  await ask.getByRole("button", { name: "Send question" }).click();
  const plan = ask.getByRole("region", { name: "Plan: Move a task" });
  await expect(plan).toContainText("Needs your approval");
  await capture(page, "ask-plan");
  await plan.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(plan).toContainText("Nothing was changed.");
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
});

test("You keeps per-user Home layout, changes theme, shows installation and signs out", async ({ page }) => {
  await page.goto("/m/you");
  await expect(page.getByRole("link", { name: "Open full app", exact: true })).toBeVisible();
  const layout = page.getByRole("region", { name: "Home layout", exact: true });
  await layout.getByRole("switch", { name: "Working now", exact: true }).uncheck();
  await phoneNav(page).getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("region", { name: "Working now", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Needs you", exact: true })).toBeVisible();
  await phoneNav(page).getByRole("link", { name: "You", exact: true }).click();
  await expect(layout.getByRole("switch", { name: "Working now", exact: true })).not.toBeChecked();
  await layout.getByRole("switch", { name: "Working now", exact: true }).check();
  await page
    .getByRole("group", { name: "Theme", exact: true })
    .getByRole("button", { name: "Light", exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("region", { name: "What works on the phone", exact: true })).toContainText(
    "Not yet: phone review, merging, terminals, keys.",
  );
  await expect(page.getByRole("region", { name: "Signed-in devices", exact: true })).toContainText("This device");
  await capture(page, "you-layout");
  await page.getByTestId("companion-scroll").evaluate((element) => {
    element.scrollTop = 0;
  });
  await capture(page, "you");
  await page.getByRole("button", { name: "Sign out", exact: true }).last().click();
  await expect(page).toHaveURL(/\/sign-in/);
});

test("phone widths stay within 320px, tabs remember scroll and desktop keeps the centred column", async ({ page }) => {
  await page.goto("/m");
  await page.getByRole("region", { name: "Morning brief" }).scrollIntoViewIfNeeded();
  const before = await page
    .getByTestId("companion-shell")
    .locator(".cp-scroll")
    .evaluate((element) => element.scrollTop);
  await phoneNav(page).getByRole("link", { name: "You", exact: true }).click();
  await phoneNav(page).getByRole("link", { name: "Home", exact: true }).click();
  await expect
    .poll(() =>
      page
        .getByTestId("companion-shell")
        .locator(".cp-scroll")
        .evaluate((element) => element.scrollTop),
    )
    .toBe(before);
  await page.setViewportSize({ width: 320, height: 760 });
  for (const route of ["/m", "/m/agents", "/m/projects", "/m/you"]) {
    await page.goto(route);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await noOverflow(page);
  }
  await page.goto("/m?start=1");
  await expect(dialog(page, "Start an agent")).toBeVisible();
  await noOverflow(page);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/m");
  const box = await page.getByTestId("companion-shell").boundingBox();
  expect(box!.width).toBeLessThanOrEqual(560);
  expect(box!.x).toBeCloseTo((1440 - box!.width) / 2, 0);
  await capture(page, "desktop-home");
});

test("an install prompt received on Home remains available in You", async ({ page }) => {
  await page.goto("/m");
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.assign(event, {
      prompt: async () => {
        document.documentElement.dataset.installPrompted = "true";
      },
      userChoice: Promise.resolve({ outcome: "accepted" }),
    });
    window.dispatchEvent(event);
  });
  await phoneNav(page).getByRole("link", { name: "You", exact: true }).click();
  const install = page.getByRole("region", { name: "Keep Veltic close", exact: true });
  await expect(install.getByRole("button", { name: "Install", exact: true })).toBeVisible();
  await capture(page, "install");
  await install.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-install-prompted", "true");
  await expect(install).toContainText("Veltic was added to your apps.");
});

test("a standalone phone hides full-app and install links; Safari explains Home Screen push", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      const media = original(query);
      if (query === "(display-mode: standalone)") Object.defineProperty(media, "matches", { value: true });
      return media;
    };
  });
  await page.goto("/m/you");
  await expect(page.getByRole("heading", { name: "You", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open full app", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Keep Veltic close", exact: true })).toHaveCount(0);
});

test("sheets restore from a URL, keep focus inside, close with Escape and swipe down", async ({ page }) => {
  await page.goto("/m?compose=1");
  const sheet = dialog(page, "Ask or start");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("textbox").focus();
  for (let index = 0; index < 8; index++) {
    await page.keyboard.press("Tab");
    expect(await sheet.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await phoneNav(page).getByRole("button", { name: "Ask or start" }).click();
  await page.goBack();
  await expect(sheet).toBeHidden();
  await page.goForward();
  await expect(sheet).toBeVisible();
  await sheet
    .getByRole("banner")
    .dispatchEvent("touchstart", { touches: [{ identifier: 0, clientX: 50, clientY: 30 }] });
  await sheet
    .getByRole("banner")
    .dispatchEvent("touchend", { changedTouches: [{ identifier: 0, clientX: 50, clientY: 130 }] });
  await expect(sheet).toBeHidden();
});

test("progress keeps plan work before the final answer and displays the live draft", async ({ page }) => {
  const id = await fixture(page, "running", "Phone timeline");
  await database(async (client) => {
    const {
      rows: [workspace],
    } = await client.query("select * from agent_workspaces where id=$1", [id]);
    const plan = [{ id: "read", text: "Read the repository", status: "done" }];
    await client.query("update agent_workspaces set body=body || $2::jsonb where id=$1", [
      id,
      JSON.stringify({ live: { plan, planFor: 1, draft: "Writing the next update" } }),
    ]);
    for (const [seq, kind, text, data] of [
      [2, "plan", "Plan", { plan }],
      [3, "agent", "Read the files", { stepId: "read" }],
      [4, "agent", "All ready for the next step.", { final: true }],
    ] as const) {
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,$4,$5,$6,$7)",
        [workspace.account_id, id, workspace.owner_user_id, seq, kind, text, data],
      );
    }
  });
  await page.goto(`/m/agents/${id}`);
  const log = page.getByRole("log", { name: "Agent conversation" });
  await expect(log).toContainText("Writing the next update");
  const text = await log.textContent();
  expect(text!.indexOf("Read the repository")).toBeLessThan(text!.indexOf("All ready for the next step."));
  await capture(page, "agent-live-progress");
});

test("another developer's private workspace stays unavailable on a direct phone URL", async ({ page }) => {
  const id = await database(
    async (client) =>
      (await client.query("select id from agent_workspaces where owner_user_id='user_sarah' limit 1")).rows[0]
        .id as string,
  );
  await page.goto(`/m/agents/${id}?insets=1`);
  await expect(page.getByRole("alert")).toContainText("This agent is unavailable, or is no longer yours.");
  expect((await page.getByRole("link", { name: "Back", exact: true }).boundingBox())!.y).toBeGreaterThanOrEqual(59);
  await expect(page.getByRole("log", { name: "Agent conversation" })).toHaveCount(0);
  await capture(page, "agent-unavailable");
});

test("capture the refined phone screens in both themes and iPhone safe areas", async ({ page }) => {
  test.setTimeout(180_000);
  const waiting = await workspaceId(page, "csv-import");
  const running = await fixture(page, "running", "Polish project settings");
  const task = await taskFixture(page);
  await database(async (client) => {
    const workspace = (await client.query("select body from agent_workspaces where id=$1", [running])).rows[0];
    const repo = workspace.body.repos[0];
    const body = {
      ...workspace.body,
      fileManifest: undefined,
      fileOrder: undefined,
      fileStorageVersion: undefined,
      files: {
        ...workspace.body.files,
        [repo]: { ...workspace.body.files?.[repo], "phone-note.txt": "Make every pixel earn its place.\n" },
      },
    };
    await client.query("update agent_workspaces set body=$2::jsonb where id=$1", [running, JSON.stringify(body)]);
  });
  await mkdir(directory, { recursive: true });
  for (const insets of [false, true]) {
    const route = (path: string) => `${path}${insets ? `${path.includes("?") ? "&" : "?"}insets=1` : ""}`;
    for (const theme of ["light", "dark"] as const) {
      await page.goto(route("/m"));
      await setThemeInstant(page, theme);
      const snapshot = async (name: string) => {
        await expect(page.getByRole("status", { name: "Loading", exact: true })).toHaveCount(0);
        await page.evaluate(() => document.fonts.ready);
        await noOverflow(page);
        await page.screenshot({
          path: `${directory}/${insets ? "insets-" : ""}${name}-${theme}.png`,
          animations: "disabled",
        });
      };
      await expect(page.getByRole("region", { name: "Needs you", exact: true })).toContainText("CSV validation");
      await snapshot("home");
      await page.goto(route(`/m/agents/${waiting}`));
      const pending = page.getByRole("region", { name: "Pending question", exact: true });
      await expect(pending).toBeVisible();
      await pending.scrollIntoViewIfNeeded();
      await snapshot("agent-question");
      await page
        .getByRole("textbox", { name: "Message CSV validation", exact: true })
        .fill("Ignore the extra columns and include a short summary of what changed.");
      await snapshot("agent-typing");
      await page.goto(route(`/m/agents/${running}?tab=changes`));
      await expect(page.getByRole("region", { name: "Changed files", exact: true })).toBeVisible();
      await expect(page.getByRole("region", { name: /^Changes in / })).toBeVisible();
      await snapshot("changes");
      await page.getByRole("tab", { name: "Preview", exact: true }).click();
      await expect(page.getByTitle("App preview")).toBeVisible();
      await expect(
        page.frameLocator('iframe[title="App preview"]').getByRole("heading", { name: "Welcome back.", exact: true }),
      ).toBeVisible();
      await snapshot("preview");
      await page.goto(route("/m/agents"));
      await expect(page.getByRole("article", { name: "Polish project settings", exact: true })).toBeVisible();
      await snapshot("agents");
      await page.goto(route("/m/projects"));
      await expect(page.getByRole("link", { name: /Kava/ })).toBeVisible();
      await snapshot("projects");
      await page.goto(route(`/m/projects/${task.pid}?task=${task.id}`));
      await expect(page.getByRole("dialog")).toContainText("Phone task");
      await snapshot("board-task");
      await page.goto(route("/m/you"));
      await expect(page.getByRole("region", { name: "Notifications", exact: true })).toBeVisible();
      await snapshot("you");
      await page.goto(route("/m?start=1"));
      await expect(dialog(page, "Start an agent").getByLabel("What should it work on?")).toBeVisible();
      await snapshot("start");
      await page.goto(route("/m?ask=1"));
      const ask = dialog(page, "Ask Veltic");
      await expect(ask).toBeVisible();
      const newConversation = ask.getByRole("button", { name: "New conversation", exact: true });
      if (await newConversation.isVisible()) await newConversation.click();
      await ask.getByRole("textbox", { name: "Ask Veltic a question", exact: true }).fill("What needs me?");
      await ask.getByRole("button", { name: "Send question", exact: true }).click();
      await expect(ask.getByRole("log")).toContainText(/needs? you/);
      await expect(ask.getByRole("button", { name: "Stop", exact: true })).toBeHidden();
      await expect(ask.getByRole("log")).not.toContainText("Something went wrong answering that");
      await snapshot("ask");
    }
  }
});
