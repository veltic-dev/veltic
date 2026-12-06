import { test, expect, type Page } from "@playwright/test";

const key = "veltic.mvp.v1";
async function saved(page: Page) { return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key); }
async function agent(page: Page, id = "email-signin") { return (await saved(page)).agents.find((a: any) => a.id === id); }
async function options(page: Page) { await page.getByRole("button", { name: "Companion options", exact: true }).click(); }
async function scenario(page: Page, value: string) {
  await options(page);
  await page.getByRole("button", { name: /Demo scenarios/ }).click();
  await page.getByLabel("Scenario", { exact: true }).selectOption(value);
  await page.getByRole("button", { name: "Apply demo scenario", exact: true }).click();
}
async function switchUser(page: Page, name: string) {
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await page.getByRole("button", { name: `${name} View their private workspaces`, exact: true }).click();
}

test.use({ viewport: { width: 390, height: 844 } });

test("companion uses the existing private agents, project filter and shared review", async ({ page }) => {
  await page.goto("companion.html");
  await expect(page.getByRole("heading", { name: "Needs you", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Answer agent", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open shared review", exact: true })).toHaveAttribute("href", "companion.html?review=review-dashboard-filters");
  await page.getByLabel("Filter by project", { exact: true }).selectOption("lumen");
  await expect(page.getByRole("link", { name: "Answer agent", exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Companion navigation" }).getByRole("link", { name: /Agents/ }).click();
  const list = page.getByRole("region", { name: "Your agents", exact: true });
  await expect(list.getByRole("link")).toHaveCount(2);
  await expect(list).toContainText("Email sign-in");
  await expect(list).not.toContainText("CSV validation");
});

test("answering on the companion updates the open full workspace exactly once", async ({ page, context }) => {
  await page.goto("companion.html?id=csv-import");
  const desktop = await context.newPage();
  await desktop.goto("agent.html?id=csv-import");
  await page.getByRole("button", { name: "Ignore unknown columns", exact: true }).click();
  await expect(page.getByRole("region", { name: "Agent question", exact: true })).toHaveCount(0);
  await expect.poll(async () => (await agent(page, "csv-import")).status).toBe("running");
  await expect(desktop.getByText("Answered: Ignore unknown columns", { exact: true })).toBeVisible();
  const a = await agent(page, "csv-import");
  expect(a.events.filter((e: any) => e.kind === "user" && e.text === "Ignore unknown columns")).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("region", { name: "Agent question", exact: true })).toHaveCount(0);
});

test("limits pause model work while keeping apps live and an explicit increase resumes", async ({ page }) => {
  await page.goto("companion.html?id=email-signin");
  const before = await agent(page);
  await page.getByRole("button", { name: "Manage limit", exact: true }).click();
  await page.getByLabel("New spending limit ($)", { exact: true }).fill("1");
  await page.getByRole("button", { name: "Update limit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Spending limit reached", exact: true })).toBeVisible();
  let a = await agent(page);
  expect(a.status).toBe("paused");
  expect(a.terminals.filter((t: any) => t.service)).toEqual(before.terminals.filter((t: any) => t.service));
  await page.getByRole("button", { name: "Resume agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Agent spending limit");
  expect((await agent(page)).status).toBe("paused");
  await page.getByLabel("New spending limit ($)", { exact: true }).fill("10");
  await page.getByRole("button", { name: "Update limit", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Confirm with Face ID");
  expect((await agent(page)).status).toBe("paused");
  await page.getByRole("button", { name: "Confirm with Face ID", exact: true }).click();
  a = await agent(page);
  expect(a.status).toBe("running");
  expect(a.usage.limit).toBe(10);
});

test("stop is confirmed, keeps working data, and restart survives reload", async ({ page }) => {
  await page.goto("companion.html?id=email-signin");
  const before = await agent(page);
  await page.getByRole("button", { name: "Stop workspace…", exact: true }).click();
  await page.getByRole("button", { name: "Keep running", exact: true }).click();
  expect((await agent(page)).status).toBe(before.status);
  await page.getByRole("button", { name: "Stop workspace…", exact: true }).click();
  await page.getByRole("button", { name: "Stop workspace", exact: true }).click();
  let a = await agent(page);
  expect(a.status).toBe("stopped");
  expect(a.files).toEqual(before.files);
  expect(a.appData).toEqual(before.appData);
  expect(a.terminals.every((t: any) => t.status === "stopped")).toBe(true);
  await page.getByRole("button", { name: "Start workspace", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Pause agent", exact: true })).toBeVisible();
  a = await agent(page);
  expect(a.files).toEqual(before.files);
});

test("paused instructions stay queued without spending until explicitly run", async ({ page }) => {
  await page.goto("companion.html?id=email-signin");
  await page.getByRole("button", { name: "Pause agent", exact: true }).click();
  const before = await agent(page);
  await page.getByLabel("Next instruction", { exact: true }).fill("Explain the current approach before making any changes.");
  await page.getByRole("button", { name: "Queue instruction", exact: true }).click();
  expect((await agent(page)).usage).toEqual(before.usage);
  await expect(page.getByRole("button", { name: "Run instruction", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Resume agent", exact: true }).click();
  expect((await agent(page)).instructionQueue).toHaveLength(1);
  await page.getByRole("button", { name: "Run instruction", exact: true }).click();
  expect((await agent(page)).instructionQueue).toHaveLength(0);
});

test("disconnection preserves an unsent draft through reload and reconnect never resends it", async ({ page }) => {
  await page.goto("companion.html?id=email-signin");
  await options(page);
  await page.getByRole("button", { name: /Simulate disconnection/ }).click();
  const before = await agent(page);
  await page.getByLabel("Next instruction", { exact: true }).fill("Inspect accessibility before adding more fields.");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  expect((await agent(page)).events).toEqual(before.events);
  await page.reload();
  await expect(page.getByLabel("Next instruction", { exact: true })).toHaveValue("Inspect accessibility before adding more fields.");
  await expect(page.getByRole("button", { name: "Pause agent", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  expect((await agent(page)).events).toEqual(before.events);
  await page.getByRole("button", { name: "Send instruction", exact: true }).click();
  const a = await agent(page);
  expect(a.events.filter((e: any) => e.kind === "user" && e.text === "Inspect accessibility before adding more fields.")).toHaveLength(1);
  await expect(page.getByRole("textbox")).toHaveValue("");
});

for (const mode of ["quick", "custom"]) {
  test(`stale ${mode} answers cannot answer a replacement question`, async ({ page }) => {
    await page.goto("companion.html?id=csv-import");
    if (mode === "custom") await page.getByLabel("Your answer", { exact: true }).fill("Ignore unknown columns for now.");
    await page.evaluate((key) => {
      const s = JSON.parse(localStorage.getItem(key)!);
      const a = s.agents.find((a: any) => a.id === "csv-import");
      a.events.find((e: any) => e.kind === "question" && !e.answered).answered = true;
      a.events.push({ kind: "question", text: "Use the staging dataset or production copy?", options: ["Staging", "Production copy"], time: "Now" });
      localStorage.setItem(key, JSON.stringify(s));
    }, key);
    await page.getByRole("button", { name: mode === "quick" ? "Ignore unknown columns" : "Send answer", exact: true }).click();
    const a = await agent(page, "csv-import");
    expect(a.events.at(-1).answered).not.toBe(true);
    expect(a.events.at(-1).text).toBe("Use the staging dataset or production copy?");
    await expect(page.getByRole("region", { name: "Agent question", exact: true })).toContainText("Use the staging dataset");
  });
}

test("notification preferences persist per owner and private agent links deny another viewer", async ({ page }) => {
  await page.goto("companion.html?id=email-signin");
  await page.getByRole("button", { name: "Notification preferences", exact: true }).click();
  await page.getByRole("checkbox", { name: /Work completes/ }).check();
  await page.getByRole("checkbox", { name: /Quiet hours/ }).check();
  await page.getByRole("button", { name: "Preview notification", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("No push was sent");
  await page.getByRole("button", { name: "Back to preferences", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /Work completes/ })).toBeChecked();
  await page.getByRole("button", { name: "Save preferences", exact: true }).click();
  expect((await saved(page)).companionPreferences.pawel).toMatchObject({ completion: true, quiet: true });
  await switchUser(page, "Sarah");
  await expect(page).toHaveURL(/companion\.html$/);
  await page.goto("companion.html?id=email-signin");
  await expect(page.getByRole("heading", { name: "Workspace unavailable", exact: true })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("Email sign-in");
  await page.getByRole("button", { name: "Notification preferences", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: /Work completes/ })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Quiet hours/ })).not.toBeChecked();
});

test("notification examples apply category, project, quiet hours and lock-screen preferences", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-09-20T12:00:00Z"));
  await page.goto("companion.html");
  await page.getByRole("button", { name: "Notification preferences", exact: true }).click();
  await page.getByLabel("Notification example", { exact: true }).selectOption("completion");
  await page.getByRole("button", { name: "Preview notification", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("This notification category is turned off");
  await expect(page.getByRole("dialog")).toContainText("Veltic needs your attention");
  await page.getByRole("button", { name: "Back to preferences", exact: true }).click();
  await page.getByLabel("Notification example", { exact: true }).selectOption("answers");
  await page.getByRole("checkbox", { name: /Hide details on the lock screen/ }).uncheck();
  await page.getByLabel("Projects for notifications", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Ferryman", exact: true }).uncheck();
  await page.getByRole("checkbox", { name: /Quiet hours/ }).check();
  await page.getByLabel("Quiet from", { exact: true }).fill("00:00");
  await page.getByLabel("Until", { exact: true }).fill("23:59");
  await page.getByRole("button", { name: "Preview notification", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("CSV validation needs your answer");
  await expect(page.getByRole("dialog")).toContainText("Ferryman is not selected for notifications");
  await expect(page.getByRole("dialog")).toContainText("Quiet hours are active");
  await page.getByRole("button", { name: "Back to preferences", exact: true }).click();
  await page.getByRole("button", { name: "Save preferences", exact: true }).click();
  await expect(page.getByRole("link", { name: "Answer agent", exact: true })).toBeVisible();
  expect((await saved(page)).companionPreferences.pawel.projects).not.toContain("ferryman");
});

test("worker recovery keeps files and does not invent a completed result", async ({ page }) => {
  await page.goto("companion.html?id=email-signin");
  const before = await agent(page);
  await scenario(page, "failure");
  await expect(page.getByRole("heading", { name: "Worker interrupted", exact: true })).toBeVisible();
  expect((await agent(page)).files).toEqual(before.files);
  await page.getByRole("button", { name: "Restore worker", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Pause agent", exact: true })).toBeVisible();
  const a = await agent(page);
  expect(a.files).toEqual(before.files);
  expect(a.status).toBe(before.status);
  expect(a.events.some((e: any) => /Worker restored from retained storage/.test(e.text))).toBe(true);
});

test("stopping an interrupted workspace cancels recovery and a limit never bypasses approval", async ({ page }) => {
  await page.goto("companion.html?id=email-signin");
  await scenario(page, "failure");
  await page.getByRole("button", { name: "Restore worker", exact: true }).click();
  await page.getByRole("button", { name: "Stop workspace…", exact: true }).click();
  await page.getByRole("button", { name: "Stop workspace", exact: true }).click();
  expect((await agent(page)).status).toBe("stopped");
  expect((await agent(page)).recovery).toBeUndefined();
  expect((await saved(page)).operations.some((op: any) => op.kind === "wf-recover" && op.id === "email-signin")).toBe(false);
  await page.getByRole("button", { name: "Manage limit", exact: true }).click();
  await page.getByLabel("New spending limit ($)", { exact: true }).fill("1");
  await page.getByRole("button", { name: "Update limit", exact: true }).click();
  await page.getByRole("button", { name: "Start workspace", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Agent spending limit");
  expect((await agent(page)).status).toBe("stopped");
  expect((await saved(page)).operations.some((op: any) => op.id === "email-signin")).toBe(false);
});

test("unrelated activity keeps a companion draft and focus while access revocation closes private views", async ({ page, context }) => {
  await page.goto("companion.html?id=email-signin");
  const desktop = await context.newPage();
  await desktop.goto("index.html");
  await page.getByLabel("Next instruction", { exact: true }).fill("Keep this unsent instruction");
  await desktop.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    s.agents.find((a: any) => a.id === "auth-api").progress = "A different agent updated";
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await expect(page.getByLabel("Next instruction", { exact: true })).toHaveValue("Keep this unsent instruction");
  await expect(page.getByLabel("Next instruction", { exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Manage limit", exact: true }).click();
  await desktop.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    s.projects.find((p: any) => p.id === "lumen").members = ["sarah"];
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(page.getByRole("heading", { name: "Workspace unavailable", exact: true })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("Email sign-in");
});

for (const width of [320, 390, 760, 1024, 1440]) {
  test(`companion layouts and notification actions fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    for (const path of ["companion.html", "companion.html?view=agents", "companion.html?id=csv-import"]) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.getByRole("button", { name: "Notification preferences", exact: true }).click();
    const button = page.getByRole("button", { name: "Save preferences", exact: true });
    await expect(button).toBeVisible();
    await page.getByRole("dialog").evaluate((d) => Promise.all(d.getAnimations({ subtree: true }).map((a) => a.finished)));
    const box = await button.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}

test("phone provider blocker requires an explicit billed-source choice and preserves the subscription", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("veltic.mvp.v1")!);
    s.aiConnections = { ...s.aiConnections, pawel: { codex: { status: "quota", label: "My Codex" } } };
    const a = s.agents.find((a:any) => a.id === "email-signin");
    a.aiAccess = { source: "codex", session: 1 }; a.status = "paused"; a.pauseReason = "provider";
    localStorage.setItem("veltic.mvp.v1", JSON.stringify(s));
  });
  await page.setViewportSize({width: 390, height: 844});
  await page.goto("companion.html");
  await expect(page.getByRole("main")).toContainText("Your AI connection needs attention");
  await page.goto("companion.html?id=email-signin");
  await expect(page.getByRole("main")).toContainText("Your ChatGPT subscription · provider usage is separate");
  await page.getByRole("button", { name: "Resume agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("AI connection needs attention");
  await page.getByRole("button", { name: "Wait for provider", exact: true }).click();
  let snapshot = await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!));
  expect(snapshot.agents.find((a:any) => a.id === "email-signin")).toMatchObject({status: "paused", aiAccess: {source: "codex"}});
  await page.getByRole("button", { name: "Review AI access", exact: true }).click();
  await page.getByLabel("Additional Veltic AI budget ($)", { exact: true }).fill("1");
  await page.getByRole("button", { name: "Use capped Veltic AI", exact: true }).click();
  snapshot = await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!));
  expect(snapshot.agents.find((a:any) => a.id === "email-signin")).toMatchObject({status: "paused", aiAccess: {source: "veltic", fallback: {cap: 1, used: 0}}});
  expect(snapshot.aiConnections.pawel.codex.status).toBe("quota");
});

test("phone shows unconfirmed runner state and does not claim the app is running", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("veltic.mvp.v1")!);
    s.infrastructure ||= {targets: [], projectDefaults: {}, deployment: {mode: "managed", location: "Veltic Cloud"}};
    s.infrastructure.targets.push({id: "home-offline", owner: "pawel", kind: "machine", name: "Home box", location: "Home", status: "offline", capabilities: ["Isolated containers"]});
    s.agents.find((a:any) => a.id === "email-signin").infrastructureTarget = "home-offline";
    localStorage.setItem("veltic.mvp.v1", JSON.stringify(s));
  });
  await page.setViewportSize({width: 390, height: 844});
  await page.goto("companion.html?id=email-signin");
  await expect(page.getByRole("heading", {name: "Execution target unavailable", exact: true})).toBeVisible();
  await expect(page.getByRole("main")).toContainText("Runner unreachable. Current process state is unconfirmed");
  await expect(page.getByRole("button", {name: "Stop workspace…", exact: true})).toBeDisabled();
  await page.getByRole("button", {name: "Review execution target", exact: true}).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Infrastructure");
  await expect(page.getByRole("dialog")).toContainText("Home box");
});
