import { setThemeInstant } from "./helpers.ts";
import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { projectId, revealSettingsDetail, signIn } from "./helpers.ts";
import { WEB } from "./env.ts";

const destination = "/tmp/veltic-ui/polish-pass/live-triggers";
test.beforeAll(() => mkdir(destination, { recursive: true }));

test("a Viewer can browse templates without seeing another owner's agent or creating an automation", async ({
  page,
}) => {
  const signedIn = await page.request.post("/api/auth/sign-in/email", {
    data: { email: "viewer@example.com", password: "veltic-dev-password" },
    headers: { origin: WEB },
  });
  expect(signedIn.ok()).toBe(true);
  await page.goto("/");
  const project = await projectId(page, "lumen");
  await page.goto(`/settings/project/automations?id=${project}`);
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: "Add from a template", exact: true }).click();
  await expect(settings.getByRole("article")).toHaveCount(3);
  for (const button of await settings.getByRole("button", { name: "Use template", exact: true }).all())
    await expect(button).toBeDisabled();
  await expect(settings.getByRole("combobox", { name: "Your agent", exact: true })).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Create automation", exact: true })).toHaveCount(0);
  const definitions = await (await page.request.get("/v1/automations")).json();
  expect(definitions).toEqual([]);
});

for (const width of [1440, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`automation templates require an explicit save at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.addInitScript(
        (value) => localStorage.setItem("veltic.appearance.v1", JSON.stringify({ theme: value })),
        theme,
      );
      await signIn(page, "Pawel");
      const project = await projectId(page, "lumen");
      const before = await (await page.request.get("/v1/automations")).json();
      await page.goto(`/settings/project/automations?id=${project}`);
      await revealSettingsDetail(page);
      const settings = page.getByRole("dialog");
      await settings.getByRole("button", { name: "Add from a template", exact: true }).click();
      const picker = settings.getByRole("region", { name: "Automation templates", exact: true });
      await expect(picker.getByRole("article")).toHaveCount(3);
      await expect(picker).toContainText("One task per delivery");
      expect(await (await page.request.get("/v1/automations")).json()).toHaveLength(before.length);
      await setThemeInstant(page, theme);
      await page.screenshot({ path: `${destination}/templates-${width}-${theme}.png`, animations: "disabled" });
      await picker.getByRole("article").first().getByRole("button", { name: "Use template", exact: true }).click();
      const editor = page.getByRole("dialog");
      const events = await editor
        .getByRole("combobox", { name: "Event", exact: true })
        .locator("option")
        .allTextContents();
      expect(events).not.toContain("Its webhook is called");
      await editor.getByRole("combobox", { name: "Event", exact: true }).selectOption("sentry.issue");

      await expect(editor.getByRole("textbox", { name: "What should each run do?", exact: true })).toContainText(
        "Investigate",
      );
      await editor
        .getByRole("textbox", { name: "What should each run do?", exact: true })
        .fill("Investigate {{error.title}} and propose a tested fix for my review.");
      expect(await (await page.request.get("/v1/automations")).json()).toHaveLength(before.length);
      await page.screenshot({ path: `${destination}/template-editor-${width}-${theme}.png`, animations: "disabled" });
      expect(await editor.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await editor.getByRole("button", { name: "Create automation", exact: true }).click();
      await expect(page.getByTestId("notification")).toContainText("Automation created.");
      const after = await (await page.request.get("/v1/automations")).json();
      expect(after).toHaveLength(before.length + 1);
      const created = after.find(
        (au: { id: string }) => !before.some((auBefore: { id: string }) => au.id === auBefore.id),
      );
      expect(created).toMatchObject({
        when: { event: "sentry.issue" },
        perRun: 1,
        cap: 20,
        action: "agent",
        prompt: "Investigate {{error.title}} and propose a tested fix for my review.",
      });
      const removed = await page.request.post(`/v1/automations/${created.id}/actions`, {
        data: { action: "delete", expectedRevision: created.revision },
        headers: { "idempotency-key": crypto.randomUUID() },
      });
      expect(removed.ok()).toBe(true);
    });
  }
}
