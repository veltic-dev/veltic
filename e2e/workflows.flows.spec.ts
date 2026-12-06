import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function example(page: Page, kind: "sign-in" | "import" | "filters") {
  await page.goto("index.html");
  await page.getByRole("button", { name: "Try a workflow", exact: true }).click();
  await page.getByRole("button", { name: `Try ${kind}`, exact: true }).click();
  await expect(page.getByRole("region", { name: "Current approach" })).toBeVisible();
}
async function current(page: Page) {
  return page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    return state.agents.find((a: { id: string }) => a.id === new URLSearchParams(location.search).get("id"));
  }, key);
}
async function build(page: Page) {
  await page.getByRole("button", { name: "Build this approach", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Fix and recheck", exact: true })).toBeVisible();
}
for (const [kind, option, choice, scenario] of [
  ["sign-in", "Email and password", "password", "signin"],
  ["import", "Ignore extra columns", "ignore", "csv"],
  ["filters", "Across visits", "persistent", "filters"],
] as const) test(`${kind} walkthrough changes code and preview, fails, repairs and survives reload`, async ({ page }) => {
  await example(page, kind);
  const before = await current(page);
  await page.getByRole("button", { name: option, exact: true }).click();
  expect((await current(page)).files).toEqual(before.files);
  await build(page);
  const failed = await current(page);
  expect(failed.product).toMatchObject({ scenario, phase: "failed", choice, revision: 1 });
  expect(failed.files).not.toEqual(before.files);
  await page.getByRole("button", { name: "Inspect failed check", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("failed");
  await page.getByRole("dialog").getByRole("button", { name: "Fix and recheck", exact: true }).click();
  await expect(page.getByRole("region", { name: "Current approach" })).toContainText("Ready to review");
  expect((await current(page)).product).toMatchObject({ phase: "ready", revision: 2 });
  await page.reload();
  await expect(page.getByRole("region", { name: "Current approach" })).toContainText("Ready to review");
  if (kind === "sign-in") {
    const preview = page.frameLocator("iframe");
    await preview.getByLabel("Email address", { exact: true }).fill("invalid");
    await preview.getByLabel("Password", { exact: true }).fill("password123");
    await preview.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(preview.getByRole("status")).toContainText("valid email");
    await preview.getByLabel("Email address", { exact: true }).fill("demo@example.com");
    await preview.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(preview.getByRole("heading", { name: "You’re signed in." })).toBeVisible();
  }
});
test("discuss does not edit files, context is scoped and captured for the next plan", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  const before = await current(page);
  await page.getByLabel("Agent mode", { exact: true }).selectOption("discuss");
  await page.getByLabel("Message Email sign-in", { exact: true }).fill("Should this use an email link?");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  expect((await current(page)).files).toEqual(before.files);
  await page.getByRole("button", { name: "Context", exact: true }).click();
  await page.getByLabel("Personal instructions", { exact: true }).fill("Keep my draft copy private.");
  await page.getByLabel("Reference a file", { exact: true }).selectOption({ index: 1 });
  await page.getByRole("button", { name: "Save context", exact: true }).click();
  await page.getByLabel("Agent mode", { exact: true }).selectOption("plan");
  await page.getByLabel("Message Email sign-in", { exact: true }).fill("Add email sign-in");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Context used for this work", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Keep my draft copy private.");
  await expect(page.getByRole("dialog")).toContainText("lumen-web/");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.goto("agent.html?id=auth-api");
  await page.getByRole("button", { name: "Context", exact: true }).click();
  await expect(page.getByLabel("Personal instructions")).toHaveValue("");
});
test("queued instructions are cancellable and do not silently change working files", async ({ page }) => {
  await example(page, "sign-in");
  await page.getByRole("button", { name: "Email link", exact: true }).click();
  const before = await current(page);
  await page.getByLabel("Instruction timing", { exact: true }).selectOption("next");
  await page.getByLabel("Message Add email sign-in", { exact: true }).fill("Add dashboard filters next");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  expect((await current(page)).files).toEqual(before.files);
  await page.getByText("1 instruction queued", { exact: true }).click();
  await page.getByRole("button", { name: "Cancel queued instruction", exact: true }).click();
  expect((await current(page)).instructionQueue).toHaveLength(0);
  await page.getByLabel("Instruction timing", { exact: true }).selectOption("next");
  await page.getByLabel("Message Add email sign-in", { exact: true }).fill("Remember dashboard filters");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Run next", exact: true }).click();
  expect((await current(page)).product.scenario).toBe("filters");
});
test("checkpoints restore code, preserve the current attempt and recover a failed worker", async ({ page }) => {
  await example(page, "sign-in");
  await page.getByRole("button", { name: "Email link", exact: true }).click();
  const initial = await current(page);
  await build(page);
  await page.getByRole("button", { name: "Fix and recheck", exact: true }).click();
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Checkpoints", exact: true }).click();
  await page.getByRole("button", { name: "Compare & restore", exact: true }).last().click();
  await expect(page.getByRole("dialog")).toContainText("Published main, shared reviews and the conversation stay intact");
  await page.getByRole("button", { name: "Restore working code", exact: true }).click();
  expect((await current(page)).files).toEqual(initial.files);
  expect((await current(page)).checkpoints.some((c: { label: string }) => c.label === "Attempt kept before restore")).toBe(true);
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Checkpoints", exact: true }).click();
  await page.getByText("Explore recovery", { exact: true }).click();
  await page.getByRole("button", { name: "Restart worker", exact: true }).click();
  await expect(page.getByRole("button", { name: "Restore worker", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Restore worker", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("status", { name: "Current work" })).toContainText("Worker restored");
  expect((await current(page)).files).toEqual(initial.files);
});
test("phone walkthrough and context dialog fit without losing access to chat and preview", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await example(page, "filters");
  await page.getByRole("button", { name: "This session only", exact: true }).click();
  await build(page);
  await page.getByRole("button", { name: "Fix and recheck", exact: true }).click();
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await expect(page.locator("iframe")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("tab", { name: "Chat", exact: true }).click();
  await page.getByRole("button", { name: "Context", exact: true }).click();
  expect(await page.getByRole("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
});
test("queued discussion preserves its mode and only charges when run", async ({ page }) => {
  await example(page, "filters");
  await page.getByRole("button", { name: "Across visits", exact: true }).click();
  const before = await current(page);
  await page.getByLabel("Agent mode", { exact: true }).selectOption("discuss");
  await page.getByLabel("Instruction timing", { exact: true }).selectOption("next");
  await page.getByLabel("Message Remember dashboard filters", { exact: true }).fill("Could this work without a database?");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  expect((await current(page)).usage.model).toBe(before.usage.model);
  await page.getByText("1 instruction queued", { exact: true }).click();
  await page.getByRole("button", { name: "Run next", exact: true }).click();
  const after = await current(page);
  expect(after.product).toEqual(before.product);
  expect(after.files).toEqual(before.files);
  expect(after.usage.model).toBeGreaterThan(before.usage.model);
  await expect(page.getByLabel("Agent mode", { exact: true })).toHaveValue("discuss");
});
test("stopping a recovering worker cancels restart and retains working files", async ({ page }) => {
  const now = new Date();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  await example(page, "sign-in");
  const before = await current(page);
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Checkpoints", exact: true }).click();
  await page.getByText("Explore recovery", { exact: true }).click();
  await page.getByRole("button", { name: "Restart worker", exact: true }).click();
  await page.getByRole("button", { name: "Restore worker", exact: true }).click();
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.clock.fastForward(5000);
  await page.reload();
  const after = await current(page);
  expect(after.status).toBe("stopped");
  expect(after.files).toEqual(before.files);
  expect(after.terminals.every((t: { status: string }) => t.status === "stopped")).toBe(true);
  await expect(page.getByRole("button", { name: "Restore worker", exact: true })).toHaveCount(0);
});
test("starting another plan cannot turn a failed working revision into a passing review", async ({ page }) => {
  await example(page, "sign-in");
  await page.getByRole("button", { name: "Email link", exact: true }).click();
  await build(page);
  const failed = await current(page);
  await page.getByLabel("Message Add email sign-in", { exact: true }).fill("Add customer CSV import next");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  expect((await current(page)).files).toEqual(failed.files);
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await page.getByRole("button", { name: "Share for review", exact: true }).click();
  await page.goto(`project.html?project=${failed.project}&task=${failed.task}`);
  await expect(page.getByRole("dialog")).toContainText("1 of 2 checks passed");
  await expect(page.getByRole("dialog").getByRole("button", { name: /Merge .* files into main/ })).toBeDisabled();
});
