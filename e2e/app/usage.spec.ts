import { expect, test, type Page } from "@playwright/test";
import { revealSettingsDetail, signIn, workspaceId } from "./helpers.ts";

/* Usage, catch-up and delegation show only recorded data. The browser suite runs in mock
   mode, so every figure says it is simulated; nothing claims a Veltic charge, an alert that
   never stops work or an illustrative cost comparison. */
const dialog = (page: Page) => page.getByRole("dialog");

async function openMenu(page: Page, slug: string) {
  await page.goto(`/agents/${await workspaceId(page, slug)}`);
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "Workspace", exact: true })).toBeVisible();
}

test("organization billing shows simulated usage and enforced limits, with no usage alert", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto("/settings/organization/billing");
  await revealSettingsDetail(page);
  await expect(dialog(page).getByTestId("org-usage-total")).toBeVisible();
  await expect(dialog(page)).toContainText("Simulated usage");
  await expect(dialog(page).getByTestId("org-usage-billing")).toContainText("nothing is billed");
  await expect(dialog(page).getByTestId("org-usage-limits")).toBeVisible();
  await expect(dialog(page).getByLabel("Usage alert threshold ($)")).toHaveCount(0);
  await expect(dialog(page)).not.toContainText("Demo usage totals");
  await expect(dialog(page).getByLabel("Billing email")).toHaveValue("pawel@example.com");
});

test("catch up summarizes recorded events since you last looked", async ({ page }) => {
  await signIn(page, "Pawel");
  await openMenu(page, "email-signin");
  await dialog(page).getByRole("button", { name: "Catch up", exact: true }).click();
  const since = dialog(page).getByTestId("cn-since");
  await expect(since).toContainText("Agent steps");
  await expect(since).toContainText("Questions");
  await expect(since).toContainText("Spend");
  await expect(dialog(page).getByTestId("cn-source")).toContainText("Scripted demo agent");
  await expect(dialog(page)).not.toContainText("saved demo state");
  await dialog(page).getByRole("button", { name: "Resume work checklist", exact: true }).click();
  await expect(dialog(page)).toContainText("Understand ongoing costs");
  await expect(dialog(page)).toContainText("(simulated)");
  await expect(dialog(page)).toContainText("the scripted demo state");
});

test("delegation lists connected agents, handoffs and each agent's recorded model use", async ({ page }) => {
  await signIn(page, "Pawel");
  await openMenu(page, "email-signin");
  await dialog(page).getByRole("button", { name: "Open delegation", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "Delegation & context", exact: true })).toBeVisible();
  const costs = dialog(page).getByTestId("dg-agent-costs");
  await expect(costs).toContainText("this agent");
  await expect(costs).toContainText("simulated by the scripted agent");
  await expect(dialog(page).getByTestId("dg-handoffs")).toBeVisible();
  await expect(dialog(page)).not.toContainText("Illustrative");
  await expect(dialog(page)).not.toContainText("GPT-6 Astra alone");
  await dialog(page).getByRole("button", { name: "Connect an agent", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "Connect your agents", exact: true })).toBeVisible();
});
