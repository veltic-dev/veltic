import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";
import { revealSettingsDetail, projectId, setPrefs, signIn } from "./helpers.ts";

const dialog = (page: Page) => page.getByRole("dialog");
const urgentTitle = "Sign up stops after submitting an email";
const phoneTitle = "The primary action clips on phones";
const focusTitle = "Return focus after closing a dialog";
const emptyTitle = "Make the first dashboard action clearer";
test.use({ timezoneId: "Europe/Warsaw" });
const screenshotDirectory = "/tmp/veltic-deleg/shots/ui-1-r3";
async function sql<T>(fn: (db: pg.Client) => Promise<T>) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
async function board(page: Page) {
  const id = await projectId(page, "lumen");
  await page.goto(`/projects/${id}`);
  await expect(page.getByRole("heading", { name: "Board", exact: true })).toBeVisible();
  return id;
}
async function settings(page: Page, id: string) {
  await page.goto(`/settings/project/agents?id=${id}`);
  await revealSettingsDetail(page);
  await expect(
    dialog(page)
      .getByRole("heading", { name: /^Desks/ })
      .first(),
  ).toBeVisible();
}
async function openWalkthrough(page: Page) {
  await dialog(page)
    .getByRole("button", { name: /^Preview Walkthrough/ })
    .click();
  await expect(dialog(page).getByRole("tab", { name: "Briefs", exact: true })).toBeVisible();
}
async function expand(page: Page) {
  const toggle = page.getByRole("button", { name: /(?:Expand|Collapse) Suggested/ });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
}
async function restoreSeed() {
  await sql(async (db) => {
    await db.query(
      "update product_suggestions set status = 'new', task_id = null, reject_reason = null, revisit_condition = null, snoozed_until = null, revision = revision + 1 where fingerprint in ('seed:signup-submit', 'seed:phone-primary', 'seed:keyboard-return', 'seed:empty-dashboard')",
    );
    await db.query(
      "delete from product_agent_memory where key in ('rejected:seed:signup-submit', 'rejected:seed:phone-primary', 'rejected:seed:keyboard-return', 'rejected:seed:empty-dashboard')",
    );
    await db.query(
      "delete from agent_workspaces where task_id in (select id from tasks where extras->>'suggestionFingerprint' like 'seed:%')",
    );
    await db.query("delete from tasks where extras->>'suggestionFingerprint' like 'seed:%'");
    await db.query(
      "update product_agents set status = 'active', pause_reason = null, deleted_at = null, revision = revision + 1 where service_user_id = 'product-lumen-walkthrough'",
    );
  });
}
test.afterEach(restoreSeed);

test("expanding Suggested keeps the board toolbar and header in place", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "Pawel");
  await board(page);
  const region = page.getByRole("region", { name: "Project Kanban board" });
  await expect(page.getByRole("button", { name: /Expand Suggested/ })).toBeVisible();
  const position = () =>
    region.evaluate((board) => ({
      scroll: [document.scrollingElement!.scrollTop, board.parentElement!.scrollTop, board.scrollTop],
      top: board.getBoundingClientRect().top,
    }));
  const before = await position();
  await expand(page);
  expect(await position()).toEqual(before);
  await region.focus();
  expect(await position()).toEqual(before);
  await page.keyboard.press("s");
  expect(await position()).toEqual(before);
  await page.keyboard.press("s");
  expect(await position()).toEqual(before);
  const subtitle = await page.getByText(/^Shared with /).boundingBox();
  const search = await page.getByRole("searchbox", { name: "Find a task" }).boundingBox();
  expect(search!.y).toBeGreaterThan(subtitle!.y + subtitle!.height);
  if (process.env.PRODUCT_SHOTS) {
    await mkdir(screenshotDirectory, { recursive: true });
    await page.screenshot({ path: `${screenshotDirectory}/board-suggested-1280-dark.png` });
  }
});

test("phone lane tabs preserve the page position", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "Pawel");
  await board(page);
  const lanes = page.getByRole("navigation", { name: "Board lanes" });
  await expect(lanes.getByRole("button", { name: "Suggested 4" })).toBeVisible();
  const region = page.getByRole("region", { name: "Project Kanban board" });
  const position = () =>
    region.evaluate((board) => ({
      scroll: [document.scrollingElement!.scrollTop, board.parentElement!.scrollTop, board.scrollTop],
      top: board.getBoundingClientRect().top,
    }));
  const before = await position();
  await lanes.getByRole("button", { name: "To do", exact: true }).click();
  await expect(lanes.getByRole("button", { name: "To do", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await position()).toEqual(before);
  await lanes.getByRole("button", { name: "Suggested 4" }).click();
  await expect(lanes.getByRole("button", { name: "Suggested 4" })).toHaveAttribute("aria-pressed", "true");
  await expect(region.getByRole("button", { name: /Collapse Suggested/ })).toHaveCount(0);
  expect(await position()).toEqual(before);
  const card = await page.getByRole("article", { name: `Suggestion: ${urgentTitle}` }).boundingBox();
  const bounds = await region.boundingBox();
  expect(card!.x).toBeGreaterThanOrEqual(bounds!.x);
  expect(card!.x + card!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
});

test("Suggested remembers its state, opens evidence and accepts into an ordinary task", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await board(page);
  const strip = page.getByRole("button", { name: "Expand Suggested (4)" });
  await expect(strip).toHaveAttribute("aria-expanded", "false");
  const boardRegion = page.getByRole("region", { name: "Project Kanban board" });
  await boardRegion.focus();
  await page.keyboard.press("s");
  await expect(page.getByRole("button", { name: "Collapse Suggested (4)" })).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(page.getByRole("button", { name: "Collapse Suggested (4)" })).toBeVisible();
  await page.getByRole("button", { name: "Collapse Suggested (4)" }).click();
  await expect(page.getByRole("button", { name: "Expand Suggested (4)", exact: true })).toBeVisible();
  await expand(page);
  const metricCard = page.getByRole("article", { name: `Suggestion: ${emptyTitle}` });
  await expect(metricCard).toContainText("First event 0 → 1");
  await expect(metricCard).toContainText("Walkthrough · medium");
  await expect(metricCard).not.toContainText(/confidence|predicted|scripted fixture/);
  await page.getByRole("button", { name: "Urgent suggestion", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: urgentTitle })).toBeVisible();
  for (const name of ["What's wrong", "Evidence", "Suggested change", "How we'll know"])
    await expect(dialog(page).getByRole("heading", { name, exact: true })).toBeVisible();
  await dialog(page)
    .getByRole("button", { name: /Open screenshot/ })
    .click();
  await expect(dialog(page).getByRole("heading", { name: "Screenshot evidence" })).toBeVisible();
  await expect(dialog(page).getByRole("img")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Back to suggestion" }).click();
  await dialog(page).getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText(/LUM-\d+ created/);
  await page.getByTestId("notification").getByRole("button", { name: "Open", exact: true }).click();
  await expect(dialog(page)).toContainText("From Preview Walkthrough");
  await expect(dialog(page).getByRole("combobox", { name: "Status", exact: true })).toHaveValue("todo");
  await expect(dialog(page).getByLabel("Task", { exact: true })).toHaveValue(urgentTitle);
  await page.keyboard.press("Escape");
  await page.goto(`/projects/${id}`);
  await expect(page.getByRole("button", { name: "Urgent suggestion", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Add the workspace switcher", exact: true }).click();
  await expect(dialog(page)).toContainText("Fixed · checked after 7 days");
});

test("reject requires a reason, records memory and snooze waits for new evidence", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await board(page);
  await expand(page);
  await page.getByRole("button", { name: phoneTitle, exact: true }).click();
  await dialog(page).getByRole("button", { name: "Reject", exact: true }).click();
  await expect(dialog(page).getByLabel("Why not?", { exact: true })).toBeFocused();
  for (const name of ["Accept", "Prototype it", "Snooze"])
    await expect(dialog(page).getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(dialog(page).getByLabel("Bring it back if…", { exact: true })).toHaveValue("never");
  await dialog(page).getByRole("button", { name: "Reject suggestion", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByLabel("Why not?", { exact: true }).fill("   ");
  await dialog(page).getByRole("button", { name: "Reject suggestion", exact: true }).click();
  await expect(dialog(page).getByLabel("Why not?", { exact: true })).toBeFocused();
  await dialog(page).getByLabel("Why not?", { exact: true }).fill("The new layout already addresses this.");
  await dialog(page).getByLabel("Bring it back if…", { exact: true }).selectOption("reports");
  await dialog(page).getByRole("button", { name: "Reject suggestion", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText(
    "Rejected · Walkthrough won't suggest this again unless it's reported 3 more times.",
  );
  await expect(page.getByTestId("notification").getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: focusTitle, exact: true }).click();
  await dialog(page).getByRole("button", { name: "Snooze", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "1 week", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog(page).getByRole("button", { name: "Snooze", exact: true })).toBeFocused();
  await dialog(page).getByRole("button", { name: "Snooze", exact: true }).click();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Until it comes up again", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("notification")).toContainText("Suggestion snoozed");
  await page.reload();
  await expect(page.getByRole("button", { name: focusTitle, exact: true })).toHaveCount(0);
  await settings(page, id);
  await openWalkthrough(page);
  await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
  await dialog(page)
    .getByText(/^Memory ·/)
    .click();
  await expect(dialog(page)).toContainText("The new layout already addresses this.");
  const memory = dialog(page)
    .getByRole("list", { name: "Desk memory" })
    .getByRole("listitem")
    .filter({ hasText: "The new layout already addresses this." });
  await memory.getByRole("button", { name: "Forget", exact: true }).click();
  await expect(dialog(page)).not.toContainText("The new layout already addresses this.");
});

test("Reject can be cancelled and an after-date condition requires and saves the date", async ({ page }) => {
  await signIn(page, "Pawel");
  await board(page);
  await expand(page);
  await page.getByRole("button", { name: phoneTitle, exact: true }).click();
  await dialog(page).getByRole("button", { name: "Reject", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Reject", exact: true })).toBeFocused();
  await dialog(page).getByRole("button", { name: "Reject", exact: true }).click();
  await dialog(page).getByLabel("Why not?", { exact: true }).fill("Wait until the next redesign.");
  await dialog(page).getByLabel("Bring it back if…", { exact: true }).selectOption("date");
  await dialog(page).getByRole("button", { name: "Reject suggestion", exact: true }).click();
  await expect(dialog(page).getByLabel("Bring it back after", { exact: true })).toBeFocused();
  await dialog(page).getByLabel("Bring it back after", { exact: true }).fill("2027-02-10");
  await dialog(page).getByRole("button", { name: "Reject suggestion", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText(
    "Rejected · Walkthrough won't suggest this again unless it's after",
  );
  await sql(async (db) => {
    const result = await db.query(
      "select revisit_condition from product_suggestions where fingerprint = 'seed:phone-primary'",
    );
    expect(result.rows[0]?.revisit_condition).toBe("After 2027-02-10");
  });
});

test("Prototype it opens the linked Start agent form with personal defaults", async ({ page }) => {
  await signIn(page, "Pawel");
  await board(page);
  await expand(page);
  await page.getByRole("button", { name: emptyTitle, exact: true }).click();
  await dialog(page).getByRole("button", { name: "Prototype it", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "Start an agent" })).toBeVisible();
  await expect(dialog(page).getByLabel("Name", { exact: true })).toHaveValue(emptyTitle);
  await expect(dialog(page).getByRole("textbox", { name: "What should it work on?", exact: true })).toHaveValue(
    /Suggested change:/,
  );
  await expect(dialog(page)).toContainText("Only you can see this agent and its workspace");
  await expect(dialog(page).locator("form")).toHaveAttribute("data-task", /.+/);
  await expect(dialog(page).getByRole("button", { name: "Start agent", exact: true })).toBeVisible();
});

test("Admins add, version, run, pause and delete project desks", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await projectId(page, "lumen");
  await settings(page, id);
  await openWalkthrough(page);
  await dialog(page).getByRole("button", { name: "Pause", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Resume", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Back to desks", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Add a desk", exact: true }).click();
  await expect(dialog(page).getByRole("radio")).toHaveCount(7);
  await dialog(page)
    .getByRole("radio", { name: /Preview Walkthrough/ })
    .check();
  await dialog(page).getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "New desk", exact: true })).toBeVisible();
  await expect(dialog(page)).toContainText("Times in Europe/Warsaw");
  await dialog(page).getByLabel("Name", { exact: true }).fill("Weekly UX check");
  await dialog(page).getByLabel("Repeat", { exact: true }).selectOption("daily");
  await dialog(page).getByLabel("At", { exact: true }).fill("10:30");
  await dialog(page)
    .getByLabel(/Run once now/)
    .uncheck();
  await dialog(page).getByRole("button", { name: "Add desk", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Weekly UX check added.");
  try {
    await expect(dialog(page).getByRole("heading", { name: "Weekly UX check", exact: true })).toBeVisible();
    await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
    await expect(dialog(page).getByLabel("Name", { exact: true })).toHaveValue("Weekly UX check");
    await sql(async (db) => {
      const result = await db.query("select settings from product_agents where name = 'Weekly UX check'");
      expect(result.rows[0]?.settings.timezone).toBe("Europe/Warsaw");
      expect(result.rows[0]?.settings.time).toBe("10:30");
    });
    await dialog(page).getByLabel("Name", { exact: true }).fill("Daily UX check");
    await dialog(page).getByRole("button", { name: "Save and use v2", exact: true }).click();
    await expect(page.getByTestId("notification")).toContainText("Desk version saved and in use.");
    await expect(dialog(page).getByRole("heading", { name: "Daily UX check", exact: true })).toBeVisible();
    await dialog(page).getByRole("tab", { name: "Briefs", exact: true }).click();
    await dialog(page).getByRole("button", { name: "Run now", exact: true }).last().click();
    await expect(page.getByTestId("notification")).toContainText("Daily UX check is running.");
    await expect(dialog(page)).toContainText("4 findings across 1 product.");
    await expect(dialog(page)).toContainText("v2 in use");
    await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
    await expect(dialog(page).getByRole("button", { name: /^Save and use/ })).toHaveCount(0);
    await expect(dialog(page)).not.toContainText("Unsaved ·");
    await dialog(page).getByRole("tab", { name: "Briefs", exact: true }).click();
    await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(dialog(page)).toContainText("Suggestions and tasks it made stay.");
    await expect(dialog(page).getByRole("button", { name: "Keep desk", exact: true })).toBeFocused();
    await dialog(page).getByRole("button", { name: "Delete desk", exact: true }).click();
    await expect(
      dialog(page)
        .getByRole("heading", { name: /^Desks/ })
        .first(),
    ).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: /^Daily UX check/ })).toHaveCount(0);
  } finally {
    await sql(async (db) => {
      await db.query("delete from product_agents where name in ('Weekly UX check', 'Daily UX check')");
    });
  }
});

test("members read project desks and viewers see suggestions without mutation controls", async ({ page }) => {
  await signIn(page, "Sarah");
  const id = await projectId(page, "lumen");
  await settings(page, id);
  await expect(dialog(page)).toContainText("Admins manage Lumen's desks.");
  await expect(dialog(page).getByRole("button", { name: "Add a desk", exact: true })).toHaveCount(0);
  await openWalkthrough(page);
  await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
  await expect(dialog(page).getByLabel("Name", { exact: true })).toBeDisabled();
  await expect(dialog(page).getByRole("button", { name: "Run now", exact: true })).toHaveCount(0);
  await page.request.post("/api/auth/sign-out");
  const res = await page.request.post("/api/auth/sign-in/email", {
    data: { email: "viewer@example.com", password: "veltic-dev-password" },
    headers: { origin: WEB },
  });
  expect(res.ok()).toBe(true);
  await page.goto(`/projects/${id}`);
  await page.getByRole("button", { name: "Urgent suggestion", exact: true }).click();
  await expect(dialog(page)).toContainText("Members can accept or reject suggestions.");
  for (const action of ["Accept", "Prototype it", "Reject"])
    await expect(dialog(page).getByRole("button", { name: action, exact: true })).toHaveCount(0);
  await expect(dialog(page).getByLabel("Snooze", { exact: true })).toHaveCount(0);
  if (process.env.PRODUCT_SHOTS) {
    const directory = screenshotDirectory;
    await mkdir(directory, { recursive: true });
    for (const theme of ["dark", "light"])
      for (const width of [1280, 390]) {
        await setPrefs(page, { appearance: { theme } });
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.goto(`/projects/${id}`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.getByRole("button", { name: "Urgent suggestion", exact: true }).click();
        await expect(dialog(page)).toContainText("Members can accept or reject suggestions.");
        await page.screenshot({ path: `${directory}/suggestion-readonly-${width}-${theme}.png` });
        await settings(page, id);
        await openWalkthrough(page);
        await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
        await expect(dialog(page).getByLabel("Name", { exact: true })).toBeDisabled();
        await page.screenshot({ path: `${directory}/agent-readonly-${width}-${theme}.png` });
      }
    await setPrefs(page, { appearance: { theme: "dark" } });
  }
});

test("suggestions update in a teammate tab without polling and stale actions stay honest", async ({ browser }) => {
  const first = await browser.newPage();
  const second = await browser.newPage();
  try {
    await signIn(first, "Pawel");
    await signIn(second, "Sarah");
    await board(first);
    await board(second);
    await expand(first);
    await expand(second);
    await first.getByRole("button", { name: phoneTitle, exact: true }).click();
    await second.getByRole("button", { name: phoneTitle, exact: true }).click();
    await first.getByRole("dialog").getByRole("button", { name: "Accept", exact: true }).click();
    await expect(second.getByRole("dialog").getByRole("button", { name: "Open task", exact: true })).toBeVisible();
    await expect(second.getByRole("dialog").getByRole("button", { name: "Accept", exact: true })).toHaveCount(0);
  } finally {
    await first.close();
    await second.close();
  }
});

test("a stale desk draft compares with the saved version and can be saved again", async ({ page }) => {
  let holdUpdates = false;
  await page.routeWebSocket(/\/trpc$/, (client) => {
    const server = client.connectToServer();
    client.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (!holdUpdates) client.send(message);
    });
  });
  await signIn(page, "Pawel");
  const project = await projectId(page, "lumen");
  const createdResponse = await page.request.post("/v1/desks", {
    headers: { "idempotency-key": crypto.randomUUID() },
    data: { scope: "project", projectId: project, name: "Conflict desk", templateId: "market" },
  });
  expect(createdResponse.ok()).toBe(true);
  const desk = await createdResponse.json();
  try {
    await settings(page, project);
    await dialog(page)
      .getByRole("button", { name: /^Conflict desk/ })
      .click();
    await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
    await dialog(page).getByLabel("Name", { exact: true }).fill("An unsaved name");
    // Keep this tab on the revision it saw before the other tab saves.
    holdUpdates = true;
    const versions = await (await page.request.get("/v1/desks/" + desk.id + "/versions")).json();
    const saved = await page.request.post("/v1/desks/" + desk.id + "/update", {
      headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(desk.revision) },
      data: {
        definition: { ...versions[0].definition, instructions: "Check published product pages with verified sources." },
      },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    await dialog(page).getByRole("button", { name: "Save and use v2", exact: true }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("while you were editing");
    holdUpdates = false;
    await expect(dialog(page).getByLabel("Name", { exact: true })).toHaveValue("An unsaved name");
    await dialog(page).getByRole("button", { name: "Save and use v3", exact: true }).click();
    await expect(page.getByTestId("notification")).toContainText("Desk version saved and in use.");
  } finally {
    await sql(async (db) => {
      await db.query("delete from product_agents where id = $1", [desk.id]);
    });
  }
});

test("desk drafts keep form edits when switching views and can be discarded", async ({ page }) => {
  await signIn(page, "Pawel");
  await settings(page, await projectId(page, "lumen"));
  await openWalkthrough(page);
  await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
  await dialog(page).getByLabel("Each run stops at", { exact: true }).selectOption("2");
  await dialog(page).getByLabel("Name", { exact: true }).fill("Keep this draft");
  await dialog(page).getByRole("tab", { name: "Briefs", exact: true }).click();
  await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
  await expect(dialog(page).getByLabel("Name", { exact: true })).toHaveValue("Keep this draft");
  await expect(dialog(page).getByLabel("Each run stops at", { exact: true })).toHaveValue("2");
  await dialog(page).getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(dialog(page).getByLabel("Name", { exact: true })).toHaveValue("Preview Walkthrough");
});

test("an empty project hides Suggested and explains how to add its first desk", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await projectId(page, "ferryman");
  await page.goto(`/projects/${id}`);
  await expect(page.getByRole("heading", { name: "Board", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Suggested", exact: true })).toHaveCount(0);
  await settings(page, id);
  await expect(dialog(page)).toContainText("A fresh look at your product");
  await expect(dialog(page).getByRole("button", { name: "Add a desk", exact: true }).first()).toBeVisible();
});

test("closing a suggestion deep link clears it and restores the board", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await projectId(page, "lumen");
  const suggestionId = await page.evaluate(async (project) => {
    const suggestions = await (await fetch(`/v1/projects/${project}/suggestions`)).json();
    return suggestions.find(
      (row: { severity: string; status: string }) => row.severity === "p0" && row.status === "new",
    ).id as string;
  }, id);
  await page.goto(`/projects/${id}?suggestion=${suggestionId}`);
  await expect(dialog(page).getByRole("heading", { name: urgentTitle })).toBeVisible();
  await dialog(page)
    .getByRole("button", { name: /Open screenshot/ })
    .click();
  await dialog(page).getByRole("button", { name: "Back to suggestion" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await expect(page).not.toHaveURL(/suggestion=/);
});

test("desk loading and errors offer a working retry", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await projectId(page, "lumen");
  await page.goto(`/settings/project/general?id=${id}`);
  await revealSettingsDetail(page);
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toContainText("Lumen");
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pattern = /\/trpc\/[^?]*desks\.list/;
  await page.route(pattern, async (route) => {
    await hold;
    const response = await route.fetch();
    const body = await response.json();
    const names = new URL(route.request().url()).pathname.split("/trpc/")[1]!.split(",");
    const values = Array.isArray(body) ? body : [body];
    const changed = values.map((value, index) =>
      names[index] === "desks.list"
        ? {
            error: {
              code: -32603,
              message: "Try again",
              data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500, path: "desks.list" },
            },
          }
        : value,
    );
    await route.fulfill({ response, json: Array.isArray(body) ? changed : changed[0] });
  });
  await page.evaluate(async (projectId) => {
    // Morning brief preloads the same list; exercise the uncached loading state explicitly.
    const modulePath = "/src/lib/api.ts";
    const { queryClient, trpc } = await import(modulePath);
    queryClient.removeQueries({ queryKey: trpc.desks.list.queryKey({ scope: "project", projectId }) });
  }, id);
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "Desks", exact: true })
    .click();
  try {
    await expect(dialog(page)).toContainText("Loading desks…");
  } finally {
    release();
  }
  await expect(dialog(page).getByRole("alert")).toContainText("Desks could not load.", { timeout: 10_000 });
  await page.unroute(pattern);
  await dialog(page).getByRole("button", { name: "Try again", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: /^Preview Walkthrough/ })).toBeVisible();
});

test("new surfaces fit every required width and save review screenshots", async ({ page }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "Pawel");
  const id = await projectId(page, "lumen");
  const directory = screenshotDirectory;
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/trpc\/(?:product|desks)\.(update|create|run|delete)/.test(request.url()))
      mutations.push(request.url());
  });
  if (process.env.PRODUCT_SHOTS) await mkdir(directory, { recursive: true });
  for (const theme of ["dark", "light"]) {
    await setPrefs(page, { appearance: { theme } });
    for (const width of [320, 390, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: width < 760 ? 844 : 900 });
      const capture = async (name: string) => {
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth > innerWidth ||
            [...document.querySelectorAll("dialog[open]")].some((el) => el.scrollWidth > el.clientWidth + 1),
        );
        expect(overflow, `${name} at ${width}px, ${theme}`).toBe(false);
        if (process.env.PRODUCT_SHOTS && [390, 1280].includes(width)) {
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path: `${directory}/${name}-${width}-${theme}.png` });
        }
      };
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage))
          if (key.startsWith("veltic:suggested:")) localStorage.removeItem(key);
      });
      await page.goto(`/projects/${id}`);
      await expect(page.getByRole("button", { name: "Urgent suggestion", exact: true })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      if (width > 760) {
        const toggle = page.getByRole("button", { name: /(?:Expand|Collapse) Suggested/ });
        await expect(toggle).toBeVisible();
        if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
      } else {
        const suggested = page
          .getByRole("navigation", { name: "Board lanes" })
          .getByRole("button", { name: /^Suggested \d+$/ });
        await suggested.click();
        await expect(suggested).toHaveAttribute("aria-pressed", "true");
      }
      await capture("board-collapsed");
      if (width > 760) await expand(page);
      await capture("board-suggested");
      await page.getByRole("button", { name: "Urgent suggestion", exact: true }).click();
      await expect(dialog(page).getByRole("heading", { name: "Evidence", exact: true })).toBeVisible();
      await capture("suggestion");
      await dialog(page).getByRole("button", { name: "Reject", exact: true }).click();
      await capture("suggestion-reject");
      await dialog(page).getByLabel("Bring it back if…", { exact: true }).selectOption("date");
      await capture("suggestion-reject-date");
      await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog(page).getByRole("button", { name: "Snooze", exact: true }).click();
      await capture("suggestion-snooze");
      await page.keyboard.press("Escape");
      await dialog(page)
        .getByRole("button", { name: /Open screenshot/ })
        .click();
      await capture("screenshot-evidence");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Add the workspace switcher", exact: true }).click();
      await expect(dialog(page)).toContainText("Fixed · checked after 7 days");
      await capture("task-suggestion-impact");
      await expect(dialog(page).getByRole("button", { name: /^From Preview Walkthrough/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await settings(page, id);
      await capture("desks-list");
      if (width < 760) await dialog(page).getByRole("button", { name: "Project", exact: true }).click();
      await page
        .getByRole("navigation", { name: "Settings sections" })
        .getByRole("button", { name: "Agent defaults", exact: true })
        .click();
      await expect(dialog(page).getByLabel("Default model", { exact: true })).toBeVisible();
      await capture("agent-defaults-reference");
      if (width < 760) await dialog(page).getByRole("button", { name: "Project", exact: true }).click();
      await page
        .getByRole("navigation", { name: "Settings sections" })
        .getByRole("button", { name: "Desks", exact: true })
        .click();
      await openWalkthrough(page);
      await dialog(page).getByRole("tab", { name: "Setup", exact: true }).click();
      await capture("desk-setup");
      await dialog(page)
        .getByText(/^Memory ·/)
        .click();
      await dialog(page)
        .getByText(/^Memory ·/)
        .evaluate((element) => element.scrollIntoView({ block: "start" }));
      await capture("desk-memory");
      await dialog(page).getByRole("tab", { name: "History", exact: true }).click();
      await capture("desk-history");
      await dialog(page).getByRole("tab", { name: "Briefs", exact: true }).click();
      await capture("desk-briefs");
      if (width <= 760) await dialog(page).getByRole("button", { name: "More", exact: true }).click();
      await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
      await capture("desk-delete");
      await dialog(page).getByRole("button", { name: "Keep desk", exact: true }).click();
      await dialog(page).getByRole("button", { name: "Back to desks", exact: true }).click();
      await dialog(page).getByRole("button", { name: "Add a desk", exact: true }).click();
      await capture("desk-templates");
      await dialog(page)
        .getByRole("radio", { name: /Competitor Watch/ })
        .check();
      await capture("desk-template-competitors");
      await dialog(page)
        .getByRole("radio", { name: /Market desk/ })
        .check();
      await dialog(page).getByRole("button", { name: "Continue", exact: true }).click();
      await capture("desk-add-market");
      await settings(page, await projectId(page, "ferryman"));
      await capture("desks-empty");
      await page.keyboard.press("Escape");
    }
  }
  await setPrefs(page, { appearance: { theme: "dark" } });
  expect(mutations).toEqual([]);
});
