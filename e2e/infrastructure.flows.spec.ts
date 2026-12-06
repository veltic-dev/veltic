import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function read(page: Page) { return page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key); }
async function infrastructure(page: Page) {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Project settings", exact: true }).click();
  await page.getByRole("button", { name: "Manage infrastructure", exact: true }).click();
}
async function target(page: Page, kind = "machine", name = "Home server") {
  await page.getByRole("button", { name: "Add target", exact: true }).click();
  await page.getByRole("button", { name: /Another machine or cloud/ }).click();
  await page.getByLabel("Target type", { exact: true }).selectOption(kind);
  await page.getByLabel("Target name", { exact: true }).fill(name);
  await page.getByLabel("Location", { exact: true }).fill(kind === "cloud" ? "AWS eu-central-1" : "Home lab");
  await page.getByRole("button", { name: "Prepare connection", exact: true }).click();
  await page.getByRole("button", { name: "Simulate successful pairing", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("Demo checks passed");
  await page.getByRole("button", { name: "Add connected target", exact: true }).click();
  return (await read(page)).infrastructure.targets.find((t: any) => t.name === name).id;
}
async function start(page: Page, name = "Own server workspace") {
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("What should it work on?", { exact: true }).fill("Discuss the app structure");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page).toHaveURL(/agent.html\?id=/);
  await expect.poll(async () => (await read(page)).agents.find((a: any) => a.name === name)?.status).not.toBe("starting");
}

test("enrollment expires safely, then captures a private project default on new agents", async ({ page }) => {
  await infrastructure(page);
  await page.getByRole("button", { name: "Add target", exact: true }).click();
  await page.getByRole("button", { name: /Another machine or cloud/ }).click();
  await page.getByLabel("Target name", { exact: true }).fill("Home server");
  await page.getByLabel("Location", { exact: true }).fill("Home lab");
  await page.getByRole("button", { name: "Prepare connection", exact: true }).click();
  await page.getByRole("button", { name: "Simulate expiry", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Pairing expired");
  expect((await read(page)).infrastructure.targets).toHaveLength(1);
  await page.getByRole("button", { name: "Prepare new session", exact: true }).click();
  await page.getByRole("button", { name: "Simulate successful pairing", exact: true }).click();
  await page.getByRole("button", { name: "Add connected target", exact: true }).click();
  const before = await read(page), id = before.infrastructure.targets.find((t: any) => t.name === "Home server").id;
  await page.getByLabel("Your default for new agents", { exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Save execution default", exact: true }).click();
  await start(page);
  const after = await read(page);
  expect(after.agents.find((a: any) => a.name === "Own server workspace").infrastructureTarget).toBe(id);
  expect(after.agents.find((a: any) => a.id === "email-signin").infrastructureTarget).toBe("managed");
  await page.reload();
  await expect(page.getByRole("button", { name: "Home server", exact: true })).toBeVisible();
});

test("runner loss blocks execution and previews; reconnect preserves files and requires restart", async ({ page }) => {
  await infrastructure(page);
  const id = await target(page);
  await page.getByLabel("Your default for new agents", { exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Save execution default", exact: true }).click();
  await start(page);
  const before = (await read(page)).agents.find((a: any) => a.name === "Own server workspace");
  await page.getByRole("button", { name: "Home server", exact: true }).click();
  await page.getByRole("button", { name: "Details for Home server", exact: true }).click();
  await page.getByRole("button", { name: "Simulate connection loss", exact: true }).click();
  const lost = (await read(page)).agents.find((a: any) => a.id === before.id);
  expect(lost.status).toBe("failed");
  expect(lost.files).toEqual(before.files);
  expect(lost.terminals.every((t: any) => t.status === "offline")).toBe(true);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Execution target unavailable", exact: true })).toBeVisible();
  await page.getByLabel("Message Own server workspace", { exact: true }).fill("Please continue");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByLabel("Message Own server workspace", { exact: true })).toHaveValue("Please continue");
  expect((await read(page)).agents.find((a: any) => a.id === before.id).status).toBe("failed");
  await page.getByRole("button", { name: "Reconnect target", exact: true }).click();
  await page.getByRole("button", { name: "Details for Home server", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reconnect target", exact: true }).click();
  expect((await read(page)).agents.find((a: any) => a.id === before.id).status).toBe("stopped");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Start workspace", exact: true }).first().click();
  await expect.poll(async () => (await read(page)).agents.find((a: any) => a.id === before.id).status).toBe("running");
  expect((await read(page)).agents.find((a: any) => a.id === before.id).files).toEqual(before.files);
});

test("cloud target revocation requires new pairing and unavailable defaults cannot create agents", async ({ page }) => {
  await infrastructure(page);
  const id = await target(page, "cloud", "My AWS account");
  await page.getByLabel("Your default for new agents", { exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Save execution default", exact: true }).click();
  await page.getByRole("button", { name: "Details for My AWS account", exact: true }).click();
  await page.getByRole("button", { name: "Revoke connection…", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("does not stop or delete the machine");
  await page.getByRole("button", { name: "Revoke connection", exact: true }).click();
  await page.goto("agents.html?project=lumen");
  const count = (await read(page)).agents.length;
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Blocked runner test");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Check the code");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Start an agent", exact: true })).toBeVisible();
  expect((await read(page)).agents).toHaveLength(count);
  await infrastructure(page);
  await page.getByRole("button", { name: "Details for My AWS account", exact: true }).click();
  await page.getByRole("button", { name: "Pair target again", exact: true }).click();
  await page.getByRole("button", { name: "Simulate successful pairing", exact: true }).click();
  await page.getByRole("button", { name: "Add connected target", exact: true }).click();
  expect((await read(page)).infrastructure.targets.find((t: any) => t.id === id).status).toBe("online");
});

test("self-hosted installation is independent of compute and personal runners are not shared", async ({ page }) => {
  await infrastructure(page);
  await target(page);
  await page.getByRole("button", { name: "Installation", exact: true }).click();
  await page.getByLabel("Service location", { exact: true }).selectOption("selfhost");
  await page.getByLabel("Installation label", { exact: true }).fill("Studio Veltic");
  await page.getByRole("button", { name: "Apply installation choice", exact: true }).click();
  expect((await read(page)).infrastructure.deployment.mode).toBe("managed");
  await page.getByRole("checkbox", { name: /Use the prepared self-hosted demo/ }).check();
  await page.getByRole("button", { name: "Apply installation choice", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Self-hosted installation · Studio Veltic");
  await expect(page.getByLabel("Your default for new agents", { exact: true })).toHaveValue("managed");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await page.getByRole("button", { name: "Sarah View their private workspaces", exact: true }).click();
  await infrastructure(page);
  await expect(page.getByRole("dialog")).not.toContainText("Home server");
  await page.getByRole("button", { name: "Installation", exact: true }).click();
  await expect(page.getByLabel("Service location", { exact: true })).toBeDisabled();
});

test("moving a workspace requires a stopped source and retains files without changing project defaults", async ({ page }) => {
  await infrastructure(page);
  const id = await target(page);
  await page.goto("agent.html?id=email-signin");
  const before = (await read(page)).agents.find((a: any) => a.id === "email-signin");
  await page.getByRole("button", { name: "Veltic Cloud", exact: true }).click();
  await expect(page.getByRole("button", { name: "Move workspace", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Veltic Cloud", exact: true }).click();
  await page.getByLabel("Run this workspace on", { exact: true }).selectOption(id);
  await page.getByRole("checkbox", { name: /Move retained files and app data/ }).check();
  await page.getByRole("button", { name: "Move workspace", exact: true }).click();
  const after = await read(page), agent = after.agents.find((a: any) => a.id === "email-signin");
  expect(agent).toMatchObject({ infrastructureTarget: id, status: "stopped" });
  expect(agent.files).toEqual(before.files);
  expect(agent.appData).toEqual(before.appData);
  expect(agent.checkpoints.some((c: any) => c.label === "Before moving execution target")).toBe(true);
  expect(after.infrastructure.projectDefaults["pawel:lumen"]).toBeUndefined();
});

test("external runner costs are separate from recorded charges, managed compute and kept tester hosting", async ({ page }) => {
  await infrastructure(page);
  const id = await target(page, "cloud", "My AWS account");
  await page.goto("agent.html?id=email-signin");
  const recorded = (await read(page)).agents.find((a: any) => a.id === "email-signin").usage;
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page.getByLabel("What will testers see?", { exact: true }).selectOption("pinned");
  await page.getByRole("button", { name: "Create app link", exact: true }).click();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await page.getByRole("button", { name: "Veltic Cloud", exact: true }).click();
  await page.getByLabel("Run this workspace on", { exact: true }).selectOption(id);
  await page.getByRole("checkbox", { name: /Move retained files and app data/ }).check();
  await page.getByRole("button", { name: "Move workspace", exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Workspace lifecycle never powers off or deletes your host");
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Recorded compute · historical charges");
  await expect(page.getByRole("dialog")).toContainText("Current Veltic workspace compute: $0.00/hour");
  await page.getByRole("button", { name: "Idle policy", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("External compute and storage");
  await expect(page.getByRole("dialog")).toContainText("Cost not measured here");
  await expect(page.getByRole("dialog")).toContainText("The host stays on");
  await expect(page.getByRole("dialog")).toContainText("separate Veltic hosting");
  await expect(page.getByRole("dialog")).toContainText("$0.02/hour");
  expect((await read(page)).agents.find((a: any) => a.id === "email-signin").usage).toEqual(recorded);
  await infrastructure(page);
  await page.getByRole("button", { name: "Installation", exact: true }).click();
  await page.getByLabel("Service location", { exact: true }).selectOption("selfhost");
  await page.getByRole("checkbox", { name: /Use the prepared self-hosted demo/ }).check();
  await page.getByRole("button", { name: "Apply installation choice", exact: true }).click();
  await page.goto("index.html");
  await page.getByRole("button", { name: "Account usage", exact: true }).click();
  const rows = page.getByRole("list", { name: "Your infrastructure estimates", exact: true });
  await expect(rows.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Email sign-in", exact: true }) })).toContainText("$0.00/hr");
  await expect(rows.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Auth API", exact: true }) })).not.toContainText("$0.00/hr");
  await expect(page.getByRole("dialog")).toContainText("Self-hosted service, Git/history storage and backups");
  await expect(page.getByRole("dialog")).toContainText("separate Veltic hosting, included above");
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await page.getByRole("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
});

for (const width of [320, 390, 1440]) test(`infrastructure choices fit ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await infrastructure(page);
  await target(page, "machine", "Development server with a longer name");
  expect(await page.getByRole("dialog").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Done", exact: true })).toBeInViewport();
});
