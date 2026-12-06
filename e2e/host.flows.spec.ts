import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function connectMac(page: Page, move = true) {
  await page.goto("host.html");
  await expect(page.getByRole("heading", { name: "Run your agents on this Mac" })).toBeVisible();
  if (!move) await page.getByRole("checkbox", { name: /Move 3 of my running workspaces here/ }).uncheck();
  await page.getByRole("button", { name: "Connect this Mac", exact: true }).click();
  await expect(page.getByRole("list", { name: "Connection checks" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Pawel’s MacBook Pro", level: 1 })).toBeVisible({ timeout: 8000 });
}
async function pauseHosting(page: Page, mode: "Move" | "Pause them here") {
  await page.getByRole("button", { name: "Pause hosting", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Pause hosting on Pawel’s MacBook Pro" });
  await dialog.getByRole("radio", { name: mode === "Move" ? /^Move \d workspaces? to Veltic Cloud/ : /^Pause them here/ }).check();
  await dialog.getByRole("button", { name: "Pause hosting", exact: true }).click();
}

test("connecting a Mac moves your running workspaces there and shows them in Veltic", async ({ page }) => {
  await connectMac(page);
  const list = page.getByRole("list", { name: "Workspaces on Pawel’s MacBook Pro" });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("status").first()).toContainText("Hosting · 3 workspaces");
  await list.getByRole("button", { name: "Show processes in Email sign-in" }).click();
  await expect(page.getByRole("table", { name: "Processes in Email sign-in" })).toContainText("pnpm dev :3000");
  const stored = await state(page);
  expect(stored.infrastructure.targets.find((t: any) => t.id === "host-pawel-mac")).toMatchObject({ kind: "machine", host: true, owner: "pawel", name: "Pawel’s MacBook Pro" });
  expect(stored.agents.filter((a: any) => a.infrastructureTarget === "host-pawel-mac").map((a: any) => a.id).sort()).toEqual(["auth-api", "csv-import", "email-signin"]);

  await page.goto("index.html");
  await page.evaluate(() => (window as any).stOpen("organization", undefined, "compute"));
  await expect(page.getByRole("dialog")).toContainText("Hosting · 3 workspaces");
  await expect(page.getByRole("link", { name: "Open Veltic Host for Pawel’s MacBook Pro" })).toHaveAttribute("href", "host.html?os=mac");
});

test("pausing moves workspaces to Veltic Cloud within the monthly limit and back again", async ({ page, context }) => {
  await connectMac(page);
  const web = await context.newPage();
  await web.goto("agent.html?id=email-signin");
  await pauseHosting(page, "Move");
  await expect(web.locator(".hs-banner")).toContainText("Moving to Veltic Cloud");
  await expect(page.getByRole("status").first()).toContainText(/Hosting paused by you · 3 workspaces on Veltic Cloud/, { timeout: 15000 });
  await expect(web.locator(".hs-banner")).toContainText("Running on Veltic Cloud · moved from Pawel’s MacBook Pro");
  let stored = await state(page);
  const moved = stored.agents.find((a: any) => a.id === "email-signin");
  expect(moved).toMatchObject({ infrastructureTarget: "managed", hostMoved: { from: "host-pawel-mac", reason: "you" } });
  expect(moved.events.at(-1).text).toContain("app links stayed the same");

  await page.getByRole("button", { name: "Resume hosting", exact: true }).click();
  const resume = page.getByRole("dialog", { name: "Resume hosting on Pawel’s MacBook Pro" });
  await expect(resume).toContainText("Move 3 workspaces back");
  await resume.getByRole("button", { name: "Resume hosting", exact: true }).click();
  await expect(page.getByRole("status").first()).toContainText("Hosting · 3 workspaces", { timeout: 15000 });
  stored = await state(page);
  expect(stored.agents.find((a: any) => a.id === "email-signin").infrastructureTarget).toBe("host-pawel-mac");
  expect(stored.agents.find((a: any) => a.id === "email-signin").hostMoved).toBeUndefined();
  await expect(web.locator(".hs-banner")).toHaveCount(0);
});

test("pausing here stops apps, bills nothing, and resuming the agent asks for the host first", async ({ page }) => {
  await connectMac(page);
  await pauseHosting(page, "Pause them here");
  await expect(page.getByRole("status").first()).toContainText("Hosting paused by you · agents paused, nothing billed");
  const agent = (await state(page)).agents.find((a: any) => a.id === "email-signin");
  expect(agent).toMatchObject({ status: "paused", pauseReason: "host", hostPaused: { status: "running", host: "host-pawel-mac" } });
  expect(agent.terminals.filter((t: any) => t.port).every((t: any) => t.status === "stopped")).toBe(true);

  await page.goto("agent.html?id=email-signin");
  await expect(page.locator(".hs-banner")).toContainText("Pawel’s MacBook Pro paused hosting");
  await page.locator(".hs-banner").getByRole("button", { name: "Resume hosting", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Pawel’s MacBook Pro is hosting again");
  const after = (await state(page)).agents.find((a: any) => a.id === "email-signin");
  expect(after.status).toBe("running");
  expect(after.hostPaused).toBeUndefined();
});

test("rules throttle for games, pause on battery and ask before moving", async ({ page }) => {
  await connectMac(page);
  await page.locator(".hs-simulate > summary").click();
  await page.getByRole("button", { name: "Start a game", exact: true }).click();
  await expect(page.getByRole("status").first()).toContainText("Hades II is running full screen · Veltic limited to 2 cores");
  await page.getByRole("button", { name: "Quit the game", exact: true }).click();
  await expect(page.getByRole("status").first()).toContainText("Hosting · 3 workspaces");

  await page.getByRole("button", { name: "Unplug power", exact: true }).click();
  await expect(page.getByRole("status").first()).toContainText("Hosting paused · it went on battery · agents paused, nothing billed");
  await page.getByRole("button", { name: "Plug in", exact: true }).click();
  await expect(page.getByRole("status").first()).toContainText("Hosting · 3 workspaces");

  await page.locator(".hs-simulate > summary").click();
  await page.getByRole("navigation", { name: "Veltic Host" }).getByRole("button", { name: /When to pause/ }).click();
  await page.getByRole("combobox", { name: "When other apps are busy" }).selectOption("move");
  await page.getByRole("navigation", { name: "Veltic Host" }).getByRole("button", { name: /Overview/ }).click();
  await page.locator(".hs-simulate > summary").click();
  await page.getByRole("button", { name: "Make other apps busy", exact: true }).click();
  const ask = page.getByRole("status").first();
  await expect(ask).toContainText("Other apps are using 86% CPU · move 3 workspaces to Veltic Cloud?");
  expect((await state(page)).hosts.pawel.mac.status).toBe("hosting");
  await ask.getByRole("button", { name: "Pause here instead", exact: true }).click();
  await expect(page.getByRole("status").first()).toContainText("other apps got busy · agents paused, nothing billed");
});

test("a plan that runs only on your compute pauses here instead of moving", async ({ page }) => {
  await page.goto("index.html");
  await page.evaluate((k) => {
    const s = JSON.parse(localStorage.getItem(k)!);
    s.aiConnections.pawel.grok = { status: "connected", label: "Pawel’s SuperGrok" };
    const a = s.agents.find((x: any) => x.id === "auth-api");
    a.aiAccess = { source: "grok", session: 1 };
    a.model = "Grok 4.7";
    localStorage.setItem(k, JSON.stringify(s));
  }, key);
  await connectMac(page);
  await page.getByRole("button", { name: "Pause hosting", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Pause hosting on Pawel’s MacBook Pro" });
  await expect(dialog).toContainText("Move 2 workspaces to Veltic Cloud");
  await expect(dialog).toContainText("Auth API uses a plan that runs only on compute you control, so it pauses here.");
  await dialog.getByRole("button", { name: "Pause hosting", exact: true }).click();
  await expect(page.getByRole("status").first()).toContainText("2 workspaces on Veltic Cloud", { timeout: 15000 });
  const stored = await state(page);
  expect(stored.agents.find((a: any) => a.id === "auth-api")).toMatchObject({ infrastructureTarget: "host-pawel-mac", pauseReason: "host" });
});

test("with moving turned off, pausing keeps work here and the cloud is never chosen", async ({ page }) => {
  await connectMac(page);
  await page.getByRole("navigation", { name: "Veltic Host" }).getByRole("button", { name: /When to pause/ }).click();
  await page.getByRole("combobox", { name: "Monthly limit for moved workspaces" }).selectOption("0");
  await page.getByRole("navigation", { name: "Veltic Host" }).getByRole("button", { name: /Overview/ }).click();
  await page.getByRole("button", { name: "Pause hosting", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Pause hosting on Pawel’s MacBook Pro" });
  await expect(dialog.getByRole("radio", { name: /^Move/ })).toBeDisabled();
  await expect(dialog.getByRole("radio", { name: /^Pause them here/ })).toBeChecked();
  await expect(dialog).toContainText("Moving is off");
});

test("Windows, Linux and a headless server each enroll as their own host", async ({ page }) => {
  await page.goto("host.html?os=windows");
  await page.getByRole("button", { name: "Connect this PC", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pawel’s Desktop", level: 1 })).toBeVisible({ timeout: 8000 });
  await expect(page.getByRole("main")).toContainText("Windows 11 Pro");
  await page.getByRole("group", { name: "Platform" }).getByRole("button", { name: "Server" }).click();
  await expect(page).toHaveURL(/os=server/);
  await page.getByRole("button", { name: "Simulate running it", exact: true }).click();
  await expect(page.getByRole("region", { name: "Server terminal" })).toContainText("build-server · hosting");
  const targets = (await state(page)).infrastructure.targets.filter((t: any) => t.host).map((t: any) => t.id);
  expect(targets).toEqual(["host-pawel-windows", "host-pawel-server"]);
});

for (const width of [390, 1280]) test(`the host app fits ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await connectMac(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Veltic Host menu" }).click();
  const tray = page.getByRole("dialog", { name: "Veltic Host" });
  await expect(tray).toBeVisible();
  const box = (await tray.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
});

test("a scheduled run on a device that paused hosting is missed and asks before using the cloud", async ({ page }) => {
  await connectMac(page);
  await pauseHosting(page, "Pause them here");
  await page.goto("agent.html?id=auth-api");
  await page.getByRole("button", { name: /^Schedule and triggers:/ }).click();
  const dialog = page.getByRole("dialog", { name: "Schedule and triggers" });
  await dialog.getByRole("button", { name: "Run now", exact: true }).click();
  await expect(dialog).toContainText("Pawel’s MacBook Pro had paused hosting");
  const agent = (await state(page)).agents.find((a: any) => a.id === "auth-api");
  expect(agent.hostPaused).toBeTruthy();
  expect(agent.pauseReason).toBe("host");
});
