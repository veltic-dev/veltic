import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function switchUser(page: Page, name: "Sarah" | "Pawel") {
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: new RegExp(name + " View") })
    .click();
  await expect(
    page.getByRole("heading", { name: "Projects", exact: true }),
  ).toBeVisible();
}
for (const width of [320, 390, 760, 1024, 1440])
  test(`all main routes fit ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const route of [
      "index.html",
      "project.html?project=lumen",
      "repositories.html?project=lumen",
      "repository.html?repo=lumen-web",
      "agents.html",
      "agent.html?id=email-signin",
    ]) {
      await page.goto(route);
      await expect(page.locator("h1").first()).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        route,
      ).toBe(true);
    }
    expect(errors).toEqual([]);
  });
test("shared board updates with keyboard controls and preserves dialog focus", async ({
  page,
}) => {
  await page.goto("project.html?project=lumen");
  const trigger = page.getByRole("button", {
    name: "Export a date range as CSV",
    exact: true,
  });
  await trigger.click();
  await page
    .getByRole("dialog")
    .getByLabel("Status", { exact: true })
    .selectOption("doing");
  await page.getByRole("button", { name: "Save task", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "In progress", exact: true })
      .getByRole("button", { name: "Export a date range as CSV", exact: true }),
  ).toBeVisible();
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await switchUser(page, "Sarah");
  await page.goto("project.html?project=lumen");
  await expect(
    page
      .getByRole("region", { name: "In progress", exact: true })
      .getByRole("button", { name: "Export a date range as CSV", exact: true }),
  ).toBeVisible();
});
test("private agents and repositories cannot be opened as another developer", async ({
  page,
}) => {
  await page.goto("agents.html");
  await expect(
    page.getByRole("region", { name: "Your private agents" }),
  ).not.toContainText("webhook");
  await switchUser(page, "Sarah");
  await page.goto("agents.html");
  await expect(
    page.getByRole("region", { name: "Your private agents" }),
  ).not.toContainText("Email sign-in");
  await page.goto("agent.html?id=email-signin");
  await expect(
    page.getByRole("heading", { name: "This workspace is private" }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("token endpoint");
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.goto("preview.html?agent=email-signin");
  await expect(
    page.getByRole("heading", { name: "This preview is private" }),
  ).toBeVisible();
  await page.goto("repository.html?repo=ferryman-core");
  await expect(
    page.getByRole("heading", { name: "Repository unavailable" }),
  ).toBeVisible();
});
test("web, API and agent lifecycles are separate; terminals accept demo commands", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Pause agent", exact: true }).click();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "API port 4000", exact: true }).click();
  await page.getByRole("button", { name: "Stop API process" }).click();
  const frame = page.frameLocator("iframe");
  await frame.getByLabel("Email address").fill("test@example.com");
  await frame.getByRole("button", { name: "Continue with email" }).click();
  await expect(frame.getByRole("status")).toContainText("API is offline");
  await page.getByRole("button", { name: "Start API process" }).click();
  await page.getByRole("tab", { name: "Web port 3000", exact: true }).click();
  await page.getByRole("button", { name: "Stop Web process" }).click();
  await expect(
    page.getByRole("heading", { name: "Web process is stopped" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Start frontend" }).click();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "New terminal", exact: true }).click();
  await page.getByLabel("Terminal name").fill("Database");
  await page
    .getByRole("button", { name: "Open terminal", exact: true })
    .click();
  await page.getByLabel("Terminal command").fill("pwd");
  await page.getByLabel("Terminal command").press("Enter");
  await expect(
    page.getByRole("log", { name: "Database terminal output" }),
  ).toContainText("/workspace/lumen-web");
});
test("multi-repository files remain private until explicit snapshot review and merge", async ({
  page,
}) => {
  await page.goto("repository.html?repo=lumen-web");
  await expect(page.getByLabel("File contents")).not.toContainText(
    "requestSignInLink",
  );
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(page.getByLabel("File contents")).toContainText(
    "requestSignInLink",
  );
  await page.getByLabel("Selected repository").selectOption("lumen-api");
  await page
    .getByRole("button", { name: "Open src/routes/auth.ts", exact: true })
    .click();
  await expect(page.getByLabel("File contents")).toContainText("email");
  await page
    .getByRole("button", { name: "Share changes", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Share for review", exact: true })
    .click();
  await switchUser(page, "Sarah");
  await page.goto("project.html?project=lumen");
  await page
    .getByRole("button", { name: "Add email sign-in", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Snapshot from Pawel");
  await expect(page.getByRole("dialog")).toContainText("Ready to merge");
  await expect(page.getByRole("dialog")).toContainText(
    /2 of 2 checks passed · s[0-9a-f]{8}/,
  );
  await expect(page.getByRole("dialog")).not.toContainText(
    "Auth API is handling",
  );
  await page
    .getByRole("button", { name: "Merge 3 files into main", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Merged into main");
  await page.goto("repository.html?repo=lumen-web");
  await expect(page.getByLabel("File contents")).toContainText(
    "requestSignInLink",
  );
});
test("stale snapshot refuses to overwrite newer project main", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page
    .getByRole("button", { name: "Share changes", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Share for review", exact: true })
    .click();
  await page.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    s.repositories.find((r: any) => r.id === "lumen-web").sha = "new-main";
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await page.goto("project.html?project=lumen");
  await page
    .getByRole("button", { name: "Add email sign-in", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Base moved");
  await expect(page.getByRole("dialog")).toContainText(
    "Project main changed since this snapshot",
  );
  await expect(
    page.getByRole("button", { name: "Merge 3 files into main", exact: true }),
  ).toBeDisabled();
  await page.goto("repository.html?repo=lumen-web");
  await expect(page.getByLabel("File contents")).not.toContainText(
    "requestSignInLink",
  );
});
test("preview share gives project app access and revocation removes it", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page.getByRole("button", { name: "Create app link" }).click();
  const url = await page.getByLabel("App link", { exact: true }).inputValue();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await switchUser(page, "Sarah");
  await page.goto(url);
  await expect(
    page.getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await page.goto("agent.html?id=email-signin");
  await expect(
    page.getByRole("heading", { name: "This workspace is private" }),
  ).toBeVisible();
  await switchUser(page, "Pawel");
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page.getByRole("button", { name: "Revoke link" }).click();
  await page.goto(url);
  await expect(
    page.getByRole("heading", { name: "This preview is private" }),
  ).toBeVisible();
});
test("start multi-repo agent with another model; pending start survives reload", async ({
  page,
}) => {
  await page.goto("agents.html");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Billing flow");
  await page
    .getByLabel("What should it work on?")
    .fill("Create billing page and API");
  await page.getByRole("button", { name: /^Model/ }).click();
  await page.getByRole("combobox", { name: "Search models" }).fill("deepseek");
  await page
    .getByRole("option", { name: /^DeepSeek V4\.1 Flash.*DeepSeek/ })
    .click();
  await page
    .getByLabel("Connect one of your agents (optional)")
    .selectOption("email-signin");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Start agent", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Billing flow", level: 1 }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "API port 4000", exact: true }),
  ).toBeVisible();
  await page.getByText("Working with Email sign-in", { exact: true }).click();
  await expect(
    page.getByRole("link", {
      name: "Open Email sign-in workspace",
      exact: true,
    }),
  ).toBeVisible();
});
test("GitHub sync is scoped to one repository and retains pending state", async ({
  page,
}) => {
  await page.goto("repository.html?repo=lumen-web");
  await page.getByRole("button", { name: "GitHub sync", exact: true }).click();
  await page.getByRole("button", { name: "Sync main", exact: true }).click();
  await page.reload();
  await expect(page.getByLabel("Workspace status")).toContainText("Up to date");
  await page.goto("repository.html?repo=lumen-api");
  await expect(
    page.getByRole("button", { name: "Connect GitHub", exact: true }),
  ).toBeVisible();
});
test("phone uses focused panels and accessible terminal navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("agent.html?id=email-signin");
  await expect(
    page.getByRole("complementary", { name: "Agent conversation" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Terminals", exact: true }).click();
  await expect(
    page.getByRole("complementary", { name: "Agent conversation" }),
  ).toBeHidden();
  await page.getByRole("tab", { name: "API port 4000", exact: true }).click();
  await expect(
    page.getByRole("log", { name: "API terminal output" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(page.getByLabel("File contents")).toBeVisible();
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Open navigation", exact: true })
    .click();
  await expect(
    page.getByRole("navigation", { name: "Workspace", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("navigation", { name: "Workspace", exact: true }),
  ).toBeHidden();
});
test("expired or mismatched preview grants deny app access", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page.getByRole("button", { name: "Create app link" }).click();
  const url = await page.getByLabel("App link", { exact: true }).inputValue();
  await page.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    s.previewShares[0].expiresAt = Date.now() - 100;
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await page.goto(url);
  await expect(
    page.getByRole("heading", { name: "This preview is private" }),
  ).toBeVisible();
  await page.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    s.previewShares[0].expiresAt = Date.now() + 100000;
    s.previewShares[0].project = "ferryman";
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "This preview is private" }),
  ).toBeVisible();
});
test("create a project, repository and shared task", async ({ page }) => {
  await page.goto("index.html");
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByLabel("What do you want to build?").fill("A new project");
  await page.getByText("Custom", { exact: true }).click();
  await page.getByLabel("Project name", { exact: true }).fill("Satellite");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: /Switch project, Satellite/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "First steps", exact: true, level: 1 }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Workspace", exact: true })
    .getByRole("link", { name: "Board" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Board", exact: true, level: 1 }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Workspace", exact: true })
    .getByRole("link", { name: "Repositories" })
    .click();
  await page
    .getByRole("button", { name: "Add repository", exact: true })
    .click();
  await page
    .getByLabel("Repository name", { exact: true })
    .fill("satellite-web");
  await page
    .getByRole("button", { name: "Create repository", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "satellite-web", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Workspace", exact: true })
    .getByRole("link", { name: "Board" })
    .click();
  await page.getByRole("button", { name: "New task", exact: true }).click();
  await page.getByLabel("Task", { exact: true }).fill("Create landing page");
  await page.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Create landing page", exact: true }),
  ).toBeVisible();
});
test("multiple frontends have distinct ports and selectable previews", async ({
  page,
}) => {
  await page.goto("repositories.html?project=lumen");
  await page
    .getByRole("button", { name: "Add repository", exact: true })
    .click();
  await page.getByLabel("Repository name", { exact: true }).fill("lumen-admin");
  await page
    .getByRole("button", { name: "Create repository", exact: true })
    .click();
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("App and admin");
  await page.getByLabel("What should it work on?").fill("Connect the admin UI");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Start agent", exact: true })
    .click();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: /Web.*3001/ })).toBeVisible();
  const service = await page
    .getByLabel("Preview service", { exact: true })
    .getByRole("option", { name: /lumen-admin/ })
    .getAttribute("value");
  await page
    .getByLabel("Preview service", { exact: true })
    .selectOption(service!);
  await page.getByRole("tab", { name: "Web port 3000", exact: true }).click();
  await page.getByRole("button", { name: "Stop Web process" }).click();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
});

test("workspace dividers preserve preview and save a layout per agent", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  const frame = page.frameLocator("iframe");
  await frame.getByLabel("Email address").fill("keep@example.com");
  await page.getByLabel("Message Email sign-in").fill("Keep this draft");
  const handle = page.getByRole("separator", {
    name: "Resize conversation pane",
  });
  const before = await page
    .getByRole("complementary", { name: "Agent conversation" })
    .boundingBox();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + 3, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 73, box.y + 80);
  await page.mouse.up();
  const after = await page
    .getByRole("complementary", { name: "Agent conversation" })
    .boundingBox();
  expect(after!.width).toBeGreaterThan(before!.width + 50);
  await expect(frame.getByLabel("Email address")).toHaveValue(
    "keep@example.com",
  );
  await expect(page.getByLabel("Message Email sign-in")).toHaveValue(
    "Keep this draft",
  );
  await page
    .getByRole("button", { name: "Hide conversation", exact: true })
    .click();
  await expect(
    page.getByRole("complementary", { name: "Agent conversation" }),
  ).toBeHidden();
  await expect(frame.getByLabel("Email address")).toHaveValue(
    "keep@example.com",
  );
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Show conversation", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Show conversation", exact: true })
    .click();
  expect(
    (await page
      .getByRole("complementary", { name: "Agent conversation" })
      .boundingBox())!.width,
  ).toBeCloseTo(after!.width, 0);
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(handle).toHaveAttribute("aria-valuenow", "370");
  await page.goto("agent.html?id=auth-api");
  await expect(
    page.getByRole("separator", { name: "Resize conversation pane" }),
  ).toHaveAttribute("aria-valuenow", "320");
});
test("terminal resize, expansion and reset persist without hiding phone panels", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  const divider = page.getByRole("separator", { name: "Resize terminal pane" });
  await divider.focus();
  await page.keyboard.press("ArrowUp");
  await expect(divider).toHaveAttribute("aria-valuenow", "270");
  await page
    .getByRole("button", { name: "Expand terminal", exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "Preview", exact: true }),
  ).toBeHidden();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Restore layout", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Restore layout", exact: true })
    .click();
  await expect(divider).toHaveAttribute("aria-valuenow", "270");
  await page
    .getByRole("button", { name: "Hide conversation", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("complementary", { name: "Agent conversation" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Reset workspace layout" }).click();
  await expect(divider).toHaveAttribute("aria-valuenow", "250");
  await expect(
    page.getByRole("button", { name: "Hide conversation", exact: true }),
  ).toBeVisible();
});
test("handoffs are compact, scoped and acknowledged once without transferring files", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  const chat = page.getByRole("log", { name: "Email sign-in conversation" });
  await expect(
    page.getByRole("region", { name: "Connected agents" }),
  ).toBeHidden();
  await page.getByText("Working with Auth API", { exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Connected agents" }),
  ).toContainText("DeepSeek V4.1 Flash");
  const receipt = chat.getByText("Handoff from Auth API", { exact: true });
  await receipt.click();
  await page
    .getByRole("button", { name: "Accept handoff", exact: true })
    .click();
  await expect(receipt).toHaveCount(1);
  await expect(chat).toContainText("Accepted");
  await expect(
    page.getByRole("button", { name: "Accept handoff", exact: true }),
  ).toHaveCount(0);
  const files = await page.evaluate(
    (key) =>
      JSON.parse(localStorage.getItem(key)!).agents.find(
        (a: any) => a.id === "auth-api",
      ).files,
    key,
  );
  await page.getByRole("button", { name: "Send handoff to Auth API" }).click();
  await page
    .getByLabel("What should they do?", { exact: true })
    .fill("Add rate limiting to the email endpoint");
  await expect(page.getByRole("dialog")).toContainText("lumen-api");
  await expect(page.getByRole("dialog")).not.toContainText("lumen-web");
  await page.getByRole("button", { name: "Send handoff", exact: true }).click();
  await page
    .getByRole("link", { name: "Open Auth API workspace", exact: true })
    .click();
  await page.getByText("Handoff from Email sign-in", { exact: true }).click();
  await expect(
    page.getByRole("log", { name: "Auth API conversation" }),
  ).toContainText("Add rate limiting");
  await page
    .getByRole("button", { name: "Accept handoff", exact: true })
    .click();
  await expect(
    page.getByRole("status", { name: "Current work" }),
  ).toContainText("Working on the handoff from Email sign-in");
  await expect(
    page.getByText("Handoff from Email sign-in", { exact: true }),
  ).toHaveCount(1);
  expect(
    await page.evaluate(
      (key) =>
        JSON.parse(localStorage.getItem(key)!).agents.find(
          (a: any) => a.id === "auth-api",
        ).files,
      key,
    ),
  ).toEqual(files);
  await page.reload();
  await expect(
    page.getByText("Handoff from Email sign-in", { exact: true }),
  ).toHaveCount(1);
  await switchUser(page, "Sarah");
  await page.goto("agent.html?id=sarah-webhooks");
  await expect(page.locator("body")).not.toContainText("Add rate limiting");
  await page.getByText("Working independently", { exact: true }).click();
  await page.getByRole("button", { name: "Manage agent connections" }).click();
  await expect(page.getByRole("dialog")).not.toContainText("Email sign-in");
  await expect(
    page.getByRole("button", { name: "Connect agent", exact: true }),
  ).toBeDisabled();
});
test("connections are editable and pending handoffs are cancelled on disconnect", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByText("Working with Auth API", { exact: true }).click();
  await page.getByRole("button", { name: "Manage agent connections" }).click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(
    page.getByRole("dialog").getByLabel("Agent", { exact: true }),
  ).toContainText("Auth API");
  await expect(page.getByRole("dialog")).not.toContainText("CSV validation");
  await page
    .getByLabel("Their responsibility", { exact: true })
    .fill("Token API and validation");
  await page
    .getByRole("button", { name: "Connect agent", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Connected agents" }),
  ).toContainText("Token API and validation");
  await expect(
    page.getByRole("log", { name: "Email sign-in conversation" }),
  ).toContainText("Cancelled");
  await expect(
    page.getByRole("button", { name: "Accept handoff", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await page.getByText("Working with Auth API", { exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Connected agents" }),
  ).toContainText("Token API and validation");
});
test("public app link includes services, copies, supports a guest, and revokes live", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await expect(
    page.getByRole("dialog").getByLabel("Included app services"),
  ).toContainText("API :4000");
  await page
    .getByLabel("Who can open it?", { exact: true })
    .selectOption("public");
  await page.getByLabel("Link expires", { exact: true }).selectOption("24");
  await page
    .getByRole("button", { name: "Create app link", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Anyone with the link");
  const url = await page.getByLabel("App link", { exact: true }).inputValue();
  await page.getByRole("button", { name: "Copy link", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(url);
  const guest = await page.context().newPage();
  await guest.goto(url + "&guest=1");
  await guest.getByLabel("Email address").fill("tester@example.com");
  await guest.getByRole("button", { name: "Continue with email" }).click();
  await expect(
    guest.getByRole("heading", { name: "Check your inbox." }),
  ).toBeVisible();
  await expect(guest.locator("body")).not.toContainText(
    "Frontend and integration",
  );
  const grant = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)!).previewShares[0],
    key,
  );
  expect(grant.services).toEqual(["web", "api"]);
  expect(grant.expiresAt - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
  expect(grant.expiresAt - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
  await page.getByRole("button", { name: "Revoke link", exact: true }).click();
  await expect(
    guest.getByRole("heading", { name: "This preview is private" }),
  ).toBeVisible();
});
test("project links deny guest access; expired open links close without reloading", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page
    .getByRole("button", { name: "Create app link", exact: true })
    .click();
  const url = await page.getByLabel("App link", { exact: true }).inputValue();
  const guest = await page.context().newPage();
  await guest.goto(url + "&guest=1");
  await expect(
    guest.getByRole("heading", { name: "This preview is private" }),
  ).toBeVisible();
  await guest.goto(url);
  await expect(
    guest.getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await guest.clock.install();
  await guest.clock.fastForward(8 * 24 * 60 * 60 * 1000);
  await expect(
    guest.getByRole("heading", { name: "This preview is private" }),
  ).toBeVisible();
});
test("sharing waits for the full app and handles later service failure", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("tab", { name: "API port 4000", exact: true }).click();
  await page.getByRole("button", { name: "Stop API process" }).click();
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Create app link", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("dialog")).toContainText("Offline");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Start API process" }).click();
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page
    .getByLabel("Who can open it?", { exact: true })
    .selectOption("public");
  await page
    .getByRole("button", { name: "Create app link", exact: true })
    .click();
  const url = await page.getByLabel("App link", { exact: true }).inputValue();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  const guest = await page.context().newPage();
  await guest.goto(url + "&guest=1");
  await page.getByRole("button", { name: "Stop API process" }).click();
  await guest.getByLabel("Email address").fill("tester@example.com");
  await guest.getByRole("button", { name: "Continue with email" }).click();
  await expect(guest.getByRole("status")).toContainText("API is offline");
});

test("conversation identifies the recipient and sends only to that agent", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  const pane = page.getByRole("complementary", { name: "Agent conversation" });
  await expect(
    pane.getByRole("heading", { name: "Email sign-in" }),
  ).toBeVisible();
  await expect(pane).toContainText("Only to Email sign-in");
  await expect(
    page.getByRole("region", { name: "Connected agents" }),
  ).toBeHidden();
  await page
    .getByLabel("Message Email sign-in")
    .fill("Please improve the empty state");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(
    pane.getByRole("article", { name: "Message from you" }).last(),
  ).toContainText("Please improve the empty state");
  await expect(page.getByLabel("Message Email sign-in")).toBeFocused();
  await page.goto("agent.html?id=auth-api");
  await expect(
    page.getByRole("log", { name: "Auth API conversation" }),
  ).not.toContainText("Please improve the empty state");
});
test("Aldera and BugNest stay isolated in separate tabs with an explicit switcher", async ({
  page,
  context,
}) => {
  await page.goto("project.html?project=aldera");
  const other = await context.newPage();
  await other.goto("project.html?project=bugnest");
  for (const [tab, own, foreign] of [
    [page, "Aldera", "BugNest"],
    [other, "BugNest", "Aldera"],
  ] as const) {
    await expect(
      tab.getByRole("button", { name: "Switch project" }),
    ).toContainText(own);
    await expect(tab.locator("body")).not.toContainText(foreign);
    await tab
      .getByRole("navigation", { name: "Workspace", exact: true })
      .getByRole("link", { name: "Repositories" })
      .click();
    await expect(tab.locator("body")).not.toContainText(foreign);
  }
  await page
    .getByRole("navigation", { name: "Workspace", exact: true })
    .getByRole("link", { name: "My agents", exact: true })
    .click();
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("aldera-web");
  await expect(page.getByRole("dialog")).not.toContainText("bugnest");
  await expect(
    page.getByRole("dialog").getByLabel("Project", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await other
    .getByRole("navigation", { name: "Workspace", exact: true })
    .getByRole("link", { name: "My agents", exact: true })
    .click();
  await other.getByRole("button", { name: "Start agent", exact: true }).click();
  await other.getByLabel("Name", { exact: true }).fill("Keep my BugNest draft");
  await page.goto("agent.html?id=aldera-review");
  await page
    .getByLabel("Message Review navigation")
    .fill("Focus on the diff view");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(other).toHaveURL(/agents.html\?project=bugnest/);
  await expect(other.locator("body")).not.toContainText("Aldera");
  await expect(other.getByRole("dialog")).toBeVisible();
  await expect(other.getByLabel("Name", { exact: true })).toHaveValue(
    "Keep my BugNest draft",
  );
  await expect(page).toHaveTitle("Aldera · Review navigation · Veltic");
  await page.getByRole("button", { name: "Switch project" }).click();
  const switcher = page.getByRole("dialog");
  await expect(
    switcher.getByRole("link", { name: "Open BugNest in a new tab" }),
  ).toHaveAttribute("target", "_blank");
  await switcher.getByRole("link", { name: "BugNest", exact: true }).click();
  await expect(page).toHaveURL(/project.html\?project=bugnest/);
});
for (const width of [320, 390, 1440])
  test(`native targets are honest interactive concepts at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("agent.html?id=mobile-reader");
    if (width < 761)
      await page.getByRole("tab", { name: "Preview", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "iOS app concept" }),
    ).toBeVisible();
    await expect(page.locator("body")).toContainText("UI concept only.");
    await page.getByRole("button", { name: /A little room to think/ }).click();
    await page
      .getByRole("button", { name: "Save for later", exact: true })
      .click();
    await page.getByRole("button", { name: "Saved · 1", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Saved for later" }),
    ).toBeVisible();
    await page
      .getByLabel("App target", { exact: true })
      .selectOption("android");
    await expect(
      page.getByRole("region", { name: "Android app concept" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Restart app preview" }).click();
    await expect(
      page.getByRole("heading", { name: "Your library" }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width < 761)
      await page.getByRole("tab", { name: "Terminals", exact: true }).click();
    await page.getByRole("tab", { name: "iOS build", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Workspace terminals" }),
    ).toContainText("Runner not connected");
    await expect(
      page.getByRole("button", { name: "Start iOS build process" }),
    ).toHaveCount(0);
    await page.getByRole("tab", { name: "Files", exact: true }).click();
    await expect(page.getByLabel("File contents")).toContainText("SwiftUI");
  });

test("mixed native and web repositories keep all targets available after startup", async ({
  page,
}) => {
  await page.goto("agents.html?project=kava");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await page
    .getByLabel("Name", { exact: true })
    .fill("Reading on every platform");
  await page
    .getByLabel("What should it work on?")
    .fill("Connect the reading lists");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Start agent", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Reading on every platform", level: 1 }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Pause agent", exact: true }),
  ).toBeEnabled();
  await page.getByRole("tab", { name: "iOS build", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Workspace terminals" }),
  ).toContainText("Runner not connected");
  await page.getByLabel("App target", { exact: true }).selectOption("web");
  await expect(page.getByLabel("App target", { exact: true })).toBeFocused();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await page.getByLabel("App target", { exact: true }).selectOption("android");
  await expect(
    page.getByRole("region", { name: "Android app concept" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Android build", exact: true }).click();
  await expect(
    page.getByRole("log", { name: "Android build terminal output" }),
  ).not.toContainText("Workspace ready");
});
test("new fixture projects appear without resetting existing saved work", async ({
  page,
}) => {
  await page.goto("index.html");
  await page.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    delete s.demoRevision;
    s.projects = s.projects.filter(
      (p: any) => !["aldera", "bugnest"].includes(p.id),
    );
    for (const collection of ["repositories", "agents", "tasks"])
      s[collection] = s[collection].filter(
        (item: any) =>
          !["aldera", "bugnest"].includes(item.project) &&
          !(
            item.project === "kava" && !["kava-web", "KAV-1"].includes(item.id)
          ),
      );
    s.tasks.find((t: any) => t.project === "lumen").title =
      "Preserve this edited task";
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Aldera", exact: true }),
  ).toBeVisible();
  await page.goto("project.html?project=lumen");
  await expect(
    page.getByRole("button", {
      name: "Preserve this edited task",
      exact: true,
    }),
  ).toBeVisible();
  await page.goto("agent.html?id=mobile-reader");
  await expect(
    page.getByRole("heading", { name: "Native reader", level: 1 }),
  ).toBeVisible();
});
test("agent questions are answerable in place and clear from attention surfaces", async ({
  page,
}) => {
  await page.goto("index.html");
  const needs = page.getByRole("region", { name: "Needs your attention" });
  await expect(needs).toContainText("CSV validation needs your answer");
  await needs.getByRole("link", { name: /Answer/ }).click();
  await expect(page).toHaveURL(/agent.html\?id=csv-import/);
  await page
    .getByRole("button", { name: "Ignore unknown columns", exact: true })
    .click();
  const chat = page.getByRole("log", { name: "CSV validation conversation" });
  await expect(chat).toContainText("Answered: Ignore unknown columns");
  await expect(
    chat.getByRole("article", { name: "Message from you" }).last(),
  ).toContainText("Ignore unknown columns");
  await expect(
    page.getByRole("status", { name: "Current work" }),
  ).toContainText("Continuing after your answer");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Ignore unknown columns", exact: true }),
  ).toHaveCount(0);
  await page.goto("index.html");
  await expect(
    page.getByRole("region", { name: "Needs your attention" }),
  ).not.toContainText("CSV validation");
});
test("spending limit pauses the agent, keeps app processes running, and can be raised", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: /^Usage/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Within limit");
  await page.getByLabel("Spending limit", { exact: true }).selectOption("2");
  await page.getByRole("button", { name: "Update limit", exact: true }).click();
  await expect(
    page.getByRole("status", { name: "Current work" }),
  ).toContainText("spending limit reached");
  await expect(
    page.getByRole("button", { name: "Raise limit", exact: true }),
  ).toBeVisible();
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "API port 4000", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Stop API process" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Raise limit", exact: true }).click();
  await page.getByLabel("Spending limit", { exact: true }).selectOption("10");
  await page.getByRole("button", { name: "Update limit", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Pause agent", exact: true }),
  ).toBeVisible();
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByLabel("Spending limit", { exact: true })).toHaveValue(
    "10",
  );
});
test("stop, restart, discard and delete are distinct workspace operations", async ({
  page,
}) => {
  await page.goto("agent.html?id=email-signin");
  await page
    .getByRole("button", { name: "Workspace options", exact: true })
    .click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Workspace stopped" }),
  ).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(
    page.getByRole("status", { name: "Current work" }),
  ).toContainText("files and app data retained");
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  await expect(page.getByLabel("File contents")).toContainText(
    "requestSignInLink",
  );
  await page.getByRole("tab", { name: "Web port 3000", exact: true }).click();
  await page.getByRole("button", { name: "Start Web process" }).click();
  await expect(page.getByTestId("notification")).toContainText(
    "Start the workspace first",
  );
  await page.reload();
  await page
    .getByRole("button", { name: "Start workspace", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Pause agent", exact: true }),
  ).toBeEnabled({ timeout: 8000 });
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Changes 3" })).toBeVisible();
  await page
    .getByRole("button", { name: "Workspace options", exact: true })
    .click();
  await page.getByRole("button", { name: "Discard…", exact: true }).click();
  await page
    .getByRole("button", { name: "Discard 3 files", exact: true })
    .click();
  await page.getByRole("tab", { name: "Changes 0" }).click();
  await expect(
    page.getByRole("heading", { name: "No unshared changes" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Workspace options", exact: true })
    .click();
  await page.getByRole("button", { name: "Delete…", exact: true }).click();
  await page
    .getByRole("button", { name: "Delete workspace", exact: true })
    .click();
  await expect(page).toHaveURL(/agents.html\?project=lumen/);
  await expect(
    page.getByRole("region", { name: "Your private agents" }),
  ).not.toContainText("Email sign-in");
  await page.goto("agent.html?id=email-signin");
  await expect(
    page.getByRole("heading", { name: "This workspace is private" }),
  ).toBeVisible();
});
test("a teammate's snapshot shows on the board and launcher, renders a line diff and merges", async ({
  page,
}) => {
  await page.goto("project.html?project=lumen");
  await expect(
    page.getByRole("region", { name: "In review", exact: true }),
  ).toContainText("Review · 2 files from Sarah");
  await page.goto("index.html");
  await page
    .getByRole("region", { name: "Needs your attention" })
    .getByRole("link", { name: /Review/ })
    .click();
  await expect(page).toHaveURL(/project=lumen&task=LUM-19/);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Snapshot from Sarah");
  await expect(dialog).toContainText(/2 of 2 checks passed · s[0-9a-f]{8}/);
  await dialog.locator("summary").filter({ hasText: "lumen-web / src/app.tsx" }).click();
  const diff = dialog.getByRole("region", { name: "src/app.tsx changes" });
  await expect(diff).toContainText("FiltersProvider");
  await expect(diff).toContainText("import { Router }");
  await dialog
    .getByRole("button", { name: "Merge 2 files into main", exact: true })
    .click();
  await expect(dialog).toContainText("Merged into main");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("region", { name: "Done", exact: true }),
  ).toContainText("Remember dashboard filters");
  await page.goto("repository.html?repo=lumen-web");
  await page
    .getByRole("button", { name: "Open src/pages/dashboard.tsx", exact: true })
    .click();
  await expect(page.getByLabel("File contents")).toContainText(
    "useDashboardFilters",
  );
});
test("importing from GitHub keeps Veltic as the host and syncs one repository", async ({
  page,
}) => {
  await page.goto("repositories.html?project=lumen");
  await page
    .getByRole("button", { name: "Add repository", exact: true })
    .click();
  await page.getByText("Import from GitHub", { exact: true }).click();
  await page
    .getByLabel("GitHub repository", { exact: true })
    .fill("Larkspur/lumen-docs");
  await page
    .getByRole("button", { name: "Import repository", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "lumen-docs", exact: true }),
  ).toBeVisible();
  await expect(page.locator("body")).toContainText("Hosted in Veltic");
  await expect(page.getByLabel("Workspace status")).toContainText(
    "Up to date",
    { timeout: 8000 },
  );
  await page.goto("repositories.html?project=lumen");
  await expect(page.locator("body")).toContainText("Larkspur/lumen-docs");
  await expect(page.locator("body")).toContainText("GitHub not connected");
});
test("phones reach Changes, members can be invited, and returning marks new activity", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("agent.html?id=email-signin");
  await expect(
    page.getByRole("separator", { name: "Since you were away" }),
  ).toContainText("2 updates");
  await page.getByRole("tab", { name: "Changes", exact: true }).click();
  await expect(page.getByRole("region", { name: "Change diff" })).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("separator", { name: "Since you were away" }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "2 members", exact: true }).click();
  await page
    .getByLabel("Invite by email", { exact: true })
    .fill("maya@example.com");
  await page.getByRole("button", { name: "Send invite", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("maya@example.com");
  await expect(page.getByRole("dialog")).toContainText("Invited");
});
