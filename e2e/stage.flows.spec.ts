import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function exploreProject(page: Page) {
  await page.goto("index.html");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByLabel("What do you want to build?").fill("Mockups for a habit tracker with streaks and reminders");
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(page.getByRole("log").getByRole("region", { name: "Suggested tasks" })).toBeVisible({ timeout: 15000 });
  await page.getByRole("navigation", { name: "Workspace", exact: true }).getByRole("link", { name: "Board" }).click();
}

test("an Explore project becomes a Build project from published mockups", async ({ page }) => {
  await exploreProject(page);
  await page.getByRole("button", { name: "Start building" }).click();
  const wizard = page.getByRole("dialog", { name: "Start building Habit Tracker" });
  await expect(wizard.getByRole("radio", { name: /Full-stack web app/ })).toBeChecked();
  await expect(wizard.getByRole("radio", { name: /iOS and Android/ })).toBeDisabled();
  await wizard.getByRole("button", { name: "Choose screens" }).click();

  const unpublished = wizard.getByRole("region", { name: "Unpublished work" });
  await expect(unpublished).toContainText("3 mockups are still in your workspace");
  await expect(wizard).toContainText("No published mockups yet");
  await expect(wizard.getByRole("button", { name: "Review the brief" })).toBeDisabled();
  await unpublished.getByRole("button", { name: /Publish \d files/ }).click();
  await expect(page.getByTestId("notification")).toContainText("Published to habit-tracker main");

  const screens = wizard.getByRole("group", { name: /Screens in scope/ });
  await expect(screens.getByRole("checkbox")).toHaveCount(3);
  await screens.getByRole("checkbox", { name: /Reminders/ }).uncheck();
  await expect(screens).toContainText("2 of 3");
  await expect(wizard.getByRole("group", { name: "Open questions become Decision tasks" }).getByRole("checkbox")).toHaveCount(2);
  await expect(wizard).toContainText("Conversations with your Explore agents stay private.");
  await wizard.getByRole("button", { name: "Review the brief" }).click();

  const brief = wizard.getByLabel("Build brief");
  await expect(brief).toHaveValue(/1\. Home: match habit-tracker\/mockups\/index\.html @ [0-9a-f]{7}\./);
  await expect(brief).toHaveValue(/## Out of scope\n\n- Reminders \(mockups\/reminders\.html\)/);
  await expect(wizard).toContainText("Adds 2 screen tasks and 2 Decision tasks to the board");
  await wizard.getByRole("button", { name: "Start building" }).click();

  await expect(page.getByRole("link", { name: /Built from habit-tracker @ [0-9a-f]{7}/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /^HAB-\d+ Build the Home screen$/ })).toContainText("Mockup");
  await expect(page.getByRole("article", { name: /^HAB-\d+ Build the Streaks screen$/ })).toBeVisible();
  await expect(page.getByRole("article", { name: /^HAB-\d+ Decide: Who is the first user\?$/ })).toContainText("Decision");
  await expect(page.getByRole("button", { name: "Start building" })).toHaveCount(0);

  const s = await state(page);
  const project = s.projects.find((p: any) => p.name === "Habit Tracker");
  expect(project.stage).toBe("build");
  const explore = s.repositories.find((r: any) => r.id === project.explore.repo);
  const app = s.repositories.find((r: any) => r.id === project.explore.app);
  expect(app).toMatchObject({ name: "habit-tracker-app", envTemplate: "starter" });
  expect(app.files["docs/brief.md"]).toContain(`Converted from habit-tracker @ ${explore.sha}`);
  expect(app.files["docs/brief.md"]).not.toContain("clickable mockup");
  const home = s.tasks.find((t: any) => t.title === "Build the Home screen");
  expect(home.mockup).toMatchObject({ repo: explore.id, file: "mockups/index.html" });
  expect(project.explore.screens["mockups/index.html"].hash).toBe(home.mockup.hash);
});

test("a mockup that changes after conversion is flagged on its task", async ({ page }) => {
  await exploreProject(page);
  await page.getByRole("button", { name: "Start building" }).click();
  const wizard = page.getByRole("dialog", { name: "Start building Habit Tracker" });
  await wizard.getByRole("button", { name: "Choose screens" }).click();
  await wizard.getByRole("button", { name: /Publish \d files/ }).click();
  await wizard.getByRole("button", { name: "Review the brief" }).click();
  await wizard.getByRole("button", { name: "Start building" }).click();
  const streaks = page.getByRole("article", { name: /Build the Streaks screen$/ });
  await expect(streaks).toContainText("Mockup");
  await expect(streaks).not.toContainText("Mockup changed");

  await page.evaluate(() => {
    const live = (0, eval)("state");
    const repo = live.repositories.find((r: any) => r.name === "habit-tracker");
    repo.files["mockups/streaks.html"] = repo.files["mockups/streaks.html"].replace("Screen", "Screen, revised");
    (0, eval)("save")();
    (0, eval)("rerender")();
  });
  await expect(streaks).toContainText("Mockup changed");
  await streaks.click();
  const dialog = page.getByRole("dialog", { name: /^HAB-\d+$/ });
  const mockup = dialog.getByRole("region", { name: "Mockup" });
  await expect(mockup).toContainText("This mockup changed after conversion.");
  await expect(mockup).toContainText("Converted version");
  await expect(mockup).toContainText("Now in main");
});

test("only Explore projects offer to start building", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await expect(page.getByRole("heading", { name: "Board", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start building" })).toHaveCount(0);
  await expect(page.getByText("Explore stage")).toHaveCount(0);
});
