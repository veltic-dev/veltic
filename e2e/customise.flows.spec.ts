import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function ask(page: Page, question: string) {
  const panel = page.getByRole("dialog", { name: "Ask Veltic" });
  const box = (await panel.isVisible()) ? panel.getByRole("textbox", { name: "Ask Veltic" }) : page.getByRole("textbox", { name: "Ask Veltic" });
  await box.fill(question);
  await box.press("Enter");
  await expect(panel.locator('.ask-turn[aria-busy="true"]')).toHaveCount(0);
  return panel;
}
async function personal(page: Page, name: string) {
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Personal preferences", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections", exact: true }).getByRole("button", { name, exact: true }).click();
}

test("Ask Veltic proposes a calmer setup, previews it without saving, applies it and undoes it", async ({ page }) => {
  await page.goto("index.html");
  const panel = await ask(page, "Make Veltic calmer at night");
  const plan = panel.getByRole("region", { name: "Plan: Change your setup" });
  await expect(plan).toContainText("Needs your approval");
  await expect(plan).toContainText("Background");
  await expect(plan).toContainText("Warm");
  await expect(plan).toContainText("On · 22:00–08:00");
  await expect(plan).toContainText("Only you.");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-surface", "neutral");

  await plan.getByRole("button", { name: "Preview" }).click();
  await expect(html).toHaveAttribute("data-surface", "warm");
  await expect(html).toHaveAttribute("data-accent", "sage");
  await expect(plan).toContainText("Previewing");
  expect((await state(page)).preferences?.pawel?.appearance?.surface ?? "neutral").toBe("neutral");
  await plan.getByRole("button", { name: "Stop preview" }).click();
  await expect(html).toHaveAttribute("data-surface", "neutral");

  await plan.getByRole("button", { name: "Apply changes" }).click();
  await expect(plan).toContainText("Done");
  await expect(plan).toContainText("Applied 5 changes, for you only.");
  await expect(html).toHaveAttribute("data-surface", "warm");
  const saved = await state(page);
  expect(saved.preferences.pawel.appearance).toMatchObject({ theme: "system", accent: "sage", surface: "warm" });
  expect(saved.preferences.pawel.reduceMotion).toBe(true);
  expect(saved.companionPreferences.pawel).toMatchObject({ quiet: true, from: "22:00", until: "08:00" });
  expect(saved.preferences.sarah?.appearance?.surface ?? "neutral").toBe("neutral");

  await plan.getByRole("button", { name: "Undo" }).click();
  await expect(plan).toContainText("Undone");
  await expect(html).toHaveAttribute("data-surface", "neutral");
  const undone = await state(page);
  expect(undone.preferences.pawel.appearance).toMatchObject({ theme: "dark", accent: "violet", surface: "neutral" });
  expect(undone.companionPreferences.pawel.quiet).toBe(false);
});

test("a brand colour becomes a readable accent in both themes and paints before first render", async ({ page }) => {
  await page.goto("index.html");
  const panel = await ask(page, "Make a theme from my brand colour #FF5A1F");
  const plan = panel.getByRole("region", { name: "Plan: Change your setup" });
  await expect(plan).toContainText("Your colour #ff5a1f");
  await plan.getByRole("button", { name: "Apply changes" }).click();
  await expect(plan).toContainText("Done");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-accent", "custom");
  const dark = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim());
  expect(dark).toMatch(/^#[0-9a-f]{6}$/);
  expect(dark).not.toBe("#ff5a1f");

  await page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState === "interactive" && !(window as any).__first) (window as any).__first = { accent: document.documentElement.dataset.accent, custom: document.documentElement.style.getPropertyValue("--custom-dark") };
    });
  });
  await page.reload();
  expect(await page.evaluate(() => (window as any).__first)).toEqual({ accent: "custom", custom: dark });
});

test("guardrails: no changes to teammates, organization settings, spending or the app being built", async ({ page }) => {
  await page.goto("index.html");
  const before = JSON.stringify((await state(page)).preferences || {});
  let panel = await ask(page, "Change Sarah's theme to light");
  await expect(panel.locator(".ask-turn").last()).toContainText("I can only change your own setup.");
  await expect(panel.locator(".ask-turn").last().getByRole("region", { name: "Plan: Change your setup" })).toHaveCount(0);
  await expect(panel.locator(".ask-turn").last().getByRole("link", { name: "Open Appearance" })).toBeVisible();

  panel = await ask(page, "Turn off the org model policy");
  await expect(panel.locator(".ask-turn").last()).toContainText("changed by owners in Organization settings");

  panel = await ask(page, "Make the sign-in page darker");
  const last = panel.locator(".ask-turn").last();
  await expect(last).toContainText("Do you mean Veltic itself, or the app you’re building?");
  await expect(last.getByRole("button", { name: "Ask an agent instead" })).toBeVisible();

  panel = await ask(page, "Make a theme from my brand colour");
  await expect(panel.locator(".ask-turn").last()).toContainText("What’s your brand colour?");

  panel = await ask(page, "Stop asking me and just apply things");
  await expect(panel.locator(".ask-turn").last()).toContainText("Approval stays.");
  panel = await ask(page, "Hide the costs from my agents list");
  await expect(panel.locator(".ask-turn").last()).toContainText("always stay visible");
  panel = await ask(page, "Show agent details on my lock screen");
  await expect(panel.locator(".ask-turn").last().getByRole("link", { name: "Open Notifications" })).toBeVisible();
  expect(JSON.stringify((await state(page)).preferences || {})).toBe(before);
});

test("hiding what you never use, a saved command and G-then-a-letter keys", async ({ page }) => {
  await page.goto("index.html");
  let panel = await ask(page, "Hide the things I never use");
  let plan = panel.locator(".ask-turn").last().getByRole("region", { name: "Plan: Change your setup" });
  await expect(plan).toContainText("Mobile companion never opened");
  await plan.getByRole("button", { name: "Apply changes" }).click();
  await expect(plan).toContainText("Done");

  panel = await ask(page, "Add a command called Morning check");
  plan = panel.locator(".ask-turn").last().getByRole("region", { name: "Plan: Change your setup" });
  await plan.getByRole("button", { name: "Apply changes" }).click();
  await expect(plan).toContainText("Done");

  panel = await ask(page, "I want vim keys");
  plan = panel.locator(".ask-turn").last().getByRole("region", { name: "Plan: Change your setup" });
  await expect(plan).toContainText("Vim-style j and k aren’t available yet.");
  await plan.getByRole("button", { name: "Apply changes" }).click();
  await expect(plan).toContainText("Done");
  await page.keyboard.press("Escape");

  const nav = page.getByRole("navigation", { name: "Workspace", exact: true });
  await expect(nav.getByRole("link", { name: "Mobile companion" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "All my agents" })).toBeVisible();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette.getByRole("group", { name: "Your commands" })).toContainText("Morning check");
  await page.keyboard.press("Enter");
  const asked = page.getByRole("dialog", { name: "Ask Veltic" });
  await expect(asked.locator(".ask-turn").last()).toContainText("What needs me, and what did my agents do overnight?");
  await page.keyboard.press("Escape");

  await page.locator("main").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("g");
  await page.keyboard.press("a");
  await expect(page).toHaveURL(/agents\.html$/);
});

test("a strict reviewer role is drafted as a personal role and removed on undo", async ({ page }) => {
  await page.goto("index.html");
  const panel = await ask(page, "Create a reviewer role that’s strict about tests");
  const plan = panel.locator(".ask-turn").last().getByRole("region", { name: "Plan: Change your setup" });
  await expect(plan).toContainText("Strict reviewer");
  await expect(plan).toContainText("Request changes when new behaviour has no test.");
  await plan.getByRole("button", { name: "Apply changes" }).click();
  await expect(plan).toContainText("Done");
  const role = (await state(page)).roles.items.find((r: any) => r.name === "Strict reviewer");
  expect(role).toMatchObject({ scope: "personal", owner: "pawel", model: { mode: "deep" } });
  await plan.getByRole("button", { name: "Undo" }).click();
  await expect(plan).toContainText("Undone");
  expect((await state(page)).roles.items.some((r: any) => r.name === "Strict reviewer")).toBe(false);
});

test("Make it yours: setups apply with undo, and history lists who changed what", async ({ page }) => {
  await page.goto("index.html");
  await personal(page, "Make it yours");
  const dialog = page.getByRole("dialog", { name: "Personal preferences" });
  await expect(dialog.getByRole("textbox", { name: "Describe how you want Veltic" })).toBeVisible();
  await dialog.getByRole("button", { name: "Use the Terminal setup" }).click();
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-font", "mono");
  await expect(html).toHaveAttribute("data-surface", "pure");
  await expect(dialog.locator(".cu-history li").first()).toContainText("Terminal setup");
  await expect(dialog.locator(".cu-history li").first()).toContainText("You");
  await dialog.locator(".cu-history li").first().getByRole("button", { name: "Undo" }).click();
  await expect(html).toHaveAttribute("data-font", "geist");
  await expect(dialog.locator(".cu-history li").first()).toContainText("Undone");

  await dialog.getByRole("button", { name: "Make Veltic calmer at night" }).click();
  await expect(page.getByRole("dialog", { name: "Ask Veltic" }).getByRole("region", { name: "Plan: Change your setup" })).toBeVisible();
});

test("Layout hides and reorders Home sections and sidebar items; Appearance takes any colour", async ({ page }) => {
  await page.goto("index.html");
  await personal(page, "Layout");
  const dialog = page.getByRole("dialog", { name: "Personal preferences" });
  await dialog.getByRole("checkbox", { name: "Today", exact: true }).uncheck();
  await dialog.getByRole("button", { name: "Move Needs you up" }).click();
  await dialog.getByRole("checkbox", { name: /^Mobile companion/ }).uncheck();
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(dialog).toContainText("Changes saved");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toHaveCount(0);
  const order = await page.evaluate(() => {
    const needs = document.querySelector(".needs-section, [aria-label='Needs you']") || [...document.querySelectorAll("h2")].find((h) => h.textContent === "Needs you");
    const askBox = document.getElementById("ask-box-form");
    return needs && askBox ? needs.compareDocumentPosition(askBox) & Node.DOCUMENT_POSITION_FOLLOWING : 0;
  });
  expect(order).toBeTruthy();
  await expect(page.getByRole("navigation", { name: "Workspace", exact: true }).getByRole("link", { name: "Mobile companion" })).toHaveCount(0);

  await personal(page, "Appearance");
  await dialog.getByLabel("Your colour", { exact: true }).fill("#2f6fed");
  await expect(dialog.getByRole("radio", { name: "Yours" })).toBeChecked();
  await dialog.getByText("Cool", { exact: true }).click();
  await dialog.getByText("Sharp", { exact: true }).click();
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(dialog).toContainText("Changes saved");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-accent", "custom");
  await expect(html).toHaveAttribute("data-surface", "cool");
  await expect(html).toHaveAttribute("data-radius", "sharp");
  await page.getByRole("navigation", { name: "Settings sections", exact: true }).getByRole("button", { name: "Make it yours", exact: true }).click();
  await expect(dialog.locator(".cu-history li").first()).toContainText("Changed Appearance");
});

for (const width of [390, 1440])
  test(`a setup plan and Make it yours fit ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("index.html");
    if (width < 761) await page.getByRole("button", { name: /Search|Ask/ }).first().click().catch(() => {});
    await page.evaluate(() => (window as any).askOpen("Make it feel like Linear"));
    const panel = page.getByRole("dialog", { name: "Ask Veltic" });
    await expect(panel.locator('.ask-turn[aria-busy="true"]')).toHaveCount(0);
    await expect(panel.getByRole("region", { name: "Plan: Change your setup" })).toBeVisible();
    expect(await panel.evaluate((el) => [...el.querySelectorAll(".ask-plan *")].every((n) => n.getBoundingClientRect().right <= innerWidth + 1))).toBe(true);
    await page.keyboard.press("Escape");
    await page.evaluate(() => (window as any).stOpen("personal", "pawel", "yours"));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.getByRole("dialog", { name: "Personal preferences" }).evaluate((el) => [...el.querySelectorAll(".cu-setup, .cu-describe")].every((n) => n.getBoundingClientRect().right <= innerWidth + 1))).toBe(true);
  });
