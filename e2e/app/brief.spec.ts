import { setThemeInstant } from "./helpers.ts";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";
import { revealSettingsDetail, projectId, setPrefs, signIn } from "./helpers.ts";

const createdDesks: string[] = [];
const directory = process.env.POLISH_SHOTS_DIR ?? "/tmp/veltic-ui/polish-pass/ui-brief";
test.use({ timezoneId: "Europe/Warsaw" });
async function sql<T>(fn: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
async function createBrief(page: Page, mode: "findings" | "quiet" | "first" = "findings") {
  const project = await projectId(page, "lumen");
  const response = await page.request.post("/v1/desks", {
    data: { scope: "project", projectId: project, name: "Security desk", templateId: "security" },
    headers: { "idempotency-key": randomUUID() },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const desk = await response.json();
  createdDesks.push(desk.id);
  if (mode === "first") return { desk, project };
  const run = randomUUID();
  const finding = (title: string, severity = "p1") => ({
    fingerprint: `brief:${randomUUID()}`,
    title,
    severity,
    problem: "A verified finding needs a look.",
    evidence: [{ kind: "url", url: "https://example.com/advisory", note: "Published advisory" }],
    confidence: 1,
    proposedChange: "Update the affected package.",
    predictedMetric: "The advisory no longer affects this product.",
  });
  const items =
    mode === "quiet"
      ? []
      : [
          {
            id: randomUUID(),
            finding: finding("Malicious package event-stream-x", "p0"),
            product: { projectId: project, name: "Lumen" },
            destination: "brief",
            change: "new",
          },
          ...[
            "Update lodash to the fixed release",
            "Check the new dependency",
            "Rotate a published test key",
            "Review the lockfile changes",
          ].map((title) => ({
            id: randomUUID(),
            finding: finding(title),
            product: { projectId: project, name: "Lumen" },
            destination: "brief",
            change: "new",
          })),
          {
            id: randomUUID(),
            finding: finding("A clearer first-run checklist", "p2"),
            product: { name: "BugNest", url: "https://bugnest.example.com" },
            destination: "brief",
            change: "new",
          },
        ];
  const brief = {
    runId: run,
    deskId: desk.id,
    deskName: "Security desk",
    versionId: desk.activeVersionId,
    draft: false,
    label: "Scheduled",
    headline: mode === "quiet" ? "Nothing new." : "Several dependencies need your attention.",
    items,
    omitted: 0,
    checked: [
      { projectId: project, product: "Lumen", summary: "214 dependencies in 3 lockfiles against OSV", sourcesCount: 2 },
    ],
    costUsd: 0.02,
    sourcesCount: 2,
    createdAt: new Date().toISOString(),
  };
  await sql(async (db) => {
    await db.query("delete from desk_read_states where owner_user_id = 'user_pawel'");
    await db.query(
      "insert into product_agent_runs (id, account_id, project_id, agent_id, version_id, scheduled_for, status, settings, brief, completed_at) select $1, account_id, project_id, id, active_version_id, now(), 'succeeded', settings, $2, now() from product_agents where id = $3",
      [run, JSON.stringify(brief), desk.id],
    );
  });
  return { desk, project };
}
async function scrollSettingsTo(page: Page, target: Locator) {
  const content = page.getByRole("dialog").getByRole("region", { name: "Settings content", exact: true });
  const targetBox = (await target.boundingBox())!;
  const contentBox = (await content.boundingBox())!;
  await content.evaluate(
    (element, delta) => {
      element.scrollTop += delta;
    },
    targetBox.y - contentBox.y - 12,
  );
}
async function captureBoth(page: Page, name: string) {
  if (!process.env.BRIEF_SHOTS) return;
  const original = page.viewportSize()!;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await capture(page, name);
  }
  await page.setViewportSize(original);
}
async function capture(page: Page, name: string) {
  if (!process.env.BRIEF_SHOTS) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  const settingsContent = page.getByRole("dialog").getByRole("region", { name: "Settings content", exact: true });
  if (await settingsContent.count())
    await settingsContent.evaluate((element) => {
      let parent = element.parentElement;
      while (parent && parent !== document.body) {
        parent.scrollTop = 0;
        parent = parent.parentElement;
      }
    });
  if (name === "home-urgent")
    await page.getByRole("heading", { name: "Needs you", exact: true }).evaluate((element) => {
      let parent = element.parentElement;
      while (parent) {
        parent.scrollTop = 0;
        parent = parent.parentElement;
      }
    });
  if (name.startsWith("morning-"))
    await page
      .getByRole("region", { name: "Morning brief", exact: true })
      .evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  for (const theme of ["light", "dark"]) {
    await setThemeInstant(page, theme);
    await page.screenshot({
      path: `${directory}/${name}-${page.viewportSize()!.width}-${theme}.png`,
      animations: "disabled",
    });
  }
}
test.afterEach(async () => {
  await sql(async (db) => {
    for (const id of createdDesks.splice(0)) {
      const tasks = await db.query(
        "select id from tasks where extras->>'deskId' = $1 or extras->>'suggestionId' in (select id::text from product_suggestions where agent_id = $1::uuid)",
        [id],
      );
      await db.query("delete from product_suggestions where agent_id = $1", [id]);
      if (tasks.rows.length)
        await db.query("delete from tasks where id = any($1::uuid[])", [
          tasks.rows.map((task: { id: string }) => task.id),
        ]);
      await db.query("delete from product_agents where id = $1", [id]);
    }
    await db.query("delete from desk_delivery_preferences where owner_user_id = 'user_pawel'");
    await db.query(
      "delete from notification_channels where owner_user_id = 'user_pawel' and name in ('Email', 'Webhook')",
    );
    await db.query("delete from desk_read_states where owner_user_id = 'user_pawel'");
  });
});

test("Morning brief groups findings, expands, publishes a task and keeps urgent work after read", async ({ page }) => {
  await signIn(page, "Pawel");
  await setPrefs(page, { layout: { home: ["needs", "brief", "today", "ask", "resume"] } });
  const { project } = await createBrief(page);
  await page.goto("/");
  const brief = page.getByRole("region", { name: "Morning brief", exact: true });
  await expect(brief.getByRole("heading", { name: "Lumen 4" })).toBeVisible();
  await expect(page.getByText("Urgent from Security desk", { exact: true })).toBeVisible();
  await expect(brief.getByText("Malicious package event-stream-x", { exact: true })).toHaveCount(0);
  await expect(brief.getByRole("button", { name: "Update lodash to the fixed release", exact: true })).toHaveCount(0);
  await brief.getByRole("button", { name: "1 more in Lumen" }).click();
  await expect(brief.getByRole("button", { name: "Update lodash to the fixed release", exact: true })).toBeVisible();
  await captureBoth(page, "home-urgent");
  await captureBoth(page, "morning-findings");
  const item = brief.getByRole("article", { name: "Update lodash to the fixed release", exact: true });
  await item.getByRole("button", { name: "Update lodash to the fixed release", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(item.getByRole("button", { name: "Add to board", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(item.getByRole("button", { name: "Open", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  const more = item.getByRole("button", { name: "More actions for Update lodash to the fixed release", exact: true });
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Prototype it", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Suggest it", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await item.getByRole("button", { name: "Add to board", exact: true }).click();
  await expect(item.getByRole("button", { name: "Open task", exact: true })).toBeVisible();
  await expect(item.getByText(/Accepted/)).toBeVisible();
  await brief.getByRole("button", { name: "Mark all read", exact: true }).click();
  await expect(brief.getByText("You're caught up. Earlier briefs are in each desk.")).toBeVisible();
  await expect(page.getByText("Urgent from Security desk", { exact: true })).toBeVisible();
  await captureBoth(page, "morning-read");
  await page.goto(`/projects/${project}`);
  await expect(page.getByRole("link", { name: "Urgent", exact: true })).toBeVisible();
  await captureBoth(page, "urgent-chip");
  await page.getByRole("link", { name: "Urgent", exact: true }).click();
  const linkedItem = page.getByRole("article", { name: "Malicious package event-stream-x", exact: true });
  await expect(linkedItem).toBeVisible();
  await expect(linkedItem).toBeFocused();
  await captureBoth(page, "linked-brief-item");
  await page.getByRole("tab", { name: "Setup", exact: true }).click();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Briefs", exact: true })).toBeFocused();
});

test("Morning brief titles and compact action menus work with keyboard and phone targets", async ({ page }) => {
  await signIn(page, "Pawel");
  await createBrief(page);
  await page.goto("/");
  const brief = page.getByRole("region", { name: "Morning brief", exact: true });
  const row = brief.getByRole("article", { name: "Check the new dependency", exact: true });
  const title = row.getByRole("button", { name: "Check the new dependency", exact: true });
  const more = row.getByRole("button", { name: "More actions for Check the new dependency", exact: true });
  const menu = page.getByRole("menu", { name: "Actions for Check the new dependency", exact: true });
  const external = brief.getByRole("article", { name: "A clearer first-run checklist", exact: true });
  await expect(row).toContainText("Brief only · now");
  await expect(external.getByRole("button")).toHaveCount(2);
  await expect(external.getByRole("button", { name: "Open", exact: true })).toBeVisible();
  for (const width of [1440, 1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
    await title.evaluate((element) => element.blur());
    await page.mouse.move(0, 0);
    await expect(title).toHaveCSS("font-size", "13px");
    await expect(title).toHaveCSS("font-weight", "500");
    await expect(title).toHaveCSS("text-decoration-line", "none");
    await title.focus();
    await expect(title).toHaveCSS("text-decoration-line", "underline");
    if (width === 1440) {
      await title.evaluate((element) => element.blur());
      await title.hover();
      await expect(title).toHaveCSS("text-decoration-line", "underline");
    }
    await page.mouse.move(0, 0);
    await more.focus();
    await expect(row.getByRole("button")).toHaveCount(4);
    if (width === 1440 || width === 390) await capture(page, "morning-row-actions");
    await page.keyboard.press("Enter");
    await expect(menu.getByRole("menuitem", { name: "Prototype it", exact: true })).toBeFocused();
    if (width <= 390) {
      for (const control of [...(await row.getByRole("button").all()), ...(await menu.getByRole("menuitem").all())]) {
        const box = (await control.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.width).toBeGreaterThanOrEqual(44);
      }
    }
    if (width === 1440 || width === 390) await capture(page, "morning-row-more");
    await page.keyboard.press("End");
    await expect(menu.getByRole("menuitem", { name: "Suggest it", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

for (const width of [1440, 390]) {
  test(`Notifications channels, grid, preferences and key replacement at ${width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signIn(page, "Pawel");
    await createBrief(page);
    await page.goto("/settings/personal/notifications");
    await revealSettingsDetail(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Where to reach you", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: "Email: An agent needs an answer", exact: true })).toBeDisabled();
    await dialog.getByRole("switch", { name: /^Email/ }).check();
    await dialog.getByRole("switch", { name: /^Webhook/ }).check();
    await dialog.getByLabel("Webhook URL", { exact: true }).fill("https://localhost/notify");
    await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(dialog.getByText("Use a public address; local and private networks aren't reachable.")).toBeVisible();
    await dialog.getByLabel("Webhook URL", { exact: true }).fill("https://example.com/notify");
    await dialog.getByRole("button", { name: "Send a test webhook", exact: true }).click();
    await expect(dialog.getByText("Save first, then send a test.")).toBeVisible();
    await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(dialog.getByText("Copy it now. Veltic shows it once.")).toBeVisible();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await dialog.getByRole("button", { name: "Copy signing key", exact: true }).click();
    await expect(page.getByTestId("notification")).toContainText("Copied");
    await capture(page, "notifications-key");
    await dialog.getByRole("button", { name: "I've copied it", exact: true }).click();
    await dialog.getByRole("button", { name: "Send a test webhook", exact: true }).click();
    await expect(dialog.getByText("Delivered · 0 ms")).toBeVisible();
    await dialog.getByRole("button", { name: "Send a test email", exact: true }).click();
    const emailResult = dialog
      .getByRole("button", { name: "Send a test email", exact: true })
      .locator("..")
      .getByRole("status");
    await expect(emailResult).toBeVisible();
    const emailTest = dialog.getByRole("button", { name: "Send a test email", exact: true });
    await expect(emailTest).toHaveClass("button small");
    const buttonBox = (await emailTest.boundingBox())!;
    const resultBox = (await emailResult.boundingBox())!;
    expect(resultBox.x).toBeGreaterThan(buttonBox.x + buttonBox.width);
    expect(resultBox.y).toBeGreaterThanOrEqual(buttonBox.y);
    expect(resultBox.y + resultBox.height).toBeLessThanOrEqual(buttonBox.y + buttonBox.height);
    await scrollSettingsTo(page, dialog.getByRole("switch", { name: /^Email/ }));
    await capture(page, "notifications-email-test");
    await scrollSettingsTo(page, dialog.getByRole("switch", { name: /^Webhook/ }));
    await capture(page, "notifications-webhook-test");
    await dialog.getByText("Payload", { exact: true }).click();
    await capture(page, "notifications-webhook");
    await scrollSettingsTo(page, dialog.getByRole("table"));
    await capture(page, "notifications-grid");
    await dialog.getByRole("checkbox", { name: "Email: Your Morning brief", exact: true }).scrollIntoViewIfNeeded();
    await capture(page, "notifications-grid-more");
    await dialog.getByRole("button", { name: "Replace key", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Keep key", exact: true })).toBeFocused();
    await dialog.getByRole("button", { name: "Replace key", exact: true }).last().click();
    await expect(dialog.getByText("Copy it now. Veltic shows it once.")).toBeVisible();
    await dialog.getByRole("button", { name: "I've copied it", exact: true }).click();
    const desk = dialog.getByLabel("Notify me about: Security desk", { exact: true });
    await desk.selectOption("urgent");
    await scrollSettingsTo(page, dialog.getByRole("group", { name: "Desks", exact: true }));
    const deskBounds = (await desk.boundingBox())!;
    const contentBounds = (await dialog.getByRole("region", { name: "Settings content", exact: true }).boundingBox())!;
    expect(deskBounds.x + deskBounds.width).toBeLessThanOrEqual(contentBounds.x + contentBounds.width);
    await capture(page, "notifications-desk-overrides");
    await dialog.getByRole("checkbox", { name: "Email: Work completes", exact: true }).check();
    await dialog.getByLabel("Send it at", { exact: true }).fill("07:00");
    await dialog.getByLabel("On", { exact: true }).selectOption("weekdays");
    await dialog.getByRole("switch", { name: "Hold notifications", exact: false }).check();
    await dialog.getByRole("switch", { name: "Let urgent findings and blockers through", exact: true }).check();
    await expect(dialog.getByText("7:00 is inside your quiet hours, so it arrives at 8:00.")).toBeVisible();
    await capture(page, "notifications-quiet-hours");
    await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(dialog.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();
    await page.reload();
    await revealSettingsDetail(page);
    await expect(dialog.getByLabel("Notify me about: Security desk", { exact: true })).toHaveValue("urgent");
    await expect(dialog.getByLabel("Send it at", { exact: true })).toHaveValue("07:00");
    await expect(dialog.getByRole("checkbox", { name: "Email: Work completes", exact: true })).toBeChecked();
    await expect(dialog.getByLabel("Weekly recap", { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("Daily brief", { exact: true })).toHaveCount(0);
    await capture(page, "notifications-preferences");
    await dialog.getByRole("region", { name: "Settings content" }).evaluate((element) => {
      element.scrollTop = 0;
    });
    await capture(page, "notifications-channels");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.goto("/");
    await expect(page.getByRole("region", { name: "Morning brief", exact: true })).toBeVisible();
    await capture(page, "morning-phone-and-desktop");
  });
}

test("quiet day, first run and a failed brief preserve Home attention", async ({ page }) => {
  await signIn(page, "Pawel");
  await createBrief(page, "quiet");
  await page.goto("/");
  const brief = page.getByRole("region", { name: "Morning brief", exact: true });
  await expect(brief.getByText(/Nothing new overnight/)).toBeVisible();
  await brief.getByText("What they checked", { exact: true }).click();
  await expect(brief.getByText(/214 dependencies/)).toBeVisible();
  await expect(brief).toContainText("1 desk checked 1 product.");
  await captureBoth(page, "morning-quiet");
  await sql(async (db) => {
    await db.query("delete from product_agent_runs where agent_id = any($1::uuid[])", [createdDesks]);
  });
  await page.reload();
  await expect(brief.getByText(/Your first brief arrives after/)).toBeVisible();
  await captureBoth(page, "morning-first-run");
  await page.route("**/trpc/**", async (route) => {
    const paths = new URL(route.request().url()).pathname.split("/").at(-1)!.split(",");
    const index = paths.indexOf("desks.morning");
    if (index < 0) return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    const error = {
      error: { message: "Unavailable", code: -32603, data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
    };
    if (Array.isArray(body)) body[index] = error;
    await route.fulfill({ response, json: Array.isArray(body) ? body : error });
  });
  await page.reload();
  await expect(brief.getByText("The Morning brief could not load.", { exact: false })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Needs you", exact: true })).toBeVisible();
  await captureBoth(page, "morning-error");
});

test("a project Viewer sees brief rows without board actions and personal preferences stay private", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  await createBrief(page);
  await page.request.post("/api/auth/sign-out");
  const response = await page.request.post("/api/auth/sign-in/email", {
    data: { email: "viewer@example.com", password: "veltic-dev-password" },
    headers: { origin: WEB },
  });
  expect(response.ok()).toBe(true);
  await page.goto("/");
  const brief = page.getByRole("region", { name: "Morning brief", exact: true });
  await expect(brief.getByRole("button", { name: "Check the new dependency", exact: true })).toBeVisible();
  await expect(brief.getByRole("button", { name: "Add to board", exact: true })).toHaveCount(0);
  await expect(brief.getByRole("button", { name: "Prototype it", exact: true })).toHaveCount(0);
  await expect(brief.getByRole("button", { name: /^More actions for/ })).toHaveCount(0);
  await captureBoth(page, "morning-viewer");
  await page.goto("/settings/personal/notifications");
  await revealSettingsDetail(page);
  await expect(page.getByRole("switch", { name: /^Email/ })).not.toBeChecked();
});

test("a brief-only finding can become a suggestion and use its existing rejection and acceptance flows", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  await createBrief(page);
  await page.goto("/");
  const row = page.getByRole("article", { name: "Check the new dependency", exact: true });
  const more = row.getByRole("button", { name: "More actions for Check the new dependency", exact: true });
  await expect(row.getByRole("button")).toHaveCount(4);
  await more.click();
  await page.getByRole("menuitem", { name: "Suggest it", exact: true }).click();
  await expect(row.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Open", exact: true })).toBeVisible();
  await expect(row.getByRole("button")).toHaveCount(4);
  await more.click();
  await captureBoth(page, "morning-suggestion-more");
  await page.getByRole("menuitem", { name: "Reject…", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("Why not?", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await more.click();
  await page.getByRole("menuitem", { name: "Snooze", exact: true }).click();
  await expect(page.getByRole("menu", { name: "Snooze suggestion", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await row.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(row.getByText(/Accepted/)).toBeVisible();
  await expect(row.getByRole("button", { name: "Open task", exact: true })).toBeVisible();
  await captureBoth(page, "morning-accepted");
});

test("Layout includes Morning brief after Needs you and can hide it", async ({ page }) => {
  await signIn(page, "Pawel");
  await createBrief(page);
  await setPrefs(page, { layout: { home: ["ask", "needs", "today", "resume"] } });
  await page.goto("/settings/personal/layout");
  await revealSettingsDetail(page);
  const home = page.getByRole("dialog").getByRole("group", { name: "Home", exact: true });
  await expect(home.getByRole("checkbox", { name: "Morning brief", exact: true })).toBeVisible();
  const labels = await home.getByRole("listitem").allTextContents();
  expect(labels[1]).toContain("Needs you");
  expect(labels[2]).toContain("Morning brief");
  await home.getByRole("checkbox", { name: "Morning brief", exact: true }).uncheck();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Needs you", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Morning brief", exact: true })).toHaveCount(0);
  await setPrefs(page, { layout: { home: ["ask", "needs", "brief", "today", "resume"] } });
});

test("Notifications explains a failing webhook and a rejected test delivery", async ({ page }) => {
  await signIn(page, "Pawel");
  const { desk, project } = await createBrief(page);
  const response = await page.request.post("/v1/desk-notifications/channels/create", {
    data: {
      definition: { kind: "webhook", name: "Webhook", enabled: true, config: { url: "https://example.com/notify" } },
    },
    headers: { "idempotency-key": randomUUID() },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const channel = await response.json();
  await sql(async (db) => {
    await db.query(
      "insert into deliveries (account_id, owner_user_id, channel_id, desk_id, run_id, item_id, project_id, payload, attempts, last_error, next_attempt_at) select account_id, 'user_pawel', $1, agent_id, id, 'failing-fixture', $2, $3, 1, 'Delivery failed. A retry is scheduled.', now() + interval '1 hour' from product_agent_runs where agent_id = $4 limit 1",
      [
        channel.id,
        project,
        JSON.stringify({
          deskName: "Security desk",
          product: "Lumen",
          title: "Update a dependency",
          severity: "p1",
          link: "/",
        }),
        desk.id,
      ],
    );
  });
  await page.goto("/settings/personal/notifications");
  await revealSettingsDetail(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Failing since .*1 waiting/)).toBeVisible();
  await page.route("**/trpc/deskDelivery.testChannel**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ result: { data: { delivered: false, status: 404, elapsedMs: 12 } } }]),
    }),
  );
  await dialog.getByRole("button", { name: "Send a test webhook", exact: true }).click();
  await expect(dialog.getByText("Failed · HTTP 404. Check the URL.")).toBeVisible();
  await captureBoth(page, "notifications-failure");
});
