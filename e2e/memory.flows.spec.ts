import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function openInstructions(page: Page, agent = "email-signin") {
  await page.goto(`agent.html?id=${agent}`);
  await page.getByRole("button", { name: "Workspace options" }).click();
  await page.getByRole("dialog", { name: "Workspace" }).getByRole("button", { name: "View", exact: true }).click();
  return page.getByRole("dialog", { name: `Instructions for ${agent === "email-signin" ? "Email sign-in" : "Auth API"}` });
}

test("effective instructions show every layer, what wins and export as Markdown", async ({ page }) => {
  const view = await openInstructions(page);
  const required = view.locator(".mem-line.is-required");
  await expect(required).toHaveCount(2);
  await expect(required.first()).toContainText("Never commit secrets");
  const ignored = view.locator(".mem-line.is-ignored");
  await expect(ignored).toContainText("Install dependencies with npm install.");
  await expect(ignored).toContainText("Ignored: conflicts with a Required organization rule");
  await expect(view.locator(".mem-line.is-overridden")).toContainText("Overridden by Project");
  await expect(view).toContainText("Repository · lumen-api/AGENTS.md");
  await expect(view).toContainText("Write UI copy in sentence case.");
  await expect(view.getByRole("radio", { name: "API model" })).toHaveAttribute("aria-checked", "true");
  await view.getByRole("radio", { name: "Claude Code" }).click();
  await expect(view).toContainText("managed CLAUDE.md");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export as Markdown" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("email-sign-in-instructions.md");
  const text = await (await file.createReadStream()).toArray().then((c) => Buffer.concat(c).toString());
  expect(text).toContain("Compiled for Claude Code");
  expect(text).toContain("- **Required:** Use pnpm for JavaScript projects. Do not use npm or yarn.");
  expect(text).toContain("~~Install dependencies with npm install.~~");
});

test("project instructions warn about conflicts, keep history and restore a version", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Instructions" }).click();
  const editor = page.getByRole("region", { name: "Lumen instructions" });
  await expect(editor.getByLabel("Rule 3", { exact: true })).toHaveValue("Use short imperative commit messages without prefixes.");
  await expect(editor).toContainText("May conflict with Organization · Larkspur");
  await editor.getByRole("button", { name: "Add a rule" }).click();
  await editor.getByLabel("Rule 4", { exact: true }).fill("Install packages with yarn.");
  await expect(editor).toContainText("(Required)");
  await expect(editor).toContainText("The Required rule wins.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toContainText("Changes saved");
  let s = await state(page);
  expect(s.instructions.layers["project:lumen"].history).toHaveLength(3);
  expect(s.projects.find((p: any) => p.id === "lumen").instructions).toContain("- Install packages with yarn.");

  await editor.getByText("History · 3 versions").click();
  await editor.getByRole("button", { name: "Restore v2" }).click();
  await expect(page.getByTestId("notification")).toContainText("Restored version 2");
  s = await state(page);
  expect(s.instructions.layers["project:lumen"].history.at(-1)).toMatchObject({ v: 4, summary: "Restored v2" });
  expect(s.projects.find((p: any) => p.id === "lumen").instructions).not.toContain("yarn");
});

test("credentials and hidden characters never reach saved instructions", async ({ page }) => {
  await page.goto("index.html");
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: /Your instructions/ }).click();
  const everywhere = page.getByRole("region", { name: "Everywhere" });
  await everywhere.getByRole("button", { name: "Add a rule" }).click();
  await everywhere.getByLabel("Rule 3", { exact: true }).fill("Deploy with token=ghp_abcdefghijklmnopqrstuvwxyz123456");
  await expect(everywhere).toContainText("Looks like a credential");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("notification")).toContainText("Remove the credential before saving");
  expect((await state(page)).instructions.layers["personal:pawel"].rules).toHaveLength(2);

  await everywhere.getByLabel("Rule 3", { exact: true }).fill("Answer in English\u202Eplease");
  await expect(everywhere).toContainText("U+202E");
  await everywhere.getByRole("button", { name: "Remove them" }).click();
  await expect(everywhere.getByLabel("Rule 3", { exact: true })).toHaveValue("Answer in Englishplease");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toContainText("Changes saved");
  expect((await state(page)).instructions.layers["personal:pawel"].rules.at(-1).text).toBe("Answer in Englishplease");
});

test("suggestions come from your own messages and change nothing until accepted", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("textbox", { name: /Message Email sign-in/ }).fill("From now on, always add a loading state to async buttons.");
  await page.keyboard.press("Enter");
  const notice = page.locator(".chat-memory");
  await expect(notice).toContainText("Veltic noticed a preference: “Always add a loading state to async buttons.”");
  expect((await state(page)).instructions.layers["personal:pawel:lumen"].rules.map((r: any) => r.text)).not.toContain("Always add a loading state to async buttons.");
  await notice.getByRole("button", { name: "Review" }).click();

  const suggestions = page.getByRole("region", { name: "Suggestions" });
  await expect(suggestions.getByRole("article")).toHaveCount(3);
  const first = suggestions.getByRole("article").first();
  await expect(first).toContainText("From your message to Email sign-in");
  await expect(first.getByLabel("Add to")).toHaveValue("personal:pawel:lumen");
  await first.getByRole("button", { name: "Accept" }).click();
  await expect(page.getByTestId("notification")).toContainText("Added to Personal · Lumen");
  await expect(page.getByRole("region", { name: "Only in Lumen" }).getByLabel("Rule 2", { exact: true })).toHaveValue("Always add a loading state to async buttons.");

  const deps = suggestions.getByRole("article").filter({ hasText: "Ask before adding a new dependency." });
  await deps.getByRole("button", { name: "Never suggest this" }).click();
  await expect(suggestions.getByRole("article")).toHaveCount(1);
  const s = await state(page);
  expect(s.instructions.never.pawel).toContain("Ask before adding a new dependency.");
  await page.keyboard.press("Escape");
  await expect(notice).toContainText("Added to your instructions");
});

test("personal instructions stay private and only the owner edits organization rules", async ({ page }) => {
  await page.goto("index.html");
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: "Demo tools" }).click();
  await page.getByRole("button", { name: /^Sarah/ }).click();
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: /Your instructions/ }).click();
  await expect(page.getByRole("region", { name: "Everywhere" }).getByLabel("Rule 1", { exact: true })).toHaveValue("Keep webhook handlers idempotent.");
  await expect(page.getByRole("dialog")).not.toContainText("Explain trade-offs");
  await expect(page.getByRole("region", { name: "Suggestions" })).toHaveCount(0);

  await page.getByRole("button", { name: /^Organization/ }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Instructions" }).click();
  await expect(page.getByRole("region", { name: "Organization instructions" }).getByLabel("Rule 1", { exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("The organization owner can change these.");
});
