import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { revealSettingsDetail, projectId, setPrefs, signIn } from "./helpers.ts";

const dialog = (page: Page) => page.getByRole("dialog");
const shots = "/tmp/veltic-ui/ui-secrets";
async function capture(page: Page, name: string) {
  await mkdir(shots, { recursive: true });
  const originalTheme = await page.locator("html").getAttribute("data-theme");
  for (const theme of ["light", "dark"])
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await page.screenshot({ path: `${shots}/${name}-${viewport.width}-${theme}.png`, animations: "disabled" });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value ?? "dark"), originalTheme);
}
test("project Viewers and Guests do not get a Secrets section", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "ferryman");
  const people = await (await page.request.get("/v1/me")).json();
  const sarah = people.people.find((member: { name: string }) => member.name === "Sarah");
  const role = async (next: string, present = true) => {
    const current = await (await page.request.get(`/v1/projects/${lumen}/people`)).json();
    const result = await page.request.post(`/v1/projects/${lumen}/member`, {
      headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(current.revision) },
      data: { userId: sarah.id, role: next, present },
    });
    expect(result.ok()).toBe(true);
  };
  try {
    for (const next of ["viewer", "guest"]) {
      await role(next);
      await page.context().clearCookies();
      await signIn(page, "Sarah");
      await page.goto(`/settings/project/secrets?id=${lumen}`);
      await revealSettingsDetail(page);
      await expect(dialog(page).getByRole("heading", { name: "Project settings", exact: true })).toBeVisible();
      await expect(
        dialog(page)
          .getByRole("navigation", { name: "Settings sections" })
          .getByRole("button", { name: "Secrets", exact: true }),
      ).toHaveCount(0);
      await expect(dialog(page).getByRole("region", { name: "Secrets", exact: true })).toHaveCount(0);
      await page.context().clearCookies();
      await signIn(page, "Pawel");
    }
  } finally {
    await page.context().clearCookies();
    await signIn(page, "Pawel");
    await role("member", false);
  }
});

test("unavailable storage and retryable errors replace the secret actions", async ({ page }) => {
  await signIn(page, "Pawel");
  for (const message of [
    "VELTIC_SECRETS_KEY is required for secrets operations in production.",
    "Service unavailable",
  ]) {
    await page.route("**/trpc/*", async (route) => {
      const names = new URL(route.request().url()).pathname.split("/trpc/")[1]?.split(",") ?? [];
      const index = names.indexOf("secrets.list");
      if (index < 0) return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      const entries = Array.isArray(body) ? body : [body];
      entries[index] = {
        error: {
          message,
          code: -32603,
          data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500, path: "secrets.list" },
        },
      };
      await route.fulfill({ response, json: Array.isArray(body) ? entries : entries[0] });
    });
    await page.goto("/settings/personal/secrets");
    await revealSettingsDetail(page);
    await expect(dialog(page)).toContainText(
      message.startsWith("VELTIC")
        ? "Secrets are off on this Veltic server until its administrator sets an encryption key."
        : "Secrets could not load.",
      { timeout: 15000 },
    );
    await expect(dialog(page).getByRole("button", { name: "Add secret", exact: true })).toHaveCount(0);
    if (!message.startsWith("VELTIC"))
      await expect(dialog(page).getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await page.unroute("**/trpc/*");
  }
});

test("App setup and instruction lint open the secure secret dialog", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await page.goto(`/settings/project/instructions?id=${lumen}`);
  await revealSettingsDetail(page);
  await dialog(page).getByRole("button", { name: "Add a rule", exact: true }).click();
  const rule = dialog(page)
    .getByRole("textbox", { name: /^Rule \d+$/ })
    .last();
  await rule.fill("Use token: sk-live-abcdefghijklmnopqrstuvwx");
  await expect(dialog(page)).toContainText(
    "Looks like a credential. Instructions reach every agent run; add it as a secret instead.",
  );
  await capture(page, "instruction-secret-lint");
  await dialog(page).getByRole("button", { name: "Add as a secret", exact: true }).click();
  await expect(page.getByLabel("Value", { exact: true })).toHaveValue("");
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  const repos = await (await page.request.get(`/v1/projects/${lumen}/repositories`)).json();
  await page.goto(`/repositories/${repos.find((repo: { slug: string }) => repo.slug === "lumen-api").id}?setup=1`);
  await expect(dialog(page).getByRole("heading", { name: "Configure app", exact: true })).toBeVisible();
  await dialog(page).getByRole("combobox", { name: "Setup example" }).selectOption("imported");
  await dialog(page).getByRole("button", { name: "Inspect setup", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Add MAIL_API_KEY", exact: true })).toBeVisible();
  await capture(page, "app-setup-missing-secret");
  await dialog(page).getByRole("button", { name: "Add MAIL_API_KEY", exact: true }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("MAIL_API_KEY");
  await expect(page.getByLabel("Value", { exact: true })).toBeFocused();
  await capture(page, "add-requested-secret");
});

test("the model-provider link opens API keys from an independently opened secret dialog", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.getByLabel("Ask Veltic", { exact: true }).fill("Add a secret");
  await page.getByLabel("Ask Veltic", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Add a secret", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("OPENAI_API_KEY");
  await dialog(page).getByRole("button", { name: "API keys", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "Personal preferences", exact: true })).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Add OpenAI API key", exact: true })).toBeVisible();
});

test("empty, permission-limited and Ask handoff surfaces in both themes and sizes", async ({ page }) => {
  test.setTimeout(120000);
  await mkdir(shots, { recursive: true });
  await signIn(page, "Sarah");
  const lumen = await projectId(page, "lumen");
  for (const theme of ["light", "dark"]) {
    await setPrefs(page, { appearance: { theme } });
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const suffix = `${viewport.width}-${theme}.png`;
      for (const scope of ["personal", "project", "organization"]) {
        await page.goto(`/settings/${scope}/secrets${scope === "project" ? `?id=${lumen}` : ""}`);
        await revealSettingsDetail(page);
        await expect(dialog(page).getByText("Loading secrets…", { exact: true })).toHaveCount(0);
        await expect(dialog(page).getByRole("region", { name: "Secrets", exact: true })).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.screenshot({ animations: "disabled", path: `${shots}/${scope}-empty-member-${suffix}` });
      }
      await page.evaluate(() => {
        for (const key of Object.keys(sessionStorage))
          if (key.startsWith("veltic.ask.v1.")) sessionStorage.removeItem(key);
      });
      await page.goto("/");
      await page.getByLabel("Ask Veltic", { exact: true }).fill("Add a secret");
      await page.getByLabel("Ask Veltic", { exact: true }).press("Enter");
      await expect(
        page.getByText("Secrets go into a secure field, never a message.", { exact: true }).last(),
      ).toBeVisible();
      await page.screenshot({ animations: "disabled", path: `${shots}/ask-secret-handoff-${suffix}` });
    }
  }
  await setPrefs(page, { appearance: { theme: "dark" } });
});
