import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}

test("a new reply thinks, streams and settles while history renders at once", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  const log = page.getByRole("log", { name: "Email sign-in conversation" });
  await expect(log.getByRole("article", { name: "Email sign-in is thinking" })).toHaveCount(0);
  await page.getByLabel("Agent mode", { exact: true }).selectOption("discuss");
  const input = page.getByLabel("Message Email sign-in", { exact: true });
  await input.fill("Should we keep GitHub sign-in?");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(log.getByRole("article", { name: "Message from you" }).last()).toContainText("Should we keep GitHub sign-in?");
  await expect(log.getByRole("article", { name: "Email sign-in is thinking" })).toBeVisible();
  await expect(log.getByRole("article", { name: "Message from Email sign-in" }).last()).toContainText("No files have changed.");
  await expect(log.getByRole("article", { name: "Email sign-in is thinking" })).toHaveCount(0);
  await page.reload();
  await expect(log.getByRole("article", { name: "Email sign-in is thinking" })).toHaveCount(0);
  await expect(log.getByRole("article", { name: "Message from Email sign-in" }).last()).toContainText("No files have changed.");
});

test("Shift+Enter adds a line without sending; reduced motion shows replies immediately", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("agent.html?id=email-signin");
  const before = (await state(page)).agents.find((a: any) => a.id === "email-signin").events.length;
  const input = page.getByLabel("Message Email sign-in", { exact: true });
  await page.getByLabel("Agent mode", { exact: true }).selectOption("discuss");
  await input.fill("First line");
  await input.press("Shift+Enter");
  await input.pressSequentially("second line");
  await expect(input).toHaveValue("First line\nsecond line");
  expect((await state(page)).agents.find((a: any) => a.id === "email-signin").events.length).toBe(before);
  await input.press("Enter");
  const log = page.getByRole("log", { name: "Email sign-in conversation" });
  await expect(log.getByRole("article", { name: "Email sign-in is thinking" })).toHaveCount(0);
  await expect(log.getByRole("article", { name: "Message from Email sign-in" }).last()).toContainText("No files have changed.");
});

test("whole task cards open, drag shows its target and a move can be undone", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  const card = page.getByRole("article", { name: "LUM-24 Export a date range as CSV" });
  await card.locator(".task-card-repos").click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("LUM-24");
  await page.keyboard.press("Escape");
  await card.dragTo(page.getByRole("region", { name: "In progress", exact: true }));
  const inProgress = page.getByRole("region", { name: "In progress", exact: true });
  await expect(inProgress.getByRole("button", { name: "Export a date range as CSV", exact: true })).toBeVisible();
  await expect(page.locator(".kanban-column.drag-over, .task-card.dragging")).toHaveCount(0);
  const toast = page.getByTestId("notification");
  await expect(toast).toContainText("LUM-24 moved to In progress");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "To do", exact: true }).getByRole("button", { name: "Export a date range as CSV", exact: true }),
  ).toBeVisible();
  expect((await state(page)).tasks.find((t: any) => t.id === "LUM-24").status).toBe("todo");
});

test("board filters and search survive a reload through the URL; slash finds a task", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Assigned to me", exact: true }).click();
  await expect(page).toHaveURL(/filter=mine/);
  await page.keyboard.press("/");
  await expect(page.getByLabel("Find a task", { exact: true })).toBeFocused();
  await page.keyboard.type("sign");
  await expect(page).toHaveURL(/q=sign/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Assigned to me", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Find a task", { exact: true })).toHaveValue("sign");
  await expect(page.getByRole("button", { name: "Add email sign-in", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export a date range as CSV", exact: true })).toHaveCount(0);
});

test("board cards show your agent's live state and a waiting review opens first", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await expect(page.getByRole("link", { name: "Your workspace: Working · 3 changes", exact: true })).toBeVisible();
  await page.goto("project.html?project=lumen&task=LUM-19");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Snapshot from Sarah" })).toBeInViewport();
  await expect(dialog.getByRole("button", { name: "Merge 2 files into main" })).toBeInViewport();
  await expect(dialog.getByLabel("Task", { exact: true })).not.toBeFocused();
  await page.goto("project.html?project=lumen&task=LUM-24");
  await expect(page.getByRole("dialog").getByLabel("Task", { exact: true })).toBeFocused();
});

test("agents without a frontend open on their work and starting shows each step", async ({ page }) => {
  await page.goto("agent.html?id=auth-api");
  await expect(page.getByRole("tab", { name: /^Changes/, selected: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No frontend in this workspace" })).toHaveCount(0);
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Start workspace", exact: true }).first().click();
  const steps = page.getByRole("list", { name: "Workspace start progress" });
  await expect(steps).toContainText("Reattach retained files and app data");
  await expect(steps).toContainText("Start Web :3000 and API :4000");
  await expect(page.frameLocator("iframe").getByRole("heading", { name: "Welcome back." })).toBeVisible();
});

test("one prototype label explains what is simulated", async ({ page }) => {
  await page.goto("index.html");
  await page.getByRole("button", { name: "Prototype", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("About this prototype");
  await expect(page.getByRole("dialog")).toContainText("No model provider is called");
  await page.goto("agent.html?id=email-signin");
  const status = page.getByLabel("Workspace status", { exact: true });
  await expect(status).toContainText("Veltic Cloud");
  await expect(status).not.toContainText("Demo");
  const footer = await status.textContent();
  expect(footer!.match(/Veltic Cloud/g)).toHaveLength(1);
});

test("embedded previews still work when the frame cannot read the app's storage", async ({ page, context }) => {
  await context.addInitScript(() => {
    if (window.top === window || !location.pathname.endsWith("preview.html")) return;
    const empty = { getItem: () => null, setItem() {}, removeItem() {}, clear() {}, key: () => null, length: 0 };
    Object.defineProperty(window, "localStorage", { value: empty, configurable: true });
  });
  await page.goto("agent.html?id=email-signin");
  const frame = page.frameLocator("iframe.preview-frame");
  await expect(frame.getByRole("heading", { name: "Welcome back." })).toBeVisible();
  await page.getByRole("tab", { name: "API port 4000", exact: true }).click();
  await page.getByRole("button", { name: "Stop API process" }).click();
  await frame.getByLabel("Email address").fill("test@example.com");
  await frame.getByRole("button", { name: "Continue with email" }).click();
  await expect(frame.getByRole("status")).toContainText("API is offline");
  await page.goto("index.html");
  await expect(page.frameLocator(".continue-window.app iframe").getByRole("heading", { name: "Welcome back." })).toBeVisible();
});

test("a backdrop click closes a dialog, but not right after it opens", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Export a date range as CSV", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.mouse.click(8, 450);
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(350);
  await page.mouse.click(8, 450);
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Export a date range as CSV", exact: true }).click();
  await page.waitForTimeout(350);
  const title = dialog.getByLabel("Task", { exact: true });
  const box = (await title.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(8, 450);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
});

test("the phone drawer dims the page and a tap outside closes it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  const drawer = page.getByRole("complementary", { name: "Workspace navigation" });
  await expect(drawer).toBeVisible();
  await page.mouse.click(360, 500);
  await expect(drawer).toBeHidden();
});
