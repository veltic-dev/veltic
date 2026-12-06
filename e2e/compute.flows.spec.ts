import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function compute(page: Page) {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: "Organization settings" }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Compute" }).click();
}

test("a server connects with a one-time code and a live checklist", async ({ page }) => {
  await compute(page);
  await page.getByRole("button", { name: "A server you have" }).click();
  const flow = page.getByRole("dialog", { name: "Connect a server" });
  const command = flow.locator(".cm-command code");
  await expect(command).toContainText(/--code VLT-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  const first = await command.textContent();
  await flow.getByRole("button", { name: "Simulate expiry" }).click();
  await expect(flow).toContainText("This code expired.");
  await expect(flow.getByRole("button", { name: "Simulate running it" })).toBeDisabled();
  await flow.getByRole("button", { name: "Get a new code" }).click();
  await expect(command).not.toHaveText(first!);

  await flow.getByRole("button", { name: "Simulate running it" }).click();
  const checks = flow.getByRole("list", { name: "Connection checks" });
  await expect(checks.getByRole("listitem")).toHaveCount(6);
  await expect(checks.getByRole("listitem").first()).toContainText("Heartbeat received");
  await expect(flow.getByLabel("Name", { exact: true })).toHaveValue("home-server", { timeout: 10000 });
  await expect(checks.locator("li.is-done")).toHaveCount(6);
  await flow.getByRole("button", { name: "Add target" }).click();

  const mine = page.getByRole("region", { name: "Your compute" });
  await expect(mine).toContainText("home-server");
  await expect(mine).toContainText("Ubuntu 24.04 · x86_64 · no GPU");
  await expect(mine).toContainText("Online");
  const target = (await state(page)).infrastructure.targets.find((t: any) => t.name === "home-server");
  expect(target).toMatchObject({ kind: "machine", provider: "vps", owner: "pawel", status: "online" });
});

test("Fly.io accepts only the sample token and records region, size and GPU", async ({ page }) => {
  await compute(page);
  await page.getByRole("button", { name: "Fly.io" }).click();
  const flow = page.getByRole("dialog", { name: "Connect Fly.io" });
  await expect(flow).toContainText("fly tokens create org -o veltic-work -x 2160h");
  await flow.getByLabel("Fly.io organization token").fill("FlyV1 fm2_this_looks_like_a_real_token_value");
  await flow.getByRole("button", { name: "Check token" }).click();
  await expect(page.getByTestId("notification")).toContainText("accepts only the sample token");
  await expect(flow.getByLabel("Fly.io organization token")).toHaveValue("");
  expect(JSON.stringify(await state(page))).not.toContain("this_looks_like_a_real_token");

  await flow.getByRole("button", { name: "Use sample token" }).click();
  await flow.getByLabel("Region").selectOption("ams");
  await flow.getByLabel("Machine size").selectOption("a10");
  await expect(flow).toContainText("Fly has no spending cap");
  await flow.getByRole("button", { name: "Check token" }).click();
  await expect(flow.getByRole("list", { name: "Connection checks" })).toContainText("Organization is dedicated");
  await expect(flow.getByLabel("Name", { exact: true })).toHaveValue("Fly.io · veltic-work", { timeout: 10000 });
  await flow.getByRole("button", { name: "Add target" }).click();
  const target = (await state(page)).infrastructure.targets.find((t: any) => t.provider === "fly");
  expect(target).toMatchObject({ kind: "cloud", location: "Amsterdam", labels: { gpu: "NVIDIA A10" }, rate: "$1.50/h" });
  expect(JSON.stringify(target)).not.toContain("sample_fm2");
});

test("Hetzner creates a server with nothing inbound and can forget its token", async ({ page }) => {
  await compute(page);
  await page.getByRole("button", { name: "Hetzner" }).click();
  const flow = page.getByRole("dialog", { name: "Create a Hetzner server" });
  await expect(flow).toContainText("nothing inbound");
  await expect(flow.getByRole("checkbox", { name: /Forget the token/ })).toBeChecked();
  await flow.getByRole("button", { name: "Use sample token" }).click();
  await flow.getByLabel("Server type").selectOption("cpx31");
  await flow.getByRole("button", { name: "Create server" }).click();
  const checks = flow.getByRole("list", { name: "Connection checks" });
  await expect(checks).toContainText("Firewall applied");
  await expect(checks.getByRole("listitem").last()).toContainText("Token forgotten");
  await expect(flow.getByLabel("Name", { exact: true })).toHaveValue("Hetzner CPX31 · fsn1", { timeout: 10000 });
});

test("Where should this run? suggests a GPU target but keeps your default until you choose", async ({ page }) => {
  await page.goto("agents.html?project=lumen");
  await page.evaluate((k) => {
    const s = JSON.parse(localStorage.getItem(k)!);
    s.infrastructure.targets.push({ id: "runner-gpu", name: "Fly.io · veltic-work", kind: "cloud", provider: "fly", owner: "pawel", location: "Frankfurt", status: "online", labels: { os: "Fly Machines", arch: "x86_64", gpu: "NVIDIA A10" }, rate: "$1.50/h", capabilities: ["Isolated containers"] });
    localStorage.setItem(k, JSON.stringify(s));
  }, key);
  await page.reload();
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Start an agent" });
  const picker = dialog.getByRole("group", { name: "Where should this run?" });
  await expect(picker.getByRole("radio", { name: /Veltic Cloud/ })).toBeChecked();
  await expect(picker.getByRole("button", { name: "Connect Your machine" })).toBeVisible();
  await dialog.getByLabel("Name", { exact: true }).fill("Ticket embeddings");
  await dialog.getByLabel("What should it work on?").fill("Fine-tune a small embedding model on our support tickets");
  await expect(picker.locator(".cm-run-option", { hasText: "Your cloud" })).toContainText("Suggested");
  await expect(picker).toContainText("This looks like GPU work. Fly.io · veltic-work has one (NVIDIA A10).");
  await expect(picker.getByRole("radio", { name: /Veltic Cloud/ })).toBeChecked();
  await picker.getByRole("radio", { name: /Your cloud/ }).check();
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page).toHaveURL(/agent\.html/);
  const agent = (await state(page)).agents.find((a: any) => a.name === "Ticket embeddings");
  expect(agent.infrastructureTarget).toBe("runner-gpu");
});

test("connecting from Start agent keeps the draft, and the owner can disallow a kind", async ({ page }) => {
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent" }).first().click();
  let dialog = page.getByRole("dialog", { name: "Start an agent" });
  await dialog.getByLabel("Name", { exact: true }).fill("Laptop helper");
  await dialog.getByLabel("What should it work on?").fill("Tidy the README");
  await dialog.getByRole("button", { name: "Connect Your machine" }).click();
  const chooser = page.getByRole("dialog", { name: "Connect compute" });
  await expect(chooser.getByRole("button", { name: "Back to Start agent" })).toBeVisible();
  await chooser.getByRole("button", { name: /Your laptop/ }).click();
  const flow = page.getByRole("dialog", { name: "Connect your laptop" });
  await expect(flow).toContainText("Install Veltic Host");
  await expect(flow).toContainText("veltic runner start");
  await flow.getByRole("button", { name: "Simulate the app connecting" }).click();
  await expect(flow.getByLabel("Name", { exact: true })).toHaveValue("Pawel’s laptop", { timeout: 10000 });
  await flow.getByRole("button", { name: "Add laptop" }).click();
  dialog = page.getByRole("dialog", { name: "Start an agent" });
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Laptop helper");
  await expect(dialog.getByLabel("What should it work on?")).toHaveValue("Tidy the README");
  await expect(dialog.getByRole("radio", { name: /Your machine/ })).toBeChecked();
  await page.keyboard.press("Escape");

  await compute(page);
  await page.getByRole("checkbox", { name: /Your machine/ }).uncheck();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toContainText("Changes saved");
  expect((await state(page)).organization.compute.allowed).toEqual(["managed", "cloud"]);
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const picker = page.getByRole("group", { name: "Where should this run?" });
  await expect(picker.getByRole("radio", { name: /Your machine/ })).toBeDisabled();
  await expect(picker.locator(".cm-run-option", { hasText: "Your machine" })).toContainText("Not allowed");
});
