import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function ask(page: Page, question: string) {
  await page.getByRole("textbox", { name: "Ask Veltic" }).fill(question);
  await page.getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  const panel = page.getByRole("dialog", { name: "Ask Veltic" });
  await expect(panel.locator('.ask-turn[aria-busy="true"]')).toHaveCount(0);
  return panel;
}

test("Ask Veltic answers what needs you and turns a quick answer into an approved plan", async ({ page }) => {
  await page.goto("index.html");
  const panel = await ask(page, "What needs me?");
  const log = panel.getByRole("log", { name: "Ask Veltic conversation" });
  await expect(log.getByRole("link", { name: "CSV validation" })).toBeVisible();
  await expect(log.getByRole("link", { name: /LUM-19/ })).toBeVisible();
  await expect(panel).toContainText("Sees only what you can see. Actions wait for your approval.");

  await log.getByRole("button", { name: "Ignore unknown columns" }).click();
  const plan = log.getByRole("region", { name: "Plan: Answer a question" });
  await expect(plan.getByRole("radio", { name: "Ignore unknown columns" })).toBeChecked();
  await expect(plan).toContainText("Needs your approval");
  expect((await state(page)).agents.find((a: any) => a.id === "csv-import").events.some((e: any) => e.kind === "question" && !e.answered)).toBe(true);

  await plan.getByRole("button", { name: "Send answer" }).click();
  await expect(plan).toContainText("Pending");
  await expect(plan).toContainText("Done");
  await expect(plan.getByRole("button", { name: "Send answer" })).toHaveCount(0);
  const csv = (await state(page)).agents.find((a: any) => a.id === "csv-import");
  expect(csv.events.find((e: any) => e.kind === "question").answer).toBe("Ignore unknown columns");
  await expect(panel.getByRole("textbox", { name: "Ask Veltic" })).toBeFocused();
});

test("a sentence in Ctrl+K falls through to Ask, scoped to the project tab", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox").fill("what is blocked right now?");
  await expect(palette.getByRole("option").first()).toHaveAccessibleName(/^Ask Veltic what is blocked right now\?/);
  await palette.getByRole("combobox").press("Enter");
  const panel = page.getByRole("dialog", { name: "Ask Veltic" });
  await expect(panel.getByRole("button", { name: /Scope: Lumen/ })).toBeVisible();
  await expect(panel.locator(".ask-turn").last()).toContainText("LUM-19");
  await expect(panel.locator(".ask-turn").last()).not.toContainText("CSV validation");

  await panel.getByRole("button", { name: /Scope: Lumen/ }).click();
  await expect(panel.getByRole("button", { name: /Scope: all your projects/ })).toBeVisible();
  const input = panel.getByRole("textbox", { name: "Ask Veltic" });
  await input.fill("");
  await input.press("Backspace");
  await expect(page.getByRole("dialog", { name: "Command palette" }).getByRole("combobox")).toBeFocused();
  await page.getByRole("dialog", { name: "Command palette" }).getByRole("combobox").fill("csv");
  await expect(page.getByRole("dialog", { name: "Command palette" }).getByRole("option").first()).toHaveAccessibleName(/CSV validation/);
});

test("starting an agent from Ask waits for approval, confirms once and opens the workspace", async ({ page }) => {
  await page.goto("index.html");
  const before = (await state(page)).agents.length;
  const panel = await ask(page, "Start an agent on LUM-24");
  const plan = panel.getByRole("region", { name: "Plan: Start an agent" });
  await expect(plan).toContainText("Lumen");
  await expect(plan).toContainText("Export a date range as CSV");
  await expect(plan).toContainText("Claude Code · your subscription");
  await expect(plan).toContainText("$10.00");
  expect((await state(page)).agents.length).toBe(before);

  await plan.getByRole("button", { name: "Start agent" }).click();
  await expect(plan).toContainText(/Pending|Starting/);
  await expect(plan).toContainText("Done", { timeout: 8000 });
  const s = await state(page);
  expect(s.agents.length).toBe(before + 1);
  const agent = s.agents.at(-1);
  expect(agent).toMatchObject({ task: "LUM-24", project: "lumen", owner: "pawel", status: "running" });
  expect(s.tasks.find((t: any) => t.id === "LUM-24").status).toBe("doing");
  await plan.getByRole("link", { name: /Open workspace/ }).click();
  await expect(page).toHaveURL(new RegExp(`agent\\.html\\?id=${agent.id}`));
});

test("merging, discarding and raising limits are never done from a sentence", async ({ page }) => {
  await page.goto("index.html");
  let panel = await ask(page, "Merge LUM-19");
  const handoff = panel.getByRole("region", { name: "Merging happens in the review" });
  await expect(handoff).toBeVisible();
  expect((await state(page)).sharedChanges.find((s: any) => s.task === "LUM-19").status).toBe("review");
  await expect(handoff.getByRole("link", { name: /Open the LUM-19 review/ })).toHaveAttribute("href", "project.html?project=lumen&task=LUM-19");

  await panel.getByRole("textbox", { name: "Ask Veltic" }).fill("Raise the Auth API limit to $20");
  await panel.getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  await expect(panel.getByRole("region", { name: "Spending limits change in Usage" }).getByRole("link", { name: /Open usage/ })).toHaveAttribute("href", "agent.html?id=auth-api&do=usage");
  expect((await state(page)).agents.find((a: any) => a.id === "auth-api").usage.limit).toBe(5);

  await panel.getByRole("textbox", { name: "Ask Veltic" }).fill("Discard the replay timeline changes");
  await panel.getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  await expect(panel.locator(".ask-turn").last()).toContainText("has no working changes to discard");

  await panel.getByRole("textbox", { name: "Ask Veltic" }).fill("Discard the email sign-in changes");
  await panel.getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  await panel.getByRole("link", { name: /Review what would be discarded/ }).click();
  await expect(page).toHaveURL(/agent\.html\?id=email-signin$/);
  const dialog = page.getByRole("dialog", { name: "Discard working changes?" });
  await expect(dialog).toContainText("lumen-web / src/pages/login.tsx");
  await dialog.getByRole("button", { name: "Keep changes" }).click();
  expect(Object.keys((await state(page)).agents.find((a: any) => a.id === "email-signin").files["lumen-web"]).length).toBeGreaterThan(0);
});

test("Ask sees only your own agents and never acts on a changed question", async ({ page }) => {
  await page.goto("index.html");
  const panel = await ask(page, "What is Sarah working on?");
  const last = panel.locator(".ask-turn").last();
  await expect(last).toContainText("Sarah's agents are private to Sarah");
  await expect(last).toContainText("LUM-22");
  await expect(last).not.toContainText("Webhook signatures");

  await panel.getByRole("textbox", { name: "Ask Veltic" }).fill("Answer CSV validation: reject the import");
  await panel.getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  const plan = panel.getByRole("region", { name: "Plan: Answer a question" });
  await expect(plan.getByRole("radio", { name: "Reject the import" })).toBeChecked();
  await page.evaluate(() => {
    const live = (0, eval)("state");
    live.agents.find((a: any) => a.id === "csv-import").events.find((e: any) => e.kind === "question").text = "Should the import skip empty rows?";
  });
  await plan.getByRole("button", { name: "Send answer" }).click();
  await expect(plan).toContainText("Not applied");
  await expect(plan).toContainText("The question changed");
  expect((await state(page)).agents.find((a: any) => a.id === "csv-import").events.find((e: any) => e.kind === "question").answered).toBeFalsy();
});

test("pausing from Ask stops model work but keeps the app running", async ({ page }) => {
  await page.goto("index.html");
  const panel = await ask(page, "pause my agent");
  await expect(panel.locator(".ask-turn").last()).toContainText("Which agent should I pause?");
  await panel.getByRole("button", { name: "Email sign-in" }).click();
  const plan = panel.getByRole("region", { name: "Plan: Pause an agent" });
  await expect(plan).toContainText("Web and API processes keep running.");
  await plan.getByRole("button", { name: "Pause agent" }).click();
  await expect(plan).toContainText("Done");
  const agent = (await state(page)).agents.find((a: any) => a.id === "email-signin");
  expect(agent.status).toBe("paused");
  expect(agent.terminals.find((t: any) => t.port === 3000).status).toBe("running");
});

test("Today pins projects, opens them in tabs and offers the rest when pop-ups are blocked", async ({ page, context }) => {
  await page.goto("index.html");
  const today = page.getByRole("region", { name: "Today" });
  await expect(today.getByRole("article")).toHaveCount(2);
  await expect(today.getByRole("article", { name: "Ferryman" })).toContainText("1 needs you");
  await expect(today.getByRole("link", { name: "Open Lumen in a new tab" })).toHaveAttribute("target", "_blank");

  await page.getByRole("button", { name: "Pin Kava to Today" }).click();
  await expect(today.getByRole("article")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Unpin Kava from Today" }).first()).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Pin Aldera to Today" }).click();
  await page.getByRole("button", { name: "Pin BugNest to Today" }).click();
  await expect(page.getByTestId("notification")).toContainText("Today holds up to 4 projects");
  await today.getByRole("button", { name: "Unpin Ferryman from Today" }).click();
  await expect(today.getByRole("article")).toHaveCount(3);
  expect((await state(page)).pins.pawel).toEqual(["lumen", "kava", "aldera"]);

  const opened: string[] = [];
  context.on("page", (p) => opened.push(p.url()));
  await page.getByRole("button", { name: "Open all in tabs" }).click();
  await page.waitForTimeout(500);
  const offered = await page.locator("#today-blocked [data-today-rest]").count();
  expect(opened.length + offered).toBe(3);
  expect(opened.length).toBeGreaterThan(0);
});

test("the companion asks in a full-screen sheet without gaining the command palette", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("companion.html");
  await page.getByRole("textbox", { name: "Ask Veltic" }).fill("How is Auth API going?");
  await page.getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  const panel = page.getByRole("dialog", { name: "Ask Veltic" });
  await expect(panel.locator(".ask-turn").last()).toContainText("working");
  await expect(panel.getByRole("link", { name: "Auth API" })).toHaveAttribute("href", "companion.html?view=agents&id=auth-api");
  const box = await panel.boundingBox();
  expect(box!.height).toBe(844);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toHaveCount(0);
});
