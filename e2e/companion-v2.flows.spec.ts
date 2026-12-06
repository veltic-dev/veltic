import { test, expect, type Page } from "@playwright/test";

const key = "veltic.mvp.v1";
async function saved(page: Page) { return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key); }
async function agent(page: Page, id = "email-signin") { return (await saved(page)).agents.find((a: any) => a.id === id); }
async function edit(page: Page, change: (s: any) => void) {
  await page.evaluate(([key, fn]) => { const s = JSON.parse(localStorage.getItem(key as string)!); new Function("s", fn as string)(s); localStorage.setItem(key as string, JSON.stringify(s)); }, [key, `(${change.toString()})(s)`]);
}
const nav = (page: Page) => page.getByRole("navigation", { name: "Companion navigation" });

test.use({ viewport: { width: 390, height: 844 } });

test("the tab bar moves between Home, Agents, Projects and You without reloading", async ({ page }) => {
  await page.goto("companion.html");
  await page.evaluate(() => ((window as any).__marker = true));
  await nav(page).getByRole("link", { name: /Agents/ }).click();
  await expect(page.getByRole("heading", { name: "My agents", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/view=agents/);
  await nav(page).getByRole("link", { name: "Projects" }).click();
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  await nav(page).getByRole("link", { name: "You", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You", level: 1 })).toBeVisible();
  await nav(page).getByRole("link", { name: /Home/ }).click();
  await expect(page.getByRole("heading", { name: "Needs you", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Working now" })).toContainText("Email sign-in");
  expect(await page.evaluate(() => (window as any).__marker)).toBe(true);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "You", level: 1 })).toBeVisible();
});

test("an agent starts from the phone through the same private workspace path", async ({ page }) => {
  await page.goto("companion.html?view=agents");
  await page.getByRole("button", { name: "Ask or start something", exact: true }).click();
  await page.getByLabel("What’s on your mind?").fill("Add a CSV export for a date range");
  await page.getByRole("dialog", { name: "Ask or start" }).getByRole("button", { name: /Start an agent/ }).click();
  const sheet = page.getByRole("dialog", { name: "Start an agent" });
  await expect(sheet.getByLabel("What should it work on?")).toHaveValue("Add a CSV export for a date range");
  await sheet.getByRole("button", { name: "Dictate", exact: true }).click();
  await expect(sheet.getByLabel("What should it work on?")).toHaveValue(/Add a CSV export for a date range Add a CSV export for the selected date range/);
  await sheet.getByLabel("Task").selectOption("LUM-24");
  await expect(sheet.getByLabel("What should it work on?")).toHaveValue(/Export a date range as CSV/);
  await sheet.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page).toHaveURL(/view=agents&id=agent-/);
  const id = new URL(page.url()).searchParams.get("id");
  const created = await agent(page, id!);
  expect(created).toMatchObject({ owner: "pawel", project: "lumen", task: "LUM-24", startedFrom: "companion", name: "Export a date range as CSV" });
  expect((await saved(page)).operations.some((op: any) => op.kind === "start" && op.id === id)).toBe(true);
  await expect.poll(async () => (await agent(page, id!)).status, { timeout: 5000 }).not.toBe("starting");
  await expect(page.getByRole("heading", { name: "Export a date range as CSV", level: 1 })).toBeVisible();
});

test("agent segments show changes, a live preview and read-only terminal sessions", async ({ page }) => {
  await page.goto("companion.html?view=agents&id=email-signin");
  const views = page.getByRole("navigation", { name: "Agent views" });
  await views.getByRole("link", { name: /Changes/ }).click();
  await expect(page.getByRole("region", { name: "login.tsx changes" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Share for review/ })).toBeVisible();
  await views.getByRole("link", { name: "Preview" }).click();
  await expect(page.locator("iframe.cp-frame-app")).toHaveAttribute("src", /preview\.html\?agent=email-signin/);
  await expect(page.getByRole("main")).toContainText("Only you can open this preview");
  await views.getByRole("link", { name: "Terminals" }).click();
  await page.getByRole("button", { name: /Web/ }).click();
  await expect(page.getByRole("log", { name: /Web terminal output/ })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("main")).toContainText("Read-only on your phone");
});

test("a shared review merges from the phone only after checks, an unchanged head and Face ID", async ({ page, context }) => {
  await page.goto("companion.html?review=review-dashboard-filters");
  await expect(page.getByRole("heading", { name: "Remember dashboard filters", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Checks" })).toContainText("2 of 2 checks passed");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("button", { name: "Approved", exact: true })).toBeDisabled();
  expect((await saved(page)).sharedChanges.find((s: any) => s.id === "review-dashboard-filters").comments.some((c: any) => c.approval && c.author === "pawel")).toBe(true);
  await page.getByRole("button", { name: /Merge 2 files into main/ }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Confirm with Face ID");
  const other = await context.newPage();
  await other.goto("index.html");
  await edit(other, (s) => { s.repositories.find((r: any) => r.id === "lumen-web").sha = "moved01"; });
  await page.getByRole("button", { name: "Confirm with Face ID", exact: true }).click();
  await expect(page.locator("#toast")).toContainText("Nothing was merged");
  expect((await saved(page)).sharedChanges.find((s: any) => s.id === "review-dashboard-filters").status).toBe("review");
  await expect(page.getByRole("button", { name: /Merge 2 files into main/ })).toBeDisabled();
  await expect(page.getByRole("main")).toContainText("Project main changed since this snapshot");
  await expect(page.getByRole("link", { name: /Open in full Veltic/ })).toHaveAttribute("href", "project.html?project=lumen&task=LUM-19");
});

test("merging a ready review records the result on the shared task", async ({ page }) => {
  await page.goto("companion.html?review=review-dashboard-filters");
  await page.getByRole("button", { name: /Merge 2 files into main/ }).click();
  await page.getByRole("button", { name: "Use passcode", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Merged into project main" }).first()).toBeVisible();
  const s = await saved(page);
  expect(s.sharedChanges.find((x: any) => x.id === "review-dashboard-filters").status).toBe("merged");
  expect(s.tasks.find((t: any) => t.id === "LUM-19").status).toBe("done");
});

test("requesting changes blocks the merge until the author revises", async ({ page }) => {
  await page.goto("companion.html?review=review-dashboard-filters");
  await page.getByRole("button", { name: "Request changes", exact: true }).click();
  await page.getByLabel("What should change?").fill("Handle corrupted saved filters.");
  await page.getByRole("dialog").getByRole("button", { name: "Request changes", exact: true }).click();
  await expect(page.getByRole("button", { name: /Merge 2 files into main/ })).toBeDisabled();
  await expect(page.getByRole("main")).toContainText("Changes requested");
});

test("the board moves a shared task with an expected-state check and undo", async ({ page }) => {
  await page.goto("companion.html?view=projects");
  await page.getByRole("link", { name: /Lumen/ }).click();
  await expect(page.getByRole("heading", { name: "Lumen", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: /^In progress/ }).click();
  await page.getByRole("button", { name: /LUM-22/ }).click();
  await page.getByRole("button", { name: "In review", exact: true }).click();
  expect((await saved(page)).tasks.find((t: any) => t.id === "LUM-22").status).toBe("review");
  await page.locator("#toast [data-toast-undo]").click();
  expect((await saved(page)).tasks.find((t: any) => t.id === "LUM-22").status).toBe("doing");
  await page.getByRole("button", { name: /LUM-22/ }).click();
  await edit(page, (s) => { s.tasks.find((t: any) => t.id === "LUM-22").status = "done"; });
  await page.getByRole("button", { name: "To do", exact: true }).click();
  await expect(page.locator("#toast")).toContainText("Someone moved LUM-22 to Done");
  expect((await saved(page)).tasks.find((t: any) => t.id === "LUM-22").status).toBe("done");
});

test("You keeps phone settings per owner and Home follows its layout", async ({ page }) => {
  await page.goto("companion.html?view=you");
  await page.getByRole("switch", { name: /Working now/ }).uncheck();
  await page.getByRole("switch", { name: /Haptics/ }).uncheck();
  const prefs = (await saved(page)).companionPreferences.pawel;
  expect(prefs.home.working).toBe(false);
  expect(prefs.haptics).toBe(false);
  await page.getByRole("radio", { name: "Light", exact: true }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await nav(page).getByRole("link", { name: /Home/ }).click();
  await expect(page.getByRole("region", { name: "Working now" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
  await page.getByRole("button", { name: "Companion options", exact: true }).click();
  await page.getByRole("button", { name: /Simulate disconnection/ }).click();
  await page.goto("companion.html?view=you");
  await expect(page.getByRole("switch", { name: /Today/ })).toBeDisabled();
});

test("raising a limit can skip Face ID when the owner turns it off", async ({ page }) => {
  await page.goto("companion.html?view=you");
  await page.getByRole("switch", { name: /Raising a spending limit/ }).uncheck();
  await page.goto("companion.html?view=agents&id=email-signin");
  await page.getByRole("button", { name: "Manage limit", exact: true }).click();
  await page.getByLabel("New spending limit ($)", { exact: true }).fill("20");
  await page.getByRole("button", { name: "Update limit", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  expect((await agent(page)).usage.limit).toBe(20);
});

test("swipe actions have a keyboard fallback and pausing keeps app processes", async ({ page }) => {
  await page.goto("companion.html?view=agents");
  const before = await agent(page);
  const actions = page.getByRole("group", { name: "Actions for Email sign-in" });
  await actions.getByRole("button", { name: "Pause", exact: true }).focus();
  await page.keyboard.press("Enter");
  const a = await agent(page);
  expect(a.status).toBe("paused");
  expect(a.terminals.filter((t: any) => t.service)).toEqual(before.terminals.filter((t: any) => t.service));
  await expect(page.getByRole("group", { name: "Actions for Email sign-in" }).getByRole("button", { name: "Resume", exact: true })).toBeVisible();
});

test("the native concepts answer through the same checks and hide lock-screen details", async ({ page }) => {
  await page.goto("companion.html?view=device");
  await expect(page.getByRole("main")).toContainText("No push, widget, Live Activity or native binary is running");
  const notification = page.getByRole("article", { name: "Notification" });
  await expect(notification).toContainText("Veltic needs your attention");
  await expect(notification).not.toContainText("CSV validation");
  await notification.getByRole("button", { name: "Unlock to answer" }).click();
  await page.getByRole("button", { name: "Confirm with Face ID", exact: true }).click();
  await expect(notification).toContainText("CSV validation needs your answer");
  await notification.getByRole("button", { name: "Ignore unknown columns", exact: true }).click();
  const csv = await agent(page, "csv-import");
  expect(csv.events.filter((e: any) => e.kind === "user" && e.text === "Ignore unknown columns")).toHaveLength(1);
  await expect(page.getByRole("article", { name: "Notification" })).toHaveCount(0);
  await page.getByRole("button", { name: "Pause my agents", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Pause all my agents?" });
  await expect(confirm).toContainText("Web and API processes keep running");
  await confirm.getByRole("button", { name: /^Pause \d+ agents$/ }).click();
  const s = await saved(page);
  expect(s.agents.filter((x: any) => x.owner === "pawel" && x.status === "running")).toHaveLength(0);
  expect(s.agents.find((x: any) => x.id === "email-signin").terminals.find((t: any) => t.service === "web").status).toBe("running");
  expect(s.agents.filter((x: any) => x.owner === "sarah").every((x: any) => x.status !== "paused" || x.pauseReason !== "user")).toBe(true);
});

test("tapping a changed line steers the agent with that line attached", async ({ page }) => {
  await page.goto("companion.html?view=agents&id=email-signin&tab=changes");
  await page.getByRole("button", { name: /Ask the agent about line 11: await requestSignInLink/ }).click();
  const sheet = page.getByRole("dialog", { name: "Ask about this line" });
  await expect(sheet).toContainText("lumen-web/src/pages/login.tsx · line 11 · added");
  await sheet.getByLabel(/What should Email sign-in do about it/).fill("Trim the email first.");
  await sheet.getByRole("button", { name: "Send to agent", exact: true }).click();
  const a = await agent(page);
  expect(a.events.some((e: any) => e.kind === "user" && e.text === "About lumen-web/src/pages/login.tsx line 11 (await requestSignInLink(email);): Trim the email first.")).toBe(true);
});

test("a stale notification answer sends nothing and points to the app", async ({ page }) => {
  await page.goto("companion.html?view=you");
  await page.getByRole("switch", { name: /Hide details on the lock screen/ }).uncheck();
  await page.goto("companion.html?view=device");
  await edit(page, (s) => {
    const a = s.agents.find((x: any) => x.id === "csv-import");
    a.events.find((e: any) => e.kind === "question" && !e.answered).text = "Should unknown columns be logged instead?";
  });
  await page.getByRole("article", { name: "Notification" }).getByRole("button", { name: "Reject the import", exact: true }).click();
  await expect(page.locator("#toast")).toContainText("This question changed. Open the app to see the latest.");
  expect((await agent(page, "csv-import")).events.some((e: any) => e.kind === "user" && e.text === "Reject the import")).toBe(false);
});

test("daily brief and weekly recap are owner preferences with simulated delivery", async ({ page }) => {
  await page.goto("companion.html?view=you");
  await page.getByLabel(/Daily brief/).selectOption("weekdays");
  await page.getByLabel(/Weekly recap/).selectOption("friday");
  expect((await saved(page)).companionPreferences.pawel).toMatchObject({ brief: "weekdays", recap: "friday" });
  await expect(page.getByRole("main")).toContainText("Brief and recap delivery is simulated");
  await expect(page.getByRole("region", { name: "Get the app" })).toContainText("Concept · no build yet");
});

for (const theme of ["dark", "light"]) {
  test(`every companion view fits 390px in the ${theme} theme`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("companion.html");
    await page.evaluate((t) => (window as any).apSetTheme(t), theme);
    for (const path of ["companion.html", "companion.html?view=agents", "companion.html?view=agents&id=csv-import", "companion.html?view=agents&id=email-signin&tab=changes", "companion.html?view=agents&id=email-signin&tab=preview", "companion.html?view=agents&id=email-signin&tab=terminals", "companion.html?view=projects", "companion.html?view=projects&board=lumen", "companion.html?view=you", "companion.html?view=device", "companion.html?review=review-dashboard-filters"]) {
      await page.goto(path);
      await expect(page.getByRole("main")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path).toBe(true);
    }
    await page.goto("companion.html");
    await page.getByRole("button", { name: "Ask or start something", exact: true }).click();
    await page.getByRole("dialog", { name: "Ask or start" }).getByRole("button", { name: /Start an agent/ }).click();
    const sheet = page.getByRole("dialog", { name: "Start an agent" });
    await sheet.evaluate((d) => Promise.all(d.getAnimations({ subtree: true }).map((a) => a.finished)));
    expect(await sheet.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
    const box = await sheet.getByRole("button", { name: "Start agent", exact: true }).boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    expect(errors).toEqual([]);
  });
}

test("another viewer never sees a private agent or review they are not part of", async ({ page }) => {
  await page.goto("companion.html");
  await edit(page, (s) => { s.viewer = "sarah"; });
  await page.goto("companion.html?view=agents&id=email-signin&tab=terminals");
  await expect(page.getByRole("heading", { name: "Workspace unavailable", exact: true })).toBeVisible();
  await page.goto("companion.html?view=device");
  await expect(page.getByRole("main")).not.toContainText("Email sign-in");
  await expect(page.getByRole("main")).not.toContainText("CSV validation");
});
