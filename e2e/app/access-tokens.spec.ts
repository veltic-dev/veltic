import { setThemeInstant } from "./helpers.ts";
import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { revealSettingsDetail, signIn } from "./helpers.ts";

const destination = "/tmp/veltic-ui/polish-pass/mcp-server";
test.beforeAll(() => mkdir(destination, { recursive: true }).then(() => {}));

for (const width of [1440, 390])
  for (const theme of ["light", "dark"]) {
    test(`personal access tokens at ${width}px in ${theme}`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.addInitScript(
        (value) => localStorage.setItem("veltic.appearance.v1", JSON.stringify({ theme: value })),
        theme,
      );
      await signIn(page, "Pawel");
      await page.goto("/settings/personal/access-tokens");
      await setThemeInstant(page, theme);
      const navigation = page.getByRole("navigation", { name: "Settings sections", exact: true });
      await navigation.getByRole("button", { name: "Desks", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${destination}/navigation-${width}-${theme}.png`, animations: "disabled" });
      await revealSettingsDetail(page);
      const settings = page.getByRole("dialog", { name: "Personal preferences" });
      const content = settings.getByRole("region", { name: "Settings content", exact: true });
      await expect(settings.getByRole("heading", { name: "Access tokens", exact: true })).toBeVisible();
      await expect(settings.getByRole("heading", { name: "Connect Claude Code, Codex or Cursor" })).toBeVisible();
      await expect(settings.getByRole("button", { name: "Save changes" })).toBeHidden();
      await expect(settings.getByLabel("Claude Code configuration", { exact: true })).toContainText("<token>");
      await setThemeInstant(page, theme);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `${destination}/connect-${width}-${theme}.png`, animations: "disabled" });
      await settings.getByRole("button", { name: "Create token", exact: true }).click();
      await settings.getByRole("textbox", { name: "Name", exact: true }).fill(`Laptop ${width} ${theme}`);
      await settings.getByRole("combobox", { name: "Expiry", exact: true }).selectOption("90");
      await settings.getByLabel("Change tasks", { exact: true }).check();
      await settings.getByLabel("Answer and start agents", { exact: true }).check();
      await settings.getByRole("button", { name: "Create access token", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${destination}/create-${width}-${theme}.png`, animations: "disabled" });
      await settings.getByRole("button", { name: "Create access token", exact: true }).click();
      const once = settings.getByRole("region", { name: "New access token" });
      await expect(settings.getByRole("button", { name: "Copy token", exact: true })).toBeFocused();
      await expect(once.getByText("Copy it now. Veltic shows it once.")).toBeVisible();
      const token = (await settings.getByLabel("Token value", { exact: true }).textContent())!;
      expect(/^vlt_pat_[A-Za-z0-9_-]{43}$/.test(token)).toBe(true);
      await settings.getByRole("button", { name: "Copy token", exact: true }).click();
      await expect(page.getByTestId("notification")).toContainText("Copied");
      expect(await page.evaluate((value) => navigator.clipboard.readText().then((text) => text === value), token)).toBe(
        true,
      );
      for (const client of ["Claude Code", "Codex", "Cursor"]) {
        await settings.getByRole("combobox", { name: "Client", exact: true }).selectOption(client);
        const code = await settings.getByLabel(`${client} configuration`, { exact: true }).textContent();
        expect(code?.includes(token)).toBe(true);
        await settings.getByRole("button", { name: `Copy ${client} configuration`, exact: true }).click();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);

        expect(code?.includes(`${new URL(page.url()).origin}/mcp`)).toBe(true);
      }
      await settings.getByRole("combobox", { name: "Client", exact: true }).selectOption("Claude Code");
      await once.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${destination}/created-${width}-${theme}.png`, animations: "disabled" });
      expect(await page.evaluate(() => Object.values(localStorage).every((value) => !value.includes("vlt_pat_")))).toBe(
        true,
      );
      const response = await page.request.post("/mcp", {
        headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
        data: { jsonrpc: "2.0", id: "browser", method: "tools/list" },
      });
      expect(response.ok()).toBe(true);
      await settings.getByRole("button", { name: "I've copied it", exact: true }).click();
      await expect(settings.getByLabel("Token value", { exact: true })).toBeHidden();
      await expect(settings.getByLabel("Claude Code configuration", { exact: true })).toContainText("<token>");
      await page.reload();
      await revealSettingsDetail(page);
      await expect(settings.getByLabel("Token value", { exact: true })).toBeHidden();
      const row = settings.getByRole("listitem", { name: `Laptop ${width} ${theme}`, exact: true });
      await expect(row).toContainText("Read projects, tasks and agents");
      await expect(row).toContainText("Last used");
      await expect(row).not.toContainText("Never");
      await row.getByRole("button", { name: "Revoke", exact: true }).click();
      await expect(row.getByRole("button", { name: "Keep token", exact: true })).toBeFocused();
      await row.getByRole("button", { name: "Revoke token", exact: true }).click();
      await expect(row.getByText("Revoked", { exact: true })).toBeVisible();
      expect(
        (
          await page.request.post("/mcp", {
            headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
            data: { jsonrpc: "2.0", id: "revoked", method: "tools/list" },
          })
        ).status(),
      ).toBe(401);
      for (const locator of [settings, content])
        expect(await locator.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await setThemeInstant(page, theme);
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${destination}/tokens-${width}-${theme}.png`, animations: "disabled" });
    });
  }

test("members manage their own tokens without seeing another member's tokens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "Sarah");
  await page.goto("/settings/personal/access-tokens");
  await revealSettingsDetail(page);
  const settings = page.getByRole("dialog", { name: "Personal preferences" });
  await expect(settings.getByRole("heading", { name: "Access tokens", exact: true })).toBeVisible();
  await expect(settings.getByRole("listitem", { name: /^Laptop/ })).toHaveCount(0);
  await settings.getByRole("button", { name: "Create token", exact: true }).click();
  await settings.getByRole("textbox", { name: "Name", exact: true }).fill("Sarah's editor");
  await settings.getByRole("combobox", { name: "Expiry", exact: true }).selectOption("none");
  await settings.getByRole("button", { name: "Create access token", exact: true }).click();
  await expect(settings.getByLabel("Token value", { exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto("/settings/personal/access-tokens");
  await revealSettingsDetail(page);
  await expect(settings.getByLabel("Token value", { exact: true })).toBeHidden();
  await expect(settings.getByRole("listitem", { name: "Sarah's editor", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Revoke", exact: true }).click();
  await settings.getByRole("button", { name: "Revoke token", exact: true }).click();
  await expect(settings.getByText("Revoked", { exact: true })).toBeVisible();
});

test("token validation focuses the problem and fresh forms reset their scopes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "Sarah");
  await page.goto("/settings/personal/access-tokens");
  await revealSettingsDetail(page);
  const settings = page.getByRole("dialog", { name: "Personal preferences" });
  await settings.getByRole("button", { name: "Create token", exact: true }).click();
  const name = settings.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("   ");
  await settings.getByRole("button", { name: "Create access token", exact: true }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toHaveAccessibleDescription("Give the token a name.");
  await name.fill("Validation example");
  const read = settings.getByLabel("Read projects, tasks and agents", { exact: true });
  await read.uncheck();
  await settings.getByRole("button", { name: "Create access token", exact: true }).click();
  await expect(read).toBeFocused();
  await expect(read).toHaveAttribute("aria-invalid", "true");
  await expect(settings.getByRole("group", { name: "Scopes", exact: true })).toHaveAccessibleDescription(
    "Choose at least one scope.",
  );
  await settings.getByLabel("Change tasks", { exact: true }).check();
  await settings.getByRole("combobox", { name: "Expiry", exact: true }).selectOption("none");
  await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Create token", exact: true })).toBeFocused();
  await settings.getByRole("button", { name: "Create token", exact: true }).click();
  await expect(name).toHaveValue("");
  await expect(settings.getByRole("combobox", { name: "Expiry", exact: true })).toHaveValue("30");
  await expect(read).toBeChecked();
  await expect(settings.getByLabel("Change tasks", { exact: true })).not.toBeChecked();
  await expect(settings.getByLabel("Answer and start agents", { exact: true })).not.toBeChecked();
});
