import { mkdir, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { projectId, setPrefs, signIn } from "./helpers.ts";

const directory = "/tmp/veltic-ui/settings-nav";
async function sql<T>(fn: (db: pg.Client) => Promise<T>) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
async function hold(project: string, held: boolean) {
  await sql((db) =>
    db.query(
      "update jobs set run_at = now() + $2::interval where kind = 'projects.import' and status = 'pending' and payload->>'projectId' = $1",
      [project, held ? "1 hour" : "-1 second"],
    ),
  );
}
async function failImport(project: string) {
  await sql(async (db) => {
    await db.query("begin");
    await db.query(
      `update project_imports set progress = jsonb_set(jsonb_set(progress, '{status}', '"failed"'), '{steps}', '[{"id":"connect","status":"succeeded","error":null},{"id":"copy","status":"failed","error":"GitHub could not finish copying this repository. Try again."},{"id":"prepare","status":"pending","error":null}]') where project_id = $1`,
      [project],
    );
    await db.query(
      "update projects set settings = jsonb_set(settings, '{imports}', (select jsonb_object_agg(repository_id::text, progress) from project_imports where project_id = $1)) where id = $1",
      [project],
    );
    await db.query("commit");
  });
}
async function removeProject(page: Page, id: string) {
  const rows = await (await page.request.get("/v1/projects")).json();
  const project = rows.find((p: { id: string }) => p.id === id);
  if (!project) return;
  const response = await page.request.post(`/v1/projects/${id}/delete`, {
    headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(project.revision) },
    data: { confirmation: project.name },
  });
  expect(response.ok(), await response.text()).toBe(true);
}
async function slowImport(page: Page, shot?: () => Promise<void>) {
  let created = "";
  let requests = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/trpc/projects.create*", async (route) => {
    requests++;
    const response = await route.fetch();
    const json = await response.json();
    const result = Array.isArray(json) ? json[0] : json;
    created = result.result.data.json?.project?.id ?? result.result.data.project.id;
    await hold(created, true);
    await released;
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByText("Bring a repository", { exact: true }).click();
  await dialog.getByLabel("GitHub repository", { exact: true }).fill("Larkspur/siftly");
  await dialog.getByLabel("Project name", { exact: true }).fill("Siftly");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  const pending = dialog.getByRole("button", { name: "Creating Siftly…", exact: true });
  await expect(pending).toBeVisible();
  await expect(pending).toBeDisabled();
  await expect(dialog.getByLabel("Project name", { exact: true })).toBeDisabled();
  await page.keyboard.press("Control+Enter");
  await expect.poll(() => created).not.toBe("");
  expect(requests).toBe(1);
  if (shot) await shot();
  release();
  await expect(page).toHaveURL(`/projects/${created}`);
  await expect(page.getByRole("region", { name: "Importing Larkspur/siftly", exact: true })).toBeVisible();
  await page.unroute("**/trpc/projects.create*");
  return created;
}

test("slow repository import shows immediate pending feedback, durable progress, retry and completion", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signIn(page, "Sarah");
  const id = await slowImport(page);
  try {
    const progress = page.getByRole("region", { name: "Importing Larkspur/siftly", exact: true });
    await expect(progress).toContainText("Connecting to GitHub");
    await expect(page.getByRole("region", { name: "Project Kanban board" })).toHaveCount(0);
    await page.reload();
    await expect(progress).toBeVisible();
    await page
      .getByRole("button", { name: /Siftly/ })
      .first()
      .click();
    await expect(page.getByRole("dialog", { name: "Switch project" })).toContainText("Importing…");
    await page.keyboard.press("Escape");
    await page.goto("/");
    await expect(page.getByRole("link").and(page.locator(`[href="/projects/${id}"]`))).toContainText("Importing…");
    await page.goto(`/projects/${id}`);
    await failImport(id);
    await expect(progress).toContainText("GitHub could not finish copying this repository. Try again.");
    await progress.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(progress).not.toContainText("GitHub could not finish copying");
    await hold(id, false);
    await expect(page.getByRole("region", { name: "Next steps", exact: true })).toContainText(
      "Larkspur/siftly is ready in Veltic.",
      { timeout: 20_000 },
    );
    await expect(page.getByRole("region", { name: "Project Kanban board" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("region", { name: "Next steps", exact: true })).toBeVisible();
  } finally {
    await removeProject(page, id);
  }
});

test("settings and import screenshot matrix", async ({ page }) => {
  test.skip(process.env.SETTINGS_NAV_SHOTS !== "1", "Run SETTINGS_NAV_SHOTS=1 to capture the review matrix.");
  test.setTimeout(180_000);
  await mkdir(directory, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const files: string[] = [];
  for (const theme of ["light", "dark"]) {
    await setPrefs(page, { appearance: { theme } });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const shot = async (name: string) => {
        const file = `${name}-${width}-${theme}.png`;
        await page.evaluate(() => document.fonts.ready);
        await page.mouse.move(0, 0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        for (const dialog of await page.getByRole("dialog").all())
          expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({ path: `${directory}/${file}`, animations: "disabled" });
        files.push(file);
      };
      for (const [scope, section, label] of [
        ["organization", "general", "General"],
        ["project", "defaults", "Agent defaults"],
        ["personal", "appearance", "Appearance"],
      ]) {
        await page.goto(`/settings/${scope}/${section}${scope === "project" ? `?id=${lumen}` : ""}`);
        const nav = page.getByRole("navigation", { name: "Settings sections" });
        await expect(nav).toBeVisible();
        if (width === 390) {
          expect((await page.getByRole("dialog").boundingBox())!.height).toBe(844);
          expect((await page.getByRole("dialog").boundingBox())!.y).toBe(0);
          await shot(`${scope}-phone-list`);
          await nav.getByRole("button", { name: label, exact: true }).click();
        }
        await expect(page.getByRole("heading", { name: label, exact: true }).first()).toBeVisible();
        await shot(`${scope}-section`);
      }
      await page.goto(`/settings/project/general?id=${lumen}`);
      await page.getByRole("searchbox", { name: "Search settings" }).fill("secret");
      await expect(
        page
          .getByRole("navigation", { name: "Settings sections" })
          .getByRole("button", { name: "Secrets", exact: true }),
      ).toHaveCount(3);
      await shot("search-results");
      await page.goto("/");
      const imported = await slowImport(page, () => shot("import-pending"));
      try {
        await hold(imported, false);
        await expect(page.getByRole("region", { name: "Importing Larkspur/siftly", exact: true })).toContainText(
          "Copying history · 128 commits",
          { timeout: 20_000 },
        );
        await hold(imported, true);
        await shot("import-progress");
        await failImport(imported);
        await expect(page.getByRole("alert")).toContainText("GitHub could not finish copying");
        await shot("import-failure");
        await page.getByRole("button", { name: "Try again", exact: true }).click();
        await hold(imported, false);
        await expect(page.getByRole("region", { name: "Next steps", exact: true })).toBeVisible({ timeout: 20_000 });
        await shot("import-done");
      } finally {
        await removeProject(page, imported);
      }
    }
  }
  await setPrefs(page, { appearance: { theme: "dark" } });
  await writeFile(
    `${directory}/index.md`,
    `# Settings navigation and project import\n\nSeeded app in mock mode. Desktop 1440x900 and phone 390x844, both themes. Import uses a held durable mock job; failure is a persisted provider-failure fixture, followed by the real retry operation and completion jobs.\n\n${files.map((file) => `- [${file}](${file})`).join("\n")}\n`,
  );
});
