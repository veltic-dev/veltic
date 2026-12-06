import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { revealSettingsDetail, projectId, signIn, workspaceId } from "./helpers.ts";

async function capture(page: Page, name: string) {
  const directory = process.env.COHESION_SHOTS_DIR;
  if (!directory || ![1280, 390].includes(page.viewportSize()!.width)) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  for (const theme of ["dark", "light"]) {
    await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
    await page.screenshot({
      path: `${directory}/${name}-${page.viewportSize()!.width}-${theme}.png`,
      animations: "disabled",
    });
  }
}

test("every settings scope keeps its navigation and footer fixed around top-aligned content", async ({ page }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "Pawel");
  const project = await projectId(page, "lumen");
  const workspace = await workspaceId(page, "email-signin");
  const repos: Array<{ id: string }> = await (await page.request.get(`/v1/projects/${project}/repositories`)).json();
  const scopes = [
    ["organization", "billing", "", "Billing email"],
    ["project", "general", project, "Project name"],
    ["repository", "general", repos[0]!.id, "Repository name"],
    ["agent", "runtime", workspace, "When this workspace is idle"],
    ["personal", "general", "", "Display name"],
  ] as const;
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 1000 });
    for (const [scope, section, id, label] of scopes) {
      await page.goto(`/settings/${scope}/${section}${id ? `?id=${id}` : ""}`);
      await revealSettingsDetail(page);
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByLabel(label, { exact: true })).toBeVisible();
      await expect(dialog).toBeInViewport({ ratio: 1 });
      // Visibility can resolve while the entrance animation is still scaled.
      await dialog.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
      });
      const content = dialog.getByRole("region", { name: "Settings content", exact: true });
      const nav = dialog.getByRole("navigation", { name: "Settings sections" });
      const done = dialog.getByRole("button", { name: "Done", exact: true });
      const bounds = (await dialog.boundingBox())!;
      const navTop = width >= 760 ? (await nav.boundingBox())!.y : 0;
      const doneTop = (await done.boundingBox())!.y;
      if (width >= 768) expect(Math.abs(bounds.height - 860), `${scope} at ${width}`).toBeLessThan(2);
      expect(doneTop).toBeGreaterThan(bounds.y + bounds.height - 90);
      expect(await content.evaluate((element) => element.scrollTop)).toBe(0);
      const contentTop = await content.evaluate(
        (element) => element.firstElementChild!.getBoundingClientRect().top - element.getBoundingClientRect().top,
      );
      expect(contentTop).toBeGreaterThanOrEqual(0);
      expect(contentTop).toBeLessThan(30);
      const scrollTop = await content.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      });
      if (scope === "organization" && width === 1280) expect(scrollTop).toBeGreaterThan(0);
      if (width >= 760) expect((await nav.boundingBox())!.y).toBe(navTop);
      expect((await done.boundingBox())!.y).toBe(doneTop);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
      await content.evaluate((element) => {
        element.scrollTop = 0;
      });
      await capture(page, `${scope}-${section}`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 1200 });
  await expect.poll(async () => (await page.getByRole("dialog").boundingBox())!.height).toBe(880);
});

test("suggestions fit their content and scroll without hiding actions on shorter screens", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "Pawel");
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`/projects/${await projectId(page, "lumen")}`);
  await page.getByRole("button", { name: "Urgent suggestion", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "How we'll know" })).toBeVisible();
  const naturalHeight = (await dialog.boundingBox())!.height;
  expect(naturalHeight).toBeLessThan(800);
  await capture(page, "suggestion");
  for (const size of [
    { width: 1280, height: 600 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    const accept = dialog.getByRole("button", { name: "Accept", exact: true });
    await expect(accept).toBeInViewport();
    await dialog.getByRole("heading", { name: "How we'll know" }).scrollIntoViewIfNeeded();
    await expect(accept).toBeInViewport();
    expect((await dialog.boundingBox())!.height).toBeLessThanOrEqual(size.height - 20);
    if (size.width === 1280) expect((await dialog.boundingBox())!.height).toBeLessThanOrEqual(600 * 0.86);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    if (size.width === 390) await capture(page, "suggestion");
  }
});

test("repository metadata and actions stay separate at every width and retain full SHA tooltips", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "Pawel");
  const project = await projectId(page, "lumen");
  const repos: Array<{ name: string; sha: string }> = await (
    await page.request.get(`/v1/projects/${project}/repositories`)
  ).json();
  await page.goto(`/projects/${project}/repositories`);
  for (const width of [320, 390, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: width <= 390 ? 844 : 1000 });
    for (const repo of repos) {
      const row = page.getByRole("article", { name: repo.name, exact: true });
      const hosted = row.getByText("Hosted in Veltic", { exact: true });
      await expect(hosted).toBeVisible();
      expect(
        await hosted.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getClientRects().length;
        }),
      ).toBe(1);
      await expect(row.getByTitle(repo.sha, { exact: true })).toHaveText(repo.sha.slice(0, 7));
      await expect(row).not.toContainText(repo.sha);
      const files = row.getByRole("link", { name: "Open files" });
      const action = row.getByRole("button", { name: /GitHub/ });
      await expect(files).toBeInViewport();
      const actionBounds = (await action.boundingBox())!;
      const metaBounds = (await hosted.boundingBox())!;
      const shaBounds = (await row.getByTitle(repo.sha, { exact: true }).boundingBox())!;
      if (width >= 768) {
        expect(actionBounds.x).toBeGreaterThan(metaBounds.x + metaBounds.width);
        expect(actionBounds.x).toBeGreaterThan(shaBounds.x + shaBounds.width);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await capture(page, "repositories");
  }
});
