import { test, expect, type Page } from "@playwright/test";

async function openAccount(page: Page) {
  await page.getByRole("button", { name: "Open account menu", exact: true }).click();
  await expect(page.getByRole("menu", { name: "Account menu", exact: true })).toBeVisible();
}

async function demoTools(page: Page) {
  await openAccount(page);
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Demo tools");
}

test("account menus lead to scoped settings and private usage", async ({ page }) => {
  await page.goto("index.html");
  const footer = page.locator(".sidebar-bottom");
  await expect(footer.getByRole("button", { name: "Account menu for Pawel", exact: true })).toBeVisible();
  await expect(footer).not.toContainText("pawel@example.com");
  await expect(footer.getByText("Interactive demo", { exact: true })).toHaveCount(0);
  await expect(footer.getByRole("link", { name: /Old design/ })).toHaveCount(0);
  await footer.getByRole("button").click();
  await page.getByRole("menuitem", { name: "Organization settings", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Organization settings");
  await expect(page.getByRole("menu")).not.toBeVisible();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await openAccount(page);
  await page.getByRole("menuitem", { name: "Personal preferences", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Personal preferences");
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await openAccount(page);
  await page.getByRole("menuitem", { name: "Your usage", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Account usage");
  await expect(page.getByRole("dialog")).toContainText("Private workspace details are visible only to you");
});

test("demo identity switching remains available behind demo tools", async ({ page }) => {
  await page.goto("index.html");
  await demoTools(page);
  await expect(page.getByRole("button", { name: "Pawel Current developer", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sarah View their private workspaces", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account menu for Sarah", exact: true })).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!));
  expect(saved.viewer).toBe("sarah");
  await demoTools(page);
  await expect(page.getByRole("link", { name: /Old design/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sarah Current developer", exact: true })).toBeVisible();
});

test("reset requires confirmation and cancellation preserves demo changes", async ({ page }) => {
  await page.goto("index.html");
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("veltic.mvp.v1")!);
    saved.projects[0].name = "Keep this project";
    localStorage.setItem("veltic.mvp.v1", JSON.stringify(saved));
    localStorage.setItem("veltic.mvp.layouts.v1", JSON.stringify({ marker: "keep" }));
  });
  await page.reload();
  await demoTools(page);
  await page.getByRole("button", { name: "Reset demo…", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Reset the demo?");
  await page.getByRole("button", { name: "Keep my changes", exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!).projects[0].name)).toBe("Keep this project");
  await page.getByRole("button", { name: "Reset demo…", exact: true }).click();
  await page.getByRole("button", { name: "Reset demo", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your projects", exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.v1")!).projects[0].name)).toBe("Lumen");
  expect(await page.evaluate(() => localStorage.getItem("veltic.mvp.layouts.v1"))).toBeNull();
});

test("account popover supports keyboard navigation and fits narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("index.html");
  await openAccount(page);
  await expect(page.getByRole("menuitem", { name: "Organization settings", exact: true })).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Demo tools", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menuitem", { name: "Your usage", exact: true })).toBeFocused();
  const box = await page.getByRole("menu").boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  expect(box!.x + box!.width).toBeLessThanOrEqual(312);
  expect(box!.y + box!.height).toBeLessThanOrEqual(836);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Open account menu", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await page.getByRole("button", { name: "Account menu for Pawel", exact: true }).click();
  const footerBox = await page.getByRole("menu").boundingBox();
  expect(footerBox!.x + footerBox!.width).toBeLessThanOrEqual(312);
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("Demo tools");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
