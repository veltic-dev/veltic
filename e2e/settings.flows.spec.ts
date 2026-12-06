import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function organization(page: Page) {
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Organization settings", exact: true }).click();
}
async function section(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Settings sections", exact: true }).getByRole("button", { name, exact: true }).click();
}
async function save(page: Page) {
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Changes saved");
}
async function state(page: Page) { return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key); }

test("organization defaults inherit into projects and new agents without changing existing workspaces", async ({ page }) => {
  await page.goto("index.html");
  const before = await state(page);
  await organization(page);
  await section(page, "Agent defaults");
  await page.getByLabel("Default model", { exact: true }).selectOption("DeepSeek V4.1 Flash");
  await page.getByLabel("Default spending limit", { exact: true }).selectOption("20");
  await page.getByLabel("Default work mode", { exact: true }).selectOption("discuss");
  await page.getByLabel("Default idle policy", { exact: true }).selectOption("30");
  await save(page);
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await section(page, "Agent defaults");
  await expect(page.getByLabel("Default model", { exact: true })).toHaveValue("");
  await expect(page.getByRole("dialog")).toContainText("Organization: DeepSeek V4.1 Flash");
  await page.getByLabel("Default model", { exact: true }).selectOption("Claude Sonnet 5.5");
  await page.getByLabel("Default spending limit", { exact: true }).selectOption("5");
  await save(page);
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Model/ })).toContainText("Claude Sonnet 5.5Veltic AI");
  await expect(page.getByLabel("Spending limit", { exact: true })).toHaveValue("5");
  await expect(page.getByRole("dialog")).toContainText("Discuss");
  await page.getByLabel("Name", { exact: true }).fill("Inherited settings");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Discuss the next feature");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inherited settings", exact: true, level: 1 })).toBeVisible();
  const after = await state(page);
  const created = after.agents.find((a: any) => a.name === "Inherited settings");
  expect(created).toMatchObject({ model: "Claude Sonnet 5.5", workMode: "discuss", usage: { limit: 5 } });
  expect(after.environmentPolicies[created.id]).toBe("30");
  expect(after.agents.find((a: any) => a.id === "email-signin").model).toBe(before.agents.find((a: any) => a.id === "email-signin").model);
  await page.goto("agents.html");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await page.getByLabel("Project", { exact: true }).selectOption("ferryman");
  await expect(page.getByRole("button", { name: /^Model/ })).toContainText("DeepSeek V4.1 FlashVeltic AI");
  await expect(page.getByLabel("Spending limit", { exact: true })).toHaveValue("20");
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await section(page, "Agent defaults");
  await page.getByRole("button", { name: "Use organization defaults for all", exact: true }).click();
  await save(page);
  expect((await state(page)).projects.find((p: any) => p.id === "lumen").agentDefaults).toEqual({});
});

test("project settings persist while preview defaults change only new grants", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page.getByRole("button", { name: "Create app link", exact: true }).click();
  const original = (await state(page)).previewShares[0];
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await page.getByLabel("Project name", { exact: true }).fill("Lumen Analytics");
  await save(page);
  await section(page, "Instructions");
  await page.getByRole("button", { name: "Add a rule", exact: true }).click();
  await page.getByLabel("Rule 4", { exact: true }).fill("Use the shared button component.");
  await save(page);
  expect((await state(page)).projects.find((p: any) => p.id === "lumen").instructions).toContain("- Use the shared button component.");
  await section(page, "Sharing");
  await page.getByLabel("Default preview audience", { exact: true }).selectOption("public");
  await page.getByLabel("Default link expiry", { exact: true }).selectOption("24");
  await save(page);
  await page.reload();
  await expect(page.getByRole("button", { name: "Switch project, Lumen Analytics", exact: true })).toBeVisible();
  expect((await state(page)).previewShares[0]).toEqual(original);
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Project members only");
  await page.getByRole("button", { name: "Revoke link", exact: true }).click();
  await expect(page.getByLabel("Who can open it?", { exact: true })).toHaveValue("public");
  await expect(page.getByLabel("Link expires", { exact: true })).toHaveValue("24");
  expect((await state(page)).projects.find((p: any) => p.id === "ferryman").previewDefaults).toBeUndefined();
});

test("private agent settings change model and enforce its limit without stopping app services", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  const before = (await state(page)).agents.find((a: any) => a.id === "email-signin");
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Agent name", { exact: true }).fill("Account sign-in");
  await page.getByLabel("Model", { exact: true }).selectOption("Claude Sonnet 5.5");
  await page.getByLabel("Spending limit", { exact: true }).selectOption("2");
  await page.getByLabel("Work mode", { exact: true }).selectOption("plan");
  await save(page);
  await section(page, "Context");
  await page.getByLabel("Personal instructions", { exact: true }).fill("Keep this private note for my next instruction.");
  await save(page);
  await section(page, "Runtime");
  await page.getByLabel("When this workspace is idle", { exact: true }).selectOption("30");
  await save(page);
  const after = await state(page);
  const agent = after.agents.find((a: any) => a.id === "email-signin");
  expect(agent).toMatchObject({ name: "Account sign-in", model: "Claude Sonnet 5.5", status: "paused", workMode: "plan", pauseReason: "limit" });
  expect(agent.files).toEqual(before.files);
  expect(agent.terminals.filter((t: any) => t.service).every((t: any) => t.status === "running")).toBe(true);
  expect(after.environmentPolicies[agent.id]).toBe("30");
  expect(agent.context.instructions).toContain("private note");
  expect(after.projects.find((p: any) => p.id === "lumen").instructions || "").not.toContain("private note");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Account sign-in", exact: true, level: 1 })).toBeVisible();
});

test("organization owner controls and personal preferences stay separate across demo identities", async ({ page }) => {
  await page.goto("index.html");
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Personal preferences", exact: true }).click();
  await section(page, "Appearance");
  await page.getByRole("radiogroup", { name: "Code text size" }).getByText("16 px", { exact: true }).click();
  await page.getByRole("radiogroup", { name: "Motion" }).getByText("Reduced", { exact: true }).click();
  await save(page);
  await expect(page.locator("html")).toHaveClass(/st-reduce-motion/);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await page.getByRole("button", { name: "Sarah View their private workspaces", exact: true }).click();
  await organization(page);
  await expect(page.getByLabel("Organization name", { exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
  await section(page, "Billing");
  await expect(page.getByRole("dialog")).toContainText("Billing is managed by the organization owner");
  await expect(page.getByRole("dialog")).not.toContainText("Email sign-in");
  const saved = await state(page);
  expect(saved.preferences.pawel.codeSize).toBe("16");
  expect(saved.preferences.sarah.codeSize).toBe("12");
});

for (const width of [320, 390, 1024, 1440]) test(`settings hierarchy and saved controls fit ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await section(page, "Agent defaults");
  await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeInViewport();
  const dialog = page.getByRole("dialog");
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (width < 700) await page.getByLabel("Settings for", { exact: true }).selectOption("organization:larkspur");
  else await page.getByRole("navigation", { name: "Settings scope", exact: true }).getByRole("button", { name: "Organization Larkspur", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Organization settings", exact: true })).toBeVisible();
  await section(page, "People");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Invite member", exact: true })).toBeVisible();
});

test("unsaved settings survive section and related-dialog navigation without appearing saved", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await page.getByLabel("Description", { exact: true }).fill("Draft description for the next release");
  await section(page, "Agent defaults");
  await section(page, "General");
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue("Draft description for the next release");
  await expect(page.getByRole("dialog")).toContainText("Unsaved changes");
  await page.getByRole("button", { name: "Configure app", exact: true }).click();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await expect(page.getByLabel("Description", { exact: true })).toHaveValue("Draft description for the next release");
  expect((await state(page)).projects.find((p: any) => p.id === "lumen").description).not.toContain("Draft description");
  await save(page);
  await section(page, "Agent defaults");
  await section(page, "General");
  await expect(page.getByRole("dialog")).not.toContainText("Unsaved changes");
  expect((await state(page)).projects.find((p: any) => p.id === "lumen").description).toContain("Draft description");
});

test("guided workflows use configured model and idle defaults while keeping their planning step", async ({ page }) => {
  await page.goto("index.html");
  await organization(page);
  await section(page, "Agent defaults");
  await page.getByLabel("Default model", { exact: true }).selectOption("Claude Sonnet 5.5");
  await page.getByLabel("Default spending limit", { exact: true }).selectOption("20");
  await page.getByLabel("Default idle policy", { exact: true }).selectOption("120");
  await save(page);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Try a workflow", exact: true }).click();
  await page.getByRole("button", { name: "Try sign-in", exact: true }).click();
  await expect(page.getByRole("region", { name: "Current approach", exact: true })).toContainText("Proposed approach");
  const saved = await state(page);
  const agent = saved.agents.find((a: any) => a.name === "Add email sign-in");
  expect(agent).toMatchObject({ model: "Claude Sonnet 5.5", usage: { limit: 20 }, workMode: "plan" });
  expect(saved.environmentPolicies[agent.id]).toBe("120");
});
