import { expect, test, type Page } from "@playwright/test";
import { projectId, reviewFromSarah, setPrefs, signIn } from "./helpers.ts";

/* The launcher: Home, Today, New project with its guided first run, and Explore → Build.
   The first run is simulated on the server in a few seconds, so its waits are longer.
   Sarah creates the projects, so Pawel's seeded list stays as other tests expect it. */
const SETUP = { timeout: 20_000 };

async function continueImportedSetup(page: Page) {
  await expect(page).toHaveURL(/\/projects\/[^/?]+$/);
  const id = new URL(page.url()).pathname.split("/").pop();
  await expect(page.getByRole("region", { name: "Next steps", exact: true })).toBeVisible(SETUP);
  const workspaces: Array<{ id: string; projectId: string }> = await (await page.request.get("/v1/workspaces")).json();
  const workspace = workspaces.find((w) => w.projectId === id)!;
  await page.goto(`/agents/${workspace.id}`);
}

async function createProject(page: Page, prompt: string) {
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("What do you want to build?").fill(prompt);
  await dialog.getByRole("button", { name: "Create project" }).click();
  if (prompt.includes("github.com/")) await continueImportedSetup(page);
  return dialog;
}

test("Home shows what needs you, Today and every project", async ({ page, request }) => {
  await reviewFromSarah(request);
  await signIn(page, "Pawel");
  const needs = page.getByRole("region", { name: "Needs your attention" });
  await expect(needs).toContainText("CSV validation needs your answer");
  await expect(needs).toContainText("Review LUM-22 · Tighten webhook validation");
  await expect(needs).toContainText("Lumen · 1 file from Sarah");
  const today = page.getByRole("region", { name: "Today" });
  await expect(today.getByRole("article")).toHaveCount(2);
  await expect(today).toContainText(/\d+ open tasks/);
  await expect(page.getByText("Your usage")).toBeVisible();
  const resume = page.getByRole("region", { name: "Resume your work" });
  await expect(resume.getByRole("link", { name: /^Open .* workspace$/ })).toHaveCount(3);
  /* A running app shows its real state and preview link, never a drawn sample page. */
  await expect(resume.locator("iframe")).toHaveCount(0);
  const openApp = resume.getByRole("link", { name: /app preview in a new tab$/ }).first();
  await expect(openApp).toHaveAttribute("href", /^\/preview-app\/w\/[0-9a-f-]{36}\?service=/);
  await expect(resume).toContainText("App running");
  await expect(resume).not.toContainText("Welcome back.");

  await page.getByRole("button", { name: "Pin Kava to Today" }).click();
  await expect(page.getByTestId("notification")).toContainText("Kava pinned to Today.");
  await expect(today.getByRole("article")).toHaveCount(3);
  await today.getByRole("button", { name: "Unpin Kava from Today" }).click();
  await expect(today.getByRole("article")).toHaveCount(2);

  await needs.getByRole("link", { name: /Review LUM-22/ }).click();
  await expect(page).toHaveURL(/\/projects\/[^?]+\?task=/);
  await expect(page.getByRole("dialog", { name: "LUM-22" })).toBeVisible();
});

test("Home sections follow your layout, and Needs you always stays", async ({ page }) => {
  await signIn(page, "Pawel");
  await setPrefs(page, { layout: { hidden: ["today", "resume", "needs"] } });
  await page.reload();
  await expect(page.getByRole("region", { name: "Needs your attention" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Today" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Resume your work" })).toHaveCount(0);
  await setPrefs(page, { layout: {} });
});

test("New project turns one sentence into a project, runs its first run and lands on the board", async ({ page }) => {
  await signIn(page, "Sarah");
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await expect(dialog.getByLabel("What do you want to build?")).toBeFocused();
  await expect(dialog.getByText("DeepSeek V4.1 Flash · Veltic AI")).toBeVisible();
  await dialog.getByRole("button", { name: "A booking page for a yoga studio with a weekly schedule" }).click();
  await expect(dialog.getByLabel("Project name")).toHaveValue("Yoga Studio");
  await expect(dialog.getByRole("radio", { name: /Full-stack app/ })).toBeChecked();

  await dialog.getByRole("button", { name: "Project icon and colour" }).click();
  const picker = page.getByRole("dialog", { name: "Project icon and colour" });
  await picker.getByRole("radio", { name: "Teal" }).click();
  await expect(picker.getByRole("radio", { name: "Teal" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();

  await dialog.getByRole("button", { name: "Change" }).click();
  await dialog.getByLabel("Spending limit").selectOption("20");
  await expect(dialog.getByText("$20.00 limit")).toBeVisible();
  await dialog.getByRole("button", { name: "Create project" }).click();

  /* Create lands in the new agent's workspace, where the first run plays in Preview. */
  await expect(page).toHaveURL(/\/agents\/[0-9a-f-]+$/);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Setting up Yoga Studio" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Project setup" }).getByRole("listitem")).toHaveCount(5);
  await expect(page.getByTestId("notification")).toContainText("Yoga Studio is ready.", SETUP);

  const suggested = page.getByRole("region", { name: "Suggested tasks" });
  await suggested.getByRole("checkbox", { name: /Add sign-in/ }).uncheck();
  await suggested.getByRole("button", { name: "Add 3 to board" }).click();
  const added = page.getByRole("region", { name: "Tasks added" });
  await expect(added).toContainText("YOG-2");
  await added.getByRole("link", { name: "Open board" }).click();
  await expect(page.getByText("Build booking page for a yoga studio")).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch project, Yoga Studio" })).toBeVisible();
  await expect(page).toHaveTitle("Yoga Studio · Board · Veltic");

  await page.getByRole("link", { name: "Veltic projects" }).click();
  await expect(page.getByRole("region", { name: "Your projects" })).toContainText("Yoga Studio");
});

test("New project refuses an empty brief and creates nothing", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.getByLabel("What do you want to build?")).toBeFocused();
  await expect(dialog.getByRole("heading", { name: /Setting up/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Your projects" }).getByRole("link")).toHaveCount(5);
});

test("Bring a repository asks about the database during the first run", async ({ page }) => {
  await signIn(page, "Sarah");
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("What do you want to build?").fill("https://github.com/acme/shop-front");
  await expect(dialog.getByRole("radio", { name: /Bring a repository/ })).toBeChecked();
  await expect(dialog.getByLabel("GitHub repository")).toHaveValue("acme/shop-front");
  await expect(dialog.getByLabel("Project name")).toHaveValue("Shop Front");
  await page.keyboard.press("Control+Enter");
  await continueImportedSetup(page);

  const setup = page.getByRole("list", { name: "Project setup" });
  await setup.getByRole("button", { name: "Create a managed Postgres" }).click(SETUP);
  await expect(page.getByRole("region", { name: "Next steps" })).toContainText("Add a secret", SETUP);
});

test("the database question can be answered in the conversation too", async ({ page }) => {
  await signIn(page, "Sarah");
  await createProject(page, "https://github.com/acme/menu-board");
  await page.getByRole("button", { name: "I’ll add my own later" }).click(SETUP);
  /* Choosing later leaves the API waiting for its connection string. */
  await expect(page.getByRole("region", { name: "Next steps" })).toContainText("Add DATABASE_URL", SETUP);
});

test("An Explore project publishes its mockups and starts building", async ({ page }) => {
  await signIn(page, "Sarah");
  await createProject(page, "Mockups for a habit tracker with streaks and reminders");
  await expect(page.getByTestId("notification")).toContainText("Habit Tracker is ready.", SETUP);
  await expect(page.getByText("Mockup · not a working app")).toBeVisible();

  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search or jump to" }).fill("start building");
  await page.keyboard.press("Enter");
  const wizard = page.getByRole("dialog", { name: "Start building Habit Tracker" });
  await expect(wizard.getByRole("radio", { name: /Full-stack web app/ })).toBeChecked();
  await wizard.getByRole("button", { name: "Choose screens" }).click();
  await expect(wizard).toContainText("3 mockups are still in your workspace");
  await wizard.getByRole("button", { name: "Publish 3 files" }).click();
  await expect(wizard.getByRole("checkbox", { name: /Streaks/ })).toBeChecked();
  await wizard.getByRole("checkbox", { name: /Reminders/ }).uncheck();
  await wizard.getByRole("checkbox", { name: "What should the first version leave out?" }).uncheck();
  await wizard.getByRole("button", { name: "Review the brief" }).click();
  await expect(wizard.getByLabel("Build brief")).toHaveValue(/match habit-tracker\/mockups\/streaks\.html @ /);
  await wizard.getByRole("button", { name: "Start building" }).click();

  await expect(page.getByTestId("notification")).toContainText(
    "Habit Tracker is in the Build stage: habit-tracker-app and 3 tasks are ready.",
  );
  await expect(page.getByText("Build the Streaks screen")).toBeVisible();
  await expect(page.getByText("Decide: Who is the first user?")).toBeVisible();
});

test("Open Veltic to the last project, only on a fresh open of Home", async ({ page }) => {
  await signIn(page, "Pawel");
  const ferryman = await projectId(page, "ferryman");
  await setPrefs(page, { layout: { open: "last" }, lastProject: ferryman });
  await page.goto("/");
  await expect(page).toHaveURL(`/projects/${ferryman}`);
  await expect(page.getByTestId("notification")).toContainText("Opened Ferryman, the last project you used.");
  await page.getByTestId("notification").getByRole("button", { name: "Go to Home" }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await setPrefs(page, { layout: {} });
});
