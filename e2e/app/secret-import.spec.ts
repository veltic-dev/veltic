import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { revealSettingsDetail, projectId, setPrefs, signIn } from "./helpers.ts";

const prefix = "ENV_IMPORT_E2E_";
type Metadata = {
  id: string;
  name: string;
  scope: string;
  revision: number;
  hint?: string;
  mode?: string;
  hosts?: string[];
  projectId: string | null;
};
async function list(page: Page) {
  return (await (await page.request.get("/v1/secrets")).json()) as Metadata[];
}
async function write(page: Page, name: string, value: string, revision?: number) {
  const response = await page.request.post("/v1/secrets/set", {
    headers: {
      "idempotency-key": crypto.randomUUID(),
      ...(revision !== undefined ? { "if-match": String(revision) } : {}),
    },
    data: {
      scope: "personal",
      name,
      value,
      mode: "app",
      hosts: [],
      ...(revision !== undefined ? { expectedRevision: revision } : {}),
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as Metadata;
}
async function openImport(page: Page) {
  await page.goto("/settings/personal/secrets");
  await revealSettingsDetail(page);
  await expect(page.getByRole("region", { name: "Secrets", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Paste .env", exact: true }).first().click();
  await expect(page.getByRole("dialog", { name: "Paste a .env file", exact: true })).toBeVisible();
}
test.afterEach(async ({ page }) => {
  for (const secret of await list(page)) {
    if (secret.scope !== "personal" || !secret.name.startsWith(prefix)) continue;
    const response = await page.request.post(`/v1/secrets/${secret.id}/delete`, {
      headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(secret.revision) },
      data: { expectedRevision: secret.revision },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
});

test("reviews a .env file locally, skips unsafe rows and saves the selection in one operation", async ({ page }) => {
  await signIn(page, "Pawel");
  await openImport(page);
  const stripe = `${prefix}STRIPE_SECRET_KEY`;
  const database = `${prefix}DATABASE_URL`;
  const duplicate = `${prefix}DUPLICATE`;
  const invalid = "env-import-e2e-next-public-url";
  const source = [
    `${stripe}=sk_test_import_fixture_only_7f3a`,
    `${database}="postgres://fixture:fixture@db.example.test/app"`,
    `${prefix}EMPTY=`,
    `${prefix}STAND_IN=sk_live_vsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`,
    `${duplicate}=first_fixture_value`,
    `${duplicate}=last_fixture_value`,
    `${invalid}=https://app.example.test`,
    `${prefix}BROKEN="unclosed_fixture`,
    `${prefix}AFTER=readable_fixture_value`,
  ].join("\n");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("secrets.") && request.method() === "POST") writes.push(request.url());
  });
  await page.getByLabel(".env contents", { exact: true }).fill(source);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Review secrets", exact: true })).toBeVisible();
  expect(writes).toHaveLength(0);
  await expect(page.getByRole("dialog")).not.toContainText("sk_test_import_fixture_only_7f3a");
  await expect(page.getByRole("dialog")).not.toContainText("postgres://fixture:fixture");
  await expect(page.getByRole("dialog")).toContainText(
    "Line 8 couldn't be read: a quote isn't closed. The other lines are below.",
  );
  await expect(page.getByRole("checkbox", { name: `Include ${prefix}EMPTY`, exact: true })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: `Include ${prefix}STAND_IN`, exact: true })).toBeDisabled();
  await expect(page.getByTestId("secret-import-row-5")).toContainText("Appears twice; the last one is used");
  await expect(page.getByLabel(`How agents use ${stripe}`, { exact: true })).toHaveValue("brokered");
  await expect(page.getByLabel(`How agents use ${database}`, { exact: true })).toHaveValue("app");
  await page.getByRole("button", { name: `Use ${prefix}NEXT_PUBLIC_URL`, exact: true }).click();
  await expect(page.getByRole("checkbox", { name: `Include ${prefix}NEXT_PUBLIC_URL`, exact: true })).toBeChecked();
  await page.getByRole("checkbox", { name: `Include ${prefix}AFTER`, exact: true }).uncheck();
  const all = page.getByRole("checkbox", { name: "Include all secrets", exact: true });
  expect(await all.evaluate((element) => (element as HTMLInputElement).indeterminate)).toBe(true);
  await page.getByRole("button", { name: "Save 4 secrets", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Personal preferences", exact: true })).toBeVisible();
  expect(writes.filter((url) => url.includes("secrets.setMany"))).toHaveLength(1);
  const saved = await list(page);
  expect(saved.find((secret) => secret.name === stripe)).toMatchObject({
    mode: "brokered",
    hosts: ["api.stripe.com"],
    hint: "7f3a",
  });
  expect(saved.some((secret) => secret.name === `${prefix}AFTER`)).toBe(false);
  expect(saved.some((secret) => secret.name === `${prefix}EMPTY`)).toBe(false);
  expect(JSON.stringify(saved)).not.toContain("sk_test_import_fixture_only_7f3a");
});

test("Back clears the pasted text and choosing a file uses the same review step", async ({ page }) => {
  await signIn(page, "Pawel");
  await openImport(page);
  await page.getByLabel(".env contents", { exact: true }).fill(`${prefix}BACK=fixture_value`);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByLabel(".env contents", { exact: true })).toHaveValue("");
  await page
    .getByRole("dialog")
    .locator('input[type="file"]')
    .setInputFiles({
      name: ".env",
      mimeType: "text/plain",
      buffer: Buffer.from(`${prefix}FILE=fixture_file_value`),
    });
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: `Include ${prefix}FILE`, exact: true })).toBeChecked();
  await page.getByRole("checkbox", { name: "Include all secrets", exact: true }).uncheck();
  await expect(page.getByRole("button", { name: "Save 0 secrets", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Paste .env", exact: true }).first().click();
  await expect(page.getByLabel(".env contents", { exact: true })).toHaveValue("");
});

test("a changed row prevents the whole import and can be checked before retrying", async ({ page }) => {
  await signIn(page, "Pawel");
  const name = `${prefix}CONFLICT`;
  const freshName = `${prefix}ATOMIC_NEW`;
  const original = await write(page, name, "original_fixture_91c2");
  await openImport(page);
  await page
    .getByLabel(".env contents", { exact: true })
    .fill(`${freshName}=new_fixture_value\n${name}=replacement_fixture_7f3a`);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Replaces your current value (ends 91c2)");
  await write(page, name, "concurrent_fixture_aabb", original.revision);
  await page.getByRole("button", { name: "Save 2 secrets", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    `changed ${name} while you were reviewing. Check its row, then save again.`,
  );
  expect((await list(page)).some((secret) => secret.name === freshName)).toBe(false);
  await expect(page.getByRole("dialog")).toContainText("Replaces your current value (ends aabb)");
  await page.getByRole("button", { name: "Save 2 secrets", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Personal preferences", exact: true })).toBeVisible();
  expect((await list(page)).find((secret) => secret.name === name)?.hint).toBe("7f3a");
});

test("a project member can import only into scopes they manage", async ({ page }) => {
  await signIn(page, "Sarah");
  const lumen = await projectId(page, "lumen");
  await openImport(page);
  await page.getByLabel(".env contents", { exact: true }).fill(`${prefix}SARAH=fixture_personal_value`);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(
    page
      .getByLabel("Save to", { exact: true })
      .getByRole("option", { name: "Only you · Lumen", exact: true, includeHidden: true }),
  ).toBeAttached();
  const optionLabels = await page
    .getByLabel("Save to", { exact: true })
    .getByRole("option", { includeHidden: true })
    .allTextContents();
  const projects: Array<{ name: string; currentRole: string }> = await (await page.request.get("/v1/projects")).json();
  const managed = new Set(
    projects
      .filter((project) => project.currentRole === "admin")
      .map((project) => `${project.name} · members' agents and desks`),
  );
  expect(optionLabels.every((label) => label.startsWith("Only you") || managed.has(label))).toBe(true);
  expect(optionLabels).not.toContain("Lumen · members' agents and desks");
  await page.getByLabel("Save to", { exact: true }).selectOption(`personal:${lumen}`);
  await page.getByRole("button", { name: "Save 1 secret", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Personal preferences", exact: true })).toBeVisible();
  expect((await list(page)).find((secret) => secret.name === `${prefix}SARAH`)).toMatchObject({
    scope: "personal",
    projectId: lumen,
  });
});

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const) {
    test(`import has no overflow and shows phone cards at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await signIn(page, "Pawel");
      const me = await (await page.request.get("/v1/me")).json();
      await setPrefs(page, { appearance: { ...me.prefs.appearance, theme } });
      await page.reload();
      await openImport(page);
      const destination = "/tmp/veltic-ui/ui-secrets";
      await mkdir(destination, { recursive: true });
      await page.screenshot({ path: `${destination}/paste-env-${width}-${theme}.png`, animations: "disabled" });
      await page
        .getByLabel(".env contents", { exact: true })
        .fill(
          [
            `${prefix}STRIPE_SECRET_KEY=sk_test_import_fixture_only_7f3a`,
            `${prefix}DATABASE_URL=postgres://fixture:fixture@db.example.test/app`,
            `${prefix}OPENAI_API_KEY=sk-proj-import_fixture_aabb`,
            `${prefix}EMPTY=`,
            `${prefix}MULTILINE="first fixture line\nsecond fixture line\nthird fixture line"`,
          ].join("\n"),
        );
      await page.getByRole("button", { name: "Review", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Review secrets", exact: true })).toBeVisible();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const dialog = page.getByRole("dialog", { name: "Paste a .env file", exact: true });
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await expect(page.getByLabel(`How agents use ${prefix}OPENAI_API_KEY`, { exact: true })).toBeDisabled();
      if (width === 390) {
        const save = page.getByRole("button", { name: "Save 4 secrets", exact: true });
        await expect(save).toBeInViewport();
        const box = await save.boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({ path: `${destination}/review-env-${width}-${theme}.png`, animations: "disabled" });
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await setPrefs(page, { appearance: me.prefs.appearance });
    });
  }
