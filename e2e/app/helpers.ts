import { mkdir } from "node:fs/promises";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { WEB } from "./env.ts";

/* Other specs share the run's database and may merge the seeded review, so a test that
   needs a review waiting for Pawel has Sarah share her webhook change on LUM-22 first,
   unless it already waits. Uses its own request context, so the page stays signed in. */
export async function reviewFromSarah(request: APIRequestContext) {
  const signedIn = await request.post("/api/auth/sign-in/email", {
    data: { email: "sarah@example.com", password: "veltic-dev-password" },
    headers: { origin: WEB },
  });
  expect(signedIn.ok()).toBe(true);
  const workspaces: Array<{ id: string; slug: string; projectId: string; taskId: string }> = await (
    await request.get("/v1/workspaces")
  ).json();
  const mine = workspaces.find((w) => w.slug === "sarah-webhooks")!;
  const shared: Array<{ taskId: string; status: string }> = await (
    await request.get(`/v1/projects/${mine.projectId}/shared-changes`)
  ).json();
  if (shared.some((s) => s.taskId === mine.taskId && s.status === "review")) return;
  const { files }: { files: Array<{ repo: string; file: string }> } = await (
    await request.get(`/v1/workspaces/${mine.id}/shareable-changes`)
  ).json();
  const res = await request.post(`/v1/workspaces/${mine.id}/share`, {
    data: { taskId: mine.taskId, files: files.map(({ repo, file }) => ({ repo, file })) },
    headers: { "idempotency-key": crypto.randomUUID() },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

export async function signIn(page: Page, who: "Pawel" | "Sarah") {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: `Sign in as ${who}` }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
}

/* Seed ids are generated, so tests look things up by their stable slugs and keys. */
export async function projectId(page: Page, slug: string) {
  return page.evaluate(
    async (s) => (await (await fetch("/v1/projects")).json()).find((p: { slug: string }) => p.slug === s).id as string,
    slug,
  );
}
export async function workspaceId(page: Page, slug: string) {
  return page.evaluate(
    async (s) =>
      (await (await fetch("/v1/workspaces")).json()).find((w: { slug: string }) => w.slug === s).id as string,
    slug,
  );
}

/* Replaces top-level keys of the signed-in developer's preferences, as Settings would. */
export async function setPrefs(page: Page, patch: Record<string, unknown>) {
  const status = await page.evaluate(async (p) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const me = await (await fetch("/v1/me")).json();
      const res = await fetch("/v1/me/prefs", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
          "if-match": String(me.prefsRevision),
        },
        body: JSON.stringify({ patch: p }),
      });
      if (res.status !== 412) return res.status;
    }
    return 412;
  }, patch);
  expect(status).toBe(200);
}

/* Phone settings starts on its list and keeps an open section when resized. */
export async function revealSettingsDetail(page: Page) {
  if ((page.viewportSize()?.width ?? 1440) >= 760) return;
  const nav = page.getByRole("navigation", { name: "Settings sections", exact: true });
  const content = page.getByRole("region", { name: "Settings content", exact: true });
  await expect(nav.or(content)).toBeVisible();
  if (await nav.isVisible()) await nav.locator('[aria-current="page"]').click();
  await expect(content).toBeVisible();
}

export async function setThemeInstant(page: Page, theme: string) {
  await page.addStyleTag({
    content: "*, *::before, *::after { transition: none !important; animation-duration: 0s !important; }",
  });
  await setPrefs(page, { appearance: { theme } });
  await page.evaluate(async (value) => {
    document.documentElement.dataset.theme = value;
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

export async function shots(
  page: Page,
  directory: string,
  surface: string,
  options: { currentViewport?: boolean; prepare?: (width: number) => Promise<void> } = {},
) {
  await mkdir(directory, { recursive: true });
  const initial = page.viewportSize() ?? { width: 1440, height: 900 };
  for (const theme of ["light", "dark"])
    for (const viewport of options.currentViewport
      ? [initial]
      : [
          { width: 1440, height: 900 },
          { width: 390, height: 844 },
        ]) {
      await page.setViewportSize(viewport);
      await setThemeInstant(page, theme);
      await options.prepare?.(viewport.width);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `${directory}/${surface}-${viewport.width}-${theme}.png`, animations: "disabled" });
    }
  await page.setViewportSize(initial);
}
