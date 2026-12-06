import { test, expect, type Page } from "@playwright/test";

const key = "veltic.mvp.v1";
async function stateOf(page: Page) { return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key); }
async function catchUp(page: Page) {
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Catch up", exact: true }).click();
}
async function pin(page: Page, title: string, body: string) {
  await page.getByLabel("Note title", { exact: true }).fill(title);
  await page.getByLabel("Decision or context", { exact: true }).fill(body);
  await page.getByRole("button", { name: "Pin note", exact: true }).click();
}

test("catch-up records only reviewed progress and keeps later updates unread across reload", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await catchUp(page);
  await expect(page.getByRole("dialog")).toContainText("No review snapshot from this workspace");
  await page.getByRole("button", { name: "Mark updates reviewed", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("No unread updates");
  const previous = (await stateOf(page)).continuityRead["pawel:email-signin"];
  await page.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    const a = s.agents.find((a: any) => a.id === "email-signin");
    a.events.push({ kind: "system", text: "A new instruction arrived after the catch-up was reviewed.", time: "Now" });
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await page.reload();
  await catchUp(page);
  await expect(page.getByRole("dialog")).toContainText("1 update since your last catch-up");
  await expect(page.getByRole("list", { name: "Updates since last catch-up" })).toContainText("A new instruction arrived");
  expect((await stateOf(page)).continuityRead["pawel:email-signin"]).toEqual(previous);
  await page.getByRole("button", { name: "Mark updates reviewed", exact: true }).click();
  await page.reload();
  await catchUp(page);
  await expect(page.getByRole("dialog")).toContainText("No unread updates");
});

test("pinned decisions persist across own project agents, stay private and capture an immutable copy for new work", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await catchUp(page);
  await page.getByRole("button", { name: "Open pinned context", exact: true }).click();
  await pin(page, "Keep existing sign-in", "Keep GitHub sign-in alongside the email option.");
  await page.getByRole("button", { name: "Edit note Keep existing sign-in", exact: true }).click();
  await page.getByLabel("Source (optional)", { exact: true }).fill("Customer interview, September 20");
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await page.goto("agent.html?id=csv-import");
  await catchUp(page);
  await page.getByRole("button", { name: "Open pinned context", exact: true }).click();
  await expect(page.getByRole("region", { name: "Private project notes" })).not.toContainText("Keep existing sign-in");
  await page.goto("agent.html?id=auth-api");
  await catchUp(page);
  await page.getByRole("button", { name: "Open pinned context", exact: true }).click();
  await expect(page.getByRole("region", { name: "Private project notes" })).toContainText("Customer interview, September 20");
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByLabel("Agent mode", { exact: true }).selectOption("plan");
  await page.getByLabel("Message Auth API", { exact: true }).fill("Plan email sign-in");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Context used for this work", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Keep GitHub sign-in alongside the email option.");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await catchUp(page);
  await page.getByRole("button", { name: "Open pinned context", exact: true }).click();
  await page.getByRole("button", { name: "Remove note Keep existing sign-in", exact: true }).click();
  await expect(page.getByRole("region", { name: "Private project notes" })).not.toContainText("Keep existing sign-in");
  await page.reload();
  await page.getByRole("button", { name: "Context used for this work", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Keep GitHub sign-in alongside the email option.");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.evaluate((key) => { const s = JSON.parse(localStorage.getItem(key)!); s.viewer = "sarah"; localStorage.setItem(key, JSON.stringify(s)); }, key);
  await page.goto("agent.html?id=email-signin");
  await expect(page.getByRole("main")).not.toContainText("Customer interview");
  await expect(page.getByRole("button", { name: "Catch up", exact: true })).toHaveCount(0);
});

test("resume checklist uses real saved service and check states and links existing recovery and export", async ({ page }) => {
  await page.goto("agent.html?id=csv-import");
  await catchUp(page);
  await expect(page.getByRole("region", { name: "Suggested next action" })).toContainText("Your answer is needed");
  await page.getByRole("button", { name: "Answer in conversation", exact: true }).click();
  await expect(page.getByLabel("Message CSV validation", { exact: true })).toBeFocused();
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("tab", { name: "API port 4000", exact: true }).click();
  await page.getByRole("button", { name: "Stop API process", exact: true }).click();
  await catchUp(page);
  await page.getByRole("button", { name: "Resume work checklist", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("The app is not ready");
  await expect(page.getByRole("dialog")).toContainText("external provider billing are separate");
  await expect(page.getByRole("button", { name: "Open live preview", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Inspect services", exact: true }).click();
  await expect(page.getByRole("tab", { name: "API port 4000", exact: true })).toHaveAttribute("aria-selected", "true");
  await catchUp(page);
  await page.getByRole("button", { name: "Resume work checklist", exact: true }).click();
  await page.getByRole("button", { name: "Open recovery", exact: true }).click();
  await page.getByRole("button", { name: "Save checkpoint", exact: true }).click();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await catchUp(page);
  await page.getByRole("button", { name: "Resume work checklist", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("1 checkpoint saved");
  await page.getByRole("button", { name: "Export published code", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Export published code");
});

test("catch-up never treats mismatched snapshot checks as current verification", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await page.getByRole("button", { name: "Share for review", exact: true }).click();
  await catchUp(page);
  await expect(page.getByRole("dialog")).toContainText("simulated checks passed on snapshot");
  await page.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    const share = s.sharedChanges.find((share: any) => share.agentId === "email-signin");
    share.checkRuns[0].candidate = "older-candidate";
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await page.reload();
  await catchUp(page);
  await expect(page.getByRole("dialog")).toContainText("Checks are outdated for snapshot");
  await expect(page.getByRole("dialog")).not.toContainText("simulated checks passed on snapshot");
  await page.getByRole("button", { name: "Open task review", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Checks are outdated");
});

for (const width of [320, 390, 1440]) test(`continuity dialogs fit ${width}px and preserve visible actions`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.goto("agent.html?id=email-signin");
  await catchUp(page);
  await page.getByRole("button", { name: "Open pinned context", exact: true }).click();
  await pin(page, "A long decision title that still fits a narrow phone", "Keep the API contract stable when adding new filtering behavior.");
  for (const action of ["Back to catch up", "Resume work checklist"]) {
    await page.getByRole("button", { name: action, exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const footer = page.getByRole("button", { name: action === "Back to catch up" ? "Resume work checklist" : "Return to workspace", exact: true });
    const bounds = await footer.boundingBox();
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
  }
});
