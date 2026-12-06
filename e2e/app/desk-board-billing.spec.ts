import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";
import { revealSettingsDetail, projectId, setPrefs, signIn } from "./helpers.ts";

const desks: string[] = [];
const destination = "/tmp/veltic-ui/ui-desks";
const dialog = (page: Page) => page.getByRole("dialog");

async function sql<T>(action: (db: pg.Client) => Promise<T>) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await action(db);
  } finally {
    await db.end();
  }
}
async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(`/v1${path}`, {
    headers: { "idempotency-key": randomUUID() },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function fixture(page: Page) {
  const project = await projectId(page, "lumen");
  const desk = await post(page, "/desks", { scope: "organization", name: "Security desk", templateId: "security" });
  const personal = await post(page, "/desks", {
    scope: "personal",
    name: "Private overnight fixture",
    templateId: "overnight",
  });
  desks.push(desk.id, personal.id);
  const runId = randomUUID(),
    suggestionId = randomUUID();
  const finding = {
    fingerprint: `desk-board:${runId}`,
    title: "Malicious package event-stream-x",
    problem: "This dependency can read environment variables. Remove it before the next release.",
    evidence: [
      { kind: "code", path: "pnpm-lock.yaml:214", note: "event-stream-x 1.0.0 · MAL-2026-214 · value hidden" },
    ],
    severity: "p0",
    confidence: 1,
    proposedChange: "Remove event-stream-x and reinstall dependencies.",
    predictedMetric: "The malicious package is absent from the published lockfile.",
  };
  await sql(async (db) => {
    const account = (await db.query("select account_id, settings from product_agents where id = $1", [desk.id]))
      .rows[0]!;
    const brief = {
      runId,
      deskId: desk.id,
      deskName: desk.name,
      versionId: desk.activeVersionId,
      draft: false,
      label: "Scheduled",
      headline: "One urgent finding needs a fix in Lumen.",
      items: [
        {
          id: randomUUID(),
          finding,
          product: { projectId: project, name: "Lumen" },
          destination: "suggestions",
          suggestionId,
          change: "new",
        },
      ],
      omitted: 0,
      checked: [
        {
          projectId: project,
          product: "Lumen",
          summary: "214 dependencies checked in pnpm-lock.yaml",
          sourcesCount: 1,
        },
      ],
      costUsd: 0.21,
      sourcesCount: 1,
      createdAt: new Date().toISOString(),
    };
    await db.query(
      "insert into product_agent_runs (id, account_id, agent_id, version_id, scheduled_for, status, cost_usd, settings, brief, completed_at) values ($1, $2, $3, $4, now(), 'succeeded', 0.21, $5, $6, now())",
      [runId, account.account_id, desk.id, desk.activeVersionId, account.settings, brief],
    );
    await db.query(
      "insert into product_suggestions (id, account_id, project_id, agent_id, fingerprint, title, problem, evidence, severity, confidence, proposed_change, predicted_metric) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
      [
        suggestionId,
        account.account_id,
        project,
        desk.id,
        finding.fingerprint,
        finding.title,
        finding.problem,
        JSON.stringify(finding.evidence),
        finding.severity,
        finding.confidence,
        finding.proposedChange,
        finding.predictedMetric,
      ],
    );
    await db.query(
      "insert into product_agent_runs (account_id, agent_id, version_id, scheduled_for, status, cost_usd, settings, completed_at) select account_id, id, active_version_id, now(), 'succeeded', 0.12, settings, now() from product_agents where id = $1",
      [personal.id],
    );
  });
  return { project, desk, runId, finding };
}
async function openBoard(page: Page, project: string) {
  await page.goto(`/projects/${project}`);
  await expect(page.getByRole("heading", { name: "Board", exact: true })).toBeVisible();
  if ((page.viewportSize()?.width ?? 1440) < 761) {
    await page
      .getByRole("navigation", { name: "Board lanes" })
      .getByRole("button", { name: /^Suggested/ })
      .click();
    return;
  }
  const toggle = page.getByRole("button", { name: /(?:Expand|Collapse) Suggested/ });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
}
async function screenshot(page: Page, surface: string, width: number, theme: string) {
  await mkdir(destination, { recursive: true });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const modal of await dialog(page).all())
    expect(await modal.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: `${destination}/${surface}-${width}-${theme}.png`, animations: "disabled" });
}
test.afterEach(async () => {
  if (!desks.length) return;
  const ids = desks.splice(0);
  await sql(async (db) => {
    await db.query("update product_suggestions set task_id = null where agent_id = any($1::uuid[])", [ids]);
    await db.query("delete from tasks where extras->>'deskId' = any($1::text[])", [ids]);
    await db.query("delete from product_agents where id = any($1::uuid[])", [ids]);
  });
});

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const) {
    test(`desk board attribution and billing at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await signIn(page, "Pawel");
      const me = await (await page.request.get("/v1/me")).json();
      await setPrefs(page, { appearance: { ...me.prefs.appearance, theme } });
      const data = await fixture(page);
      await openBoard(page, data.project);
      const card = page.getByRole("article", { name: `Suggestion: ${data.finding.title}` });
      await expect(card).toContainText("Security · Larkspur · high");
      await card.scrollIntoViewIfNeeded();
      await screenshot(page, "board-desk-suggestion", width, theme);
      await card.getByRole("button", { name: data.finding.title, exact: true }).click();
      await expect(dialog(page).getByRole("button", { name: /^From Security desk · Larkspur/ })).toBeVisible();
      await screenshot(page, "desk-suggestion-dialog", width, theme);
      await dialog(page)
        .getByRole("button", { name: /^From Security desk · Larkspur/ })
        .click();
      await expect(dialog(page).getByRole("tab", { name: "Briefs", exact: true })).toBeVisible();
      await expect(dialog(page)).toContainText(data.finding.title);
      await openBoard(page, data.project);
      await card.getByRole("button", { name: data.finding.title, exact: true }).click();
      await dialog(page).getByRole("button", { name: "Accept", exact: true }).click();
      await expect(page.getByTestId("notification")).toContainText("created");
      if (width === 390)
        await page
          .getByRole("navigation", { name: "Board lanes" })
          .getByRole("button", { name: "To do", exact: true })
          .click();
      const task = page
        .getByRole("article")
        .filter({ has: page.getByRole("button", { name: data.finding.title, exact: true }) });
      await expect(task).toContainText("Urgent");
      await task.scrollIntoViewIfNeeded();
      await screenshot(page, "board-desk-task", width, theme);
      await task.getByRole("button", { name: data.finding.title, exact: true }).click();
      await expect(dialog(page).getByRole("button", { name: /^From Security desk ·/ })).toBeVisible();
      await screenshot(page, "desk-task-origin", width, theme);
      await page.goto("/settings/organization/billing");
      await revealSettingsDetail(page);
      await page.getByRole("radiogroup", { name: "Spend by" }).getByText("Desks", { exact: true }).click();
      await expect(dialog(page)).toContainText("By desk · totals only");
      await expect(dialog(page)).toContainText("Security desk");
      await expect(dialog(page)).not.toContainText("Private overnight fixture");
      await page.getByRole("heading", { name: "This month", exact: true }).evaluate((element) => {
        element.scrollIntoView({ block: "start", behavior: "instant" });
      });
      await screenshot(page, "billing-desks", width, theme);
    });
  }

test("viewers can open desk-attributed evidence without accepting or seeing billing", async ({ page }) => {
  await signIn(page, "Pawel");
  const data = await fixture(page);
  const signedIn = await page.request.post("/api/auth/sign-in/email", {
    headers: { origin: WEB },
    data: { email: "viewer@example.com", password: "veltic-dev-password" },
  });
  expect(signedIn.ok()).toBe(true);
  await openBoard(page, data.project);
  await page
    .getByRole("article", { name: `Suggestion: ${data.finding.title}` })
    .getByRole("button", { name: data.finding.title, exact: true })
    .click();
  await expect(dialog(page).getByRole("button", { name: /^From Security desk · Larkspur/ })).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Accept", exact: true })).toHaveCount(0);
  await expect(dialog(page)).toContainText("Members can accept or reject suggestions.");
  await page.goto("/settings/organization/billing");
  await revealSettingsDetail(page);
  await expect(dialog(page)).toContainText("Billing is managed by the organization Owner and Billing role.");
  await expect(page.getByRole("radiogroup", { name: "Spend by" })).toHaveCount(0);
});
