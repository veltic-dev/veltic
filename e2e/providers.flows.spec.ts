import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) { return page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key); }
async function connections(page: Page, section = "Subscriptions") {
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Personal preferences", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: section, exact: true }).click();
}
async function connect(page: Page, name = "Codex") {
  await connections(page);
  await page.getByRole("button", { name: `Connect ${name}`, exact: true }).click();
  await expect(page.getByRole("button", { name: `Manage ${name}`, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
}
async function access(page: Page) {
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "AI access & billing", exact: true }).click();
}
async function pick(page: Page, option: RegExp, trigger: RegExp = /^Model/) {
  await page.getByRole("dialog").getByRole("button", { name: trigger }).click();
  await page.getByRole("option", { name: option }).click();
}
async function startAgent(page: Page) {
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
}
async function useCodex(page: Page) {
  await page.goto("agent.html?id=email-signin"); await connect(page); await access(page);
  await pick(page, /^GPT-6 Luna.*Codex/);
  await page.getByRole("button", { name: "Save AI source", exact: true }).click();
}

test("subscriptions and API keys are separate private connections without credentials", async ({ page }) => {
  await page.goto("index.html"); await connections(page);
  const plans = page.getByRole("list", { name: "Subscriptions" });
  await expect(plans.getByRole("listitem")).toHaveCount(8);
  for (const company of ["Claude", "ChatGPT", "GitHub Copilot", "Cursor", "SuperGrok", "Google AI", "Mistral Vibe", "Kiro"]) await expect(plans).toContainText(company);
  await expect(plans.getByText("Your compute only")).toHaveCount(4);
  await expect(page.getByRole("dialog")).toContainText("Kimi, Z.ai, MiniMax and Qwen coding plans allow only interactive use");
  await expect(plans).toContainText("Pawel’s Claude Max");
  await page.getByRole("button", { name: "Manage Claude Code", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Unmodified Claude Code");
  await page.getByRole("button", { name: "Reconnect demo", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Do not enter a real key");
  await page.getByLabel("Connection name", { exact: true }).fill("My Claude subscription");
  await page.getByRole("button", { name: "Complete demo connection", exact: true }).click();
  expect((await state(page)).aiConnections.pawel.claude).toMatchObject({ status: "connected", label: "My Claude subscription" });
  await expect(page.getByRole("list", { name: "Subscriptions" })).toContainText("My Claude subscription");

  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "API keys", exact: true }).click();
  const keys = page.getByRole("list", { name: "API keys" });
  await expect(keys).toContainText("OpenRouter");
  await expect(keys).toContainText("20 models from 11 labs with one key");
  await expect(keys).toContainText("Grok 4.7, Grok Build 0.1");
  await page.getByRole("button", { name: "Add Anthropic API key", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("A Claude subscription is not an API key");
  await page.getByLabel("API key", { exact: true }).fill("sk-ant-api03-this-looks-like-a-real-key");
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("accepts only the sample key");
  await expect(page.getByLabel("API key", { exact: true })).toHaveValue("");
  expect(JSON.stringify(await state(page))).not.toContain("this-looks-like-a-real-key");
  await page.getByRole("button", { name: "Use sample key", exact: true }).click();
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  await expect(page.getByRole("list", { name: "API keys" })).toContainText("My Anthropic API key");
  const saved = (await state(page)).aiConnections.pawel.anthropic;
  expect(saved).toMatchObject({ status: "connected", label: "My Anthropic API key" });
  expect(JSON.stringify(saved)).not.toContain("sample-veltic");
});

test("switching source limits models, retains files and records a compatible session", async ({ page }) => {
  await page.goto("agent.html?id=email-signin"); const before = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  await connect(page); await access(page);
  await page.getByRole("dialog").getByRole("button", { name: /^Model/ }).click();
  expect(await page.locator('#mp-pop .mp-option[data-source="codex"]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.model))).toEqual(["GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Luna"]);
  await page.getByRole("option", { name: /^GPT-6 Luna.*Codex/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Your ChatGPT subscription. Official Codex with Sign in with ChatGPT");
  await page.getByRole("button", { name: "Save AI source", exact: true }).click();
  const after = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(after.aiAccess).toMatchObject({source: "codex", session: 2}); expect(after.model).toBe("GPT-6 Luna"); expect(after.files).toEqual(before.files);
  expect(after.usage).toEqual(before.usage); expect(after.events.at(-1).text).toContain("provider caches are not transferred");
  await page.reload(); await access(page);
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Model/ })).toContainText("GPT-6 LunaCodex");
});

test("quota pause never silently buys tokens and paid fallback remains capped", async ({ page }) => {
  await useCodex(page);
  const before = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  await page.getByRole("button", { name: "Try quota pause", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("No paid fallback has been enabled");
  await page.getByRole("button", { name: "Wait for provider", exact: true }).click();
  let agent = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(agent.status).toBe("paused"); expect(agent.aiAccess.source).toBe("codex"); expect(agent.usage).toEqual(before.usage);
  expect(agent.terminals.filter((t:any) => t.port).map((t:any) => t.status)).toEqual(before.terminals.filter((t:any) => t.port).map((t:any) => t.status));
  await page.getByRole("button", { name: "Review options", exact: true }).click();
  await page.getByLabel("Additional Veltic AI budget ($)", { exact: true }).fill("0.10");
  await page.getByRole("button", { name: "Use capped Veltic AI", exact: true }).click();
  agent = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(agent.aiAccess).toMatchObject({source: "veltic", fallback: {cap: .1, used: 0}}); expect(agent.status).toBe("paused");
  await page.evaluate(() => { const a = (window as any).eval('currentAgent()'); (window as any).eval('meterSpend')(a, .4); (window as any).eval('save()'); });
  agent = (await state(page)).agents.find((a:any) => a.id === "email-signin"); expect(agent.aiAccess.fallback.used).toBe(.1); expect(agent.status).toBe("paused");
  expect(agent.usage.model - before.usage.model).toBeCloseTo(.1);
  await page.reload(); await page.getByRole("button", { name: "Resume agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("AI access & billing");
});

test("external inference does not add fictitious Veltic token spend", async ({ page }) => {
  await useCodex(page);
  const before = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  await page.evaluate(() => { const a = (window as any).eval('currentAgent()'); (window as any).eval('meterSpend')(a, .4); (window as any).eval('save()'); });
  const after = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(after.usage.model).toBe(before.usage.model); expect(after.externalUsage.recordedByProvider).toBe(true);
});

test("new agents capture connected source and reject unavailable quota", async ({ page }) => {
  await page.goto("index.html"); await connect(page);
  await startAgent(page);
  await pick(page, /^GPT-6 Astra.*Codex/);
  await page.getByLabel("Name", { exact: true }).fill("Subscription worker");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Inspect the sign-in page");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Subscription worker", exact: true, level: 1 })).toBeVisible();
  expect((await state(page)).agents.find((a:any) => a.name === "Subscription worker").aiAccess.source).toBe("codex");
  await access(page); await page.getByRole("button", { name: "Try quota pause", exact: true }).click();
  await startAgent(page);
  await page.getByRole("dialog").getByRole("button", { name: /^Model/ }).click();
  await expect(page.getByRole("option", { name: /^GPT-6 Astra.*Codex/ })).toContainText("Allowance reached");
  await page.getByRole("option", { name: /^GPT-6 Astra.*Codex/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Codex: Allowance reached. Wait, reconnect or choose another model.");
  await page.getByLabel("Name", { exact: true }).fill("Blocked subscription worker");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Should not start");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Start an agent");
  expect((await state(page)).agents.some((a:any) => a.name === "Blocked subscription worker")).toBe(false);
});

test("connections and provider controls stay owner-scoped on reload and mobile", async ({ page }) => {
  await useCodex(page); await page.getByRole("button", { name: "Try quota pause", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto("companion.html?id=email-signin");
  await expect(page.getByRole("heading", { name: "Email sign-in", exact: true })).toBeVisible();
  await page.evaluate(key => { const s = JSON.parse(localStorage.getItem(key)!); s.viewer = "sarah"; localStorage.setItem(key, JSON.stringify(s)); }, key);
  await page.goto("index.html"); await connections(page);
  await expect(page.getByRole("button", { name: "Connect Codex", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Claude Code", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).not.toContainText("Pawel’s");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.getByRole("dialog").evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
});

async function pendingBuild(page: Page) {
  await page.evaluate(() => {
    (window as any).eval('wfStart(currentAgent(), "signin", "Preserve my pending repair")');
    (window as any).eval('wfQueueBuild(currentAgent())');
    (window as any).eval('state.operations.filter(op => op.id === currentAgent().id).forEach(op => op.due = Date.now() + 60000); save()');
  });
}
async function settle(page: Page, kind: string) {
  await page.evaluate(kind => {
    const operations = (window as any).eval('state.operations');
    for (const operation of operations) if (operation.kind === kind) operation.due = Date.now() - 1;
    (window as any).eval('settleOperations(); save()');
  }, kind);
}

test("quota preserves pending work and reconnect requires explicit resume before completion", async ({ page }) => {
  await useCodex(page); await pendingBuild(page);
  const before = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  await page.getByRole("button", { name: "Try quota pause", exact: true }).click();
  await settle(page, "wf-build");
  let stored = await state(page);
  expect(stored.operations.some((op:any) => op.id === "email-signin" && op.kind === "wf-build")).toBe(true);
  expect(stored.agents.find((a:any) => a.id === "email-signin")).toMatchObject({status: "paused", product: {phase: "building"}, files: before.files});
  await page.getByRole("button", { name: "Wait for provider", exact: true }).click();
  await connections(page); await page.getByRole("button", { name: "Manage Codex", exact: true }).click();
  await page.getByText("Connection scenarios", { exact: true }).click();
  await page.getByRole("button", { name: "Available again", exact: true }).click();
  expect((await state(page)).agents.find((a:any) => a.id === "email-signin").status).toBe("paused");
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Resume agent", exact: true }).click(); await settle(page, "wf-build");
  stored = await state(page);
  const agent = stored.agents.find((a:any) => a.id === "email-signin");
  expect(agent.product.phase).toBe("failed"); expect(agent.files).not.toEqual(before.files);
  expect(agent.usage.model).toBe(before.usage.model);
  expect(stored.operations.some((op:any) => op.id === "email-signin" && op.kind === "wf-build")).toBe(false);
});

test("provider exhaustion during preparation or recovery restores apps while model work stays paused", async ({ page }) => {
  await useCodex(page);
  await page.evaluate(() => (window as any).eval('startWorkspace(currentAgent()); save()'));
  await page.getByRole("button", { name: "Try quota pause", exact: true }).click();
  await settle(page, "start");
  let agent = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(agent.status).toBe("paused"); expect(agent.pauseReason).toBe("provider");
  expect(agent.terminals.filter((t:any) => t.service).every((t:any) => t.status === "running")).toBe(true);
  expect(agent.terminals.find((t:any) => t.id === "agent").status).toBe("paused");
  await page.evaluate(() => (window as any).eval('const a = currentAgent(); a.recoveryStatus = "running"; a.recovery = "pending"; a.status = "failed"; for (const t of a.terminals) { t.beforeRecovery = "running"; t.status = "stopped"; } state.operations.push({kind: "wf-recover", id: a.id, due: Date.now() - 1}); save()'));
  await settle(page, "wf-recover");
  agent = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(agent).toMatchObject({status: "paused", pauseReason: "provider"});
  expect(agent.terminals.filter((t:any) => t.service).every((t:any) => t.status === "running")).toBe(true);
  expect(agent.terminals.find((t:any) => t.id === "agent").status).toBe("paused");
  await page.reload(); await page.getByRole("button", { name: "Resume agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("AI connection needs attention");
});

test("background preparation uses its owner's provider allowance after the viewer changes", async ({ page }) => {
  await useCodex(page);
  await page.evaluate(() => (window as any).eval('startWorkspace(currentAgent()); state.viewer = "sarah"; save()'));
  await settle(page, "start");
  let agent = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(agent.status).toBe("running");
  expect((await state(page)).aiConnections.sarah?.codex).toBeUndefined();
  await page.evaluate(() => (window as any).eval('state.aiConnections.pawel.codex.status = "quota"; state.aiConnections.sarah = {codex: {status: "connected"}}; startWorkspace(state.agents.find(a => a.id === "email-signin")); save()'));
  await settle(page, "start");
  agent = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(agent).toMatchObject({status: "paused", pauseReason: "provider"});
  expect(agent.terminals.filter((t:any) => t.service).every((t:any) => t.status === "running")).toBe(true);
  await page.evaluate(() => (window as any).eval('const a = state.agents.find(a => a.id === "email-signin"); state.aiConnections.pawel.codex.status = "connected"; a.aiStartPending = true; state.operations.push({kind: "start", id: a.id, due: Date.now() - 1}); save()'));
  await settle(page, "start");
  agent = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(agent).toMatchObject({status: "paused", progress: "Workspace ready · resume the agent when ready"});
});

test("model changes cannot reset an exhausted paid fallback or exceed the workspace allowance", async ({ page }) => {
  await useCodex(page); await page.getByRole("button", { name: "Try quota pause", exact: true }).click();
  await page.getByLabel("Additional Veltic AI budget ($)", { exact: true }).fill("0.10");
  await page.getByRole("button", { name: "Use capped Veltic AI", exact: true }).click();
  await page.evaluate(() => (window as any).eval('meterSpend(currentAgent(), .1); save()'));
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Workspace options", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Model", { exact: true }).selectOption("GPT-6 Luna");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  expect((await state(page)).agents.find((a:any) => a.id === "email-signin").aiAccess.fallback).toEqual({used: .1, cap: .1});
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Resume agent", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("AI access & billing");
  await page.evaluate(() => (window as any).eval('const a = currentAgent(); a.aiAccess.fallback = {cap: 2, used: 0}; a.usage = {model: .98, compute: 1, limit: 2}; a.status = "running"; meterSpend(a, .4); save()'));
  const agent = (await state(page)).agents.find((a:any) => a.id === "email-signin");
  expect(agent.usage.model + agent.usage.compute).toBe(2); expect(agent.aiAccess.fallback.used).toBe(.02);
  expect(agent.status).toBe("paused");
});

test("an active operation cannot silently change its billing source", async ({ page }) => {
  await useCodex(page); await pendingBuild(page);
  await pick(page, /^GPT-6 Astra.*OpenAI · OpenAI/);
  await page.getByRole("button", { name: "Save AI source", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Pause model work before changing");
  expect((await state(page)).agents.find((a:any) => a.id === "email-signin").aiAccess.source).toBe("codex");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Pause agent", exact: true }).click(); await access(page);
  await pick(page, /^GPT-6 Astra.*OpenAI · OpenAI/);
  await page.getByRole("button", { name: "Save AI source", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("A paused step continues through your selected tool after you resume");
  const stored = await state(page);
  expect(stored.agents.find((a:any) => a.id === "email-signin")).toMatchObject({status: "paused", aiAccess: {source: "veltic"}});
  expect(stored.operations.some((op:any) => op.id === "email-signin" && op.kind === "wf-build")).toBe(true);
});

test("personal AI default is captured by new agents and exhausted defaults never become paid work", async ({ page }) => {
  await page.goto("index.html"); await connect(page); await connections(page);
  await pick(page, /^GPT-6 Astra.*Codex/, /^Default model for new agents/);
  await expect(page.getByRole("dialog")).toContainText("Unsaved changes");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Changes saved");
  expect((await state(page)).aiDefaults.pawel).toEqual({ source: "codex", model: "GPT-6 Astra" });
  await startAgent(page);
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Model/ })).toContainText("GPT-6 AstraCodex");
  await expect(page.getByRole("dialog")).toContainText("Your default for new agents");
  await page.getByLabel("Name", { exact: true }).fill("My default subscription");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Discuss validation");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My default subscription", exact: true, level: 1 })).toBeVisible();
  expect((await state(page)).agents.find((a:any) => a.name === "My default subscription").aiAccess.source).toBe("codex");
  await access(page); await page.getByRole("button", { name: "Try quota pause", exact: true }).click();
  await page.goto("index.html"); await page.getByRole("button", { name: "Try a workflow", exact: true }).click();
  await page.getByRole("button", { name: "Try sign-in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Add email sign-in", exact: true, level: 1 })).toBeVisible();
  const stored = await state(page); const guided = stored.agents.find((a:any) => a.name === "Add email sign-in");
  expect(guided).toMatchObject({status: "paused", pauseReason: "provider", aiAccess: {source: "codex"}, usage: {model: 0}});
  expect(guided.instructionQueue).toHaveLength(1);
  expect(stored.agents.find((a:any) => a.id === "email-signin").aiAccess?.source || "veltic").toBe("veltic");
  expect(stored.aiDefaults.sarah).toBeUndefined();
  await startAgent(page);
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Model/ })).toContainText("GPT-6 AstraCodex");
  await expect(page.getByRole("dialog")).toContainText("Your default needs attention");
});

for (const width of [320, 390]) test(`provider connection and quota controls fit ${width}px`, async ({ page }) => {
  await page.setViewportSize({width, height: 900}); await useCodex(page);
  expect(await page.getByRole("dialog").evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "Try quota pause", exact: true }).click();
  expect(await page.getByRole("dialog").evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Use capped Veltic AI", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("the subscription you already pay for is a first-class choice when starting an agent", async ({ page }) => {
  await startAgent(page);
  const dialog = page.getByRole("dialog", { name: "Start an agent" });
  await expect(dialog.getByRole("region", { name: "How it runs" })).toBeVisible();
  await dialog.getByRole("button", { name: /^Model/ }).click();
  const list = page.getByRole("listbox", { name: "Models" });
  expect(await list.getByRole("group").evaluateAll((groups) => groups.map((g) => g.getAttribute("aria-labelledby")))).toEqual(["mp-g-plans", "mp-g-veltic"]);
  const plans = list.getByRole("group", { name: "Your subscriptions" });
  expect(await plans.getByRole("option").evaluateAll((els) => els.map((el) => `${(el as HTMLElement).dataset.source}:${(el as HTMLElement).dataset.model}`))).toEqual(["claude:Claude Opus 5.5", "claude:Claude Sonnet 5.5", "claude:Claude Haiku 5.5", "claude:Claude Fable 5.1"]);
  await expect(list.getByRole("group", { name: "Veltic AI · pay as you go" }).getByRole("option")).toHaveCount(20);
  await expect(page.getByRole("button", { name: "Connect Codex", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect GitHub Copilot", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a sample OpenRouter key", exact: true })).toBeVisible();
  await plans.getByRole("option", { name: /^Claude Sonnet 5\.5/ }).click();
  const cost = dialog.locator(".na-cost");
  await expect(cost).toContainText("Included in your plan");
  await expect(cost).toContainText("Anthropic bills you");
  await page.getByLabel("Name", { exact: true }).fill("Subscription agent");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Tidy the settings page");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Subscription agent", exact: true, level: 1 })).toBeVisible();
  const created = (await state(page)).agents.find((a: any) => a.name === "Subscription agent");
  expect(created).toMatchObject({ model: "Claude Sonnet 5.5", aiAccess: { source: "claude" }, usage: { model: 0 } });
  await expect(page.getByRole("button", { name: "Claude Code", exact: true })).toBeVisible();
});

test("an unconnected subscription connects inside the model picker without losing the draft agent", async ({ page }) => {
  await startAgent(page);
  await page.getByLabel("Name", { exact: true }).fill("Codex worker");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Review the empty states");
  await page.getByRole("dialog").getByRole("button", { name: /^Model/ }).click();
  await page.getByRole("button", { name: "Subscriptions", exact: true }).click();
  await page.getByRole("button", { name: "Connect Codex", exact: true }).click();
  await expect(page.locator("#mp-pop")).toContainText("Signing in…");
  const codex = page.getByRole("option", { name: /^GPT-6 Astra.*Codex/ });
  await expect(codex).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Search models" })).toBeFocused();
  expect((await state(page)).aiConnections.pawel.codex).toMatchObject({ status: "connected", label: "Pawel’s ChatGPT" });
  await codex.click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Codex worker");
  await expect(page.getByLabel("What should it work on?", { exact: true })).toHaveValue("Review the empty states");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Codex worker", exact: true, level: 1 })).toBeVisible();
  expect((await state(page)).agents.find((a: any) => a.name === "Codex worker").aiAccess.source).toBe("codex");
});

test("your own API key is a simulated key per provider and becomes the concrete source", async ({ page }) => {
  await startAgent(page);
  await page.getByRole("dialog").getByRole("button", { name: /^Model/ }).click();
  await page.getByRole("button", { name: "API keys", exact: true }).click();
  await expect(page.locator("#mp-pop .mp-connect-row")).toHaveCount(5);
  await page.getByRole("button", { name: "Add a sample OpenAI API key", exact: true }).click();
  await expect(page.locator("#mp-pop")).toContainText("Saving key…");
  await page.getByRole("option", { name: /^GPT-6 Astra.*OpenAI API key/ }).click();
  await expect(page.getByRole("dialog").locator('input[type="password"], input[name="key"]')).toHaveCount(0);
  await expect(page.getByRole("dialog").locator(".na-cost")).toContainText("Billed by OpenAI");
  await page.getByLabel("Name", { exact: true }).fill("Key worker");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Summarise the API routes");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Key worker", exact: true, level: 1 })).toBeVisible();
  const stored = await state(page);
  expect(stored.agents.find((a: any) => a.name === "Key worker")).toMatchObject({ aiAccess: { source: "openai" }, model: "GPT-6 Astra" });
  expect(stored.aiConnections.pawel.openai).toMatchObject({ status: "connected", label: "Sample OpenAI API key" });
  expect(stored.aiConnections.pawel.anthropic).toBeUndefined();
});

test("choosing a model can make it your default for later agents", async ({ page }) => {
  await startAgent(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Your default for new agents")).toBeVisible();
  await expect(dialog.getByLabel("Make this my default for new agents")).toBeHidden();
  await pick(page, /^Claude Sonnet 5\.5.*Claude Code/);
  await dialog.getByLabel("Make this my default for new agents").check();
  await page.getByLabel("Name", { exact: true }).fill("Default setter");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Tidy copy");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Default setter", exact: true, level: 1 })).toBeVisible();
  expect((await state(page)).aiDefaults.pawel).toEqual({ source: "claude", model: "Claude Sonnet 5.5" });
  await startAgent(page);
  await expect(dialog.getByRole("button", { name: /^Model/ })).toContainText("Claude Sonnet 5.5Claude Code");
  await expect(dialog.getByText("Your default for new agents")).toBeVisible();
  await pick(page, /^GPT-6 Astra.*OpenAI · OpenAI/);
  await expect(dialog.getByLabel("Make this my default for new agents")).not.toBeChecked();
  await page.getByLabel("Name", { exact: true }).fill("One-off metered agent");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Quick check");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByRole("heading", { name: "One-off metered agent", exact: true, level: 1 })).toBeVisible();
  expect((await state(page)).aiDefaults.pawel).toEqual({ source: "claude", model: "Claude Sonnet 5.5" });
});

test("the model picker searches, filters and works from the keyboard", async ({ page }) => {
  await startAgent(page);
  const trigger = page.getByRole("dialog").getByRole("button", { name: /^Model/ });
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const search = page.getByRole("combobox", { name: "Search models" });
  const options = page.getByRole("listbox", { name: "Models" }).getByRole("option");
  await expect(search).toBeFocused();
  await search.fill("kimi");
  await expect(options).toHaveCount(1);
  await expect(page.locator("#mp-pop .mp-connect")).toContainText("OpenRouter");
  await search.fill("qwen max");
  await expect(options).toHaveText([/Qwen3\.8 Max/]);
  await search.fill("nothing like this");
  await expect(page.locator("#mp-pop")).toContainText("No model matches “nothing like this”. An OpenRouter key reaches models beyond this list.");
  await search.fill("");
  await page.getByRole("button", { name: "Veltic AI", exact: true }).click();
  await expect(options).toHaveCount(20);
  await search.focus();
  await search.press("ArrowDown");
  await expect(search).toHaveAttribute("aria-activedescendant", "mp-o-1");
  await search.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText("Claude Sonnet 5.5Veltic AI");
  await trigger.press("Enter");
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("dialog", { name: "Start an agent" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("plans without confirmed hosted use run only on your own compute", async ({ page }) => {
  await page.goto("agents.html?project=lumen");
  await page.evaluate((k) => {
    const s = JSON.parse(localStorage.getItem(k)!);
    s.infrastructure.targets.push({ id: "runner-home", name: "home-server", kind: "machine", provider: "vps", owner: "pawel", location: "Home", status: "online", labels: { os: "Ubuntu 24.04", arch: "x86_64" }, capabilities: ["Docker"] });
    s.aiConnections.pawel.grok = { status: "connected", label: "Pawel’s SuperGrok" };
    localStorage.setItem(k, JSON.stringify(s));
  }, key);
  await page.reload();
  await page.getByRole("button", { name: "Start agent", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Start an agent" });
  await pick(page, /^Grok 4\.7(?! Fast).*Grok Build · your compute only/);
  await expect(dialog).toContainText("Grok Build runs on compute you control until xAI confirms hosted use.");
  const where = dialog.getByRole("group", { name: "Where should this run?" });
  await expect(where.locator(".cm-run-option", { hasText: "Veltic Cloud" })).toContainText("Not with Grok Build");
  await dialog.getByLabel("Name", { exact: true }).fill("Grok helper");
  await dialog.getByLabel("What should it work on?").fill("Draft release notes");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Grok Build can’t run on Veltic Cloud yet");
  expect((await state(page)).agents.some((a: any) => a.name === "Grok helper")).toBe(false);
  await where.getByRole("radio", { name: /Your machine/ }).check();
  await expect(dialog).not.toContainText("runs on compute you control");
  await expect(dialog.locator(".na-cost")).toContainText("No Veltic charge");
  await dialog.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page).toHaveURL(/agent\.html/);
  const agent = (await state(page)).agents.find((a: any) => a.name === "Grok helper");
  expect(agent).toMatchObject({ aiAccess: { source: "grok" }, model: "Grok 4.7", infrastructureTarget: "runner-home" });
});

test("sources dropped from the offer degrade to needs-attention without paid fallback", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("index.html");
  await page.evaluate((key) => {
    const s = JSON.parse(localStorage.getItem(key)!);
    s.aiConnections.pawel.deepseek = { status: "connected", label: "Old DeepSeek key" };
    s.aiDefaults = { pawel: { source: "deepseek" } };
    const a = s.agents.find((a: any) => a.id === "email-signin");
    a.aiAccess = { source: "deepseek", session: 1 };
    localStorage.setItem(key, JSON.stringify(s));
  }, key);
  await page.goto("agent.html?id=email-signin");
  await expect(page.getByRole("button", { name: "DeepSeek API", exact: true })).toBeVisible();
  await expect(page.locator(".pr-attention")).toContainText("No longer offered");
  await page.getByRole("button", { name: "DeepSeek API", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Model/ })).toContainText("DeepSeek API · no longer offered");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await startAgent(page);
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Model/ })).toContainText("Choose a model");
  await expect(page.getByRole("dialog")).toContainText("Your default needs attention: DeepSeek API is no longer offered");
  await page.getByLabel("Name", { exact: true }).fill("Nothing chosen");
  await page.getByLabel("What should it work on?", { exact: true }).fill("Should wait for a choice");
  await page.getByRole("dialog").getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Choose a model for this agent");
  await page.goto("index.html"); await page.getByRole("button", { name: "Try a workflow", exact: true }).click();
  await page.getByRole("button", { name: "Try sign-in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Add email sign-in", exact: true, level: 1 })).toBeVisible();
  const guided = (await state(page)).agents.find((a: any) => a.name === "Add email sign-in");
  expect(guided).toMatchObject({ status: "paused", pauseReason: "provider", aiAccess: { source: "deepseek" }, usage: { model: 0 } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("companion.html?id=email-signin");
  await expect(page.getByRole("main")).toContainText("No longer offered");
  expect(errors).toEqual([]);
});

for (const width of [390, 1280]) test(`start agent dialog and model picker fit ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await startAgent(page);
  const dialog = page.getByRole("dialog", { name: "Start an agent" });
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: /^Model/ }).click();
  const pop = page.locator("#mp-pop");
  await expect(pop).toBeVisible();
  await pop.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = (await pop.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("the organization limits which models anyone can choose", async ({ page }) => {
  await page.goto("index.html");
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Organization settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Models", exact: true }).click();
  const summary = page.locator("#md-policy-summary");
  await expect(summary).toHaveText(/^Members can choose all \d+ models\.$/);
  const total = Number((await summary.textContent())!.match(/\d+/)![0]);
  const anthropic: number = await page.evaluate(() => (window as any).eval('MD_MODELS.filter((m) => m.lab === "anthropic").length'));
  await page.getByRole("checkbox", { name: /^Anthropic/ }).uncheck();
  await expect(summary).toHaveText(`Members can choose ${total - anthropic} of ${total} models.`);
  for (const kind of ["Subscriptions", "Veltic AI", "API keys"]) await page.getByRole("checkbox", { name: new RegExp(`^${kind}`) }).uncheck();
  await expect(summary).toContainText("Nothing is allowed");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Allow at least one way");
  await page.getByRole("checkbox", { name: /^Veltic AI/ }).check();
  await page.getByRole("checkbox", { name: /^Subscriptions/ }).check();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Settings saved");
  expect((await state(page)).organization.models).toEqual({ kindsOff: ["api"], labsOff: ["anthropic"] });

  await page.getByRole("button", { name: "Done", exact: true }).click();
  await connections(page);
  await expect(page.locator('.pr-plan[data-source="claude"]')).toContainText("Off in Larkspur");
  await page.getByRole("button", { name: "Done", exact: true }).click();

  await startAgent(page);
  await page.getByRole("dialog").getByRole("button", { name: /^Model/ }).click();
  const pop = page.locator("#mp-pop");
  await expect(pop.getByRole("button", { name: "API keys", exact: true })).toHaveCount(0);
  await expect(pop).toContainText(`Larkspur allows ${total - anthropic} of ${total} models.`);
  await page.getByRole("combobox", { name: "Search models" }).fill("claude");
  await expect(pop).toContainText("No model matches “claude”.");
});

test("a saved default the organization turns off waits for an explicit choice", async ({ page }) => {
  await page.goto("index.html");
  await page.evaluate((k) => {
    const s = JSON.parse(localStorage.getItem(k)!);
    s.aiDefaults = { pawel: { source: "claude", model: s.aiDefaults?.pawel?.model || "Claude Sonnet 5.5" } };
    s.organization.models = { kindsOff: [], labsOff: ["anthropic"] };
    localStorage.setItem(k, JSON.stringify(s));
  }, key);
  await startAgent(page);
  const dialog = page.getByRole("dialog", { name: "Start an agent" });
  await expect(dialog.getByRole("button", { name: /^Model/ })).toContainText("Choose a model");
  await expect(dialog).toContainText("isn’t allowed in Larkspur. Choose a model to continue.");
});

test("a suggested model fits the task but never switches on its own", async ({ page }) => {
  await startAgent(page);
  const dialog = page.getByRole("dialog", { name: "Start an agent" });
  const trigger = dialog.getByRole("button", { name: /^Model/ });
  const before = await trigger.textContent();
  await dialog.getByLabel("What should it work on?").fill("Fix the typo in the sign-in button label");
  const suggestion = dialog.locator(".pr-suggest");
  await expect(suggestion).toContainText("This reads like a small, contained change.");
  expect(await trigger.textContent()).toBe(before);
  const use = suggestion.getByRole("button", { name: /^Use / });
  const model = (await use.getAttribute("aria-label"))!.replace(/^Use /, "");
  await use.click();
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText(model);
  await expect(suggestion).toHaveCount(0);
  await dialog.getByLabel("What should it work on?").fill("Refactor session handling across the app and migrate the store");
  await expect(dialog.locator(".pr-suggest")).toContainText("multi-step work across files");
});
