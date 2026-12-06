import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function settings(page: Page) {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
}

test("existing app setup recovers from missing config, database and a failed build after reload", async ({ page }) => {
  await page.goto("repository.html?repo=lumen-web");
  await page.getByRole("button", { name: "Configure app", exact: true }).click();
  await page.getByRole("button", { name: "Run setup checks", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Missing MAIL_API_KEY");
  await page.getByRole("button", { name: "Use sample value", exact: true }).click();
  await page.getByRole("button", { name: "Prepare demo database", exact: true }).click();
  await page.getByRole("button", { name: "Retry setup", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Build failed");
  await page.reload();
  await page.getByRole("button", { name: "Continue setup", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Configuration ready");
  await expect(page.getByRole("dialog")).toContainText("Database prepared");
  await expect(page.getByRole("dialog")).toContainText("Build failed");
  await page.getByRole("button", { name: "Add demo build script", exact: true }).click();
  await page.getByRole("button", { name: "Retry setup", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Build passed · app services ready");
  await page.getByRole("link", { name: "Open app workspace", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Email sign-in", exact: true, level: 1 })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!));
  expect(saved.environments["pawel:lumen-web"].stage).toBe("ready");
  expect(saved.agents.find((a: { id: string }) => a.id === "email-signin").terminals.some((t: { repo: string; service: string; status: string }) => t.repo === "lumen-web" && t.service === "web" && t.status === "running")).toBe(true);
});

test("a frontend starter creates inspectable sample code and a configured app workspace", async ({ page }) => {
  await settings(page);
  await page.getByRole("button", { name: "Configure app", exact: true }).click();
  await page.getByRole("button", { name: "Create starter", exact: true }).click();
  await page.getByLabel("Repository name", { exact: true }).fill("demo-starter");
  await page.getByLabel("Starter", { exact: true }).selectOption("static");
  await page.getByRole("button", { name: "Create starter", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("demo-starter");
  await page.getByRole("button", { name: "Retry setup", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Build passed · app services ready");
  await page.getByRole("button", { name: "Start app workspace", exact: true }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("demo-starter app");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "demo-starter app", exact: true, level: 1 })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!));
  const repo = saved.repositories.find((r: { name: string }) => r.name === "demo-starter");
  expect(repo.files["src/app.tsx"]).toContain("Your app is running.");
  expect(repo.envTemplate).toBe("static");
});

test("idle policies preserve active agents and stop paused compute while retaining files", async ({ page }) => {
  await page.goto("index.html");
  await page.getByRole("button", { name: "Account usage", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Retained storage estimate");
  await page.getByRole("button", { name: "Idle policy", exact: true }).first().click();
  await page.getByLabel("When this workspace is idle", { exact: true }).selectOption("30");
  await page.getByRole("button", { name: "Save idle policy", exact: true }).click();
  await page.getByRole("button", { name: "Simulate idle timeout", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Agent is active. Idle shutdown skipped");
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Pause agent", exact: true }).click();
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Idle policy", exact: true }).click();
  await page.getByRole("button", { name: "Simulate idle timeout", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Compute stopped; files and app data retained");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!));
  const agent = saved.agents.find((a: { id: string }) => a.id === "email-signin");
  expect(agent.status).toBe("stopped");
  expect(Object.keys(agent.files["lumen-web"]).length).toBeGreaterThan(0);
});

test("scoped connections import one issue, reconnect expired access and send documentation", async ({ page }) => {
  await settings(page);
  await page.getByRole("button", { name: "Manage connections", exact: true }).click();
  await page.getByRole("button", { name: "Connect demo account", exact: true }).click();
  await expect(page.getByRole("button", { name: "Read guide", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Import issue", exact: true }).click();
  await expect(page.getByLabel("Task", { exact: true })).toHaveValue("Preserve the selected date range");
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await page.getByRole("button", { name: "Manage connections", exact: true }).click();
  await page.getByText("Connection controls", { exact: true }).click();
  await page.getByRole("button", { name: "Simulate expired access", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Access expired");
  await page.reload();
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await page.getByRole("button", { name: "Manage connections", exact: true }).click();
  await page.getByLabel("Read access", { exact: true }).selectOption("issues-docs");
  await page.getByRole("button", { name: "Reconnect demo account", exact: true }).click();
  await page.getByRole("button", { name: "Read guide", exact: true }).click();
  await page.getByRole("button", { name: "Send guide to agent", exact: true }).click();
  await expect(page.getByRole("log", { name: "Email sign-in conversation" })).toContainText("Reference: Analytics integration guide");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!));
  expect(saved.tasks.filter((t: { externalId: string }) => t.externalId === "WEB-42")).toHaveLength(1);
});

test("published source download contains source and revision without private changes", async ({ page }) => {
  await page.goto("repository.html?repo=lumen-web");
  await page.getByRole("button", { name: "Export code", exact: true }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download source archive", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("lumen-web-a84f2c1.tar");
  const content = await readFile((await download.path())!, "utf8");
  expect(content).toContain("lumen-web/src/app.tsx");
  expect(content).toContain("Revision: a84f2c1");
  expect(content).toContain("Continue with GitHub");
  expect(content).not.toContain("requestSignInLink");
});

test("environment settings and account costs fit a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await settings(page);
  await page.getByRole("button", { name: "Configure app", exact: true }).click();
  await page.getByRole("button", { name: /lumen-web/ }).click();
  await page.getByRole("button", { name: "Run setup checks", exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const box = await page.getByRole("dialog").boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  await page.goto("index.html");
  await page.getByRole("button", { name: "Account usage", exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
