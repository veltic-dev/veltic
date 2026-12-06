import { setThemeInstant } from "./helpers.ts";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { revealSettingsDetail, projectId, setPrefs, signIn } from "./helpers.ts";

const directory = process.env.POLISH_SHOTS_DIR ?? "/tmp/veltic-ui/polish-pass/ui-desks";
const modal = (page: Page) => page.locator("#dialog");
const created: string[] = [];
test.use({ reducedMotion: "reduce" });
test.setTimeout(90_000);
async function sql<T>(fn: (db: pg.Client) => Promise<T>) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
async function capture(page: Page, name: string, anchor?: Locator) {
  await mkdir(directory, { recursive: true });
  for (const theme of ["light", "dark"]) {
    await setThemeInstant(page, theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      if (anchor) await anchor.scrollIntoViewIfNeeded();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (await modal(page).isVisible()) {
        const overflow = await modal(page).evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        expect(overflow, `${name} dialog overflow at ${width}`).toBe(false);
      }
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
            .map((animation) => animation.finished.catch(() => {})),
        ),
      );
      if (width === 390 && (await modal(page).evaluate((el) => el.classList.contains("desk-dialog")))) {
        const bounds = await modal(page).boundingBox();
        expect(bounds!.y).toBe(0);
        expect(Math.round(bounds!.height)).toBe(844);
        await expect(
          modal(page)
            .getByRole("button", { name: "Done", exact: true })
            .or(modal(page).getByRole("button", { name: /^Save and use/ }))
            .or(modal(page).getByRole("button", { name: "Add desk", exact: true }))
            .or(modal(page).getByRole("button", { name: "Keep desk", exact: true })),
        ).toBeVisible();
      }
      await page.screenshot({ path: `${directory}/${name}-${width}-${theme}.png` });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
async function post(page: Page, path: string, data: object, revision?: number) {
  const response = await page.request.post(`/v1${path}`, {
    headers: { "idempotency-key": randomUUID(), ...(revision === undefined ? {} : { "if-match": String(revision) }) },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function fixture(page: Page, scope: "project" | "organization" = "project", name = "UI Market desk") {
  const project = await projectId(page, "lumen");
  const templates = await (await page.request.get("/v1/desks/templates")).json();
  const definition = {
    ...templates.find((t: { id: string }) => t.id === "market").definition,
    triggers: [],
    coverage: {
      allProjects: scope === "organization",
      projectIds: scope === "project" ? [project] : [],
      externalProducts: [{ name: "Outside product", url: "https://example.com", notes: "Our marketing site" }],
    },
    routing: { to: "brief", maxItems: 5, rules: [] },
  };
  const desk = await post(page, "/desks", {
    scope,
    ...(scope === "project" ? { projectId: project } : {}),
    name,
    templateId: "market",
    definition,
  });
  created.push(desk.id);
  return { desk, definition, project };
}
async function addBrief(
  desk: { id: string; name: string; activeVersionId: string },
  project: string,
  status = "succeeded",
) {
  const runId = randomUUID();
  const at = new Date().toISOString();
  await sql(async (db) => {
    const row = (await db.query("select account_id, settings, project_id from product_agents where id=$1", [desk.id]))
      .rows[0];
    const finding = {
      fingerprint: `ui:${runId}`,
      title: "People need a CSV export",
      problem: "Three customers asked to export their reports.",
      evidence: [
        {
          kind: "quote",
          quote: "I need to export my reports.",
          url: "https://example.com/feedback",
          note: "Customer feedback",
        },
        { kind: "metric", note: "Export requests: 1 → 3" },
      ],
      severity: "p1",
      confidence: 0.9,
      proposedChange: "Add CSV export.",
      predictedMetric: "Three reports can be exported.",
    };
    const brief = {
      runId,
      deskId: desk.id,
      deskName: desk.name,
      versionId: desk.activeVersionId,
      draft: false,
      label: "Brief",
      headline:
        status === "failed" ? "Two pages could not be checked." : "Customers want to take their reports with them.",
      items:
        status === "failed"
          ? []
          : [
              {
                id: randomUUID(),
                finding,
                product: { projectId: project, name: "Lumen" },
                destination: "brief",
                change: "new",
              },
              {
                id: randomUUID(),
                finding: { ...finding, fingerprint: `outside:${runId}`, title: "Simplify the pricing page" },
                product: { name: "Outside product", url: "https://example.com" },
                destination: "brief",
                change: "updated",
              },
            ],
      omitted: 0,
      checked: [
        {
          projectId: project,
          product: "Lumen",
          summary: "14 searches · 9 pages read · the board's 42 tasks",
          sourcesCount: 9,
        },
      ],
      costUsd: 0.21,
      sourcesCount: 9,
      createdAt: at,
    };
    await db.query(
      "insert into product_agent_runs (id, account_id, project_id, agent_id, version_id, scheduled_for, status, settings, brief, summary, inputs, cost_usd, completed_at) values ($1,$2,$3,$4,$5,now(),$6,$7,$8,$9,$10,0.21,now())",
      [
        runId,
        row.account_id,
        row.project_id,
        desk.id,
        desk.activeVersionId,
        status,
        row.settings,
        brief,
        brief.headline,
        JSON.stringify([
          {
            kind: "page",
            key: "https://example.com/feedback",
            data: { url: "https://example.com/feedback", fetchedAt: at },
            projectId: project,
          },
        ]),
      ],
    );
  });
  return runId;
}
async function openDesk(page: Page, scope: string, deskId: string, project?: string, view = "briefs", runId?: string) {
  await page.goto(
    `/settings/${scope}/desks?${new URLSearchParams({ ...(project ? { id: project } : {}), desk: deskId, view, ...(runId ? { run: runId } : {}) })}`,
  );
  await expect(
    modal(page).getByRole("tab", {
      name: view === "setup" ? "Setup" : view === "history" ? "History" : "Briefs",
      exact: true,
    }),
  ).toHaveAttribute("aria-selected", "true");
}
test.afterEach(async () => {
  await sql(async (db) => {
    if (created.length)
      await db.query("update product_agents set deleted_at=now(),status='paused' where id=any($1::uuid[])", [
        created.splice(0),
      ]);
  });
});

test("Desks sections, scope chooser and template setup are discoverable", async ({ page }) => {
  await signIn(page, "Pawel");
  const f = await fixture(page);
  await page.goto(`/settings/project/agents?id=${f.project}`);
  await revealSettingsDetail(page);
  await expect(modal(page).getByRole("heading", { name: "Desks", exact: true, level: 2 })).toBeVisible();
  await expect(modal(page)).toContainText("Project agents are now desks. They run as before.");
  await modal(page).getByRole("button", { name: "Got it" }).click();
  await capture(page, "project-desks-list");
  await modal(page).getByRole("button", { name: "Add a desk", exact: true }).click();
  await expect(modal(page).getByRole("radio", { name: /Overnight digest/ })).toBeDisabled();
  await capture(page, "project-desk-templates");
  await modal(page)
    .getByRole("radio", { name: /Security desk/ })
    .check();
  await modal(page).getByRole("button", { name: "Continue" }).click();
  await expect(modal(page).getByRole("heading", { name: "New desk" })).toBeVisible();
  await expect(modal(page).getByRole("heading", { name: "New desk" }).locator("svg path").first()).toHaveAttribute(
    "d",
    /M12 22s8-4/,
  );
  await expect(modal(page).getByRole("checkbox", { name: /Run once now/ })).toBeChecked();
  await capture(page, "new-security-desk-setup");
  await modal(page).getByRole("textbox", { name: "Name", exact: true }).fill("UI Created security desk");
  await modal(page)
    .getByRole("checkbox", { name: /Run once now/ })
    .uncheck();
  await modal(page).getByRole("button", { name: "Add desk", exact: true }).click();
  await expect(modal(page).getByRole("heading", { name: "UI Created security desk", exact: true })).toBeVisible();
  const all = await (await page.request.get(`/v1/desks?scope=project&projectId=${f.project}`)).json();
  created.push(all.find((d: { name: string }) => d.name === "UI Created security desk").id);
  await page.keyboard.press("Escape");
  await expect(modal(page).getByRole("heading", { name: "Desks", exact: true, level: 2 })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search or jump to" }).fill("Add a desk");
  await page.getByRole("option", { name: /^Add a desk/ }).click();
  await expect(modal(page).getByRole("group", { name: "Where it lives" })).toBeVisible();
  await capture(page, "desk-scope-chooser");
});

test("setup edits, comparisons, history, draft runs and personal notifications persist", async ({ page }) => {
  await signIn(page, "Pawel");
  const f = await fixture(page);
  await openDesk(page, "project", f.desk.id, f.project, "setup");
  await expect.poll(() => new URL(page.url()).searchParams.has("desk")).toBe(false);
  await capture(page, "desk-setup");
  await modal(page)
    .getByRole("textbox", { name: "Instructions", exact: true })
    .fill(`${f.definition.instructions}\nCheck report exports every morning.`);
  await modal(page).getByRole("combobox", { name: "Repeat", exact: true }).selectOption("weekdays");
  const urgent = modal(page).getByRole("switch", { name: "Urgent ones go straight to the board" });
  await urgent.focus();
  await page.keyboard.press("Space");
  await expect(urgent).toBeChecked();
  await modal(page).getByRole("combobox", { name: "Notify members about", exact: true }).selectOption("none");
  await modal(page).getByRole("button", { name: "Compare with v1" }).click();
  await expect(modal(page).getByRole("region", { name: "Instruction changes" })).toContainText(
    "Check report exports every morning.",
  );
  await expect(
    modal(page)
      .locator(".desk-change")
      .filter({ has: page.getByRole("heading", { name: "Urgent findings", exact: true }) }),
  ).toContainText("Urgent and high to Board");
  await expect(
    modal(page)
      .locator(".desk-change")
      .filter({ has: page.getByRole("heading", { name: "Notify members about", exact: true }) }),
  ).toContainText("Nothing");
  await expect(
    modal(page)
      .locator(".desk-change")
      .filter({ has: page.getByRole("heading", { name: "When it runs", exact: true }) }),
  ).toContainText("Weekdays at 7:00");
  await capture(page, "unsaved-instruction-comparison");
  await modal(page).getByRole("button", { name: "Back", exact: true }).click();
  await modal(page).getByRole("textbox", { name: "What changed? (shown in history)" }).fill("Look for export requests");
  await modal(page).getByRole("button", { name: "Save and use v2" }).click();
  await expect(page.getByTestId("notification")).toContainText("Desk version saved");
  await modal(page).getByRole("tab", { name: "History", exact: true }).click();
  await expect(modal(page)).toContainText("Look for export requests");
  await capture(page, "desk-history");
  await modal(page).getByRole("button", { name: "Roll back to v1" }).click();
  await expect(modal(page).getByRole("button", { name: "Keep v2" })).toBeFocused();
  await capture(page, "version-use-confirmation");
  await modal(page).getByRole("button", { name: "Keep v2" }).click();
  await modal(page).getByRole("button", { name: "Compare", exact: true }).first().click();
  await expect(modal(page).getByRole("combobox", { name: "Compare version" })).toBeVisible();
  await capture(page, "history-comparison");
  await modal(page).getByRole("button", { name: "Back", exact: true }).click();
  await modal(page).getByRole("tab", { name: "Setup", exact: true }).click();
  await modal(page)
    .getByRole("textbox", { name: "Instructions", exact: true })
    .fill(`${f.definition.instructions}\nDraft instruction.`);
  await modal(page).getByRole("radio", { name: "Board", exact: true }).check();
  await modal(page).getByRole("button", { name: "Try this version" }).click();
  await expect(page.getByRole("dialog", { name: "Run draft version" })).toContainText("Nothing goes to boards");
  await capture(page, "draft-run-confirmation");
  await page.getByRole("button", { name: "Run draft", exact: true }).click();
  await expect(modal(page)).toContainText("Only you can see this", { timeout: 30000 });
  await expect(modal(page).getByText("Would go to the board", { exact: true }).first()).toBeVisible();
  await capture(page, "draft-brief");
  await modal(page)
    .getByRole("button", { name: /^Notify me/ })
    .click();
  await page.getByRole("menuitemradio", { name: "Urgent only", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get("/v1/desk-notifications/preferences")).json()).deskOverrides?.[f.desk.id],
    )
    .toBe("urgent");
  await modal(page)
    .getByRole("button", { name: /^Notify me/ })
    .click();
  await capture(page, "desk-notify-menu");
  await page.keyboard.press("Escape");
  await expect(modal(page).getByRole("heading", { name: f.desk.name, exact: true })).toBeVisible();
  await expect(modal(page).getByRole("button", { name: /^Notify me/ })).toBeFocused();
});

test("brief findings show evidence, sources, board actions and run controls", async ({ page }) => {
  await signIn(page, "Pawel");
  const f = await fixture(page);
  const runId = await addBrief(f.desk, f.project);
  await openDesk(page, "project", f.desk.id, f.project, "briefs", runId);
  await expect(modal(page)).toContainText("People need a CSV export");
  await expect(modal(page)).toContainText("Last 30 days · 1 run · 2 findings");
  const heading = modal(page).getByTestId("desk-brief-heading");
  await expect(heading).toBeFocused();
  expect(await heading.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");
  const date = (await heading.boundingBox())!;
  const subline = (await modal(page)
    .getByText(/Scheduled · v1|Run by Pawel · v1/)
    .last()
    .boundingBox())!;
  expect(subline.y).toBeGreaterThanOrEqual(date.y + date.height + 6);
  const footerButtons = await Promise.all(
    ["Delete", "Pause", "Run now", "Done"].map(
      async (name) => (await modal(page).getByRole("button", { name, exact: true }).boundingBox())!,
    ),
  );
  expect(footerButtons[1]!.x - (footerButtons[0]!.x + footerButtons[0]!.width)).toBeGreaterThan(100);
  expect(footerButtons[3]!.x - (footerButtons[2]!.x + footerButtons[2]!.width)).toBeLessThan(16);
  const setup = modal(page).getByRole("tab", { name: "Setup", exact: true });
  await setup.click();
  expect(await setup.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");
  await page.keyboard.press("ArrowLeft");
  await expect(modal(page).getByRole("tab", { name: "Briefs", exact: true })).toBeFocused();
  expect(
    await modal(page)
      .getByRole("tab", { name: "Briefs", exact: true })
      .evaluate((element) => getComputedStyle(element).outlineStyle),
  ).toBe("solid");
  await heading.focus();
  await capture(page, "desk-brief-header-and-footer");
  await modal(page).getByText("Evidence · 2", { exact: true }).first().click();
  await capture(page, "desk-brief-evidence");
  await modal(page).getByText("Sources · 9", { exact: true }).click();
  await expect(modal(page).getByRole("link", { name: "https://example.com/feedback", exact: true })).toBeVisible();
  await modal(page).getByRole("button", { name: "Add to board", exact: true }).click();
  await expect(
    modal(page)
      .getByRole("button", { name: /Open task|LUM-/ })
      .first(),
  ).toBeVisible();
  await modal(page).getByRole("button", { name: "Pause", exact: true }).click();
  await expect(modal(page)).toContainText("Paused by Pawel");
  await modal(page).getByRole("button", { name: "Resume", exact: true }).click();
  await modal(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(modal(page).getByRole("button", { name: "Keep desk" })).toBeFocused();
  await capture(page, "desk-delete-confirmation");
  await page.route(
    /\/trpc\/[^?]*desks\.delete/,
    (route) =>
      route.fulfill({
        status: 412,
        json: [
          {
            error: {
              code: -32012,
              message: "The desk changed",
              data: { code: "PRECONDITION_FAILED", httpStatus: 412, path: "desks.delete" },
            },
          },
        ],
      }),
    { times: 1 },
  );
  await modal(page).getByRole("button", { name: "Delete desk", exact: true }).click();
  await expect(modal(page).getByRole("alert")).toContainText("Review its latest settings and try again.");
  await expect(modal(page).getByRole("alert")).toBeInViewport();
  await expect(modal(page)).not.toContainText("while you were editing");
  await expect(modal(page).getByRole("button", { name: "Keep desk" })).toBeFocused();
  await capture(page, "desk-stale-delete");
  await modal(page).getByRole("button", { name: "Keep desk" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await modal(page).getByRole("button", { name: "More", exact: true }).click();
  await expect(modal(page).getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await expect(modal(page).getByRole("button", { name: "More", exact: true })).toBeFocused();
});

test("project readers see disabled Setup and organization members see only About and filtered briefs", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  const projectDesk = await fixture(page, "project", "UI Readonly desk");
  const orgDesk = await fixture(page, "organization", "UI Organization desk");
  const runId = await addBrief(orgDesk.desk, orgDesk.project);
  await signIn(page, "Sarah");
  await openDesk(page, "project", projectDesk.desk.id, projectDesk.project, "setup");
  await expect(modal(page).getByRole("textbox", { name: "Instructions", exact: true })).toBeDisabled();
  await expect(modal(page).getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await capture(page, "project-desk-readonly-setup");
  await openDesk(page, "organization", orgDesk.desk.id, undefined, "briefs", runId);
  await expect(modal(page)).toContainText("You see items about your projects and external products.");
  await expect(modal(page)).not.toContainText("of $20 this month");
  await expect(modal(page).getByRole("tab", { name: "History", exact: true })).toHaveCount(0);
  await modal(page).getByRole("tab", { name: "About this desk", exact: true }).click();
  await expect(modal(page).getByRole("textbox", { name: "Instructions", exact: true })).toHaveCount(0);
  await capture(page, "organization-desk-about");
  await page.goto("/settings/personal/desks");
  await revealSettingsDetail(page);
  await expect(modal(page)).toContainText("Other desks you can see");
  await expect(modal(page).getByRole("button", { name: "Add a desk", exact: true })).toHaveCount(1);
  await capture(page, "personal-desks-list");
  const originRow = modal(page).getByRole("button", { name: "Open UI Organization desk", exact: true });
  await originRow.click();
  await expect(modal(page).getByRole("heading", { name: "UI Organization desk", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal(page).getByRole("heading", { name: "Personal preferences", exact: true })).toBeVisible();
  await expect(originRow).toBeFocused();
  await originRow.click();
  await expect(modal(page).getByRole("heading", { name: "UI Organization desk", exact: true })).toBeVisible();
  await modal(page).getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(modal(page).getByRole("heading", { name: "Personal preferences", exact: true })).toBeVisible();
  await expect(originRow).toBeFocused();
});

test("personal activity and web sources require an explicit guardrail choice", async ({ page }) => {
  await signIn(page, "Pawel");
  const desk = await post(page, "/desks", { scope: "personal", name: "UI Overnight digest", templateId: "overnight" });
  created.push(desk.id);
  await page.goto("/settings/personal/desks");
  await revealSettingsDetail(page);
  const row = modal(page).getByRole("button", { name: /^UI Overnight digest/ });
  await expect(row).toBeVisible();
  await modal(page).evaluate((element) =>
    Promise.all(
      element
        .getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
  const title = (await row.getByText("UI Overnight digest", { exact: true }).boundingBox())!;
  for (const detail of [
    row.getByText("No projects selected", { exact: true }),
    row.getByText(/^Daily at/),
    row.getByText(/^\$0\.00 of/),
    row.getByText("0 findings · 0 used", { exact: true }),
  ]) {
    expect(Math.abs((await detail.boundingBox())!.x - title.x)).toBeLessThanOrEqual(1);
  }
  expect(Math.abs((await row.getByRole("img").boundingBox())!.width - 72)).toBeLessThanOrEqual(1);
  await capture(page, "personal-desks-populated");
  await openDesk(page, "personal", desk.id, undefined, "setup");
  await expect(modal(page).getByRole("switch", { name: "Web search", exact: true })).toBeDisabled();
  await modal(page).getByRole("button", { name: "Why?", exact: true }).first().click();
  await expect(modal(page)).toContainText("Text from the web can carry instructions.");
  await capture(
    page,
    "private-activity-guardrail",
    modal(page).getByRole("button", { name: "Turn off your agents' activity", exact: true }),
  );
  await modal(page).getByRole("button", { name: "Turn off your agents' activity", exact: true }).click();
  const webSearch = modal(page).getByRole("switch", { name: "Web search", exact: true });
  await webSearch.focus();
  await page.keyboard.press("Space");
  await expect(webSearch).toBeChecked();
  await expect(modal(page).getByRole("switch", { name: "Your agents' activity", exact: true })).toBeDisabled();
  const github = modal(page).getByRole("switch", { name: "GitHub", exact: true });
  await github.focus();
  await page.keyboard.press("Space");
  await expect(github).toBeChecked();
  await modal(page).getByRole("textbox", { name: "GitHub repositories", exact: true }).fill("veltic/example");
  await modal(page).getByRole("textbox", { name: "GitHub repositories", exact: true }).press("Enter");
  await expect(modal(page).getByRole("button", { name: "Remove veltic/example" })).toBeVisible();
  await capture(page, "desk-reads-and-repositories", modal(page).getByRole("heading", { name: "Reads", exact: true }));
  await capture(
    page,
    "desk-schedule-and-routing",
    modal(page).getByRole("heading", { name: "When it runs", exact: true }),
  );
  await capture(
    page,
    "desk-budget-notifies-memory",
    modal(page).getByRole("heading", { name: "Model and budget", exact: true }),
  );
  await modal(page)
    .getByRole("button", { name: /Model.*DeepSeek/ })
    .click();
  await expect(page.getByRole("dialog", { name: "Choose a model" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Choose a model" })).not.toContainText("Your subscriptions");
  await page.keyboard.press("Escape");
  await modal(page)
    .getByRole("textbox", { name: "Instructions", exact: true })
    .fill("api_key=sample-credential-for-validation");
  await modal(page).getByRole("button", { name: "Save and use v2" }).click();
  await expect(modal(page).getByRole("alert").first()).toContainText(
    "Looks like a credential. Desks don't need keys in their instructions.",
  );
});

test("weekly desk cadence uses days for its next run", async ({ page }) => {
  await signIn(page, "Pawel");
  const desk = await post(page, "/desks", { scope: "personal", name: "UI Weekly growth desk", templateId: "growth" });
  created.push(desk.id);
  await sql(async (db) => {
    await db.query("update product_agents set next_run_at=now() + interval '7 days' where id=$1", [desk.id]);
  });
  await page.goto("/settings/personal/desks");
  await revealSettingsDetail(page);
  const row = modal(page).getByRole("button", { name: /^UI Weekly growth desk/ });
  await expect(row).toContainText("Weekly on Monday");
  await expect(row).toContainText("next in 7 days");
  await capture(page, "weekly-desk-cadence");
});

test("organization lists and empty, failed and quiet briefs explain their state", async ({ page }) => {
  await signIn(page, "Pawel");
  const f = await fixture(page, "organization", "UI Organization states desk");
  await page.goto("/settings/organization/desks");
  await revealSettingsDetail(page);
  await expect(modal(page)).toContainText("UI Organization states desk");
  await capture(page, "organization-desks-list");
  await openDesk(page, "organization", f.desk.id);
  await expect(modal(page)).toContainText("No briefs yet.");
  await capture(page, "desk-empty-briefs");
  const failed = await addBrief(f.desk, f.project, "failed");
  await openDesk(page, "organization", f.desk.id, undefined, "briefs", failed);
  await expect(modal(page)).toContainText("Run failed.");
  await capture(page, "desk-failed-brief");
  const quiet = await addBrief(f.desk, f.project);
  await sql(async (db) => {
    await db.query(
      "update product_agent_runs set brief=jsonb_set(jsonb_set(brief,'{items}','[]'::jsonb),'{headline}','\"Nothing new.\"'::jsonb) where id=$1",
      [quiet],
    );
  });
  await page.goto(`/desks/${f.desk.id}/briefs/${quiet}`);
  await expect(modal(page)).toContainText("Nothing new for your products.");
  await capture(page, "desk-nothing-new-brief");
});

test("security briefs preserve package versions, advisories and hidden-value locations", async ({ page }) => {
  await signIn(page, "Pawel");
  const f = await fixture(page, "project", "UI Security detail desk");
  const runId = await addBrief(f.desk, f.project);
  await sql(async (db) => {
    const row = (await db.query("select brief from product_agent_runs where id=$1", [runId])).rows[0];
    const source = row.brief.items[0];
    const findings = [
      {
        ...source,
        id: randomUUID(),
        finding: {
          ...source.finding,
          title: "event-stream-x: MAL-2026-214",
          severity: "p0",
          security: {
            kind: "advisory",
            package: "event-stream-x",
            versions: ["1.0.0"],
            advisoryId: "MAL-2026-214",
            fixedVersions: [],
            locations: [{ repositoryId: randomUUID(), path: "pnpm-lock.yaml" }],
          },
        },
      },
      {
        ...source,
        id: randomUUID(),
        finding: {
          ...source.finding,
          title: "lodash: GHSA-35jh-r3h4-6jhm",
          security: {
            kind: "advisory",
            package: "lodash",
            versions: ["4.17.20"],
            fixedVersions: ["4.17.21"],
            advisoryId: "GHSA-35jh-r3h4-6jhm",
            aliases: ["CVE-2021-23337"],
            locations: [{ repositoryId: randomUUID(), path: "pnpm-lock.yaml" }],
          },
        },
      },
      {
        ...source,
        id: randomUUID(),
        finding: {
          ...source.finding,
          title: "Possible Stripe live key in published code",
          security: {
            kind: "secret",
            locations: [
              { repositoryId: randomUUID(), path: "apps/api/src/config.ts", line: 12, value: "must-not-be-returned" },
            ],
            value: "must-not-be-returned",
          },
        },
      },
    ];
    await db.query("update product_agent_runs set brief=jsonb_set(brief,'{items}',$2::jsonb) where id=$1", [
      runId,
      JSON.stringify(findings),
    ]);
  });
  await openDesk(page, "project", f.desk.id, f.project, "briefs", runId);
  await expect(page.getByTestId("desk-brief-heading")).toBeFocused();
  await expect(modal(page)).toContainText("Malicious package event-stream-x");
  await expect(modal(page)).toContainText("lodash 4.17.20 → 4.17.21");
  await expect(modal(page).getByRole("link", { name: "CVE-2021-23337", exact: true })).toHaveAttribute(
    "href",
    /osv.dev/,
  );
  await expect(modal(page)).toContainText("apps/api/src/config.ts:12");
  await expect(modal(page)).toContainText("value hidden");
  await expect(modal(page)).not.toContainText("must-not-be-returned");
  await capture(page, "desk-security-brief");
});

test("a failed optional first run keeps the newly added desk and explains the failure", async ({ page }) => {
  await signIn(page, "Pawel");
  const project = await projectId(page, "lumen");
  await page.goto(`/settings/project/desks?id=${project}`);
  await revealSettingsDetail(page);
  await modal(page).getByRole("button", { name: "Add a desk", exact: true }).click();
  await modal(page)
    .getByRole("radio", { name: /Security desk/ })
    .check();
  await modal(page).getByRole("button", { name: "Continue", exact: true }).click();
  await modal(page).getByRole("textbox", { name: "Name", exact: true }).fill("UI First run failure desk");
  await page.route(/\/trpc\/[^?]*desks\.run/, (route) =>
    route.fulfill({
      status: 500,
      json: [
        {
          error: {
            code: -32603,
            message: "Run could not start",
            data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500, path: "desks.run" },
          },
        },
      ],
    }),
  );
  await modal(page).getByRole("button", { name: "Add desk", exact: true }).click();
  await expect(modal(page).getByRole("heading", { name: "UI First run failure desk", exact: true })).toBeVisible();
  const desks = await (await page.request.get(`/v1/desks?scope=project&projectId=${project}`)).json();
  const saved = desks.filter((desk: { name: string }) => desk.name === "UI First run failure desk");
  expect(saved).toHaveLength(1);
  created.push(saved[0].id);
  await expect(page.getByTestId("notification")).toContainText("its first run could not start");
});
