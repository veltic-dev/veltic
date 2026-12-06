import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { revealSettingsDetail, projectId, signIn } from "./helpers.ts";

const dialog = (page: Page) => page.getByRole("dialog");

async function secrets(page: Page) {
  await page.goto("/settings/personal/secrets");
  await revealSettingsDetail(page);
  await expect(dialog(page).getByRole("heading", { name: "Secrets", exact: true, level: 2 })).toBeVisible();
}

async function editSecret(page: Page, name: string) {
  await expect(dialog(page).getByRole("heading", { name: "Secrets", exact: true, level: 2 })).toBeVisible();
  await dialog(page).getByText(name, { exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name, exact: true })).toBeVisible();
}

test("a secret is saved, edited without reading its value, and safely deleted", async ({ page }) => {
  await signIn(page, "Pawel");
  await secrets(page);
  await dialog(page).getByRole("button", { name: "Add secret", exact: true }).first().click();
  await expect(dialog(page).getByRole("heading", { name: "Add a secret", exact: true })).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
  await page.getByLabel("Name", { exact: true }).fill("ui stripe-key");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("UI_STRIPE_KEY");
  await page.getByLabel("Value", { exact: true }).fill("sk_test_ui_editor_example_0123456789");
  await expect(page.getByLabel("Value", { exact: true })).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show value", exact: true }).click();
  await expect(page.getByRole("button", { name: "Show value", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Show value", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Save secret", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText(
    "UI_STRIPE_KEY saved. Agents get it on their next step.",
  );
  await expect(page.getByTestId("notification")).not.toContainText("sk_test_");
  await editSecret(page, "UI_STRIPE_KEY");
  await expect(page.getByLabel("Name", { exact: true })).toHaveAttribute("readonly", "");
  await expect(page.getByLabel("Value", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Value", { exact: true })).toHaveAttribute(
    "placeholder",
    "Leave empty to keep the current value",
  );
  await expect(dialog(page)).toContainText("The saved value ends 6789. Veltic never shows a saved value.");
  await dialog(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("UI_STRIPE_KEY saved.");
  await editSecret(page, "UI_STRIPE_KEY");
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Keep secret", exact: true })).toBeFocused();
  await expect(dialog(page)).toContainText("Apps that already read it keep it until they restart.");
  await dialog(page).getByRole("button", { name: "Delete secret", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("UI_STRIPE_KEY deleted.");
  await expect(dialog(page).getByText("UI_STRIPE_KEY", { exact: true })).toHaveCount(0);
});

test("a name from the route focuses the value and a cancelled value is dropped", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await page.goto(`/settings/personal/secrets?id=${lumen}&add=UI_RESEND_KEY`);
  await revealSettingsDetail(page);
  await expect(dialog(page).getByRole("heading", { name: "Add a secret", exact: true })).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("UI_RESEND_KEY");
  await expect(page.getByLabel("Value", { exact: true })).toBeFocused();
  await expect(page).not.toHaveURL(/add=/);
  await page.getByLabel("Value", { exact: true }).fill("re_ui_cancelled_example_0123456789");
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Add secret", exact: true }).first().click();
  await expect(page.getByLabel("Value", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("");
});

test("stand-ins are refused and model provider keys stay visible to the app", async ({ page }) => {
  await signIn(page, "Pawel");
  await secrets(page);
  await dialog(page).getByRole("button", { name: "Add secret", exact: true }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("UI_STRIPE_STANDIN");
  await page.getByLabel("Value", { exact: true }).fill("sk_live_vsec_ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  await expect(dialog(page).getByRole("alert")).toContainText(
    "This is a Veltic stand-in, not the real value. Paste the key from Stripe.",
  );
  await expect(dialog(page).getByRole("button", { name: "Save secret", exact: true })).toBeDisabled();
  await page.getByLabel("Value", { exact: true }).fill("sk-ant-ui-example-0123456789");
  await page.getByLabel("Name", { exact: true }).fill("UI_ANTHROPIC_KEY");
  await expect(dialog(page).getByRole("radio", { name: /^Sent only to chosen hosts/ })).toBeDisabled();
  await expect(dialog(page).getByRole("radio", { name: /^Visible to the app/ })).toBeChecked();
  await expect(dialog(page)).toContainText("Veltic never intercepts that traffic.");
  await expect(dialog(page).getByLabel("The app may call", { exact: true })).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Remove api.anthropic.com", exact: true })).toBeVisible();
  await mkdir("/tmp/veltic-ui/egress-keys", { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await dialog(page).getByLabel("The app may call", { exact: true }).scrollIntoViewIfNeeded();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({
        path: `/tmp/veltic-ui/egress-keys/app-secret-editor-${width}-${theme}.png`,
        animations: "disabled",
      });
    }
  await dialog(page).getByRole("button", { name: "Save secret", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("UI_ANTHROPIC_KEY saved.");
  const rows: Array<{ id: string; name: string; mode: string; hosts: string[]; revision: number }> = await (
    await page.request.get("/v1/secrets")
  ).json();
  const saved = rows.find((row) => row.name === "UI_ANTHROPIC_KEY")!;
  expect(saved).toMatchObject({ mode: "app", hosts: ["api.anthropic.com"] });
  await expect(
    dialog(page).getByText("Visible to the app · the app may call api.anthropic.com", { exact: true }),
  ).toBeVisible();
  const deleted = await page.request.post(`/v1/secrets/${saved.id}/delete`, {
    headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(saved.revision) },
    data: { id: saved.id, expectedRevision: saved.revision },
  });
  expect(deleted.ok()).toBe(true);
});

test("a revision conflict shows the newer metadata and keeps the typed value", async ({ page }) => {
  await signIn(page, "Pawel");
  await secrets(page);
  await dialog(page).getByRole("button", { name: "Add secret", exact: true }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("UI_CONFLICT_KEY");
  await page.getByLabel("Value", { exact: true }).fill("ui-original-example-0123456789");
  await dialog(page).getByRole("button", { name: "Save secret", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("UI_CONFLICT_KEY saved.");
  await editSecret(page, "UI_CONFLICT_KEY");
  const typed = "ui-kept-local-example-0123456789";
  await page.getByLabel("Value", { exact: true }).fill(typed);
  const rows: Array<{ id: string; name: string; revision: number }> = await (
    await page.request.get("/v1/secrets")
  ).json();
  const row = rows.find((item) => item.name === "UI_CONFLICT_KEY")!;
  const remote = await page.request.post("/v1/secrets/set", {
    headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(row.revision) },
    data: {
      scope: "personal",
      name: row.name,
      mode: "app",
      hosts: [],
      value: "ui-remote-example-0000000000",
      expectedRevision: row.revision,
    },
  });
  expect(remote.ok()).toBe(true);
  const changed: { revision: number } = await remote.json();
  expect(changed.revision).toBe(row.revision + 1);
  await dialog(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("changed this secret first.");
  await expect(dialog(page).getByRole("alert")).toContainText("your value wasn't saved. Save again to replace it.");
  await expect(page.getByLabel("Value", { exact: true })).toHaveValue(typed);
  await expect(dialog(page)).toContainText(`Revision ${row.revision + 1}`);
  await dialog(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("UI_CONFLICT_KEY saved.");
  await editSecret(page, "UI_CONFLICT_KEY");
  await expect(dialog(page)).toContainText(`Revision ${row.revision + 2}`);
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Delete secret", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("UI_CONFLICT_KEY deleted.");
});

test("a multiline value is summarized and the secret editor fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "Pawel");
  await secrets(page);
  await dialog(page).getByRole("button", { name: "Add secret", exact: true }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("UI_PRIVATE_KEY");
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose file", exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "ui-private.pem",
    mimeType: "application/x-pem-file",
    buffer: Buffer.from("-----BEGIN PRIVATE KEY-----\nui-example-only\n-----END PRIVATE KEY-----"),
  });
  await expect(dialog(page)).toContainText("Private key · 3 lines");
  await expect(dialog(page)).not.toContainText("ui-example-only");
  await expect(dialog(page).getByRole("button", { name: "Save secret", exact: true })).toBeVisible();
  expect(await dialog(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog(page).getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByLabel("Value", { exact: true })).toHaveValue("");
});

test("a value unsupported by host delivery needs Visible to the app", async ({ page }) => {
  await signIn(page, "Pawel");
  await secrets(page);
  await dialog(page).getByRole("button", { name: "Add secret", exact: true }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("UI_STRIPE_FORMAT");
  await page.getByLabel("Value", { exact: true }).fill("short");
  await dialog(page).getByRole("button", { name: "Save secret", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText(
    "Secrets sent only to hosts need 8 to 16384 printable characters. Choose Visible to the app for this value.",
  );
  await expect(page.getByLabel("Value", { exact: true })).toBeFocused();
  await dialog(page)
    .getByRole("radio", { name: /^Visible to the app/ })
    .check();
  await expect(dialog(page).getByRole("alert")).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
});
