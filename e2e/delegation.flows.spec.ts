import { test, expect, type Page } from "@playwright/test";

const key = "veltic.mvp.v1";
async function saved(page: Page) { return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key); }
async function open(page: Page) {
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Explore delegation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Delegation & context", exact: true })).toBeVisible();
}
async function delegate(page: Page) {
  await open(page);
  await page.getByLabel("Approach", { exact: true }).selectOption("specialist");
}

test("handoff cost comparison accounts for cold context, write premiums and the loss of cheap-worker savings", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await delegate(page);
  await expect(page.getByTestId("dg-solo-cost")).toHaveText("$0.8500");
  await expect(page.getByTestId("dg-delegated-cost")).toHaveText("$0.3508");
  await page.getByText("Costs and assumptions", { exact: true }).click();
  await expect(page.getByTestId("dg-breakeven")).toContainText("53,920 tokens");
  await expect(page.getByRole("dialog")).toContainText("All output includes billed reasoning");
  await page.getByLabel("Reviewer context", { exact: true }).selectOption("cold");
  await expect(page.getByTestId("dg-solo-cost")).toHaveText("$2.0000");
  await expect(page.getByTestId("dg-delegated-cost")).toHaveText("$1.5008");
  await page.getByLabel("Reviewer context", { exact: true }).selectOption("warm");
  await page.getByLabel("Context to transfer", { exact: true }).selectOption("full");
  await expect(page.getByTestId("dg-delegated-cost")).toHaveText("$1.5108");
  await expect(page.getByRole("button", { name: "Prepare handoff", exact: true })).toBeDisabled();
  await page.getByText("Handoff limits and session", { exact: true }).click();
  await page.getByRole("checkbox", { name: /Write transferred context to cache/ }).check();
  await expect(page.getByTestId("dg-delegated-cost")).toHaveText("$1.8108");
  await expect(page.getByTestId("dg-breakeven")).toContainText("43,136 tokens");
  await page.getByLabel("Context to transfer", { exact: true }).selectOption("compact");
  await page.getByRole("checkbox", { name: /Write transferred context to cache/ }).uncheck();
  await page.getByLabel("Specialist model", { exact: true }).selectOption("GPT-6 Luna");
  await expect(page.getByTestId("dg-delegated-cost")).toHaveText("$0.3300");
  await page.getByLabel("Reviewer session", { exact: true }).selectOption("new");
  await expect(page.getByTestId("dg-delegated-cost")).toHaveText("$1.4800");
  await expect(page.getByRole("dialog")).toContainText("provider KV caches cannot");
});

test("independent work permits bounded parallelism while a refactor remains sequential", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await delegate(page);
  await page.getByLabel("Use case", { exact: true }).selectOption("research");
  await page.getByLabel("Specialists in parallel", { exact: true }).selectOption("3");
  await expect(page.getByRole("dialog")).toContainText("Independent investigations can run in parallel");
  await expect(page.getByRole("button", { name: "Prepare handoff", exact: true })).toBeDisabled();
  await page.getByText("Handoff limits and session", { exact: true }).click();
  await page.getByLabel("Maximum specialists", { exact: true }).selectOption("2");
  await expect(page.getByLabel("Specialists in parallel", { exact: true })).toHaveValue("2");
  await expect(page.getByRole("button", { name: "Prepare handoff", exact: true })).toBeEnabled();
  await page.getByLabel("Maximum specialists", { exact: true }).selectOption("3");
  await page.getByLabel("Specialists in parallel", { exact: true }).selectOption("3");
  await page.getByLabel("Context to transfer", { exact: true }).selectOption("full");
  await expect(page.getByRole("dialog")).toContainText("exceeds 272K input tokens");
  await expect(page.getByTestId("dg-delegated-cost")).toHaveText("$8.0424");
  await page.getByLabel("Use case", { exact: true }).selectOption("refactor");
  await expect(page.getByLabel("Specialists in parallel", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("These stages depend on each other");
  await expect(page.getByTestId("dg-delegated-cost")).toHaveText("$1.5108");
});

test("handoffs preserve exact artifacts, require explicit sending and reject stale evidence", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  const before = await saved(page);
  await delegate(page);
  await page.getByText("Edit handoff objective", { exact: true }).click();
  await page.getByLabel("Handoff objective", { exact: true }).fill("Investigate the validation path without changing the API.");
  await page.getByRole("button", { name: "Prepare handoff", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Prepared, not sent");
  expect((await saved(page)).agents.find((a: any) => a.id === "email-signin").delegation).toBeUndefined();
  await page.getByText("Try an older check receipt", { exact: true }).click();
  await page.getByRole("button", { name: "Use older demo receipt", exact: true }).click();
  await expect(page.getByTestId("dg-evidence")).toContainText("Outdated check receipt");
  await expect(page.getByRole("button", { name: "Send handoff (demo)", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Edit handoff", exact: true }).click();
  await page.getByRole("button", { name: "Prepare handoff", exact: true }).click();
  await expect(page.getByRole("button", { name: "Send handoff (demo)", exact: true })).toBeEnabled();
  await page.getByRole("dialog").getByText(/lumen-web \/ /).first().click();
  await page.getByRole("button", { name: "Include this source", exact: true }).first().click();
  await expect(page.getByRole("dialog")).toContainText("1 source file explicitly retrieved");
  await page.getByRole("button", { name: "Send handoff (demo)", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Handoff receipt", exact: true })).toBeVisible();
  const after = await saved(page);
  const source = after.agents.find((a: any) => a.id === "email-signin");
  const packet = source.delegation.packets[0];
  expect(packet).toMatchObject({ owner: "pawel", agent: source.id, project: source.project, status: "recorded-demo", objective: "Investigate the validation path without changing the API.", retrieved: [0] });
  expect(packet.receipt.revision).toBe(packet.revision);
  expect(packet.artifacts[0].content).toBe(source.files[packet.artifacts[0].repo][packet.artifacts[0].file]);
  expect(source.files).toEqual(before.agents.find((a: any) => a.id === source.id).files);
  expect(source.events.filter((e: any) => e.delegation === packet.id)).toHaveLength(1);
  expect(source.events.at(-1).text).toContain("No provider execution started");
  await page.reload();
  await open(page);
  await page.getByRole("button", { name: "View receipt", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText(packet.revision);
  await expect(page.getByRole("dialog")).toContainText("immutable local receipt");
});

test("delegation preferences persist for one private agent without changing a teammate", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await delegate(page);
  await page.getByLabel("Specialist model", { exact: true }).selectOption("GPT-6 Luna");
  await page.getByText("Handoff limits and session", { exact: true }).click();
  await page.getByLabel("Maximum handoff tokens", { exact: true }).fill("6000");
  await page.getByLabel("Maximum specialists", { exact: true }).selectOption("2");
  await page.getByRole("button", { name: "Save preferences", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Settings saved");
  await page.reload(); await open(page);
  await expect(page.getByLabel("Specialist model", { exact: true })).toHaveValue("GPT-6 Luna");
  await page.getByText("Handoff limits and session", { exact: true }).click();
  await expect(page.getByLabel("Maximum handoff tokens", { exact: true })).toHaveValue("6000");
  await expect(page.getByLabel("Maximum specialists", { exact: true })).toHaveValue("2");
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await page.getByRole("button", { name: "Sarah View their private workspaces", exact: true }).click();
  await page.goto("agent.html?id=email-signin");
  await expect(page.getByRole("button", { name: "Workspace options", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Explore delegation", exact: true })).toHaveCount(0);
  const state = await saved(page);
  expect(state.agents.filter((a: any) => a.owner === "sarah").every((a: any) => !a.delegation)).toBe(true);
  expect(state.agents.find((a: any) => a.id === "email-signin").delegation.settings.handoffCap).toBe(6000);
});

for (const width of [320, 390, 1024, 1440]) test(`delegation and handoff controls fit ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("agent.html?id=email-signin");
  await delegate(page);
  await expect(page.getByRole("button", { name: "Prepare handoff", exact: true })).toBeInViewport();
  expect(await page.getByRole("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Prepare handoff", exact: true }).click();
  await expect(page.getByRole("button", { name: "Send handoff (demo)", exact: true })).toBeInViewport();
  expect(await page.getByRole("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
});
