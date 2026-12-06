import { setThemeInstant } from "./helpers.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { database, keysFixture as fixture, names, removeKeysFixtures } from "./keys-fixture.ts";

const directory = "/tmp/veltic-ui/polish-pass/keys";
async function shots(page: Page, surface: string) {
  await mkdir(directory, { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      await setThemeInstant(page, theme);
      if (surface === "member-panel") {
        await page.getByLabel("Save to").scrollIntoViewIfNeeded();
        if (width === 390) await expect(page.getByRole("button", { name: "Close keys", exact: true })).toBeInViewport();
      }
      if (surface === "conversation" && width === 390)
        await page.getByRole("tab", { name: "Chat", exact: true }).click();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `${directory}/${surface}-${width}-${theme}.png`, animations: "disabled" });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
}
test.afterEach(removeKeysFixtures);

test("Keys opens once, saves all values atomically and leaves names only", async ({ page }) => {
  const { id, projectId } = await fixture(page);
  await page.goto("/");
  const attention = page.getByRole("region", { name: "Needs your attention" });
  await expect(attention.getByText("Siftly needs 3 keys", { exact: true })).toBeVisible();
  await shots(page, "needs-you");
  await attention.getByRole("link", { name: /Open keys.*Siftly/ }).click();
  const panel = page.getByRole("region", { name: "Siftly needs 3 keys to run" });
  await expect(panel).toBeVisible();
  await expect(panel.getByLabel("Save to")).toHaveValue(`personal:${projectId}`);
  await expect(panel.getByLabel("Save to").getByRole("option")).toHaveCount(2);
  await expect(page.getByRole("tab", { name: "Keys 3" }).last()).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByText("built into the browser app", { exact: false })).toBeVisible();
  await expect(panel.getByText("Optional", { exact: true })).toBeVisible();
  await shots(page, "panel-three-keys");
  await page.getByRole("tab", { name: "Preview", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "3 keys missing. Some features are off. Open keys" })).toBeVisible();
  await shots(page, "preview-missing");
  await shots(page, "conversation");
  await page.reload();
  await expect(page.getByRole("tab", { name: "Preview", exact: true }).last()).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "3 keys missing. Some features are off. Open keys" }).click();
  for (const name of names) {
    await expect(page.getByLabel(`Value for ${name}`)).toHaveAttribute("type", "password");
    await page.getByLabel(`Value for ${name}`).fill(`example-private-${name}-0123456789`);
  }
  await page.getByRole("checkbox", { name: "Allow api.resend.com for RESEND_API_KEY", exact: true }).check();
  await page.getByRole("checkbox", { name: "Allow api.stripe.com for STRIPE_SECRET_KEY", exact: true }).check();
  await page.getByRole("button", { name: "Save keys", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Keys 3" })).toHaveCount(0);
  await expect(page.getByRole("article", { name: "Keys request from Get it running" })).toContainText("Added 3 keys");
  await expect(page.getByRole("button", { name: /keys missing.*Open keys/ })).toHaveCount(0);
  await expect(page.locator(".keys-banner")).toHaveCount(0);
  await shots(page, "after-saving");
  await expect(page).not.toHaveURL(/example-private/);
  const persisted = await database(async (client) => {
    const { rows } = await client.query("select text,data from agent_events where workspace_id=$1", [id]);
    return JSON.stringify(rows);
  });
  for (const name of names) expect(persisted).not.toContain(`example-private-${name}-0123456789`);
  await writeFile(
    `${directory}/index.md`,
    "# Keys panel\n\nAll captures use mock mode and an isolated Siftly fixture. Each surface has 1440x900 and 390x844 captures in light and dark.\n\n" +
      [
        "panel-three-keys",
        "after-saving",
        "preview-missing",
        "skipped-banner",
        "needs-you",
        "conversation",
        "member-panel",
      ]
        .map(
          (surface) =>
            `- ${surface}: ${[1440, 390].flatMap((width) => ["light", "dark"].map((theme) => `[${width} ${theme}](${surface}-${width}-${theme}.png)`)).join(" · ")}`,
        )
        .join("\n") +
      "\n",
  );
});

test("Skip continues, phone sheet closes, and Add reopens skipped keys", async ({ page }) => {
  const { id } = await fixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/agents/${id}`);
  const sheet = page.getByRole("dialog", { name: "Siftly needs 3 keys to run" });
  await expect(sheet).toBeVisible();
  const box = await sheet.boundingBox();
  expect(box?.height).toBe(844);
  await sheet.getByLabel(`Value for ${names[0]}`).fill("unsaved-value-kept-out-of-drafts");
  await sheet.getByRole("button", { name: "Skip for now", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole("button", { name: "3 keys missing. Some features are off. Open keys" })).toBeVisible();
  await shots(page, "skipped-banner");
  await page.getByRole("button", { name: "3 keys missing. Some features are off. Open keys" }).click();
  await expect(page.getByLabel(`Value for ${names[0]}`)).toHaveValue("");
  await page.getByRole("button", { name: "Paste .env", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("textbox", { name: ".env contents", exact: true })).toHaveValue(
    names.map((name) => `${name}=`).join("\n"),
  );
});

test("members can save only for themselves in the project", async ({ page }) => {
  const { id, projectId } = await fixture(page, "Sarah");
  await page.goto(`/agents/${id}`);
  const target = page.getByLabel("Save to");
  await expect(target).toHaveValue(`personal:${projectId}`);
  await expect(target.getByRole("option")).toHaveCount(1);
  await shots(page, "member-panel");
});

test("the narrow sheet contains keyboard focus and brings invalid values into view", async ({ page }) => {
  const { id } = await fixture(page);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(`/agents/${id}`);
  const sheet = page.getByRole("dialog", { name: "Siftly needs 3 keys to run" });
  await expect(sheet).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(sheet.getByRole("button", { name: "Skip for now", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("button", { name: "Close keys", exact: true })).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(document.querySelector<HTMLElement>('[aria-label="Agent conversation"]')?.inert)),
    )
    .toBe(true);
  const value = sheet.getByLabel(`Value for ${names[0]}`);
  await value.fill("short");
  await sheet.getByRole("button", { name: "Save keys", exact: true }).click();
  await expect(value).toBeFocused();
  await expect(value).toHaveAttribute("aria-invalid", "true");
  await expect(sheet.getByRole("alert")).toContainText("add a host, or choose Visible to the app");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await page.setViewportSize({ width: 720, height: 450 });
  await page.getByRole("tab", { name: "Keys 3", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("keys added from Settings can resume the existing request", async ({ page }) => {
  const { id, projectId } = await fixture(page);
  const result = await page.request.post("/v1/secrets/set-many", {
    data: {
      scope: "personal",
      projectId,
      items: names.map((name) => ({ name, value: "preconfigured-example-value-0123456789", mode: "app", hosts: [] })),
    },
    headers: { "idempotency-key": randomUUID() },
  });
  expect(result.ok()).toBe(true);
  await page.goto(`/agents/${id}`);
  await page
    .getByRole("article", { name: "Keys request from Get it running" })
    .getByRole("button", { name: "Open", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "Keys added to Siftly" })).toBeVisible();
  await page.getByRole("button", { name: "Continue agent", exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(`/v1/workspaces/${id}`)).json()).body.answered["1"])
    .toContain("Added RESEND_API_KEY");
});

test("a requested file key shows its path and preserves pasted whitespace", async ({ page }) => {
  const { id, projectId } = await fixture(page);
  const request = {
    name: "FILE_SIGNING_KEY",
    why: "Sign requests using the existing file reader",
    mode: "app",
    delivery: { repo: "key-app", path: "mockups/signing.pem" },
  };
  await database(async (client) => {
    await client.query(
      "insert into repositories (account_id,project_id,slug,name,settings) select account_id,id,'key-app','Key app',$2::jsonb from projects where id=$1",
      [projectId, JSON.stringify({ importPending: true })],
    );
    await client.query("update agent_workspaces set body=jsonb_set(body,'{repos}',$2::jsonb) where id=$1", [
      id,
      JSON.stringify(["key-app"]),
    ]);
    await client.query(
      "update agent_events set data=jsonb_set(data,'{secrets}',$2::jsonb) where workspace_id=$1 and seq=1",
      [id, JSON.stringify([request])],
    );
  });
  await page.goto("/");
  await page.getByRole("link", { name: /Open keys.*Siftly/ }).click();
  const panel = page.getByRole("region", { name: "Siftly needs 1 key to run" });
  await expect(panel.getByText("key-app/mockups/signing.pem", { exact: true })).toBeVisible();
  const value = "  test-file-content\nsecond line\n";
  await panel.getByLabel("Value for FILE_SIGNING_KEY").evaluate((input, content) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", content);
    input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData }));
  }, value);
  await expect(panel.getByText(/Multi-line value.*3 lines/)).toBeVisible();
  const saving = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("secrets.answer"),
  );
  await panel.getByRole("button", { name: "Save keys", exact: true }).click();
  expect((await saving).postData()).toContain(JSON.stringify(value));
  await expect(panel).not.toBeVisible();
  await database(async (client) => {
    const { rows } = await client.query(
      "select delivery, ciphertext from secrets where project_id=$1 and name='FILE_SIGNING_KEY'",
      [projectId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].delivery).toEqual(request.delivery);
    expect(JSON.stringify(rows)).not.toContain(value);
  });
});
