import { test, expect } from "@playwright/test";

test("Ctrl+K searches agents and tasks and opens the chosen agent", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  const input = palette.getByRole("combobox", { name: "Search or jump to" });
  await expect(input).toBeFocused();
  await input.fill("csv");
  const results = palette.getByRole("listbox", { name: "Results" });
  await expect(results.getByRole("group", { name: "Your agents" }).getByRole("option", { name: /CSV validation/ })).toBeVisible();
  await expect(results.getByRole("group", { name: "Tasks" }).getByRole("option", { name: /FRY-12/ })).toBeVisible();
  await expect(results.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await expect(input).toHaveAttribute("aria-activedescendant", "cmdk-option-0");
  await input.press("Enter");
  await expect(page).toHaveURL(/agent\.html\?id=csv-import/);
  await expect(page.getByRole("heading", { name: "CSV validation", level: 1 })).toBeVisible();
});

test("arrow keys move the selection and Escape closes and restores focus", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  const search = page.getByLabel("Find a task", { exact: true });
  await search.focus();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const input = palette.getByRole("combobox");
  await expect(input).toBeFocused();
  await input.press("ArrowDown");
  await expect(input).toHaveAttribute("aria-activedescendant", "cmdk-option-1");
  await input.press("ArrowUp");
  await expect(input).toHaveAttribute("aria-activedescendant", "cmdk-option-0");
  await input.fill("zzzz-nothing");
  await expect(palette).toContainText("No results for “zzzz-nothing”");
  await input.press("Escape");
  await expect(palette).toBeHidden();
  await expect(search).toBeFocused();
});

test("actions reuse the app's own dialogs and the sidebar trigger opens the palette", async ({ page }) => {
  await page.goto("agents.html?project=lumen");
  await page.getByRole("button", { name: "Search or jump to", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("start agent");
  await palette.getByRole("option", { name: /^Start agent/ }).click();
  await expect(palette).toBeHidden();
  await expect(page.getByRole("dialog", { name: "Start an agent" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Start an agent" })).toContainText("Lumen · private workspace");
  await page.keyboard.press("Control+k");
  await expect(palette).toBeHidden();
});

test("the palette fits a phone as a top sheet and never appears on the companion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "Search or jump to", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("sign");
  await expect(palette.getByRole("option").first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const box = await palette.boundingBox();
  expect(box!.x).toBe(0);
  expect(box!.width).toBe(390);
  await page.keyboard.press("Escape");
  await page.goto("companion.html");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Search or jump to" })).toHaveCount(0);
});
