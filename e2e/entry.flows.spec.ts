import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function openNewProject(page: Page) {
  await page.goto("index.html");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  return page.getByRole("dialog", { name: "New project" });
}

test("a prompt names the project and lands in a workspace that sets itself up", async ({ page }) => {
  const dialog = await openNewProject(page);
  await dialog.getByLabel("What do you want to build?").fill("A booking page for a yoga studio with a weekly schedule");
  await expect(dialog.getByLabel("Project name", { exact: true })).toHaveValue("Yoga Studio");
  await expect(dialog.getByRole("radio", { name: /Full-stack app/ })).toBeChecked();
  await expect(dialog.getByText("Private", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();

  await expect(page).toHaveURL(/agent\.html/);
  await expect(page.getByRole("heading", { name: "Setting up Yoga Studio" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Project setup" }).getByText("Database", { exact: true })).toBeVisible();
  expect(await page.title()).toBe("Yoga Studio · First version · Veltic");
  expect(await page.locator('link[rel="icon"]').getAttribute("href")).toMatch(/^data:image\/svg\+xml/);

  const log = page.getByRole("log", { name: "First version conversation" });
  const suggestions = log.getByRole("region", { name: "Suggested tasks" });
  await expect(suggestions).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole("heading", { name: "Setting up Yoga Studio" })).toHaveCount(0);
  await expect(page.frameLocator(".preview-frame").getByRole("heading", { name: "Yoga Studio is running." })).toBeVisible();
  await expect(log.getByRole("region", { name: "Next steps" })).toContainText("spent so far");

  await suggestions.getByRole("checkbox").first().uncheck();
  await suggestions.getByRole("button", { name: "Add 3 to board" }).click();
  await expect(log.getByRole("region", { name: "Tasks added" })).toContainText("YOG-2");
  const tasks = (await state(page)).tasks.filter((t: any) => t.id.startsWith("YOG-"));
  expect(tasks.map((t: any) => t.id)).toEqual(["YOG-1", "YOG-2", "YOG-3", "YOG-4"]);
});

test("Explore suggests itself for mockups and previews a labelled static mockup", async ({ page }) => {
  const dialog = await openNewProject(page);
  await dialog.getByLabel("What do you want to build?").fill("Mockups for a habit tracker with streaks and reminders");
  const explore = dialog.getByRole("radio", { name: /Explore/ });
  await expect(explore).toBeChecked();
  await expect(dialog.locator(".np-preset.selected")).toContainText("Suggested");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  const mockup = page.frameLocator(".preview-frame").frameLocator(".mockup-frame");
  await expect(mockup.getByText("Mockup · not a working app")).toBeVisible({ timeout: 15000 });
  await page.getByRole("navigation", { name: "Workspace", exact: true }).getByRole("link", { name: "Board" }).click();
  await expect(page.getByText("Explore stage", { exact: true })).toBeVisible();
  const project = (await state(page)).projects.find((p: any) => p.name === "Habit Tracker");
  expect(project).toMatchObject({ stage: "explore", preset: "explore", icon: "🌱" });
});

test("Bring a repository imports from a pasted link and asks one setup question", async ({ page }) => {
  const dialog = await openNewProject(page);
  await dialog.getByLabel("What do you want to build?").fill("https://github.com/acme/storefront get it running");
  await expect(dialog.getByRole("radio", { name: /Bring a repository/ })).toBeChecked();
  await expect(dialog.getByLabel("GitHub repository")).toHaveValue("acme/storefront");
  await expect(dialog.getByLabel("Project name", { exact: true })).toHaveValue("Storefront");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();

  const setup = page.getByRole("list", { name: "Project setup" });
  await expect(setup.getByText("DATABASE_URL is missing. The API needs Postgres.")).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole("link", { name: "Needs your answer" })).toBeVisible();
  await setup.getByRole("button", { name: "Create a managed Postgres" }).click();
  const log = page.getByRole("log", { name: "Get it running conversation" });
  await expect(log.getByRole("region", { name: "Suggested tasks" })).toBeVisible({ timeout: 10000 });
  await expect(log).toContainText("Managed Postgres created for this workspace.");
  const s = await state(page);
  const repo = s.repositories.find((r: any) => r.name === "storefront");
  expect(repo).toMatchObject({ github: "acme/storefront", envTemplate: "imported" });
  const agent = s.agents.find((a: any) => a.repos.includes(repo.id));
  expect(JSON.parse(agent.files[repo.id]["package.json"]).scripts.build).toBe("vite build");
});

test("New project validates the brief and repository before creating anything", async ({ page }) => {
  const dialog = await openNewProject(page);
  const before = (await state(page)).projects.length;
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("What do you want to build?")).toBeFocused();
  await dialog.getByText("Bring a repository", { exact: true }).click();
  await dialog.getByLabel("Project name", { exact: true }).fill("Importer");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(dialog.getByLabel("GitHub repository")).toBeFocused();
  expect((await state(page)).projects.length).toBe(before);
  await dialog.getByRole("button", { name: "Change" }).click();
  const model = dialog.getByRole("button", { name: /^Model for the first agent/ });
  await expect(model).toBeFocused();
  await expect(model).toContainText("Claude Code");
  await model.click();
  await page.getByRole("combobox", { name: "Search models" }).fill("haiku");
  await page.keyboard.press("Enter");
  await expect(model).toBeFocused();
  await expect(dialog.locator("#np-summary")).toContainText(/Haiku[^·]* · Claude Code/);
  await dialog.getByLabel("GitHub repository").fill("acme/importer");
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(page).toHaveURL(/agent\.html/);
  const agent = (await state(page)).agents.at(-1);
  expect(agent.aiAccess.source).toBe("claude");
  expect(agent.model).toMatch(/Haiku/);
});

test("project identity drives the breadcrumb, favicon and task prefix", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings" }).click();
  await page.getByRole("button", { name: "Icon and colour" }).click();
  const picker = page.getByRole("dialog", { name: "Project icon and colour" });
  await picker.getByRole("radio", { name: "Sky" }).click();
  await picker.getByRole("radio", { name: "📊" }).click();
  await page.keyboard.press("Escape");
  await page.getByLabel("Task prefix").fill("lmn");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("notification")).toContainText("Settings saved.");
  const lumen = (await state(page)).projects.find((p: any) => p.id === "lumen");
  expect(lumen).toMatchObject({ icon: "📊", color: "sky", key: "LMN" });
  await page.keyboard.press("Escape");
  await expect(page.locator(".crumb-project .project-glyph")).toHaveText("📊");
  expect(decodeURIComponent((await page.locator('link[rel="icon"]').getAttribute("href"))!)).toContain("#5b9bd5");
  await page.getByRole("button", { name: "New task", exact: true }).click();
  await page.getByLabel("Task", { exact: true }).fill("Prefix check");
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(page.getByRole("article", { name: /^LMN-\d+ Prefix check$/ })).toBeVisible();
});
