import { expect, test, type Page } from "@playwright/test";
import { projectId, signIn } from "./helpers.ts";

/* Start agent → When should it run? creates a real automation: the agent waits, stopped,
   for its first scheduled run or event, and only events something really sends are offered. */
const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const toast = (page: Page) => page.getByTestId("notification");

let created: string[] = [];
test.afterEach(async ({ page }) => {
  for (const id of created)
    await page.evaluate(async (workspaceId) => {
      const res = await fetch(`/v1/workspaces/${workspaceId}`);
      if (!res.ok) return;
      const { revision } = await res.json();
      await fetch(`/v1/workspaces/${workspaceId}/delete`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
          "if-match": String(revision),
        },
        body: "{}",
      });
    }, id);
  created = [];
});

async function openStart(page: Page, name: string, prompt: string) {
  await page.goto(`/projects/${await projectId(page, "kava")}/agents`);
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const start = dialog(page, "Start an agent");
  await expect(start).toBeVisible();
  await start.getByLabel("Name").fill(name);
  await start.getByLabel("What should it work on?").fill(prompt);
  for (const repo of ["kava-ios", "kava-android"])
    await start.getByRole("checkbox", { name: new RegExp(repo) }).uncheck();
  return start;
}

async function landed(page: Page, name: string) {
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);
  created.push(new URL(page.url()).pathname.split("/").pop()!);
}

test("a scheduled agent waits for its first run and links to its automation", async ({ page }) => {
  await signIn(page, "Pawel");
  const start = await openStart(page, "Weekday dependency check", "Check dependencies against main.");
  const when = start.getByRole("radiogroup", { name: "When should it run?" });
  await when.getByText("On a schedule", { exact: true }).click();
  await start.getByRole("combobox", { name: "Repeat" }).selectOption("weekdays");
  await expect(start).toContainText("first run");
  await expect(start.locator(".na-cost")).toContainText("Stops at $1.00");
  await start.getByRole("button", { name: "Start agent" }).click();
  await expect(toast(page)).toContainText("Automation created · Every weekday at 9:00. No runs until then.");
  await landed(page, "Weekday dependency check");
  await expect(page.getByText(/Waiting for its first run · Every weekday at 9:00/).first()).toBeVisible();

  await toast(page).getByRole("button", { name: "Manage automation" }).click();
  const automation = dialog(page, /automation|Schedule and triggers/i);
  await expect(automation).toContainText("Every weekday at 9:00");
  await expect(automation).toContainText("Check dependencies against main.");
  await expect(automation.getByRole("button", { name: "Run now" })).toBeEnabled();
});

test("a triggered agent offers only events with a real source", async ({ page }) => {
  await signIn(page, "Pawel");
  const start = await openStart(page, "Error watch", "Investigate {{error.title}} and propose a fix.");
  await start.getByRole("radiogroup", { name: "When should it run?" }).getByText("When something happens").click();
  const event = start.getByRole("combobox", { name: "Event" });
  const options = await event.locator("option").allTextContents();
  expect(options).toContain("Sentry reports a new or regressed issue");
  expect(options).not.toContain("Its webhook is called");
  expect(options).not.toContain("A teammate shares changes for your review");
  await event.selectOption("sentry.issue");
  await start.getByRole("button", { name: "Start agent" }).click();
  await expect(toast(page)).toContainText("Automation created · ");
  await landed(page, "Error watch");
  await expect(page.getByText(/Waiting for its first run/).first()).toBeVisible();
});
