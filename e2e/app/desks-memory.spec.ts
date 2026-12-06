import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { projectId, setPrefs, signIn } from "./helpers.ts";

test.use({ reducedMotion: "reduce" });

const deskName = "Memory counts desk";
const newTitles = [
  "Keep checkout visible on phones",
  "Label the newsletter consent box",
  "Explain CSV export progress",
];
const repeatedTitle = "An earlier finding still needs attention";
let deskId: string | undefined;
let serviceUserId: string | undefined;
let state:
  | {
      accountId: string;
      prefs?: { prefs: object; revision: number; updated_at: Date };
      read?: { read_through: Date | null; revision: number };
    }
  | undefined;

async function sql<T>(fn: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function fixture(page: Page) {
  const project = await projectId(page, "lumen");
  const templates = await (await page.request.get("/v1/desks/templates")).json();
  const definition = {
    ...templates.find((template: { id: string }) => template.id === "market").definition,
    triggers: [],
    coverage: { allProjects: false, projectIds: [project], externalProducts: [] },
    routing: { to: "brief", maxItems: 5, rules: [] },
  };
  const response = await page.request.post("/v1/desks", {
    headers: { "idempotency-key": randomUUID() },
    data: { scope: "project", projectId: project, name: deskName, templateId: "market", definition },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const desk = await response.json();
  deskId = desk.id;
  await sql(async (db) => {
    const row = (await db.query("select account_id, service_user_id from product_agents where id=$1", [desk.id]))
      .rows[0];
    serviceUserId = row.service_user_id;
    state = {
      accountId: row.account_id,
      prefs: (
        await db.query(
          "select prefs,revision,updated_at from user_prefs where account_id=$1 and user_id='user_pawel'",
          [row.account_id],
        )
      ).rows[0],
      read: (
        await db.query(
          "select read_through,revision from desk_read_states where account_id=$1 and owner_user_id='user_pawel'",
          [row.account_id],
        )
      ).rows[0],
    };
    await db.query("delete from desk_read_states where account_id=$1 and owner_user_id='user_pawel'", [row.account_id]);
    const runId = randomUUID();
    const finding = (title: string, fingerprint = randomUUID()) => ({
      fingerprint,
      title,
      severity: "p2",
      problem: "A verified finding needs attention.",
      evidence: [{ kind: "url", url: "https://example.com/research", note: "Published source" }],
      confidence: 0.95,
      proposedChange: "Review the finding.",
      predictedMetric: "The reported problem is resolved.",
    });
    const fresh = newTitles.map((title) => finding(title));
    const repeated = finding(repeatedTitle);
    const brief = {
      runId,
      deskId: desk.id,
      deskName,
      versionId: desk.activeVersionId,
      draft: false,
      label: "Brief",
      headline: "Three new findings need a look.",
      newCount: 3,
      stillOpenCount: 5,
      items: [
        ...fresh.map((candidate) => ({ finding: candidate, change: "new" })),
        { finding: repeated, change: "repeated" },
      ].map((item) => ({
        id: randomUUID(),
        ...item,
        product: { projectId: project, name: "Lumen" },
        destination: "brief",
      })),
      omitted: 0,
      checked: [{ projectId: project, product: "Lumen", summary: "Reviewed the published product.", sourcesCount: 1 }],
      costUsd: 0,
      sourcesCount: 1,
      createdAt: new Date().toISOString(),
    };
    await db.query(
      "insert into product_agent_runs (id,account_id,project_id,agent_id,version_id,scheduled_for,status,settings,brief,completed_at) select $1,account_id,project_id,id,active_version_id,now(),'succeeded',settings,$2,now() from product_agents where id=$3",
      [runId, JSON.stringify(brief), desk.id],
    );
    const memories = [
      ...fresh.map((candidate) => ({ finding: candidate, kind: "reported" })),
      { finding: repeated, kind: "reported" },
      ...Array.from({ length: 4 }, (_, index) => ({
        finding: finding(`Earlier open finding ${index + 2}`),
        kind: "reported",
      })),
      { finding: finding("An intentionally dismissed finding"), kind: "dismissed" },
      { finding: finding("A finding that was already resolved"), kind: "resolved" },
    ];
    const embedding = [1, ...Array<number>(767).fill(0)];
    for (const item of memories)
      await db.query(
        "insert into desk_memory (account_id,desk_id,scope,project_id,product_key,kind,title,summary,fingerprint,embedding,severity,first_seen,last_seen) values ($1,$2,'project',$3::uuid,$3::text,$4,$5,$6,$7,$8,'p2',now()-interval '1 day',now()-interval '1 day')",
        [
          row.account_id,
          desk.id,
          project,
          item.kind,
          item.finding.title,
          item.finding.problem,
          item.finding.fingerprint,
          embedding,
        ],
      );
  });
  await setPrefs(page, { layout: { home: ["brief", "needs", "today", "ask", "resume"] } });
}

test.afterEach(async () => {
  await sql(async (db) => {
    if (deskId) await db.query("delete from product_agents where id=$1", [deskId]);
    if (serviceUserId) await db.query('delete from "user" where id=$1', [serviceUserId]);
    if (state) {
      await db.query("delete from desk_read_states where account_id=$1 and owner_user_id='user_pawel'", [
        state.accountId,
      ]);
      if (state.read)
        await db.query(
          "insert into desk_read_states (account_id,owner_user_id,read_through,revision) values ($1,'user_pawel',$2,$3)",
          [state.accountId, state.read.read_through, state.read.revision],
        );
      if (state.prefs)
        await db.query(
          "update user_prefs set prefs=$2,revision=$3,updated_at=$4 where account_id=$1 and user_id='user_pawel'",
          [state.accountId, state.prefs.prefs, state.prefs.revision, state.prefs.updated_at],
        );
      else await db.query("delete from user_prefs where account_id=$1 and user_id='user_pawel'", [state.accountId]);
    }
  });
  deskId = undefined;
  serviceUserId = undefined;
  state = undefined;
});

test("Morning brief shows new and still-open counts without listing repeated findings", async ({ page }) => {
  await signIn(page, "Pawel");
  await fixture(page);
  await mkdir("/tmp/veltic-ui", { recursive: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/");
    const brief = page.getByRole("region", { name: "Morning brief", exact: true });
    await expect(brief.getByText(`${deskName} · 3 new · 5 still open`, { exact: true })).toBeVisible();
    for (const title of newTitles) await expect(brief.getByRole("article", { name: title, exact: true })).toBeVisible();
    await expect(brief.getByRole("article", { name: repeatedTitle, exact: true })).toHaveCount(0);
    await expect(brief.getByText("Earlier open finding 2", { exact: true })).toHaveCount(0);
    await brief.scrollIntoViewIfNeeded();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({
      path: width === 390 ? "/tmp/veltic-ui/desks-memory-counts.png" : "/tmp/veltic-ui/desks-memory-counts-desktop.png",
      animations: "disabled",
    });
    const openCount = brief.getByRole("button", { name: `5 still open from ${deskName}`, exact: true });
    if (width === 390) expect((await openCount.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await openCount.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: deskName, exact: true })).toBeVisible();
    await expect(dialog.getByRole("tab", { name: "Briefs", exact: true })).toHaveAttribute("aria-selected", "true");
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
  }
});
