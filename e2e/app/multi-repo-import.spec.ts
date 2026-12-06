import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { signIn } from "./helpers.ts";

const TIMEOUT = { timeout: 20_000 };
const destination = "/tmp/veltic-ui/multi-repo";
const createdProjects = new Set<string>();
type ImportedProject = { id: string; imports: Array<{ repositoryId: string; status: string; attempt: number }> };
type ImportedRepository = { id: string; name: string; slug: string; github: string; sha: string };

async function database<T>(fn: (db: pg.Client) => Promise<T>) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

async function availableRepositories(page: Page) {
  await page.route(
    (url) => url.pathname.startsWith("/trpc/") && url.pathname.includes("githubApp.repositories"),
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const entry of Array.isArray(body) ? body : [body]) {
        if (!entry.result?.data || !("connected" in entry.result.data)) continue;
        entry.result.data = {
          connected: true,
          repositories: ["siftly", "siftly-web", ...Array.from({ length: 11 }, (_, i) => `service-${i + 1}`)].map(
            (name, i) => ({
              id: i + 9000,
              installationId: "4242",
              fullName: `Larkspur/${name}`,
              name,
              owner: "Larkspur",
              private: true,
              defaultBranch: "main",
            }),
          ),
          manageUrls: [{ githubAccount: "Larkspur", url: "https://github.com/settings/installations/4242" }],
        };
      }
      await route.fulfill({ response, json: body });
    },
  );
}

async function openNewProject(page: Page) {
  await availableRepositories(page);
  await signIn(page, "Sarah");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New project", exact: true });
  await dialog.getByText("Bring a repository", { exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Repositories Veltic can reach on GitHub" })).toBeVisible();
  return dialog;
}

const repository = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: new RegExp(`Larkspur/${name}(?:\\s|$)`) });

async function currentProject(page: Page, id: string): Promise<ImportedProject> {
  const projects: ImportedProject[] = await (await page.request.get("/v1/projects")).json();
  return projects.find((project) => project.id === id)!;
}

async function repositories(page: Page, id: string): Promise<ImportedRepository[]> {
  return (await page.request.get(`/v1/projects/${id}/repositories`)).json();
}

async function submitProject(page: Page) {
  await page
    .getByRole("dialog", { name: "New project", exact: true })
    .getByRole("button", { name: "Create project" })
    .click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  createdProjects.add(id);
  return id;
}

test.afterEach(async ({ page }) => {
  const projects: Array<{ id: string; name: string; revision: number }> = await (
    await page.request.get("/v1/projects")
  ).json();
  for (const id of createdProjects) {
    const project = projects.find((entry) => entry.id === id);
    if (!project) continue;
    const response = await page.request.post(`/v1/projects/${id}/delete`, {
      headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(project.revision) },
      data: { confirmation: project.name },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  createdProjects.clear();
});

async function screenshots(page: Page, surface: string) {
  if (process.env.MULTI_REPO_SCREENSHOTS !== "1") return;
  await mkdir(destination, { recursive: true });
  const viewport = page.viewportSize()!;
  const previousTheme = await page.locator("html").getAttribute("data-theme");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    if (surface === "new-project-selection")
      await page
        .getByRole("heading", { name: "Repositories Veltic can reach on GitHub", exact: true })
        .evaluate((element) => {
          const dialog = element.closest("dialog");
          const body = dialog?.querySelector<HTMLElement>(".dialog-body");
          if (!dialog || !body) return;
          dialog.scrollTop = 0;
          body.scrollTop += element.getBoundingClientRect().top - body.getBoundingClientRect().top;
        });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(async (value) => {
        document.documentElement.dataset.theme = value;
        await document.fonts.ready;
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }, theme);
      if (surface === "new-project-selection") {
        await expect(page.getByRole("button", { name: "Remove Larkspur/siftly", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Remove Larkspur/siftly-web", exact: true })).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      for (const dialog of await page.getByRole("dialog").all())
        expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: `${destination}/${surface}-${width}-${theme}.png`, animations: "disabled" });
    }
  }
  await page.setViewportSize(viewport);
  if (previousTheme) await page.evaluate((value) => (document.documentElement.dataset.theme = value), previousTheme);
}

test("repository selection survives search, supports keyboard movement and limits a creation to ten", async ({
  page,
}) => {
  const dialog = await openNewProject(page);
  const first = repository(page, "siftly");
  const second = repository(page, "siftly-web");
  await first.focus();
  await page.keyboard.press("Space");
  await expect(first).toBeChecked();
  await expect(first).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowDown");
  await expect(second).toBeFocused();
  await page.keyboard.press("Space");
  await expect(second).toBeChecked();
  await page.keyboard.press("ArrowUp");
  await expect(first).toBeFocused();
  await expect(dialog.getByText("2 selected", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Project name", exact: true })).toHaveValue("Siftly");
  await screenshots(page, "new-project-selection");

  await dialog.getByRole("searchbox", { name: "Search repositories" }).fill("service-1");
  await expect(first).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Remove Larkspur/siftly", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Remove Larkspur/siftly-web", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove Larkspur/siftly-web", exact: true }).click();
  await expect(dialog.getByText("1 selected", { exact: true })).toBeVisible();
  await dialog.getByRole("searchbox", { name: "Search repositories" }).clear();
  await expect(first).toBeChecked();
  await expect(second).not.toBeChecked();
  await dialog.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(first).not.toBeChecked();
  await expect(dialog.getByRole("button", { name: /^Remove Larkspur\// })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByText("service-1", { exact: true }).click();
  await expect(repository(page, "service-1")).toBeChecked();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "Clear", exact: true }).click();

  const checkboxes = dialog.getByRole("checkbox");
  for (let i = 0; i < 10; i++) await checkboxes.nth(i).check();
  await checkboxes.nth(10).click();
  await expect(checkboxes.nth(10)).not.toBeChecked();
  await expect(dialog.getByText("10 selected", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Choose up to 10 repositories at a time/)).toBeVisible();
  const access = dialog.getByRole("link", { name: /Choose repositories on GitHub/ });
  await expect(access).toHaveAttribute("title", /GitHub access.*select here.*project/i);
});

test("a lowercase repository pasted in the prompt can be deselected from its GitHub row", async ({ page }) => {
  const dialog = await openNewProject(page);
  await dialog.getByLabel("What do you want to build?").fill("https://github.com/larkspur/siftly");
  await expect(repository(page, "siftly")).toBeChecked();
  await repository(page, "siftly").uncheck();
  await expect(repository(page, "siftly")).not.toBeChecked();
  await expect(dialog.getByText("0 selected", { exact: true })).toBeVisible();
  const creates: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("projects.create")) creates.push(request.url());
  });
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText(/at least one GitHub repository/i);
  await expect(dialog).toBeVisible();
  expect(creates).toHaveLength(0);
});

test("creating a project imports both selected repositories and binds both to its setup agent", async ({ page }) => {
  const dialog = await openNewProject(page);
  await repository(page, "siftly").check();
  await repository(page, "siftly-web").check();
  await expect(dialog.getByRole("textbox", { name: "Project name", exact: true })).toHaveValue("Siftly");
  await dialog.getByRole("textbox", { name: "Project name", exact: true }).fill("Siftly workspace");
  await repository(page, "siftly-web").uncheck();
  await repository(page, "siftly-web").check();
  await expect(dialog.getByRole("textbox", { name: "Project name", exact: true })).toHaveValue("Siftly workspace");
  const id = await submitProject(page);
  await expect(page.getByRole("region", { name: "Importing Larkspur/siftly", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Importing Larkspur/siftly-web", exact: true })).toBeVisible();
  await expect
    .poll(async () => (await currentProject(page, id)).imports.map((entry) => entry.status), TIMEOUT)
    .toEqual(["succeeded", "succeeded"]);
  const imported = await repositories(page, id);
  expect(imported.map((repo) => repo.github).sort()).toEqual(["Larkspur/siftly", "Larkspur/siftly-web"]);
  expect(imported.every((repo) => repo.sha.length === 40)).toBe(true);
  const workspaces: Array<{ id: string; projectId: string; body: { repos: string[] } }> = await (
    await page.request.get("/v1/workspaces")
  ).json();
  const workspace = workspaces.find((entry) => entry.projectId === id)!;
  expect(workspace.body.repos.toSorted()).toEqual(imported.map((repo) => repo.slug).sort());
  const detail: {
    body: {
      files: Record<string, unknown>;
      fileManifest: Record<string, unknown>;
      baseSha: Record<string, string>;
    };
  } = await (await page.request.get(`/v1/workspaces/${workspace.id}`)).json();
  expect(detail.body.files).toEqual({});
  expect(Object.keys(detail.body.fileManifest).sort()).toEqual(imported.map((repo) => repo.slug).sort());
  for (const repo of imported) {
    expect(detail.body.baseSha[repo.slug]).toBe(repo.sha);
    const tree = await page.request.get(`/v1/workspaces/${workspace.id}/files?repo=${repo.slug}`);
    expect(tree.ok(), await tree.text()).toBe(true);
    expect((await tree.json()).entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "README.md", kind: "text", changed: false })]),
    );
    const file = await page.request.get(`/v1/workspaces/${workspace.id}/file?repo=${repo.slug}&path=README.md`);
    expect(file.ok(), await file.text()).toBe(true);
    expect((await file.json()).content).toContain(repo.github);
  }
});

test("one failed repository leaves its sibling imported and retries only the failed repository", async ({ page }) => {
  test.setTimeout(45_000);
  await openNewProject(page);
  await repository(page, "siftly").check();
  await repository(page, "siftly-web").check();
  const id = await submitProject(page);
  const imported = await repositories(page, id);
  const failed = imported.find((repo) => repo.github === "Larkspur/siftly-web")!;
  const sibling = imported.find((repo) => repo.github === "Larkspur/siftly")!;
  const trigger = `multi_repo_failure_${failed.id.replaceAll("-", "")}`;
  await database(async (db) => {
    await db.query(`create function ${trigger}() returns trigger language plpgsql as $$
      begin
        if old.id = '${failed.id}'::uuid and old.settings ? 'importPending'
          and not (new.settings ? 'importPending')
          and exists (select 1 from project_imports where repository_id = old.id and progress->>'attempt' = '1')
        then raise exception 'Test repository preparation failure'; end if;
        return new;
      end;
    $$`);
    await db.query(
      `create trigger ${trigger} before update on repositories for each row execute function ${trigger}()`,
    );
  });
  try {
    await expect
      .poll(
        async () => (await currentProject(page, id)).imports.find((entry) => entry.repositoryId === sibling.id)?.status,
        TIMEOUT,
      )
      .toBe("succeeded");
    const block = page.getByRole("region", { name: "Importing Larkspur/siftly-web", exact: true });
    await expect(block.getByRole("alert")).toContainText("could not be prepared", TIMEOUT);
    await expect(page.getByRole("region", { name: "Importing Larkspur/siftly", exact: true })).toContainText("Done");
    await screenshots(page, "project-partial-failure");
    await block.getByRole("button", { name: "Try again", exact: true }).click();
    await expect
      .poll(
        async () => (await currentProject(page, id)).imports.find((entry) => entry.repositoryId === failed.id)?.status,
        TIMEOUT,
      )
      .toBe("succeeded");
    const progress = (await currentProject(page, id)).imports;
    expect(progress.find((entry) => entry.repositoryId === sibling.id)?.attempt).toBe(1);
    expect(progress.find((entry) => entry.repositoryId === failed.id)?.attempt).toBe(2);
    expect(await repositories(page, id)).toHaveLength(2);
  } finally {
    await database(async (db) => {
      await db.query(`drop trigger if exists ${trigger} on repositories`);
      await db.query(`drop function if exists ${trigger}()`);
    });
  }
});

test("Add repository disables existing members and imports several through repository-page progress", async ({
  page,
}) => {
  test.setTimeout(45_000);
  await availableRepositories(page);
  await signIn(page, "Sarah");
  const created = await page.request.post("/v1/projects", {
    headers: { "idempotency-key": crypto.randomUUID() },
    data: {
      name: "Siftly",
      preset: "repo",
      prompt: "",
      remote: "Larkspur/siftly",
      source: "veltic",
      model: "GPT-6 Astra",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { project }: { project: ImportedProject } = await created.json();
  createdProjects.add(project.id);
  await expect
    .poll(async () => (await currentProject(page, project.id)).imports.map((entry) => entry.status), TIMEOUT)
    .toEqual(["succeeded"]);
  await page.goto(`/projects/${project.id}/repositories`);
  const addButton = page.getByRole("button", { name: "Add repository", exact: true });
  await expect(addButton).toBeInViewport({ ratio: 1 });
  await addButton.click();
  const add = page.getByRole("dialog", { name: "Add repository", exact: true });
  await add.getByText("Import from GitHub", { exact: true }).click();
  await expect(repository(page, "siftly")).toBeDisabled();
  await expect(add.getByText("Already in Siftly", { exact: true })).toBeVisible();
  await repository(page, "siftly-web").check();
  await repository(page, "service-1").check();
  await screenshots(page, "add-repository-selection");
  await add.getByRole("button", { name: "Import repositories", exact: true }).click();
  await expect(add).toBeHidden();
  await expect(page).toHaveURL(`/projects/${project.id}/repositories`);
  if (process.env.MULTI_REPO_SCREENSHOTS === "1")
    await database((db) =>
      db.query(
        "update jobs set run_at = now() + interval '1 hour' where kind = 'projects.import' and payload->>'projectId' = $1 and status = 'pending'",
        [project.id],
      ),
    );
  try {
    await expect(page.getByRole("region", { name: "Importing Larkspur/siftly-web", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Importing Larkspur/service-1", exact: true })).toBeVisible();
    await screenshots(page, "repositories-import-progress");
  } finally {
    if (process.env.MULTI_REPO_SCREENSHOTS === "1")
      await database((db) =>
        db.query(
          "update jobs set run_at = now() where kind = 'projects.import' and payload->>'projectId' = $1 and status = 'pending'",
          [project.id],
        ),
      );
  }
  await expect
    .poll(async () => (await currentProject(page, project.id)).imports.map((entry) => entry.status), TIMEOUT)
    .toEqual(["succeeded", "succeeded", "succeeded"]);
  const imported = await repositories(page, project.id);
  expect(imported.map((repo) => repo.github).sort()).toEqual([
    "Larkspur/service-1",
    "Larkspur/siftly",
    "Larkspur/siftly-web",
  ]);
  for (const repo of imported) await expect(page.getByRole("article", { name: repo.name, exact: true })).toBeVisible();
  await database(async (db) => {
    const changed = await db.query(
      "update project_members set role = 'viewer' where project_id = $1 and user_id = 'user_sarah' returning user_id",
      [project.id],
    );
    expect(changed.rowCount).toBe(1);
  });
  try {
    await page.reload();
    await expect(page.getByRole("heading", { name: "Repositories", level: 1, exact: true })).toBeVisible();
    await expect(addButton).toHaveCount(0);
  } finally {
    await database((db) =>
      db.query("update project_members set role = 'admin' where project_id = $1 and user_id = 'user_sarah'", [
        project.id,
      ]),
    );
  }
});
