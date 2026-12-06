import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function patch(page: Page, fn: string) {
  await page.evaluate(([k, body]) => {
    const s = JSON.parse(localStorage.getItem(k)!);
    new Function("s", body)(s);
    localStorage.setItem(k, JSON.stringify(s));
  }, [key, fn]);
}
async function personalRoles(page: Page) {
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Personal preferences", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Agent roles", exact: true }).click();
}
async function startAgent(page: Page) {
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  return page.getByRole("dialog", { name: "Start an agent" });
}
/* A fast Veltic AI model from the current catalog, so names can change freely. */
async function fastVelticModel(page: Page) {
  return page.evaluate(() => PR_SOURCES.veltic.models.find((m: string) => mdModel(m).tier === "fast"));
}
declare const PR_SOURCES: any, mdModel: any;

test("a personal role is created, edited and starts an agent that keeps a snapshot", async ({ page }) => {
  await page.goto("index.html");
  await personalRoles(page);
  const starters = page.getByRole("list", { name: "Starter roles" });
  await expect(starters.getByRole("listitem")).toHaveCount(6);
  await page.getByRole("button", { name: "Customize Reviewer", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Customize Reviewer" });
  await editor.getByLabel("Name", { exact: true }).fill("Careful reviewer");
  await editor.getByRole("radio", { name: "Rose" }).check();
  await editor.getByLabel("Model", { exact: true }).selectOption("fixed");
  await expect(editor).toContainText("Choose the model this role should use.");
  const model = await fastVelticModel(page);
  await editor.getByRole("button", { name: /^Specific model/ }).click();
  await page.getByRole("button", { name: "Veltic AI", exact: true }).click();
  await page.getByRole("combobox", { name: "Search models" }).fill(model);
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("button", { name: /^Specific model/ })).toContainText(model);
  await editor.getByRole("button", { name: "Add a rule", exact: true }).click();
  await page.keyboard.type("Prefer npm for installs");
  await expect(editor).toContainText("May conflict with Organization · Larkspur (Required)");
  await editor.getByRole("button", { name: "Create role", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Careful reviewer created");
  const mine = page.getByRole("list", { name: "Your roles" });
  await expect(mine).toContainText("Careful reviewer");
  await expect(mine).toContainText(`${model} · Veltic AI · 7 rules · GitHub, Sentry`);
  await expect(starters).not.toContainText("Reviewer");

  await page.getByRole("button", { name: "Edit Careful reviewer", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Spending limit", { exact: true }).selectOption("20");
  await page.getByRole("button", { name: "Save role", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Agents already running keep the version they started with");
  expect((await state(page)).roles.items[0]).toMatchObject({ name: "Careful reviewer", v: 2, limit: 20, from: "starter-reviewer", scope: "personal" });

  const dialog = await startAgent(page);
  const start = dialog.getByRole("group", { name: "Start from" });
  await expect(start.getByRole("radio", { name: /^Builder/ })).toBeChecked();
  await expect(start.getByRole("radio", { name: /^Reviewer/ })).toHaveCount(0);
  await start.getByRole("radio", { name: /Careful reviewer/ }).check();
  const trigger = dialog.getByRole("button", { name: /^Model/ });
  await expect(trigger).toContainText(model);
  await expect(trigger).toContainText("Veltic AI");
  await expect(dialog.getByLabel("Spending limit")).toHaveValue("20");
  await expect(start).toContainText("Careful reviewer role · 7 rules · GitHub, Sentry · Plan mode");
  await start.getByRole("button", { name: "Details", exact: true }).click();
  await expect(start.locator("#ro-details")).toContainText("Name the exact file and line for every finding.");
  await dialog.getByLabel("Name", { exact: true }).fill("Review billing");
  await dialog.getByLabel("What should it work on?").fill("Review the billing change before it is shared");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page).toHaveURL(/agent\.html/);
  const agent = (await state(page)).agents.find((a: any) => a.name === "Review billing");
  expect(agent).toMatchObject({ model, aiAccess: { source: "veltic" }, workMode: "plan", usage: { limit: 20 }, role: { name: "Careful reviewer", v: 2, scope: "personal" } });
  expect(agent.role.snapshot.rules).toHaveLength(7);
  expect(agent.role.snapshot.tools).toEqual(["github", "sentry"]);

  await page.getByRole("button", { name: "Careful reviewer role", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("as Review billing started");
  await page.getByRole("button", { name: "View instructions", exact: true }).click();
  const view = page.getByRole("dialog", { name: "Instructions for Review billing" });
  const layer = view.locator(".mem-layer", { hasText: "Role · Careful reviewer" });
  await expect(layer).toContainText("Say plainly when the change looks ready.");
  await expect(layer.locator(".mem-line.is-ignored")).toContainText("Prefer npm for installs");
  const kinds = await view.locator(".mem-layer header strong").allTextContents();
  expect(kinds.indexOf("Role · Careful reviewer")).toBe(kinds.indexOf("This agent") - 1);
});

test("Clear returns to Builder and New role keeps the draft agent", async ({ page }) => {
  const dialog = await startAgent(page);
  const start = dialog.getByRole("group", { name: "Start from" });
  const before = await dialog.getByRole("button", { name: /^Model/ }).textContent();
  await start.getByRole("radio", { name: /^Docs writer/ }).check();
  await expect(dialog.getByLabel("Spending limit")).toHaveValue("5");
  await start.getByRole("button", { name: /^Clear/ }).click();
  await expect(start.getByRole("radio", { name: /^Builder/ })).toBeChecked();
  await expect(start.getByRole("radio", { name: /^Builder/ })).toBeFocused();
  expect(await dialog.getByRole("button", { name: /^Model/ }).textContent()).toBe(before);
  await expect(dialog.getByLabel("Spending limit")).toHaveValue("10");

  await dialog.getByLabel("Name", { exact: true }).fill("Draft kept");
  await start.getByRole("button", { name: "New role…", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Start an agent" }).getByLabel("Name", { exact: true })).toHaveValue("Draft kept");
  await page.getByRole("dialog", { name: "Start an agent" }).getByRole("button", { name: "New role…", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New role" });
  await editor.getByLabel("Name", { exact: true }).fill("Release captain");
  await editor.getByLabel("Work mode", { exact: true }).selectOption("discuss");
  await editor.getByRole("button", { name: "Create role", exact: true }).click();
  const back = page.getByRole("dialog", { name: "Start an agent" });
  await expect(back.getByLabel("Name", { exact: true })).toHaveValue("Draft kept");
  await expect(back.getByRole("radio", { name: /Release captain/ })).toBeChecked();
  await expect(back.getByRole("group", { name: "Start from" })).toContainText("Release captain role · No extra rules · Discuss mode");
});

test("a project role is shared with members while agents from it stay private", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Agent roles", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("No shared roles in Lumen yet");
  await page.getByRole("button", { name: "New role", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "New role" });
  await expect(editor.getByLabel("Who can use it")).toHaveValue("project:lumen");
  await editor.getByLabel("Name", { exact: true }).fill("Release checklist");
  await editor.getByLabel("Purpose", { exact: true }).fill("Prepares a release and its notes.");
  await editor.getByRole("checkbox", { name: /Release notes/ }).check();
  await editor.getByRole("button", { name: "Create role", exact: true }).click();
  await expect(page.getByRole("list", { name: "Lumen roles" })).toContainText("Release checklist");

  await patch(page, 's.viewer = "sarah"');
  const dialog = await startAgent(page);
  const chip = dialog.getByRole("radio", { name: "Release checklist, shared with Lumen members" });
  await chip.check();
  await dialog.getByLabel("Name", { exact: true }).fill("Sarah's release");
  await dialog.getByLabel("What should it work on?").fill("Prepare the next release");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page).toHaveURL(/agent\.html/);
  let saved = await state(page);
  const agent = saved.agents.find((a: any) => a.name === "Sarah's release");
  expect(agent).toMatchObject({ owner: "sarah", role: { name: "Release checklist", scope: "project", project: "lumen" } });
  expect(saved.roles.items[0]).toMatchObject({ owner: "pawel", scope: "project", project: "lumen" });

  await patch(page, 's.viewer = "pawel"');
  await page.goto("agents.html?project=lumen");
  await expect(page.getByText("Sarah's release")).toHaveCount(0);
  await page.goto(`agent.html?id=${agent.id}`);
  await expect(page.getByRole("button", { name: "Release checklist role" })).toHaveCount(0);
  saved = await state(page);
  expect(saved.agents.find((a: any) => a.id === agent.id).owner).toBe("sarah");
});

test("importing an agent file shows what was understood before saving", async ({ page }) => {
  await page.goto("index.html");
  await personalRoles(page);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import a role" });
  const save = dialog.getByRole("button", { name: "Import role", exact: true });
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Agent file").fill("name: missing frontmatter");
  await expect(dialog).toContainText("doesn’t start with a --- frontmatter block");
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Claude Code subagent", exact: true }).click();
  const preview = dialog.getByRole("region", { name: "What Veltic understood" });
  await expect(preview).toContainText("Security reviewer");
  await expect(preview).toContainText("Claude Code agent file");
  await expect(preview).toContainText(/“opus” → .+/);
  await expect(preview).toContainText("GitHub issues, Sentry");
  await expect(preview).toContainText("Read, Grep, Glob are built into every workspace");
  await expect(preview).toContainText("Plan · the file allows no edits");
  await expect(preview.getByRole("listitem")).toHaveCount(4);
  await dialog.getByRole("button", { name: "Copilot agent", exact: true }).click();
  await expect(preview).toContainText("Docs helper");
  await expect(preview).toContainText("Copilot agent file");
  await expect(preview).toContainText("Project default");
  await save.click();
  await expect(page.getByTestId("notification")).toContainText("Imported Docs helper from a Copilot file");
  const role = (await state(page)).roles.items[0];
  expect(role).toMatchObject({ name: "Docs helper", imported: "copilot", tools: ["github", "browser"], mode: "", scope: "personal" });
  expect(role.model.mode).toBe("fixed");
  expect(await page.evaluate((m) => mdModel(m).lab, role.model.model)).toBe("openai");
});

test("exporting a role writes each harness's own agent file", async ({ page }) => {
  await page.goto("index.html");
  await personalRoles(page);
  await page.getByRole("button", { name: "Export Reviewer", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export Reviewer" });
  const code = dialog.locator(".ro-code");
  await expect(dialog.getByRole("radio", { name: "Claude Code" })).toHaveAttribute("aria-checked", "true");
  await expect(dialog.locator(".ro-path")).toHaveText(".claude/agents/reviewer.md");
  await expect(code).toContainText("name: reviewer");
  await expect(code).toContainText("tools: Read, Grep, Glob, Bash, mcp__github, mcp__sentry");
  await expect(code).not.toContainText("Edit, Write");
  await dialog.getByRole("radio", { name: "Copilot" }).click();
  await expect(dialog.locator(".ro-path")).toHaveText(".github/agents/reviewer.agent.md");
  await expect(code).toContainText("tools: ['codebase', 'search', 'githubRepo', 'sentry']");
  await dialog.getByRole("radio", { name: "OpenCode" }).click();
  await expect(dialog.locator(".ro-path")).toHaveText(".opencode/agent/reviewer.md");
  await expect(code).toContainText("mode: subagent");
  await expect(code).toContainText("write: false");
  await dialog.getByRole("radio", { name: "Codex" }).click();
  await expect(code).toContainText("## Role: Reviewer");
  await expect(code).toContainText(".agents/skills/security-review/SKILL.md");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("reviewer-codex.md");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Personal preferences" })).toBeVisible();
});

test("a role whose model the organization turned off waits for an explicit choice", async ({ page }) => {
  await page.goto("index.html");
  const model = await fastVelticModel(page);
  const lab = await page.evaluate((m) => mdModel(m).lab, model);
  await patch(page, `s.roles = { items: [{ id: "role-x", owner: "pawel", scope: "personal", name: "Quick fixer", purpose: "Small fixes.", color: "amber", icon: "", model: { mode: "fixed", source: "veltic", model: ${JSON.stringify(model)} }, rules: [{ id: "r1", text: "Keep fixes small." }], tools: [], skills: [], mode: "", limit: null, target: "", v: 1 }] }; s.organization.models = { kindsOff: [], labsOff: [${JSON.stringify(lab)}] };`);
  await page.reload();
  await personalRoles(page);
  await expect(page.getByRole("list", { name: "Your roles" })).toContainText("Model off in Larkspur");
  const dialog = await startAgent(page);
  await dialog.getByRole("radio", { name: /Quick fixer/ }).check();
  await expect(dialog.getByRole("button", { name: /^Model/ })).toContainText("Choose a model");
  await expect(dialog).toContainText(`This role’s model, ${model} through Veltic AI, isn’t allowed in Larkspur. Choose a model to continue.`);
  await dialog.getByLabel("Name", { exact: true }).fill("Waits");
  await dialog.getByLabel("What should it work on?").fill("Fix a small thing");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Choose a model for this agent.");
  expect((await state(page)).agents.some((a: any) => a.name === "Waits")).toBe(false);
});

for (const width of [390, 1280])
  test(`roles in Start agent, settings and the editor fit ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const dialog = await startAgent(page);
    await dialog.getByRole("radio", { name: /^Reviewer/ }).check();
    const fits = () => dialog.evaluate((d) => d.scrollWidth <= d.clientWidth && document.documentElement.scrollWidth <= innerWidth);
    expect(await fits()).toBe(true);
    const chip = (await dialog.getByRole("radio", { name: /^Reviewer/ }).locator("..").boundingBox())!;
    expect(chip.height).toBeGreaterThanOrEqual(width < 600 ? 40 : 30);
    await page.keyboard.press("Escape");
    await personalRoles(page);
    expect(await page.getByRole("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
    await page.getByRole("button", { name: "Customize Bug fixer", exact: true }).click();
    expect(await page.getByRole("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
