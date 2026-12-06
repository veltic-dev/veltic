import { expect, test, type Page } from "@playwright/test";
import { projectId, signIn, workspaceId } from "./helpers.ts";

/* Private agent workspaces against the real app and its simulated engine. Flows that change
   state start their own agents in Kava, Pawel's own project, so seeded agents (and the other
   specs that read them) stay as seeded. */
const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const toast = (page: Page) => page.getByTestId("notification");
const ENGINE = { timeout: 20_000 };

/* Agents a test starts are deleted afterwards, so other specs see the seeded world. */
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

async function startAgent(page: Page, name: string, prompt: string, example?: string) {
  await page.goto(`/projects/${await projectId(page, "kava")}/agents`);
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const start = dialog(page, "Start an agent");
  await expect(start).toBeVisible();
  await start.getByLabel("Name").fill(name);
  await start.getByLabel("What should it work on?").fill(prompt);
  for (const repo of ["kava-ios", "kava-android"])
    await start.getByRole("checkbox", { name: new RegExp(repo) }).uncheck();
  if (example) {
    await start.getByText("Interactive example (optional)").click();
    await start.getByLabel("Example workflow").selectOption(example);
  }
  await start.getByRole("button", { name: "Start agent" }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);
  created.push(new URL(page.url()).pathname.split("/").pop()!);
}

test("All my agents lists only your private agents with their state", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto("/agents");
  const list = page.getByRole("region", { name: "Your private agents" });
  await expect(list.getByRole("link")).toHaveCount(6);
  const csv = list.getByRole("link", { name: /CSV validation/ });
  await expect(csv).toContainText("Needs your answer");
  await expect(csv).toContainText("Should unknown columns be ignored");
  await expect(list).toContainText("Email sign-in");
  await expect(list).not.toContainText("Webhook");
  await csv.click();
  await expect(page.getByRole("heading", { name: "CSV validation", level: 1 })).toBeVisible();
  await expect(page.getByRole("group", { name: "Quick answers" }).getByRole("button")).toHaveText([
    "Ignore unknown columns",
    "Reject the import",
  ]);
});

test("the message box expands for long messages, where Enter adds a line and Ctrl+Enter sends", async ({ page }) => {
  await signIn(page, "Pawel");
  /* Its own agent: a message sent to a seeded one would change the seeded usage totals. */
  await startAgent(page, "Long message", "Add a README");
  const box = page.getByRole("textbox", { name: "Message Long message" });
  await page.getByRole("button", { name: "Expand message box" }).click();
  await expect(box).toBeFocused();
  await box.pressSequentially("First paragraph");
  await box.press("Enter");
  await box.pressSequentially("Second paragraph");
  await expect(box).toHaveValue("First paragraph\nSecond paragraph");
  await box.press("Escape");
  await expect(page.getByRole("button", { name: "Expand message box" })).toBeVisible();
  await page.getByRole("button", { name: "Expand message box" }).click();
  await box.press("Control+Enter");
  await expect(page.getByRole("button", { name: "Expand message box" })).toBeVisible();
  await expect(box).toHaveValue("");
});

test("the chat goes full width and back, and the choice is remembered", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/agents/${await workspaceId(page, "email-signin")}`);
  const preview = page.getByRole("tablist", { name: "Inspect workspace" });
  await expect(preview).toBeVisible();
  await page.getByRole("button", { name: "Full-width chat" }).click();
  await expect(preview).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Message Email sign-in" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Show the preview beside the chat" })).toBeVisible();
  await expect(preview).toBeHidden();
  await page.getByRole("button", { name: "Show the preview beside the chat" }).click();
  await expect(preview).toBeVisible();
});

test("Start from offers the starter roles plus the project's shared roles from settings", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "lumen")}/agents`);
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const roles = dialog(page, "Start an agent").getByRole("group", { name: "Start from" });
  await expect(roles.getByRole("radio", { name: "Builder" })).toBeChecked();
  await expect(roles.getByRole("radio", { name: "Release captain" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a started agent prepares its workspace, asks, builds, fails a check and fixes it", async ({ page }) => {
  await signIn(page, "Pawel");
  await startAgent(page, "Sign-in flow", "Add email sign-in to the reading app.", "signin");
  await expect(page.getByRole("status", { name: "Current work" })).toBeVisible();
  const answers = page.getByRole("group", { name: "Quick answers" });
  await expect(answers.getByRole("button", { name: "Email link" })).toBeVisible(ENGINE);
  await expect(page.getByRole("region", { name: "Current approach" })).toContainText("Proposed approach");

  await answers.getByRole("button", { name: "Email link" }).click();
  await expect(toast(page)).toContainText("Answer sent. The agent is continuing.");
  const approach = page.getByRole("region", { name: "Current approach" });
  await expect(approach).toContainText("One check needs attention", ENGINE);
  await approach.getByRole("button", { name: "Inspect failed check" }).click();
  const checks = dialog(page, "Workspace checks");
  await expect(checks).toContainText("Sign-in validation · failed");
  await checks.getByRole("button", { name: "Fix and recheck" }).click();
  await expect(toast(page)).toContainText("Correction saved.");
  await expect(approach).toContainText("Ready to review", ENGINE);

  await page.getByRole("tab", { name: /Changes/ }).click();
  const changed = page.getByRole("navigation", { name: "Changed files" });
  await expect(changed.getByRole("button")).toHaveCount(2);
  await expect(changed).toContainText("login.tsx");
  await expect(page.getByRole("region", { name: "Change diff" })).toContainText("Enter a valid email");

  await page.getByRole("tab", { name: /Preview/ }).click();
  /* cleanup area: the mock preview iframe is on the workspace's preview origin. */
  await expect
    .poll(
      async () => new URL((await page.locator("iframe.preview-frame").getAttribute("src")) ?? "about:blank").hostname,
    )
    .toMatch(/\.preview\.localhost$/);
  const app = page.frameLocator("iframe.preview-frame");
  // The final preview revision can arrive between filling the field and submitting it.
  await expect(async () => {
    await app.getByLabel("Email address").fill("not-an-email");
    await app.getByRole("button", { name: /Continue with email/ }).press("Enter");
    await expect(app.getByRole("status")).toContainText("Enter a valid email address.", { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
});

test("pausing, stopping a process, stopping compute and starting again stay distinct", async ({ page }) => {
  await signIn(page, "Pawel");
  await startAgent(page, "Reading list", "Show a reading list with saved articles.");
  await expect(page.getByRole("group", { name: "Quick answers" })).toBeVisible(ENGINE);

  await page.getByRole("button", { name: "Pause agent" }).click();
  await expect(toast(page)).toContainText("Agent paused. Web and API processes are still running.");
  await expect(page.getByRole("status", { name: "Current work" })).toContainText("Paused · app processes keep running");
  await page.getByRole("button", { name: "Resume agent" }).click();
  await expect(toast(page)).toContainText("Agent resumed.");

  await page.getByRole("button", { name: "Stop Web process" }).click();
  await expect(page.getByRole("heading", { name: "Web process is stopped" })).toBeVisible();
  await page.getByRole("button", { name: "Start frontend" }).click();
  await expect(page.locator("iframe.preview-frame")).toBeVisible();

  await page.getByRole("button", { name: "Workspace options" }).click();
  await dialog(page, "Workspace").getByRole("button", { name: "Stop", exact: true }).click();
  await expect(toast(page)).toContainText("Workspace stopped. Files and app data are retained");
  await expect(page.getByRole("heading", { name: "Workspace stopped" })).toBeVisible();
  await page.getByRole("button", { name: "Start workspace" }).first().click();
  await expect(page.getByRole("list", { name: "Workspace start progress" })).toBeVisible();
  await expect(page.locator("iframe.preview-frame")).toBeVisible(ENGINE);

  await page.getByLabel("Terminal command").fill("pwd");
  await page.getByLabel("Terminal command").press("Enter");
  await expect(page.getByRole("log", { name: /terminal output/ })).toContainText("/workspace/kava-web");
});

test("a lower spending limit pauses the agent with app processes running, and raising it resumes", async ({ page }) => {
  await signIn(page, "Pawel");
  await startAgent(page, "Limits", "Add a reading streak counter.");
  await expect(page.getByRole("group", { name: "Quick answers" })).toBeVisible(ENGINE);
  await page.getByRole("button", { name: /^Usage \$/ }).click();
  const usage = dialog(page, "Usage and spending limit");
  await usage.getByLabel("Spending limit").selectOption("2");
  await usage.getByRole("button", { name: "Update limit" }).click();
  await expect(toast(page)).toContainText("Spending limit set to $2.00.");

  await page.evaluate(async () => {
    const id = location.pathname.split("/").pop();
    const ws = await (await fetch(`/v1/workspaces/${id}`)).json();
    const res = await fetch(`/v1/workspaces/${id}/limit`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
        "if-match": String(ws.revision),
      },
      body: JSON.stringify({ limit: 0.01 }),
    });
    if (!res.ok) throw new Error(await res.text());
  });
  await expect(page.getByRole("button", { name: "Raise limit" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Current work" })).toContainText("spending limit reached");
  await page.getByRole("button", { name: "Raise limit" }).click();
  await dialog(page, "Usage and spending limit").getByLabel("Spending limit").selectOption("10");
  await dialog(page, "Usage and spending limit").getByRole("button", { name: "Update limit" }).click();
  await expect(toast(page)).toContainText("Limit raised to $10.00. Agent resumed.");
  await expect(page.getByRole("button", { name: "Pause agent" })).toBeVisible();
});

test("an app link reaches only its audience and stops on revocation", async ({ page, browser }) => {
  await signIn(page, "Pawel");
  await startAgent(page, "Shared app", "Polish the article screen.");
  await expect(page.getByRole("group", { name: "Quick answers" })).toBeVisible(ENGINE);
  await page.getByRole("button", { name: "Share app" }).click();
  const share = dialog(page, "Share app");
  await share.getByLabel("Who can open it?").selectOption("public");
  await share.getByRole("button", { name: "Create app link" }).click();
  await expect(share).toContainText("Anyone with the link");
  await expect(share).toContainText("Demo workspace: the link opens Veltic’s sample app, not your code.");
  const link = await share.getByLabel("App link").first().inputValue();
  expect(link).toMatch(/\/preview-app\/s\//);

  const guest = await browser.newPage();
  await guest.goto(link);
  /* cleanup area: the link bounces to the workspace's own preview origin. */
  expect(new URL(guest.url()).hostname).toMatch(/\.preview\.localhost$/);
  await expect(guest.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await share.getByRole("button", { name: "Revoke link" }).click();
  await expect(toast(page)).toContainText("Preview link revoked.");
  await expect(guest.getByRole("heading", { name: "This preview is private" })).toBeVisible();
  await guest.close();
});

test("discarding resets working files to main, and deleting removes the workspace", async ({ page }) => {
  await signIn(page, "Pawel");
  await startAgent(page, "Throwaway", "Add CSV import of reading history.", "csv");
  await page
    .getByRole("group", { name: "Quick answers" })
    .getByRole("button", { name: "Ignore extra columns" })
    .click(ENGINE);
  await expect(page.getByRole("region", { name: "Current approach" })).toContainText(
    "One check needs attention",
    ENGINE,
  );

  await page.getByRole("button", { name: "Workspace options" }).click();
  await dialog(page, "Workspace").getByRole("button", { name: "Discard…" }).click();
  const confirm = dialog(page, "Discard working changes?");
  await expect(confirm.getByRole("listitem")).toHaveCount(2);
  await confirm.getByRole("button", { name: "Discard 2 files" }).click();
  await expect(toast(page)).toContainText("Working changes discarded. Files match project main.");
  await page.getByRole("tab", { name: /Changes/ }).click();
  await expect(page.getByRole("heading", { name: "No unshared changes" })).toBeVisible();

  await page.getByRole("button", { name: "Workspace options" }).click();
  await dialog(page, "Workspace").getByRole("button", { name: "Delete…" }).click();
  await dialog(page, "Delete Throwaway?").getByRole("button", { name: "Delete workspace" }).click();
  await expect(page.getByRole("heading", { name: "My agents", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Your private agents" })).not.toContainText("Throwaway");
});

test("a handoff from another of your agents is accepted from Waiting for you", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/agents/${await workspaceId(page, "email-signin")}`);
  const waiting = page.getByRole("region", { name: "Waiting for you" });
  await waiting.getByText("Handoff from Auth API").click();
  await waiting.getByRole("button", { name: "Accept handoff" }).click();
  await expect(toast(page)).toContainText("Handoff accepted.");
  await expect(page.getByRole("region", { name: "Waiting for you" })).toHaveCount(0);
});

test("another developer can't open your workspace or its preview", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await workspaceId(page, "email-signin");
  await page.getByRole("button", { name: /Account menu for Pawel/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await signIn(page, "Sarah");
  await page.goto(`/agents/${id}`);
  await expect(page.getByRole("heading", { name: "This workspace is private" })).toBeVisible();
  await page.goto(`/preview-app/w/${id}`);
  expect(new URL(page.url()).hostname).toBe(`${id}.preview.localhost`);
  await expect(page.getByRole("heading", { name: "This preview is private" })).toBeVisible();
});
