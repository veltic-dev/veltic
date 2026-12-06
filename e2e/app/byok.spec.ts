import { shots as captureShots } from "./helpers.ts";
import { setThemeInstant } from "./helpers.ts";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { projectId, revealSettingsDetail, setPrefs, signIn } from "./helpers.ts";

type ProviderKey = { id: string; provider: string; scope: string; revision: number; keyHint: string };
const screenshots = "/tmp/veltic-ui/polish-pass/byok";
async function metadata(page: Page) {
  return page.evaluate(
    async () =>
      (await (await fetch("/v1/me/provider-keys")).json()) as Promise<{
        personal: ProviderKey[];
        organization: ProviderKey[];
        canManageOrganization: boolean;
        availableProviders: string[];
      }>,
  );
}
async function clearKeys(page: Page) {
  const keys = await metadata(page);
  for (const key of [...keys.personal, ...(keys.canManageOrganization ? keys.organization : [])]) {
    const response = await page.request.post("/v1/me/provider-keys/delete", {
      headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(key.revision) },
      data: { provider: key.provider, scope: key.scope, expectedRevision: key.revision, expectedKeyId: key.id },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
}
async function openKeys(page: Page) {
  await page.goto("/settings/personal/keys");
  await revealSettingsDetail(page);
  await expect(page.getByRole("list", { name: "API keys", exact: true })).toBeVisible();
}
async function saveKey(page: Page, provider: string, value: string) {
  await page
    .getByRole("button", { name: `Add ${provider} API key`, exact: true })
    .first()
    .click();
  await page.getByLabel("API key", { exact: true }).fill(value);
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText(`${provider} key saved.`);
  await revealSettingsDetail(page);
}
async function openStart(page: Page) {
  await page.goto(`/projects/${await projectId(page, "lumen")}/agents`);
  await page.getByRole("button", { name: "Start agent", exact: true }).first().click();
  const start = page.getByRole("dialog", { name: "Start an agent" });
  await start.getByLabel("Name", { exact: true }).fill("Own key agent");
  await start.getByLabel("What should it work on?").fill("Explain how this app starts.");
  return start;
}

test("API keys are write-only and Check reports provider results", async ({ page }) => {
  await signIn(page, "Pawel");
  await clearKeys(page);
  try {
    await openKeys(page);
    await saveKey(page, "Anthropic", "fake-anthropic-key-ab12");
    const row = page.getByTestId("personal-anthropic-key");
    await expect(row).toContainText("•••• ab12");
    await expect(row).not.toContainText("fake-anthropic-key");
    expect(JSON.stringify(await metadata(page))).not.toContain("fake-anthropic-key");
    await row.getByRole("button", { name: "Check Anthropic key" }).click();
    await expect(row).toContainText("Key works");
    await row.getByRole("button", { name: "Manage Anthropic API key" }).click();
    await expect(page.getByRole("dialog")).toContainText("Saved · ends ab12");
    await page.getByRole("button", { name: "Replace API key", exact: true }).click();
    await expect(page.getByLabel("API key", { exact: true })).toHaveValue("");
    await page.getByLabel("API key", { exact: true }).fill("fake-invalid-anthropic-cd34");
    await page.getByRole("button", { name: "Save key", exact: true }).click();
    await expect(row).toContainText("•••• cd34");
    await row.getByRole("button", { name: "Check Anthropic key" }).click();
    await expect(row.getByRole("status")).toContainText(
      "The provider rejected this API key. Check the key and try again.",
    );
    await page.reload();
    await expect(row).toContainText("•••• cd34");
    await expect(page.getByRole("list", { name: "API keys", exact: true }).getByRole("listitem")).toHaveCount(5);
    await expect(page.getByRole("button", { name: "Add Fireworks API key", exact: true })).toBeVisible();
    await row.getByRole("button", { name: "Remove Anthropic key", exact: true }).click();
    await expect(row.getByRole("button", { name: "Keep key", exact: true })).toBeFocused();
    await expect(row).toContainText("Remove Anthropic key? Your agents stop using it on their next step.");
    await captureShots(page, screenshots, "remove-key");
    await row.getByRole("button", { name: "Keep key", exact: true }).click();
    expect((await metadata(page)).personal).toHaveLength(1);
    await row.getByRole("button", { name: "Remove Anthropic key", exact: true }).click();
    await row.getByRole("button", { name: "Remove key", exact: true }).click();
    await expect(row).toContainText("No key saved");
  } finally {
    await clearKeys(page);
  }
});

test("organization keys require explicit sharing and members cannot manage them", async ({ page, browser }) => {
  await signIn(page, "Pawel");
  await clearKeys(page);
  try {
    await openKeys(page);
    await page.getByText("Organization API keys", { exact: true }).click();
    const org = page.getByRole("list", { name: "Organization API keys", exact: true });
    await org.getByRole("button", { name: "Add OpenAI API key" }).click();
    const sharing = page.getByRole("switch", { name: "Members' agents may use the organization's key" });
    await expect(sharing).not.toBeChecked();
    await page.getByLabel("API key", { exact: true }).fill("fake-org-openai-ef56");
    await page.getByRole("button", { name: "Save key", exact: true }).click();
    const member = await browser.newPage({ baseURL: test.info().project.use.baseURL });
    try {
      await signIn(member, "Sarah");
      expect((await metadata(member)).availableProviders).not.toContain("openai");
      await openKeys(member);
      await expect(member.getByText("Organization API keys", { exact: true })).toHaveCount(0);
      await page.getByText("Organization API keys", { exact: true }).click();
      await page.getByTestId("organization-openai-key").getByRole("button", { name: "Manage OpenAI API key" }).click();
      await page.getByText("Members' agents may use the organization's key", { exact: true }).click();
      await page.getByRole("button", { name: "Save key", exact: true }).click();
      await expect.poll(async () => (await metadata(member)).availableProviders).toContain("openai");
      expect((await metadata(member)).organization).toEqual([]);
    } finally {
      await member.close();
    }
  } finally {
    await clearKeys(page);
  }
});

test("the picker explains missing keys, blocks unsupported models, and saves a key without losing the draft", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  await clearKeys(page);
  try {
    const start = await openStart(page);
    await start.getByRole("button", { name: /^Model / }).click();
    const picker = page.getByRole("dialog", { name: "Choose a model" });
    await picker.getByRole("combobox", { name: "Search models" }).fill("Claude Sonnet");
    await expect(picker.getByRole("option").filter({ hasText: "Not available through Veltic AI" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    const anthropic = picker.getByRole("option").filter({ hasText: "Needs your Anthropic key" }).first();
    await anthropic.click();
    await expect(start).toContainText("Add your Anthropic key in Personal → API keys.");
    await start.getByRole("button", { name: "Start agent", exact: true }).click();
    await expect(page.getByTestId("notification")).toContainText("Add your Anthropic key in Personal → API keys.");
    await start.getByRole("button", { name: "Use Veltic AI", exact: true }).click();
    await expect(start.getByRole("button", { name: /^Model / })).toContainText("DeepSeek V4.1 Flash");
    await start.getByRole("button", { name: /^Model / }).click();
    await picker.getByRole("combobox", { name: "Search models" }).fill("Anthropic");
    await picker.getByRole("button", { name: "Add Anthropic key", exact: true }).click();
    await picker.getByLabel("API key", { exact: true }).fill("fake-picker-key-gh78");
    await picker.getByRole("button", { name: "Save key", exact: true }).click();
    await expect(picker.getByRole("combobox", { name: "Search models" })).toBeFocused();
    await expect(picker.getByRole("option").filter({ hasText: "Anthropic API key" }).first()).toContainText("Your key");
    await picker.getByRole("option").filter({ hasText: "Anthropic API key" }).first().click();
    await expect(start.getByLabel("What should it work on?")).toHaveValue("Explain how this app starts.");
    await expect(start).not.toContainText("Add your Anthropic key");
  } finally {
    await clearKeys(page);
  }
});

test("API keys and model states fit phone and desktop in both themes", async ({ page }) => {
  test.setTimeout(120_000);
  await mkdir(screenshots, { recursive: true });
  await signIn(page, "Pawel");
  await clearKeys(page);
  try {
    for (const theme of ["light", "dark"] as const) {
      await setThemeInstant(page, theme);
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(viewport);
        const suffix = `${viewport.width}x${viewport.height}-${theme}`;
        await openKeys(page);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.screenshot({ animations: "disabled", path: `${screenshots}/api-keys-${suffix}.png` });
        const keyRows = page.getByRole("list", { name: "API keys", exact: true });
        const bounds = await keyRows.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
        await expect(page.getByTestId("personal-openrouter-key")).toBeInViewport();
        await page.getByRole("button", { name: "Add Anthropic API key", exact: true }).first().click();
        await expect(page.getByLabel("API key", { exact: true })).toBeVisible();
        await page.screenshot({ animations: "disabled", path: `${screenshots}/add-key-${suffix}.png` });
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await revealSettingsDetail(page);
        await saveKey(page, "Anthropic", "fake-checked-key-ab12");
        await page.getByTestId("personal-anthropic-key").getByRole("button", { name: "Check Anthropic key" }).click();
        await expect(page.getByTestId("personal-anthropic-key")).toContainText("Key works");
        await saveKey(page, "OpenAI", "fake-invalid-openai-key-cd34");
        await page.getByTestId("personal-openai-key").getByRole("button", { name: "Check OpenAI key" }).click();
        await expect(page.getByTestId("personal-openai-key")).toContainText("The provider rejected this API key.");
        await page.getByTestId("personal-anthropic-key").scrollIntoViewIfNeeded();
        await page.screenshot({ animations: "disabled", path: `${screenshots}/api-keys-checked-${suffix}.png` });
        await page
          .getByTestId("personal-anthropic-key")
          .getByRole("button", { name: "Manage Anthropic API key" })
          .click();
        await expect(page.getByRole("dialog")).toContainText("Saved · ends ab12");
        await page.screenshot({ animations: "disabled", path: `${screenshots}/manage-key-${suffix}.png` });
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await clearKeys(page);
        await openKeys(page);
        await page.getByText("Organization API keys", { exact: true }).click();
        await page
          .getByRole("list", { name: "Organization API keys", exact: true })
          .getByRole("button", { name: "Add OpenAI API key" })
          .click();
        await expect(
          page.getByRole("switch", { name: "Members' agents may use the organization's key" }),
        ).toBeVisible();
        await page.screenshot({ animations: "disabled", path: `${screenshots}/organization-key-${suffix}.png` });
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        const start = await openStart(page);
        await start.getByRole("button", { name: /^Model / }).click();
        const picker = page.getByRole("dialog", { name: "Choose a model" });
        await picker.getByRole("combobox", { name: "Search models" }).fill("Claude Sonnet");
        await expect(picker.getByRole("option").filter({ hasText: "Needs your Anthropic key" }).first()).toBeVisible();
        await page.screenshot({ animations: "disabled", path: `${screenshots}/model-picker-${suffix}.png` });
        await picker.getByRole("combobox", { name: "Search models" }).fill("Anthropic");
        await picker.getByRole("button", { name: "Add Anthropic key", exact: true }).click();
        await expect(picker.getByLabel("API key", { exact: true })).toBeFocused();
        await page.screenshot({ animations: "disabled", path: `${screenshots}/picker-add-key-${suffix}.png` });
        await picker.getByRole("button", { name: "Back to models", exact: true }).click();
        await expect(picker.getByRole("combobox", { name: "Search models" })).toBeFocused();
        await picker.getByRole("combobox", { name: "Search models" }).fill("Claude Sonnet");
        await picker.getByRole("option").filter({ hasText: "Needs your Anthropic key" }).first().click();
        await expect(start).toContainText("Add your Anthropic key in Personal → API keys.");
        await start.getByText("Add your Anthropic key in Personal → API keys.").scrollIntoViewIfNeeded();
        await page.screenshot({ animations: "disabled", path: `${screenshots}/missing-key-${suffix}.png` });
        expect(
          await page.locator("dialog[open]").evaluate((element) => element.scrollWidth <= element.clientWidth),
        ).toBe(true);
      }
    }
  } finally {
    await clearKeys(page);
    await setPrefs(page, { appearance: { theme: "dark" } });
  }
});
