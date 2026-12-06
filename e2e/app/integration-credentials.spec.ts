import { expect, test, type Page } from "@playwright/test";
import { projectId, revealSettingsDetail, signIn } from "./helpers.ts";

/* Credential connections in mock mode, answered by Veltic's built-in test provider:
   an Admin connects Linear and Slack for the project, a member imports issues, and a
   personal Notion connection stays private to its owner. */

const shots = "/tmp/veltic-ui/integration-credentials";
const dialog = (page: Page) => page.getByRole("dialog");
async function openIntegrations(page: Page, project: string) {
  await page.goto(`/settings/project/integrations?id=${project}`);
  await revealSettingsDetail(page);
  await expect(dialog(page).getByRole("region", { name: "Linear integration", exact: true })).toBeVisible();
}
async function signOut(page: Page, name: string) {
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `Account menu for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}

test("Admins connect Linear and Slack with credentials and members import issues", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await openIntegrations(page, lumen);
  await expect(dialog(page)).toContainText("Mock mode: connections reach Veltic's built-in test provider");
  const linear = dialog(page).getByRole("region", { name: "Linear integration", exact: true });
  await expect(linear).toContainText("Not connected");
  await linear.getByRole("button", { name: "Connect", exact: true }).click();
  const form = linear.getByRole("form", { name: "Connect Linear" });
  await form.getByLabel("Personal API key").fill("lin_api_invalid_e2e_key");
  await form.getByRole("button", { name: "Connect Linear" }).click();
  await expect(form.getByRole("alert")).toContainText("Linear rejected");
  await form.getByLabel("Personal API key").fill("lin_api_e2e_fixture_key_0001");
  await form.getByRole("button", { name: "Connect Linear" }).click();
  await expect(linear).toContainText("Connected");
  await expect(linear).toContainText("Acme (test provider) · Key …0001");
  await expect(linear).toContainText("Connected as Test User.");
  await expect(linear).not.toContainText("lin_api_e2e_fixture_key_0001");

  const slack = dialog(page).getByRole("region", { name: "Slack integration", exact: true });
  await slack.getByRole("button", { name: "Connect", exact: true }).click();
  const slackForm = slack.getByRole("form", { name: "Connect Slack" });
  await slackForm.getByLabel("Incoming webhook URL").fill("https://example.com/hook");
  await slackForm.getByRole("button", { name: "Connect Slack" }).click();
  await expect(slackForm.getByRole("alert")).toContainText("Slack incoming webhook URL");
  await slackForm
    .getByLabel("Incoming webhook URL")
    .fill("https://hooks.slack.com/services/T000E2E/B000E2E/e2esecret0001");
  await slackForm.getByRole("button", { name: "Connect Slack" }).click();
  await expect(slack).toContainText("Slack accepted a test message.");
  await slack.getByRole("button", { name: "Send test message" }).click();
  await expect(page.getByTestId("notification")).toContainText("Slack connection works.");

  await page.screenshot({ path: `${shots}/project-1440.png`, animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${shots}/project-390.png`, animations: "disabled", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await signOut(page, "Pawel");

  await signIn(page, "Sarah");
  await openIntegrations(page, lumen);
  const seen = dialog(page).getByRole("region", { name: "Linear integration", exact: true });
  await expect(seen).toContainText("Acme (test provider)");
  await expect(seen.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  await expect(seen.getByRole("button", { name: "Replace credential" })).toHaveCount(0);
  await seen.getByRole("button", { name: "Import issues" }).click();
  const picker = seen.getByRole("group", { name: "Import from Linear" });
  await expect(picker.getByRole("list", { name: "Linear issues" })).toContainText("Add CSV export to reports");
  await picker.getByLabel("Search open issues").fill("safari");
  await picker.getByRole("button", { name: "Search", exact: true }).click();
  await expect(picker.getByRole("listitem")).toHaveCount(1);
  await page.screenshot({ path: `${shots}/import-1440.png`, animations: "disabled" });
  await picker.getByRole("checkbox").check();
  await picker.getByRole("button", { name: "Import 1 selected" }).click();
  await expect(page.getByTestId("notification")).toContainText("1 task added to the board from Linear.");
  const onBoard = picker.getByRole("button", { name: /^On the board as LUM-\d+$/ });
  await expect(onBoard).toBeVisible();
  await onBoard.click();
  await expect(page).toHaveURL(new RegExp(`/projects/${lumen}\\?task=`));
  await expect(dialog(page)).toContainText("Fix the checkout button on Safari");
  await page.goto("/");
  await signOut(page, "Sarah");

  // Disconnecting erases the credential; the imported task stays on the board.
  await signIn(page, "Pawel");
  await openIntegrations(page, lumen);
  for (const name of ["Linear", "Slack"]) {
    const row = dialog(page).getByRole("region", { name: `${name} integration`, exact: true });
    await row.getByRole("button", { name: "Disconnect", exact: true }).click();
    await row.getByRole("button", { name: `Disconnect ${name}` }).click();
    await expect(row).toContainText("Not connected");
  }
});

test("a personal Notion connection imports database rows and stays private", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await page.goto(`/projects/${lumen}/repositories?do=connections`);
  const yours = dialog(page).getByRole("region", { name: "Your connections" });
  const notion = yours.getByRole("region", { name: "Notion integration", exact: true });
  await notion.getByRole("button", { name: "Connect", exact: true }).click();
  await notion.getByLabel("Internal integration token").fill("ntn_e2e_fixture_token_0001");
  await notion.getByRole("button", { name: "Connect Notion" }).click();
  await expect(notion).toContainText("Acme Docs (test provider) · Token …0001");
  await notion.getByRole("button", { name: "Import pages" }).click();
  const picker = notion.getByRole("group", { name: "Import from Notion" });
  await picker.getByRole("listitem").filter({ hasText: "Product requests" }).getByRole("button", { name: "Show rows" }).click();
  await expect(picker).toContainText("Rows in Product requests");
  await page.screenshot({ path: `${shots}/personal-1440.png`, animations: "disabled" });
  await picker.getByRole("listitem").filter({ hasText: "Dark mode" }).getByRole("checkbox").check();
  await picker.getByRole("button", { name: "Import 1 selected" }).click();
  await expect(page.getByTestId("notification")).toContainText("1 task added to the board from Notion.");
  await signOut(page, "Pawel");

  await signIn(page, "Sarah");
  await page.goto(`/projects/${lumen}/repositories?do=connections`);
  const hers = dialog(page)
    .getByRole("region", { name: "Your connections" })
    .getByRole("region", { name: "Notion integration", exact: true });
  await expect(hers).toContainText("Not connected");
  await expect(hers).not.toContainText("Acme Docs");
  await signOut(page, "Sarah");

  await signIn(page, "Pawel");
  await page.goto(`/projects/${lumen}/repositories?do=connections`);
  const mine = dialog(page)
    .getByRole("region", { name: "Your connections" })
    .getByRole("region", { name: "Notion integration", exact: true });
  await mine.getByRole("button", { name: "Disconnect", exact: true }).click();
  await mine.getByRole("button", { name: "Disconnect Notion" }).click();
  await expect(mine).toContainText("Not connected");
});
