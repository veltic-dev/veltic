import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function seedProduct(page: Page, scenario = "csv", choice = "ignore", phase = "ready") {
  await page.goto("agent.html?id=email-signin");
  await page.evaluate(({ key, scenario, choice, phase }) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const agent = state.agents.find((a: any) => a.id === "email-signin");
    agent.product = { scenario, choice, phase, revision: 1, prompt: "Private instruction never shared", steps: [] };
    agent.appData = { records: [], filters: {} };
    localStorage.setItem(key, JSON.stringify(state));
  }, { key, scenario, choice, phase });
  await page.reload();
}
async function share(page: Page, mode = "pinned", audience = "public") {
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page.getByLabel("Who can open it?", { exact: true }).selectOption(audience);
  await page.getByLabel("What will testers see?", { exact: true }).selectOption(mode);
  await page.getByRole("button", { name: "Create app link", exact: true }).click();
  return page.getByLabel("App link", { exact: true }).inputValue();
}

test("tester version freezes app code and isolates data while workspace compute stops", async ({ page }) => {
  await seedProduct(page);
  const url = await share(page);
  const guest = await page.context().newPage();
  await guest.goto(url + "&guest=1");
  await guest.getByRole("button", { name: "Try extra columns" }).click();
  await guest.getByRole("button", { name: "Preview rows", exact: true }).click();
  await guest.getByRole("button", { name: "Save valid rows", exact: true }).click();
  await expect(guest.getByRole("status").filter({ hasText: "1 customer imported" })).toBeVisible();
  const data = await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    return { source: state.agents.find((a: any) => a.id === "email-signin").appData.records, tester: state.previewShares[0].snapshot.appData.records, product: state.previewShares[0].snapshot.product };
  }, key);
  expect(data.source).toHaveLength(0);
  expect(data.tester).toHaveLength(1);
  expect(data.product.prompt).toBeUndefined();
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const agent = state.agents.find((a: any) => a.id === "email-signin");
    agent.product = { scenario: "filters", phase: "ready", choice: "persistent", revision: 2 };
    agent.status = "stopped";
    agent.terminals.forEach((t: any) => { t.status = "stopped"; });
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  await guest.reload();
  await expect(guest.getByRole("heading", { name: "Import customers", exact: true })).toBeVisible();
  await expect(guest.getByText("Sam Chen", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Tester hosting estimate");
  await page.getByRole("button", { name: "Revoke link", exact: true }).click();
  await expect(guest.getByRole("heading", { name: "This preview is private" })).toBeVisible();
});

test("tester updates are explicit and reset only the isolated tester data", async ({ page }) => {
  await seedProduct(page);
  const url = await share(page);
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const agent = state.agents.find((a: any) => a.id === "email-signin");
    agent.product = { scenario: "filters", phase: "ready", choice: "persistent", revision: 2 };
    agent.appData = { records: [{ name: "Workspace data", email: "private@example.com" }], filters: {} };
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  const guest = await page.context().newPage();
  await guest.goto(url + "&guest=1");
  await expect(guest.getByRole("heading", { name: "Import customers", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Share app", exact: true }).click();
  await page.getByRole("button", { name: "Update tester version…", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("resets its demo data");
  await page.getByRole("button", { name: "Publish tester version", exact: true }).click();
  await expect(guest.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(guest.getByText("Tester version · r2", { exact: true })).toBeVisible();
  await guest.getByLabel("Date range", { exact: true }).selectOption("30d");
  await guest.reload();
  await expect(guest.getByLabel("Date range", { exact: true })).toHaveValue("30d");
  const records = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).agents.find((a: any) => a.id === "email-signin").appData.records, key);
  expect(records).toHaveLength(1);
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    state.projects.find((p: any) => p.id === "lumen").members = ["sarah"];
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await expect(guest.getByRole("heading", { name: "This preview is private" })).toBeVisible();
});

test("tester element and screenshot feedback becomes a shared revision-bound task", async ({ page }) => {
  await seedProduct(page);
  const url = await share(page);
  const guest = await page.context().newPage();
  await guest.goto(url + "&guest=1");
  await guest.getByText("Feedback", { exact: true }).click();
  await guest.getByRole("button", { name: "Select element", exact: true }).click();
  await guest.getByRole("button", { name: "Preview rows", exact: true }).click();
  await expect(guest.getByText("Import preview button", { exact: true })).toBeVisible();
  await guest.getByLabel("What should change?", { exact: true }).fill("Explain which columns were skipped after import");
  await guest.getByText("Attach a screenshot", { exact: true }).click();
  await guest.getByLabel("Screenshot (up to 500 KB)").setInputFiles({ name: "import.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X6QAAAABJRU5ErkJggg==", "base64") });
  await expect(guest.getByRole("status").filter({ hasText: "Attached import.png" })).toBeVisible();
  await guest.getByRole("button", { name: "Send feedback", exact: true }).click();
  await expect(guest.getByRole("status").filter({ hasText: "Feedback sent for revision 1" })).toBeVisible();
  await page.getByText("Preview feedback · 1", { exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Import preview button");
  await page.getByRole("button", { name: "Create shared task", exact: true }).click();
  await page.getByText("Preview feedback · 1", { exact: true }).click();
  await page.getByRole("link", { name: /^Open LUM-/ }).click();
  await expect(page.getByRole("dialog").getByLabel("Description", { exact: true })).toHaveValue(/revision 1/);
  await expect(page.getByRole("dialog")).not.toContainText("Private instruction never shared");
});

test("owner preview feedback reaches only the selected agent", async ({ page }) => {
  await seedProduct(page);
  const frame = page.frameLocator("iframe");
  await frame.getByText("Feedback", { exact: true }).click();
  await frame.getByRole("button", { name: "Select element", exact: true }).click();
  await frame.getByRole("heading", { name: "Import customers", exact: true }).click();
  await frame.getByLabel("What should change?", { exact: true }).fill("Rename this heading to Import your customers");
  await frame.getByRole("button", { name: "Send feedback", exact: true }).click();
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).agents.find((a: any) => a.id === "email-signin").events.some((e: any) => e.text.includes("Rename this heading")), key)).toBe(true);
  const peers = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).agents.filter((a: any) => a.id !== "email-signin").some((a: any) => a.events.some((e: any) => e.text.includes("Rename this heading"))), key);
  expect(peers).toBe(false);
  await expect(frame.getByRole("status").filter({ hasText: "Feedback sent to your agent" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Plan a revision", exact: true })).toBeVisible();
});

test("selected handoff patches are frozen and overlap requires an explicit resolution", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    state.agents.find((a: any) => a.id === "auth-api").files["lumen-api"]["src/routes/auth.ts"] = "// Recipient work to preserve\nexport const method = 'password';\n";
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  await page.getByText("Working with Auth API", { exact: true }).click();
  await page.getByRole("button", { name: "Send handoff to Auth API" }).click();
  await page.getByLabel("What should they do?", { exact: true }).fill("Integrate the selected authentication route");
  await page.getByText("Include selected changes (optional)", { exact: true }).click();
  await page.getByRole("checkbox", { name: /lumen-api \/ src\/routes\/auth.ts/ }).check();
  await page.getByRole("button", { name: "Send handoff", exact: true }).click();
  const sent = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).handoffs.at(-1).patches[0].content, key);
  await page.getByRole("link", { name: "Open Auth API workspace", exact: true }).click();
  await page.getByText("Handoff from Email sign-in", { exact: true }).click();
  await page.getByRole("button", { name: "Review selected changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Overlap or base revision changed");
  await page.getByLabel("Resolve src/routes/auth.ts", { exact: true }).selectOption("incoming");
  await page.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  const received = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).agents.find((a: any) => a.id === "auth-api").files["lumen-api"]["src/routes/auth.ts"], key);
  expect(received).toBe(sent);
  await expect(page.getByRole("button", { name: "Review selected changes", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("log", { name: "Auth API conversation" })).toContainText("Accepted");
});

test("handoff resolution can preserve recipient work", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const receiver = state.agents.find((a: any) => a.id === "auth-api");
    receiver.files["lumen-api"]["src/routes/auth.ts"] = "export const recipientWork = true;\n";
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  await page.getByText("Working with Auth API", { exact: true }).click();
  await page.getByRole("button", { name: "Send handoff to Auth API" }).click();
  await page.getByLabel("What should they do?", { exact: true }).fill("Compare before applying");
  await page.getByText("Include selected changes (optional)", { exact: true }).click();
  await page.getByRole("checkbox", { name: /lumen-api \/ src\/routes\/auth.ts/ }).check();
  await page.getByRole("button", { name: "Send handoff", exact: true }).click();
  await page.getByRole("link", { name: "Open Auth API workspace", exact: true }).click();
  await page.getByText("Handoff from Email sign-in", { exact: true }).click();
  await page.getByRole("button", { name: "Review selected changes", exact: true }).click();
  await page.getByLabel("Resolve src/routes/auth.ts", { exact: true }).selectOption("keep");
  await page.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).agents.find((a: any) => a.id === "auth-api").files["lumen-api"]["src/routes/auth.ts"], key)).toBe("export const recipientWork = true;\n");
});

for (const width of [320, 390, 1024, 1440]) test(`feedback and tester sharing fit ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await seedProduct(page, "filters", "persistent");
  await page.goto("preview.html?agent=email-signin");
  await page.getByText("Feedback", { exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `/tmp/veltic-feedback-${width}.png` });
  await page.goto("agent.html?id=email-signin");
  await share(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `/tmp/veltic-sharing-${width}.png` });
});

for (const choice of ["ignore", "reject"]) test(`CSV ${choice} policy changes after fixing the failed revision`, async ({ page }) => {
  await seedProduct(page, "csv", choice, "failed");
  await page.goto("preview.html?agent=email-signin");
  await page.getByRole("button", { name: "Try extra columns", exact: true }).click();
  await page.getByRole("button", { name: "Preview rows", exact: true }).click();
  if (choice === "ignore") await expect(page.getByRole("status").filter({ hasText: "Unknown columns" })).toBeVisible();
  else await expect(page.getByRole("button", { name: "Save valid rows", exact: true })).toBeVisible();
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const agent = state.agents.find((a: any) => a.id === "email-signin");
    agent.product.phase = "ready"; agent.product.revision = 2;
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  await page.getByRole("button", { name: "Try extra columns", exact: true }).click();
  await page.getByRole("button", { name: "Preview rows", exact: true }).click();
  if (choice === "reject") await expect(page.getByRole("status").filter({ hasText: "Unknown columns" })).toBeVisible();
  else {
    await expect(page.getByRole("table")).toContainText("Sam Chen");
    expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).agents.find((a: any) => a.id === "email-signin").appData.records.length, key)).toBe(0);
    await page.getByRole("button", { name: "Save valid rows", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "1 customer imported" })).toBeVisible();
  }
});

test("dashboard reset fails on the first revision and persists after its fix", async ({ page }) => {
  await seedProduct(page, "filters", "persistent", "failed");
  await page.goto("preview.html?agent=email-signin");
  await page.getByLabel("Date range", { exact: true }).selectOption("30d");
  await page.getByLabel("Event", { exact: true }).selectOption("purchase");
  await page.getByRole("button", { name: "Reset filters", exact: true }).click();
  await expect(page.getByLabel("Event", { exact: true })).toHaveValue("all");
  await page.reload();
  await expect(page.getByLabel("Event", { exact: true })).toHaveValue("purchase");
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const agent = state.agents.find((a: any) => a.id === "email-signin");
    agent.product.phase = "ready"; agent.product.revision = 2;
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  await page.getByRole("button", { name: "Reset filters", exact: true }).click();
  await page.reload();
  await expect(page.getByLabel("Date range", { exact: true })).toHaveValue("7d");
  await expect(page.getByLabel("Event", { exact: true })).toHaveValue("all");
});

test("planning preserves the running app and tester links freeze the visible revision", async ({ page }) => {
  await seedProduct(page, "filters", "persistent");
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await page.getByLabel("Agent mode", { exact: true }).selectOption("plan");
  await page.getByLabel("Message Email sign-in", { exact: true }).fill("Add CSV customer imports instead");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByRole("region", { name: "Current approach" })).toContainText("Proposed approach");
  await expect(frame.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  const url = await share(page);
  const guest = await page.context().newPage();
  await guest.goto(url + "&guest=1");
  await expect(guest.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(guest.getByText("Tester version · r1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Ignore extra columns", exact: true }).click();
  await page.getByRole("button", { name: "Build this approach", exact: true }).click();
  await expect(frame.getByRole("heading", { name: "Import customers", exact: true })).toBeVisible();
  await expect(guest.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
});
