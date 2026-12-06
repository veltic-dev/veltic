import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function edit(page: Page, fn: (s: any, arg: any) => void, arg?: any) {
  await page.evaluate(
    ({ k, source, arg }) => {
      const s = JSON.parse(localStorage.getItem(k)!);
      new Function("s", "arg", `(${source})(s, arg)`)(s, arg);
      localStorage.setItem(k, JSON.stringify(s));
    },
    { k: key, source: fn.toString(), arg },
  );
}
async function startAutomated(page: Page, name: string, mode: "On a schedule" | "When something happens", setup?: (dialog: ReturnType<Page["getByRole"]>) => Promise<void>) {
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Start an agent" });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("radiogroup", { name: "When should it run?" }).getByText(mode, { exact: true }).click();
  await setup?.(dialog);
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page).toHaveURL(/agent\.html/);
  await expect(page.locator(".conversation-status")).toContainText(/Next run|Waiting for the next event/, { timeout: 8000 });
  return (await state(page)).agents.find((a: any) => a.name === name);
}
async function openAutomation(page: Page, { chip = false } = {}) {
  if (chip) await page.getByRole("button", { name: /^Schedule and triggers:/ }).click();
  else {
    await page.getByRole("button", { name: "Workspace options", exact: true }).click();
    await page.getByRole("dialog", { name: "Workspace" }).getByRole("button", { name: "Open schedule and triggers" }).click();
  }
  return page.getByRole("dialog", { name: "Schedule and triggers" });
}
async function simulate(page: Page, label: RegExp) {
  const dialog = page.getByRole("dialog", { name: "Schedule and triggers" });
  await dialog.getByText("Demo · simulate").click();
  await dialog.getByRole("button", { name: label }).click();
}

test("an agent can start on a schedule and waits for its first run", async ({ page }) => {
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Start an agent" });
  await expect(dialog.getByRole("radio", { name: "Now" })).toBeChecked();
  await expect(dialog.locator(".na-cost")).not.toContainText("Each run");
  await dialog.getByLabel("Name", { exact: true }).fill("Dependency check");
  await dialog.getByRole("radiogroup", { name: "When should it run?" }).getByText("On a schedule", { exact: true }).click();
  await expect(dialog.getByLabel("What should it work on?")).toHaveValue(/Check dependencies/);
  await expect(dialog.locator("[data-au-preview]")).toContainText("Last run: none yet.");
  const when = dialog.getByRole("radiogroup", { name: "When should it run?" });
  await when.getByText("Now", { exact: true }).click();
  await expect(dialog.getByLabel("What should it work on?")).toHaveValue("");
  await when.getByRole("radio", { name: "Now" }).press("ArrowRight");
  await expect(when.getByRole("radio", { name: "On a schedule" })).toBeChecked();
  await expect(dialog.getByLabel("What should it work on?")).toHaveValue(/Check dependencies/);
  await dialog.getByLabel("Repeat").selectOption("monday");
  await expect(dialog.locator("[data-au-next]")).toContainText(/first run (today|tomorrow|Mon)/);
  await dialog.getByLabel("Each run stops at").selectOption("0.5");
  await expect(dialog.locator(".na-cost")).toContainText("Each runStops at $0.50");
  await expect(dialog.locator(".na-cost")).toContainText("Each monthPauses at $20.00");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page).toHaveURL(/agent\.html/);
  await expect(page.locator(".conversation-status")).toContainText("Next run", { timeout: 8000 });
  const s = await state(page);
  const agent = s.agents.find((a: any) => a.name === "Dependency check");
  expect(agent).toMatchObject({ status: "paused", pauseReason: "automation" });
  expect(s.automations.find((x: any) => x.agent === agent.id)).toMatchObject({ when: { kind: "schedule", every: "monday", time: "09:00" }, perRun: 0.5, cap: 20, status: "active" });
  const log = page.getByRole("log", { name: "Dependency check conversation" });
  await expect(log).toContainText("Automation set up · Every Monday at 9:00");
  await expect(log).toContainText("Waiting for its first run");
  await page.goto("agents.html?project=lumen");
  await expect(page.getByRole("region", { name: "Your private agents" })).toContainText(/Every Monday at 9:00 · next in/);
});

test("a triggered run reports in the transcript and in Needs you, once", async ({ page }) => {
  const agent = await startAutomated(page, "Bug triage", "When something happens", async (dialog) => {
    await expect(dialog.getByLabel("Event")).toHaveValue("github-issue");
    await expect(dialog.getByLabel("Repository")).toHaveValue("lumen-web");
    await expect(dialog.getByLabel("Label")).toHaveValue("bug");
  });
  expect(agent.status).toBe("paused");
  const automation = await openAutomation(page, { chip: true });
  await expect(automation).toContainText("When an issue in lumen-web is labelled “bug”");
  await expect(automation).toContainText("No runs yet.");
  await simulate(page, /Simulate a labelled issue/);
  const run = automation.locator(".au-run").first();
  await expect(run).toContainText("Run 1 · GitHub issue #142 labelled “bug”");
  await expect(run).toContainText("Running");
  await expect(run).toContainText("Changes ready", { timeout: 8000 });
  await expect(run).toContainText("$0.46");
  await run.getByRole("button", { name: "View run 1 in the conversation" }).click();
  await expect(automation).toBeHidden();
  const entry = page.locator(".au-event[id^='au-run-']");
  await expect(entry).toHaveAttribute("open", "");
  await expect(entry).toContainText("Fix GitHub issue #142: Sign-in button overlaps the footer on small phones.");
  await expect(page.locator(".change-count")).not.toHaveText("0");
  expect((await state(page)).agents.find((a: any) => a.id === agent.id)).toMatchObject({ status: "paused", pauseReason: "automation" });

  await edit(page, (s, id) => (s.automations.find((x: any) => x.agent === id).runs[0].seen = false), agent.id);
  await page.goto("index.html");
  const needs = page.getByRole("region", { name: "Needs your attention" });
  await expect(needs).toContainText("Bug triage · Fix for #142 ready to review");
  await needs.locator(".needs-row", { hasText: "Bug triage" }).getByRole("link", { name: /Review/ }).click();
  await expect(page.getByRole("dialog", { name: "Schedule and triggers" })).toBeVisible();
  await expect(page).not.toHaveURL(/automation=/);
  await page.goto("index.html");
  await expect(page.locator(".needs-list, body").first()).not.toContainText("Bug triage · Fix for #142");
});

test("a run that needs a decision waits for your answer, then finishes", async ({ page }) => {
  await startAutomated(page, "Error watch", "When something happens", async (dialog) => {
    await dialog.getByLabel("Event").selectOption("sentry");
    await expect(dialog.getByLabel("What should it work on?")).toHaveValue(/Investigate \{\{error.title\}\}/);
    await dialog.getByRole("button", { name: "{{error.count}}" }).click();
    await expect(dialog.getByLabel("What should it work on?")).toHaveValue(/\{\{error.count\}\}$/);
  });
  await openAutomation(page);
  await simulate(page, /Simulate a Sentry issue/);
  const automation = page.getByRole("dialog", { name: "Schedule and triggers" });
  await expect(automation.locator(".au-run").first()).toContainText("Needs your answer", { timeout: 8000 });
  await automation.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator(".attention-chip").filter({ hasText: "Needs your answer" })).toBeVisible();
  await page.getByRole("button", { name: "Show an empty state" }).click();
  await openAutomation(page);
  await expect(automation.locator(".au-run").first()).toContainText("Continuing run 1 after your answer");
  await expect(automation.locator(".au-run").first()).toContainText("Changes ready", { timeout: 8000 });
});

test("each run stops at its limit and the monthly cap pauses only the automation", async ({ page }) => {
  const agent = await startAutomated(page, "Deploy notes", "When something happens", async (dialog) => {
    await dialog.getByLabel("Event").selectOption("webhook");
    await expect(dialog.locator(".au-webhook code")).toContainText("https://hooks.veltic.dev/a/");
    await dialog.getByLabel("Each run stops at").selectOption("0.25");
    await dialog.getByLabel("Each month pauses at").selectOption("2");
  });
  const automation = await openAutomation(page);
  await simulate(page, /Simulate a webhook call/);
  await expect(automation.locator(".au-run").first()).toContainText("Stopped at limit", { timeout: 8000 });
  await expect(automation.locator(".au-run").first()).toContainText("$0.25");
  await expect(page.getByRole("log", { name: "Deploy notes conversation" })).toContainText("stopped at its $0.25 run limit");

  await edit(page, (s, id) => {
    const au = s.automations.find((x: any) => x.agent === id);
    const month = Object.keys(au.spent)[0];
    au.spent[month] = 1.9;
  }, agent.id);
  await page.reload();
  await openAutomation(page);
  await simulate(page, /Simulate a webhook call/);
  await expect(automation.locator(".au-run").first()).toContainText("$0.10", { timeout: 8000 });
  await expect(automation).toContainText("Paused · monthly cap reached");
  await expect(automation.getByRole("button", { name: "Run now" })).toBeDisabled();
  await automation.getByRole("button", { name: "Resume automation" }).click();
  await expect(page.getByTestId("notification")).toContainText("This month’s cap is used");
  const s = await state(page);
  expect(s.automations.find((x: any) => x.agent === agent.id)).toMatchObject({ status: "paused", pauseReason: "cap" });
  expect(s.agents.some((a: any) => a.id === agent.id)).toBe(true);
  await page.goto("index.html");
  await expect(page.getByRole("region", { name: "Needs your attention" })).toContainText("Deploy notes · automation paused");
});

test("a missed run on an offline laptop asks before running on Veltic Cloud", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("dialog", { name: "Workspace" }).getByRole("button", { name: "Set up schedule and triggers" }).click();
  const editor = page.getByRole("dialog", { name: "Schedule and triggers" });
  await expect(editor.getByLabel("What should each run do?")).toHaveValue(/Check dependencies/);
  await editor.getByRole("button", { name: "Create automation", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Automation created");
  await edit(page, (s) => {
    s.infrastructure ||= { deployment: { mode: "managed" }, projectDefaults: {}, targets: [{ id: "managed", kind: "managed", name: "Veltic Cloud", location: "EU sandbox pool", status: "online", capabilities: [] }] };
    s.infrastructure.targets.push({ id: "laptop", name: "Pawel’s MacBook", kind: "machine", provider: "laptop", owner: "pawel", location: "Home", status: "offline", labels: { os: "macOS 26", arch: "arm64" }, capabilities: [] });
    s.agents.find((a: any) => a.id === "email-signin").infrastructureTarget = "laptop";
  });
  await page.reload();
  const automation = await openAutomation(page);
  await simulate(page, /Fast-forward to the next run/);
  const run = automation.locator(".au-run").first();
  await expect(run).toContainText("Missed");
  await expect(run).toContainText("Pawel’s MacBook was offline");
  expect((await state(page)).automations.at(-1).runs.at(-1)).toMatchObject({ outcome: "missed" });

  await automation.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto("index.html");
  await expect(page.getByRole("region", { name: "Needs your attention" })).toContainText("Email sign-in missed a run");
  await page.goto("agent.html?id=email-signin");
  await openAutomation(page);
  await automation.getByRole("button", { name: "Run on Veltic Cloud…" }).click();
  const confirm = page.getByRole("dialog", { name: "Run once on Veltic Cloud?" });
  await expect(confirm).toContainText("Email sign-in stays on Pawel’s MacBook");
  await confirm.getByRole("button", { name: "Run on Veltic Cloud", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Schedule and triggers" }).locator(".au-run").first()).toContainText("Veltic Cloud, once");
  await expect(page.getByRole("dialog", { name: "Schedule and triggers" }).locator(".au-run").first()).toContainText("Changes ready", { timeout: 8000 });
  const s = await state(page);
  expect(s.agents.find((a: any) => a.id === "email-signin").infrastructureTarget).toBe("laptop");
  expect(s.automations.at(-1).runs.find((r: any) => r.outcome === "missed")).toMatchObject({ resolved: "cloud" });
  await page.goto("index.html");
  await expect(page.locator("body")).not.toContainText("Email sign-in missed a run");
});

test("pausing or deleting an automation keeps the agent and its workspace", async ({ page }) => {
  await page.goto("agent.html?id=auth-api");
  const automation = await openAutomation(page);
  await expect(automation).toContainText("Every weekday at 9:00");
  await expect(automation.locator(".au-run")).toHaveCount(3);
  await automation.getByRole("button", { name: "Pause automation" }).click();
  await expect(automation.getByRole("button", { name: "Resume automation" })).toBeFocused();
  let s = await state(page);
  expect(s.automations.find((x: any) => x.agent === "auth-api")).toMatchObject({ status: "paused", pauseReason: "user" });
  expect(s.agents.find((a: any) => a.id === "auth-api").status).toBe("running");
  await automation.getByRole("button", { name: "Resume automation" }).click();
  await automation.getByRole("button", { name: "Delete automation" }).click();
  await page.getByRole("dialog", { name: "Delete this automation?" }).getByRole("button", { name: "Delete automation" }).click();
  await expect(page.getByTestId("notification")).toContainText("Automation deleted. Auth API is still here.");
  s = await state(page);
  expect(s.automations.some((x: any) => x.agent === "auth-api")).toBe(false);
  expect(s.agents.find((a: any) => a.id === "auth-api")).toMatchObject({ status: "running" });
  await expect(page.getByRole("heading", { name: "Auth API", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Workspace" })).toContainText("Run this agent on a schedule or when something happens");
});

for (const width of [390, 1280])
  test(`automation controls fit ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("agents.html?project=lumen");
    await page.getByRole("button", { name: "Start agent", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "Start an agent" });
    await dialog.getByRole("radiogroup", { name: "When should it run?" }).getByText("When something happens", { exact: true }).click();
    expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
    await dialog.getByRole("radiogroup", { name: "When should it run?" }).getByText("On a schedule", { exact: true }).click();
    expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
    await page.goto("agent.html?id=auth-api");
    const automation = await openAutomation(page);
    expect(await automation.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
    const box = (await automation.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
