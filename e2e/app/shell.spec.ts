import { expect, test } from "@playwright/test";
import { projectId, reviewFromSarah, setPrefs, signIn } from "./helpers.ts";

/* The shell: sidebar, breadcrumbs and the project switcher, attention chips, the account
   menu, the command palette, keys and the phone drawer. */

test("an unavailable API shows a retry state and recovers", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.route("**/trpc/**", (route) => route.abort("connectionrefused"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Veltic's server isn't reachable" })).toBeVisible();
  await page.unroute("**/trpc/**");
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
});

test("home lists your projects and what needs you", async ({ page }) => {
  await signIn(page, "Pawel");
  await expect(page.getByRole("region", { name: "Your projects" }).getByRole("link")).toHaveCount(5);
  await expect(page.getByRole("region", { name: "Needs your attention" })).toContainText(
    "CSV validation needs your answer",
  );
  await expect(page).toHaveTitle("Projects · Veltic");
});

test("a task drags to another column, and Undo puts it back", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "lumen")}`);
  const card = page.getByRole("article", { name: "LUM-24 Export a date range as CSV" });
  await card.dragTo(page.getByRole("region", { name: "In progress" }));
  await expect(
    page.getByRole("region", { name: "In progress" }).getByRole("article", { name: /LUM-24/ }),
  ).toBeVisible();
  await expect(page.getByTestId("notification")).toContainText("LUM-24 moved to In progress.");
  await page.getByTestId("notification").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("region", { name: "To do" }).getByRole("article", { name: /LUM-24/ })).toBeVisible();
});

test("Sarah can't open Pawel's private project", async ({ page }) => {
  await signIn(page, "Pawel");
  const ferryman = await projectId(page, "ferryman");
  await page.getByRole("button", { name: /Account menu for Pawel/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await signIn(page, "Sarah");
  await page.goto(`/projects/${ferryman}`);
  await expect(page.getByRole("heading", { name: "Project unavailable" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveText("Larkspur");
  await expect(page.getByRole("button", { name: /Switch project/ })).toHaveCount(0);
});

test("the breadcrumb switches projects, and inside a project the top bar shows what needs you", async ({
  page,
  request,
}) => {
  await reviewFromSarah(request);
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "lumen")}`);
  await expect(page).toHaveTitle("Lumen · Board · Veltic");
  const chips = page.getByLabel("Needs your attention");
  await expect(chips.getByRole("link", { name: "Review waiting" }).first()).toBeVisible();

  const switcher = page.getByRole("button", { name: "Switch project, Lumen" });
  await switcher.click();
  const menu = page.getByRole("dialog", { name: "Switch project" });
  await expect(menu.getByRole("link", { name: "Lumen", exact: true })).toBeFocused();
  await expect(menu.getByRole("link", { name: "Lumen", exact: true })).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("link", { name: "Ferryman", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(switcher).toBeFocused();

  await switcher.click();
  await menu.getByRole("link", { name: "Ferryman", exact: true }).click();
  await expect(page.getByRole("button", { name: "Switch project, Ferryman" })).toBeVisible();
  await expect(page.getByLabel("Needs your attention").getByRole("link", { name: "Needs your answer" })).toBeVisible();

  await chips.getByRole("link", { name: "Needs your answer" }).click();
  await expect(
    page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "My agents" }),
  ).toBeVisible();
});

test("the command palette finds tasks, agents and actions from the keyboard", async ({ page }) => {
  await signIn(page, "Pawel");
  const trigger = page.getByRole("button", { name: "Search or jump to" }).first();
  await trigger.click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const input = palette.getByRole("combobox", { name: "Search or jump to" });
  await expect(input).toBeFocused();
  await expect(palette.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(trigger).toBeFocused();

  await page.keyboard.press("Control+k");
  await input.fill("csv");
  await expect(palette.getByRole("group", { name: "Your agents" })).toContainText("CSV validation");
  await expect(palette.locator("mark").first()).toHaveText(/csv/i);
  await page.keyboard.press("ArrowDown");
  await expect(palette.getByRole("option", { name: /LUM-24/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\?task=/);
  const task = page.getByRole("dialog", { name: "LUM-24" });
  await expect(task).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(task).toBeHidden();

  await page.keyboard.press("Control+k");
  await input.fill("emsi");
  await expect(palette.getByRole("option").first()).toContainText("Email sign-in");
  await input.fill("no such thing anywhere");
  await expect(palette).toContainText("No results for “no such thing anywhere”");
});

test("the account menu opens from the sidebar and the top bar, and switches theme", async ({ page }) => {
  await signIn(page, "Pawel");
  const profile = page.getByRole("button", { name: /Account menu for Pawel/ });
  await profile.click();
  const menu = page.getByRole("menu", { name: "Account menu" });
  await expect(menu.getByRole("menuitem", { name: "Organization settings" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Personal preferences" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(profile).toBeFocused();

  await page.getByRole("button", { name: "Open account menu" }).click();
  await menu.getByRole("menuitemradio", { name: "Light" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(menu.getByRole("menuitemradio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("G then a letter navigates when it's turned on, and pinned projects show in the sidebar", async ({ page }) => {
  await signIn(page, "Pawel");
  await setPrefs(page, { layout: { keys: "goto", sidebarPins: true } });
  await page.reload();
  const nav = page.getByRole("navigation", { name: "Workspace" });
  await expect(nav.getByRole("link", { name: "Ferryman" })).toBeVisible();
  await nav.getByRole("link", { name: "Lumen" }).click();
  await expect(page.getByRole("button", { name: "Switch project, Lumen" })).toBeVisible();
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await expect(page).toHaveURL(/\/repositories$/);
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toContainText("All my agents");
  await setPrefs(page, { layout: {} });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the drawer and the top bar search", async ({ page }) => {
    await signIn(page, "Pawel");
    const menu = page.getByRole("button", { name: "Open navigation" });
    await menu.click();
    await expect(page.getByRole("button", { name: "Close navigation" })).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: "Search or jump to" }).last().click();
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
  });
});
