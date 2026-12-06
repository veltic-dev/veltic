import { randomUUID } from "node:crypto";
import { projectId, revealSettingsDetail, setPrefs, signIn, workspaceId } from "./helpers.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { keysFixture, removeKeysFixtures } from "./keys-fixture.ts";

const directory = "/tmp/veltic-ui/page-overflow";
const requests = Array.from({ length: 12 }, (_, i) => ({
  name: `SERVICE_${i + 1}_API_KEY`,
  why: "Connect the imported application to its email, billing and storage services while preserving the existing account configuration and enabling sign-in invitations for every project member.",
  hosts: [`api.service${i + 1}.example.com`],
  foundIn: [
    { path: "apps/server/src/configuration/services/environment.ts", line: i + 10 },
    { path: "packages/shared/configuration/.env.example", line: i + 20 },
  ],
}));

async function contained(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => ({
        height: document.scrollingElement!.scrollHeight <= innerHeight + 1,
        width: document.scrollingElement!.scrollWidth <= innerWidth + 1,
      })),
    )
    .toEqual({ height: true, width: true });
}

async function capture(page: Page, surface: string, theme: string) {
  if (!process.env.OVERFLOW_CAPTURE) return;
  await mkdir(directory, { recursive: true });
  const { width, height } = page.viewportSize()!;
  const name = `${process.env.OVERFLOW_CAPTURE}-${surface}-${width}x${height}-${theme}`;
  await page.screenshot({ path: `${directory}/${name}.png`, fullPage: true, animations: "disabled" });
  const dimensions = await page.evaluate(() => ({
    viewport: [innerWidth, innerHeight],
    document: [document.scrollingElement!.scrollWidth, document.scrollingElement!.scrollHeight],
  }));
  await writeFile(`${directory}/${name}.json`, JSON.stringify(dimensions));
  if (process.env.OVERFLOW_CAPTURE === "before" && dimensions.document[1]! > height + 1) {
    await page.evaluate(() => scrollTo(0, innerHeight / 2));
    await page.screenshot({ path: `${directory}/${name}-scrolled.png`, animations: "disabled" });
    await page.evaluate(() => scrollTo(0, 0));
  }
}

test.use({ reducedMotion: "reduce" });
test.afterEach(removeKeysFixtures);

test("phone sign-in can scroll to its last control without trailing empty space", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 320 });
  await page.goto("/sign-in");
  const last = page.getByRole("button", { name: "Sign in as Sarah", exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  const dimensions = await last.evaluate((el) => ({
    height: document.scrollingElement!.scrollHeight,
    viewport: innerHeight,
    trailing: document.scrollingElement!.scrollHeight - (el.getBoundingClientRect().bottom + scrollY),
    width: document.scrollingElement!.scrollWidth <= innerWidth + 1,
  }));
  expect(dimensions.height).toBeGreaterThan(dimensions.viewport);
  expect(dimensions.trailing).toBeLessThanOrEqual(25);
  expect(dimensions.width).toBe(true);
});

test("large Keys requests and long conversations stay inside the viewport", async ({ page }) => {
  test.setTimeout(90_000);
  const { id } = await keysFixture(page, "Pawel", { requests, conversationMessages: 30 });
  for (const theme of ["dark", "light"]) {
    await setPrefs(page, { appearance: { theme } });
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
      { width: 2000, height: 1080 },
      { width: 390, height: 844 },
      { width: 390, height: 500 },
    ]) {
      await page.setViewportSize(viewport);
      await page.goto(`/agents/${id}`);
      // Keep this check independent of the shell's overflow guard.
      await page.addStyleTag({ content: ".layout { overflow: visible !important; }" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.getByRole("tab", { name: "Keys 12", exact: true }).last().click();
      const panel = page.getByRole(viewport.width > 760 ? "region" : "dialog", { name: "Siftly needs 12 keys to run" });
      await expect(panel).toBeVisible();
      await capture(page, "keys", theme);
      await contained(page);
      await page.getByLabel("Save to").scrollIntoViewIfNeeded();
      await page.getByLabel("Save to").focus();
      await expect(panel.getByRole("button", { name: "Save keys", exact: true })).toBeInViewport();
      await contained(page);
      if (viewport.width <= 760) await panel.getByRole("button", { name: "Close keys", exact: true }).click();
      await page.getByRole("tab", { name: "Preview", exact: true }).last().click();
      await expect(
        page.getByRole("button", { name: "12 keys missing. Some features are off. Open keys" }),
      ).toBeVisible();
      await capture(page, "preview", theme);
      await contained(page);
      if (viewport.width <= 760) await page.getByRole("tab", { name: "Chat", exact: true }).click();
      const log = page.getByRole("log", { name: "Get it running conversation" });
      await expect(log.getByTestId("conversation-step")).toHaveCount(30);
      await expect.poll(() => log.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      for (const end of ["top", "bottom"]) {
        await log.evaluate((el, end) => {
          el.scrollTop = end === "top" ? 0 : el.scrollHeight;
        }, end);
        await contained(page);
      }
      const composer = page.getByRole("textbox", { name: "Message Get it running" });
      await composer.fill("Continue setup once the remaining keys are available.");
      await composer.focus();
      await expect(composer).toBeInViewport();
      await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeInViewport();
      await contained(page);
      await capture(page, "conversation", theme);
    }
  }
  await setPrefs(page, { appearance: { theme: "dark" } });
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`main surfaces contain document overflow at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(viewport);
    await signIn(page, "Pawel");
    const lumen = await projectId(page, "lumen");
    const email = await workspaceId(page, "email-signin");
    await test.step("launcher", () => contained(page));
    await test.step("board", async () => {
      await page.goto(`/projects/${lumen}`);
      await expect(page.getByRole("region", { name: "Project Kanban board" })).toBeVisible();
      await contained(page);
    });
    await test.step("project repositories", async () => {
      await page.goto(`/projects/${lumen}/repositories`);
      await expect(page.getByRole("heading", { name: "Repositories", exact: true })).toBeVisible();
      await contained(page);
    });
    await page.goto(`/agents/${email}`);
    for (const panel of ["Chat", "Preview", "Files", "Changes"]) {
      if (panel === "Chat" && viewport.width > 760) continue;
      await test.step(`workspace ${panel}`, async () => {
        await page
          .getByRole("tab", { name: panel === "Changes" ? /^Changes/ : panel, exact: panel !== "Changes" })
          .last()
          .click();
        if (panel === "Files") await expect(page.getByRole("region", { name: "File viewer" })).toBeVisible();
        await contained(page);
      });
    }
    const sections = {
      personal: {
        general: "Profile",
        yours: "Make it yours",
        appearance: "Appearance",
        layout: "Layout",
        shortcuts: "Shortcuts",
        notifications: "Notifications",
        subscriptions: "Subscriptions",
        keys: "API keys",
        "access-tokens": "Access tokens",
        secrets: "Secrets",
        instructions: "Instructions",
        roles: "Agent roles",
        desks: "Desks",
      },
      project: {
        general: "General",
        instructions: "Instructions",
        roles: "Agent roles",
        desks: "Desks",
        defaults: "Agent defaults",
        secrets: "Secrets",
        sharing: "Sharing",
        integrations: "Integrations",
        people: "People",
      },
      organization: {
        general: "General",
        instructions: "Instructions",
        compute: "Compute",
        models: "Models",
        defaults: "Agent defaults",
        desks: "Desks",
        people: "People",
        billing: "Billing",
        network: "Network",
        github: "GitHub",
        secrets: "Secrets",
        audit: "Audit log",
      },
    };
    for (const [scope, items] of Object.entries(sections)) {
      for (const [section, label] of Object.entries(items)) {
        await test.step(`${scope} settings: ${label}`, async () => {
          await page.goto(`/settings/${scope}/${section}${scope === "project" ? `?id=${lumen}` : ""}`);
          await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
          await contained(page);
          await revealSettingsDetail(page);
          await expect(
            page.getByRole("dialog").getByRole("heading", { name: label, exact: true }).first(),
          ).toBeVisible();
          await contained(page);
        });
      }
    }
    await page.goto("/");
    await page.getByRole("search").getByRole("textbox", { name: "Ask Veltic" }).fill("What needs me?");
    await page.getByRole("search").getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
    await expect(page.getByRole("dialog", { name: "Ask Veltic" }).getByRole("log")).toContainText("need you");
    await contained(page);
    await page.keyboard.press("Escape");
    const result = await page.request.post("/v1/desks", {
      headers: { "idempotency-key": randomUUID() },
      data: { scope: "personal", name: "Overflow overnight desk", templateId: "overnight" },
    });
    expect(result.ok(), await result.text()).toBe(true);
    const desk = await result.json();
    try {
      await page.goto("/settings/personal/desks");
      await revealSettingsDetail(page);
      await page.getByRole("button", { name: /^Overflow overnight desk/ }).click();
      const dialog = page.getByRole("dialog").last();
      await expect(dialog.getByRole("tab", { name: "Briefs", exact: true })).toBeVisible();
      await contained(page);
      for (const view of ["Setup", "History", "Briefs"]) {
        await dialog.getByRole("tab", { name: view, exact: true }).click();
        await contained(page);
      }
      await dialog.getByRole("button", { name: "Run now", exact: true }).first().click();
      await page.goto("/");
      await expect(page.getByRole("region", { name: "Morning brief", exact: true })).toBeVisible();
      await contained(page);
    } finally {
      const response = await page.request.post(`/v1/desks/${desk.id}/delete`, {
        data: {},
        headers: {
          "idempotency-key": randomUUID(),
          "if-match": String(
            (await (await page.request.get("/v1/desks?scope=personal")).json()).find(
              (d: { id: string }) => d.id === desk.id,
            ).revision,
          ),
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }
  });
}
