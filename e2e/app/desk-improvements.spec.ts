import { setThemeInstant } from "./helpers.ts";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { projectId, setPrefs, signIn } from "./helpers.ts";

const directory = "/tmp/veltic-ui/polish-pass/improve-desk";
test.use({ reducedMotion: "reduce" });
test.setTimeout(90_000);
async function createFixture(page: Page) {
  const project = await projectId(page, "lumen");
  const templates = await (await page.request.get("/v1/desks/templates")).json();
  const definition = {
    ...templates.find((t: { id: string }) => t.id === "market").definition,
    tools: ["fetch", "board_read"],
    triggers: [],
    coverage: { allProjects: false, projectIds: [project], externalProducts: [] },
    sources: { queries: [], urls: ["https://example.com/feedback"], githubRepositories: [] },
  };
  const res = await page.request.post("/v1/desks", {
    headers: { "idempotency-key": randomUUID() },
    data: { scope: "project", projectId: project, name: "Improve Market desk", templateId: "market", definition },
  });
  expect(res.ok(), await res.text()).toBe(true);
  const desk = await res.json();
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    const parent = (await db.query("select account_id from product_agents where id=$1", [desk.id])).rows[0];
    const runId = randomUUID(),
      findingId = randomUUID(),
      at = new Date().toISOString();
    const finding = {
      fingerprint: `improvement-ui:${runId}`,
      title: "Make the next setup step clear",
      problem: "New builders ask what happens after setup.",
      evidence: [
        {
          kind: "quote",
          url: "https://example.com/feedback",
          quote: "What happens next?",
          note: "Saved customer feedback",
        },
      ],
      severity: "p2",
      confidence: 0.9,
      proposedChange: "Show the next step beside the setup result.",
      predictedMetric: "More builders complete their first project.",
    };
    const brief = {
      runId,
      deskId: desk.id,
      deskName: desk.name,
      versionId: desk.activeVersionId,
      draft: false,
      label: "Brief",
      headline: "One setup finding.",
      items: [
        { id: findingId, finding, product: { projectId: project, name: "Lumen" }, destination: "brief", change: "new" },
      ],
      omitted: 0,
      checked: [{ projectId: project, product: "Lumen", summary: "Checked saved customer feedback.", sourcesCount: 1 }],
      costUsd: 0.01,
      sourcesCount: 1,
      createdAt: at,
    };
    const inputs = [
      {
        kind: "fetched_page",
        key: "https://example.com/feedback",
        product: "Lumen",
        projectId: project,
        data: { url: "https://example.com/feedback", text: "What happens next?", status: 200, fetchedAt: at },
      },
    ];
    await db.query(
      "insert into product_agent_runs (id, account_id, project_id, agent_id, version_id, scheduled_for, settings, status, reserved_usd, cost_usd, inputs, brief, completed_at) values ($9,$1,$2,$3,$4,$5,$6,'succeeded',0.5,0.01,$7,$8,$5)",
      [
        parent.account_id,
        project,
        desk.id,
        desk.activeVersionId,
        at,
        JSON.stringify(definition.settings),
        JSON.stringify(inputs),
        JSON.stringify(brief),
        runId,
      ],
    );
  } finally {
    await db.end();
  }
  return { desk, project };
}
async function openDesk(page: Page, deskId: string, project: string) {
  await page.goto(`/settings/project/desks?id=${project}&desk=${deskId}`);
  await expect(page.locator("#dialog").getByRole("tab", { name: "Briefs", exact: true })).toBeVisible();
}
async function openImprovement(page: Page) {
  const modal = page.locator("#dialog");
  if ((page.viewportSize()?.width ?? 1440) < 700)
    await modal.getByRole("button", { name: "More", exact: true }).click();
  await modal.getByRole("button", { name: "Improve this desk", exact: true }).click();
  await expect(modal.getByRole("heading", { name: "Improve this desk", exact: true })).toBeFocused();
  await expect(modal.getByRole("button", { name: /^Approve as v/ })).toBeVisible();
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
      if (anchor) await anchor.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const modal = page.locator("#dialog");
      expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (width === 390) {
        await expect.poll(async () => Math.round((await modal.boundingBox())!.y)).toBe(0);
        const box = await modal.boundingBox();
        expect(Math.round(box!.height)).toBe(844);
        await expect(
          modal
            .getByRole("button", { name: /^Approve as v/ })
            .or(modal.getByRole("button", { name: "Dismiss proposal", exact: true }))
            .or(modal.getByRole("button", { name: "Done", exact: true })),
        ).toBeInViewport();
      }
      await page.screenshot({ animations: "disabled", path: `${directory}/${name}-${width}-${theme}.png` });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("desk improvement sheet, evidence, diff, draft comparison, edit and approval", async ({ page }) => {
  await signIn(page, "Pawel");
  const { desk, project } = await createFixture(page);
  await openDesk(page, desk.id, project);
  await openImprovement(page);
  const modal = page.locator("#dialog");
  await expect(modal.getByTestId("desk-proposal-diff")).toBeVisible();
  await expect(modal.getByRole("link", { name: /^Brief ·/ })).toHaveAttribute("href", /view=briefs.*run=/);
  await expect(modal.getByText("Make each brief easier to act on and reduce repeated findings.")).toBeVisible();
  await expect(modal.getByRole("switch", { name: "Propose improvements weekly" })).not.toBeChecked();
  await page.keyboard.press("Tab");
  await expect(modal.getByRole("link", { name: /^Brief ·/ })).toBeFocused();
  await page.setViewportSize({ width: 320, height: 844 });
  await expect.poll(() => modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(modal.getByRole("button", { name: /^Approve as v/ })).toBeInViewport();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addScriptTag({ path: "../apps/api/src/domains/product/vendor/axe-core-4.10.3/axe.min.js.txt" });
  for (const theme of ["light", "dark"]) {
    await setThemeInstant(page, theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const violations = await page.evaluate(async () => {
      const audit = (
        window as unknown as {
          axe: {
            run: (
              context: Element,
              options: object,
            ) => Promise<{ violations: Array<{ id: string; nodes: Array<{ html: string }> }> }>;
          };
        }
      ).axe;
      return (
        await audit.run(document.querySelector(".desk-improvements")!, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] },
        })
      ).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) }));
    });
    expect(violations).toEqual([]);
  }
  await capture(page, "proposal-review");
  await modal.getByRole("button", { name: "Try it", exact: true }).click();
  await expect(modal.getByRole("heading", { name: "Same inputs, two definitions" })).toBeVisible();
  await expect(
    modal.getByText("Next step: Show the next step beside the setup result.", { exact: false }),
  ).toBeVisible();
  await modal.getByRole("heading", { name: "Same inputs, two definitions" }).scrollIntoViewIfNeeded();
  await capture(page, "draft-comparison", modal.getByRole("heading", { name: "Same inputs, two definitions" }));
  await modal.getByRole("button", { name: "Edit", exact: true }).click();
  await modal
    .getByRole("textbox", { name: "Proposed instructions", exact: true })
    .fill("Check each reported finding against previous decisions and give one concrete next step.");
  await expect(
    modal.getByText("You edited the proposal after this trial. Try it again to compare the latest changes.", {
      exact: true,
    }),
  ).toBeVisible();
  await modal.getByRole("heading", { name: "Edit before approving" }).scrollIntoViewIfNeeded();
  await capture(page, "proposal-edit", modal.getByRole("heading", { name: "Edit before approving" }));
  await modal.getByRole("button", { name: /^Approve as v/ }).click();
  await expect(modal.getByRole("tab", { name: "History", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(modal.getByText("Proposed by the desk, approved by Pawel", { exact: true })).toBeVisible();
  await expect(
    modal
      .getByText("Draft trial of a desk proposal", { exact: true })
      .locator("..")
      .getByText("Draft", { exact: true }),
  ).toBeVisible();
  await capture(page, "approved-history");
  await modal.getByRole("button", { name: "View proposal", exact: true }).first().click();
  await expect(modal.getByText("Approved by Pawel.", { exact: true })).toBeVisible();
  await expect(modal.getByTestId("desk-proposal-diff")).toContainText(
    "Check each reported finding against previous decisions",
  );
  await capture(page, "approved-proposal");
});

test("phone improvement sheet dismisses with a reason and readers have no approval action", async ({
  page,
  browser,
}) => {
  await signIn(page, "Pawel");
  const { desk, project } = await createFixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openDesk(page, desk.id, project);
  await openImprovement(page);
  const modal = page.locator("#dialog");
  await modal.getByRole("button", { name: "Dismiss", exact: true }).click();
  await modal
    .getByRole("textbox", { name: "Why dismiss this proposal? (optional)" })
    .fill("Keep the current definition until the next launch.");
  await capture(
    page,
    "proposal-dismiss",
    modal.getByRole("textbox", { name: "Why dismiss this proposal? (optional)" }),
  );
  await modal.getByRole("button", { name: "Dismiss proposal", exact: true }).click();
  await expect(
    modal.getByText("Dismissed: Keep the current definition until the next launch.", { exact: true }),
  ).toBeVisible();
  const context = await browser.newContext();
  const reader = await context.newPage();
  await signIn(reader, "Sarah");
  await openDesk(reader, desk.id, project);
  await expect(reader.locator("#dialog").getByRole("button", { name: "Improve this desk", exact: true })).toHaveCount(
    0,
  );
  await expect(reader.locator("#dialog").getByRole("button", { name: /^Approve as v/ })).toHaveCount(0);
  await context.close();
});
