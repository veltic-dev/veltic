import { expect, test } from "@playwright/test";
import { revealSettingsDetail, signIn } from "./helpers.ts";

test("an operator creates the app, connects GitHub and chooses an installation repository", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto("/settings/organization/github");
  const settings = page.getByRole("dialog", { name: "Organization settings" });
  await settings.getByRole("button", { name: "Set up the Veltic GitHub App" }).click();
  await settings.getByRole("textbox", { name: "GitHub organization", exact: true }).fill("acme");
  await page.screenshot({ animations: "disabled", path: "/tmp/veltic-github-setup-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await revealSettingsDetail(page);
  await settings.getByRole("button", { name: "Continue on GitHub" }).scrollIntoViewIfNeeded();
  await page.screenshot({ animations: "disabled", path: "/tmp/veltic-github-setup-mobile.png" });
  expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await settings.getByRole("button", { name: "Continue on GitHub" }).click();
  await expect(settings.getByRole("button", { name: "Connect GitHub", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Connect GitHub", exact: true }).click();
  await expect(settings.getByText("acme", { exact: true })).toBeVisible();
  try {
    await expect(settings.getByText("Selected repositories · Connected")).toBeVisible();
    await expect(settings.getByRole("link", { name: "Manage on GitHub" })).toHaveAttribute(
      "href",
      /installations\/4242/,
    );
    await expect(settings).toContainText("Agents never see GitHub credentials.");
    await page.screenshot({ animations: "disabled", path: "/tmp/veltic-github-connected-desktop.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await revealSettingsDetail(page);
    await page.screenshot({ animations: "disabled", path: "/tmp/veltic-github-connected-mobile.png" });
    expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.getByRole("button", { name: "New project" }).click();
    const project = page.getByRole("dialog", { name: "New project" });
    await project.getByText("Bring a repository", { exact: true }).click();
    await expect(project.getByRole("checkbox", { name: /acme\/storefront/ })).toBeVisible();
    await expect(project.getByText("Default branch: main").first()).toBeVisible();
    await project.getByRole("searchbox", { name: "Search repositories" }).fill("acme/api");
    const repository = project.getByRole("checkbox", { name: /acme\/api/ });
    await repository.check();
    await expect(project.getByText("Default branch: develop")).toBeVisible();
    await expect(project.getByText("Private", { exact: true }).first()).toBeVisible();
    await expect(project.getByRole("link", { name: /Choose repositories on GitHub/ })).toHaveAttribute(
      "href",
      /installations\/4242/,
    );
    await expect(project.getByRole("textbox", { name: "Project name" })).toHaveValue("Api");
    await repository.scrollIntoViewIfNeeded();
    await page.screenshot({ animations: "disabled", path: "/tmp/veltic-github-import-desktop.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await repository.scrollIntoViewIfNeeded();
    await page.screenshot({ animations: "disabled", path: "/tmp/veltic-github-import-mobile.png" });
    expect(await project.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await project.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/organization/github");
    await settings.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(settings).toContainText("The app stays installed on GitHub until you remove it there.");
    await settings.getByRole("button", { name: "Disconnect GitHub", exact: true }).click();
    await expect(settings.getByText("acme", { exact: true })).toBeHidden();
  }
});
