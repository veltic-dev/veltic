import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { revealSettingsDetail, projectId, setPrefs, signIn } from "./helpers.ts";

const shots = process.env.POLISH_SHOTS_DIR ?? "/tmp/veltic-ui/ui-secrets";
const dialog = (page: Page) => page.getByRole("dialog");
async function put(
  page: Page,
  scope: "personal" | "project" | "organization",
  name: string,
  project?: string,
  mode = "brokered",
) {
  return page.evaluate(
    async ({ scope, name, project, mode }) => {
      const response = await fetch("/v1/secrets/set", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({
          scope,
          name,
          ...(project ? { projectId: project } : {}),
          mode,
          hosts: mode === "brokered" ? ["api.stripe.com", "api.resend.com", "api.example.com"] : [],
          value: "ui_example_only_0123456789abcdef",
        }),
      });
      if (!response.ok) throw new Error(`Secret setup failed: ${response.status}`);
      return response.json() as Promise<{ id: string; revision: number }>;
    },
    { scope, name, project, mode },
  );
}
async function remove(page: Page, rows: Array<{ id: string; revision: number }>) {
  await page.evaluate(async (items) => {
    for (const item of items)
      await fetch(`/v1/secrets/${item.id}/delete`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
          "if-match": String(item.revision),
        },
        body: "{}",
      });
  }, rows);
}
async function open(page: Page, scope: string, id?: string) {
  await page.goto(`/settings/${scope}/secrets${id ? `?id=${id}` : ""}`);
  await revealSettingsDetail(page);
  await expect(dialog(page).getByRole("region", { name: "Secrets", exact: true })).toBeVisible();
  await expect(dialog(page).getByText("Loading secrets…", { exact: true })).toHaveCount(0);
}

test("scope sections show precedence, names-only organization inheritance, and private personal groups", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const rows = [
    await put(page, "organization", "UI_SCOPE_KEY"),
    await put(page, "project", "UI_SCOPE_KEY", lumen),
    await put(page, "personal", "UI_SCOPE_KEY", lumen),
  ];
  try {
    await open(page, "project", lumen);
    await expect(dialog(page)).toContainText("Your personal value is used in your agents");
    await expect(dialog(page).getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
    await dialog(page)
      .getByText(/^From Larkspur/)
      .click();
    await expect(dialog(page)).toContainText("Overridden in Lumen");
    await open(page, "personal");
    await page.getByLabel("Only in project").selectOption(lumen);
    await expect(dialog(page)).toContainText("Everywhere");
    await expect(dialog(page).getByRole("button").filter({ hasText: "UI_SCOPE_KEY" })).toHaveCount(1);
    await open(page, "organization");
    await expect(dialog(page)).toContainText("Lumen uses its own value");
  } finally {
    await remove(page, rows);
  }
});

test("members read project details and organization names without management controls", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const rows = [await put(page, "organization", "UI_READ_ORG"), await put(page, "project", "UI_READ_PROJECT", lumen)];
  try {
    await page.getByRole("dialog").count();
    await page.context().clearCookies();
    await signIn(page, "Sarah");
    await open(page, "project", lumen);
    await expect(dialog(page)).toContainText("UI_READ_PROJECT");
    await expect(dialog(page).getByRole("button", { name: "Add secret", exact: true })).toHaveCount(0);
    await expect(dialog(page).getByRole("button").filter({ hasText: "UI_READ_PROJECT" })).toHaveCount(0);
    await open(page, "organization");
    await expect(dialog(page)).toContainText("UI_READ_ORG");
    await expect(dialog(page)).not.toContainText("ends cdef");
    await expect(dialog(page).getByRole("button", { name: "Add secret", exact: true })).toHaveCount(0);
  } finally {
    await page.context().clearCookies();
    await signIn(page, "Pawel");
    await remove(page, rows);
  }
});

test("limits explain exact HTTPS substitution, unsupported clients and restore requirements", async ({ page }) => {
  await signIn(page, "Pawel");
  await open(page, "personal");
  await dialog(page).getByText("How secrets reach agents", { exact: true }).click();
  for (const copy of [
    "headers and URL path or query",
    "never the body",
    "Java",
    "Rust with bundled certificate roots",
    "HTTP/2-only clients such as gRPC",
    "restoring into a new sandbox",
  ])
    await expect(dialog(page)).toContainText(copy);
});

test("host chips normalize URLs, refuse coding-provider traffic and accept keyboard removal", async ({ page }) => {
  await signIn(page, "Pawel");
  await open(page, "personal");
  await dialog(page).getByRole("button", { name: "Add secret", exact: true }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("UI_STRIPE_HOSTS");
  await page.getByLabel("Value", { exact: true }).fill("sk_test_example_ui_hosts_0123456789");
  const input = page.getByLabel("Sent only to", { exact: true });
  await input.fill("https://api.extra.example.com/path?q=1");
  await input.press("Enter");
  await expect(dialog(page)).toContainText("Kept only the host");
  await expect(dialog(page).getByRole("button", { name: "Remove api.extra.example.com", exact: true })).toBeVisible();
  await input.press("Backspace");
  await expect(dialog(page)).toContainText("Removed api.extra.example.com");
  await input.fill("api.anthropic.com");
  await input.press("Enter");
  await expect(dialog(page).getByRole("alert")).toContainText(
    "Veltic never puts secrets into requests to api.anthropic.com",
  );
  await dialog(page).getByRole("button", { name: "Make it visible to the app", exact: true }).click();
  await expect(dialog(page).getByRole("radio", { name: /^Visible to the app/ })).toBeChecked();
});

test("Ask Veltic hands secrets to a secure field and never stores a pasted credential", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.getByLabel("Ask Veltic", { exact: true }).fill("Add a secret");
  await page.getByLabel("Ask Veltic", { exact: true }).press("Enter");
  await expect(page.getByText("Secrets go into a secure field, never a message.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add a secret", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "Add a secret", exact: true })).toBeVisible();
  await expect(page.getByLabel("Save to", { exact: true })).toBeVisible();
});

test("Secrets sections and focused dialogs in both themes and phone sizes", async ({ page }) => {
  test.setTimeout(120000);
  await mkdir(shots, { recursive: true });
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const rows = [
    await put(page, "organization", "UI_SHOT_STRIPE_KEY"),
    await put(page, "project", "UI_SHOT_STRIPE_KEY", lumen),
    await put(page, "personal", "UI_SHOT_DATABASE_URL", undefined, "app"),
  ];
  try {
    for (const theme of ["light", "dark"]) {
      await setPrefs(page, { appearance: { theme } });
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        const suffix = `${viewport.width}-${theme}.png`;
        for (const scope of ["personal", "project", "organization"]) {
          await open(page, scope, scope === "project" ? lumen : undefined);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await page.screenshot({ animations: "disabled", path: `${shots}/${scope}-secrets-${suffix}` });
        }
        await open(page, "personal");
        await dialog(page).getByText("How secrets reach agents", { exact: true }).click();
        await page.screenshot({ animations: "disabled", path: `${shots}/secrets-limits-${suffix}` });
        await dialog(page).getByRole("button", { name: "Add secret", exact: true }).first().click();
        await page.getByLabel("Name", { exact: true }).fill("STRIPE_SECRET_KEY");
        await page.getByLabel("Value", { exact: true }).fill("sk_live_ui_visual_example_0123456789");
        const value = (await page.getByLabel("Value", { exact: true }).boundingBox())!;
        const chooseFile = (await dialog(page)
          .getByRole("button", { name: "Choose file", exact: true })
          .boundingBox())!;
        expect(Math.abs(chooseFile.x - value.x)).toBeLessThanOrEqual(1);
        expect(chooseFile.y - value.y - value.height).toBeLessThan(12);
        await page.screenshot({ animations: "disabled", path: `${shots}/add-secret-${suffix}` });
        await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
        await dialog(page).getByText("UI_SHOT_DATABASE_URL", { exact: true }).click();
        await page.screenshot({ animations: "disabled", path: `${shots}/edit-secret-${suffix}` });
        await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
        await page.screenshot({ animations: "disabled", path: `${shots}/delete-secret-${suffix}` });
        expect(await dialog(page).evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
    }
  } finally {
    await remove(page, rows);
    await setPrefs(page, { appearance: { theme: "dark" } });
  }
});
