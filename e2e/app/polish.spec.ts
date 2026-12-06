import { expect, test } from "@playwright/test";
import { signIn } from "./helpers.ts";

for (const scope of ["personal", "organization"]) {
  test(`${scope} settings sidebar stays within the dialog and keyboard navigation opens sections`, async ({ page }) => {
    await signIn(page, "Pawel");
    for (const width of [1440, 1280, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
      await page.goto(`/settings/${scope}/general`);
      const nav = page.getByRole("navigation", { name: "Settings sections", exact: true });
      const rows = nav.getByRole("button");
      if (width >= 760)
        await expect(
          page.getByRole("heading", { name: scope === "personal" ? "Profile" : "General", exact: true }),
        ).toBeFocused();
      await rows.first().focus();
      await page.keyboard.press("End");
      await expect(rows.last()).toBeFocused();
      await expect(rows.last()).toBeInViewport();
      await page.keyboard.press("Home");
      await expect(rows.first()).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(rows.nth(1)).toBeFocused();
      await nav.getByRole("button", { name: scope === "personal" ? "Profile" : "General", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("region", { name: "Settings content" })).toBeVisible();
      await expect(
        page.getByRole("heading", { name: scope === "personal" ? "Profile" : "General", exact: true }),
      ).toBeFocused();
      if (width >= 760) expect(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });
}

test("settings search groups all scopes, opens the first match and clears on Escape", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto("/settings/organization/general");
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  const search = nav.getByRole("searchbox", { name: "Search settings" });
  await search.fill("secret");
  await expect(nav.getByRole("button", { name: "Secrets", exact: true })).toHaveCount(2);
  await expect(nav.getByRole("button", { name: "Larkspur Organization" })).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("button", { name: "Pawel Personal" })).toHaveAttribute("aria-expanded", "true");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(page.getByRole("dialog")).toBeVisible();
  await search.fill("notifications");
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: "Notifications", exact: true })).toBeFocused();
  await expect(nav.getByRole("button", { name: "Notifications", exact: true })).toHaveAttribute("aria-current", "page");
  await search.fill("no matching setting");
  await expect(nav.getByRole("status")).toHaveText("No settings found");
});
