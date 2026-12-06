import { test, expect, type Page } from "@playwright/test";
const key = "veltic.mvp.v1";
async function state(page: Page) {
  return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), key);
}
async function personal(page: Page, name: string) {
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Personal preferences", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections", exact: true }).getByRole("button", { name, exact: true }).click();
}
async function choose(page: Page, group: string, option: string) {
  await page.getByRole("dialog").locator("fieldset", { has: page.getByText(group, { exact: true }) }).getByText(option, { exact: true }).click();
}
async function save(page: Page) {
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Changes saved");
}
async function setAppearance(page: Page, appearance: Record<string, unknown>, prefs: Record<string, unknown> = {}) {
  await page.goto("index.html");
  await page.evaluate(([k, a, p]) => {
    const s = JSON.parse(localStorage.getItem(k)!);
    s.preferences ||= {};
    s.preferences.pawel = { name: "Pawel", codeSize: "12", reduceMotion: false, ...s.preferences.pawel, ...p, appearance: a };
    localStorage.setItem(k, JSON.stringify(s));
  }, [key, appearance, prefs] as const);
}
/* The attributes on <html> before any deferred script runs or the app renders. */
async function atFirstParse(page: Page) {
  await page.addInitScript(() => {
    document.addEventListener("readystatechange", () => {
      if (document.readyState !== "interactive" || (window as any).__first) return;
      (window as any).__first = { ...document.documentElement.dataset, rendered: !!document.getElementById("app")?.childElementCount, background: getComputedStyle(document.body).backgroundColor };
    });
  });
}

test("theme, accent, contrast and density preview live, apply on save and persist without a flash", async ({ page }) => {
  await page.goto("index.html");
  await personal(page, "Appearance");
  const preview = page.locator("#ap-preview");
  await expect(preview).toHaveAttribute("data-theme", "dark");
  await choose(page, "Theme", "Light");
  await page.getByRole("radio", { name: "Sky" }).check({ force: true });
  await choose(page, "Density", "Compact");
  await choose(page, "Contrast", "Higher");
  await expect(preview).toHaveAttribute("data-theme", "light");
  await expect(preview).toHaveAttribute("data-accent", "sky");
  await expect(preview).toHaveAttribute("data-density", "compact");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".st-save-status")).toHaveText("Unsaved changes");
  await save(page);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(html).toHaveAttribute("data-accent", "sky");
  await expect(html).toHaveAttribute("data-contrast", "more");
  await expect(html).toHaveAttribute("data-density", "compact");
  expect((await state(page)).preferences.pawel.appearance).toMatchObject({ theme: "light", accent: "sky", contrast: "more", density: "compact" });
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bg).toBe("rgb(247, 247, 249)");

  await atFirstParse(page);
  await page.goto("project.html?project=lumen");
  const first = await page.evaluate(() => (window as any).__first);
  expect(first).toMatchObject({ theme: "light", accent: "sky", contrast: "more", density: "compact", rendered: false, background: "rgb(247, 247, 249)" });
  await expect(page.getByRole("heading", { name: "Board", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await page.getByRole("button", { name: "Sarah View their private workspaces", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "violet");
});

test("System follows the device colour scheme as it changes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await setAppearance(page, { theme: "system" });
  await page.reload();
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(html).toHaveAttribute("data-theme-pref", "system");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveAttribute("data-theme", "dark");
});

test("the account menu switches theme in place and keeps keyboard navigation", async ({ page }) => {
  await page.goto("index.html");
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Account menu" });
  const theme = menu.getByRole("group", { name: "Theme" });
  await expect(theme.getByRole("menuitemradio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  await theme.getByRole("menuitemradio", { name: "Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(menu).toBeVisible();
  await expect(theme.getByRole("menuitemradio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
  await expect(theme.getByRole("menuitemradio", { name: "Dark" })).toHaveAttribute("aria-checked", "false");
  await menu.getByRole("menuitem", { name: "Organization settings" }).focus();
  await page.keyboard.press("Home");
  await expect(theme.getByRole("menuitemradio", { name: "Dark" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.reload();
  expect((await state(page)).preferences.pawel.appearance.theme).toBe("dark");
});

test("a shared theme link offers the look and applies only when chosen", async ({ page }) => {
  await page.goto("index.html");
  await personal(page, "Appearance");
  await choose(page, "Theme", "Light");
  await page.getByRole("radio", { name: "Teal" }).check({ force: true });
  await choose(page, "Density", "Compact");
  await page.getByRole("button", { name: "Copy theme link", exact: true }).click();
  const link = await page.getByLabel("Theme link").inputValue();
  expect(link).toMatch(/index\.html\?theme=light\.teal\.standard\.compact$/);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.goto(link);
  const offer = page.getByRole("complementary", { name: "Use this theme?" });
  await expect(offer).toContainText("Light · Teal · Compact");
  await expect(page).toHaveURL(/index\.html$/);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await offer.getByRole("button", { name: "Not now", exact: true }).click();
  await expect(offer).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.goto("index.html?theme=nonsense.x.y.z");
  await expect(page.locator(".ap-offer")).toHaveCount(0);

  await page.goto(link);
  await page.getByRole("button", { name: "Use theme", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "teal");
  await expect(page.getByTestId("notification")).toContainText("Theme applied");
  await page.goto(link);
  await expect(page.locator(".ap-offer")).toHaveCount(0);
});

test("Open Veltic to redirects fresh opens without overriding deep links or the way Home", async ({ page }) => {
  await page.goto("project.html?project=ferryman");
  await expect(page.getByRole("heading", { name: "Board", exact: true })).toBeVisible();
  await personal(page, "Layout");
  await page.getByLabel("Open Veltic to").selectOption("last");
  await save(page);
  await page.goto("index.html");
  await expect(page).toHaveURL(/project\.html\?project=ferryman$/);
  await expect(page.getByTestId("notification")).toContainText("Opened Ferryman, the last project you used.");
  await page.getByTestId("notification").getByRole("link", { name: "Go to Home" }).click();
  await expect(page).toHaveURL(/index\.html\?home$/);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();

  await page.goto("agent.html?id=email-signin");
  await expect(page).toHaveURL(/agent\.html\?id=email-signin$/);
  await page.locator(".brand a").click();
  await expect(page).toHaveURL(/index\.html$/);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/index\.html$/);

  await personal(page, "Layout");
  await page.getByLabel("Open Veltic to").selectOption("agents");
  await save(page);
  await page.goto("index.html");
  await expect(page).toHaveURL(/agents\.html$/);
});

test("pinned projects and project tints stay out of other projects", async ({ page }) => {
  await setAppearance(page, { theme: "dark", accent: "sky", tint: true }, { sidebarPins: true });
  await page.goto("index.html");
  const nav = page.getByRole("navigation", { name: "Workspace", exact: true });
  await expect(nav.getByRole("link", { name: "Lumen" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Ferryman" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-accent", "sky");
  await nav.getByRole("link", { name: "Ferryman" }).click();
  await expect(page).toHaveURL(/project\.html\?project=ferryman$/);
  await expect(page.locator("html")).toHaveAttribute("data-accent", "sage");
  await expect(page.getByRole("navigation", { name: "Workspace", exact: true }).getByRole("link", { name: "Lumen" })).toHaveCount(0);
  await page.goto("agents.html");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "sky");
  await expect(page.getByRole("navigation", { name: "Workspace", exact: true }).getByRole("link", { name: "Lumen" })).toBeVisible();
});

test("keyboard shortcuts are listed in one dialog", async ({ page }) => {
  await page.goto("index.html");
  await personal(page, "Shortcuts");
  await page.getByRole("button", { name: "View shortcuts", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toContainText("Open the command palette and Ask Veltic");
  await expect(dialog).toContainText("Send a message to an agent");
  await expect(dialog.locator("kbd").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

for (const width of [390, 1440])
  test(`the light theme fits ${width}px on the launcher, board and workspace`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await setAppearance(page, { theme: "light", density: "compact" });
    for (const path of ["index.html", "project.html?project=lumen", "agent.html?id=email-signin"]) {
      await page.goto(path);
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector("main")!).color)).toBe("rgb(26, 27, 31)");
    }
    await page.getByRole("button", { name: "Open account menu", exact: true }).click();
    await expect(page.getByRole("group", { name: "Theme" })).toBeInViewport();
  });
