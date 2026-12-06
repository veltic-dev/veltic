import { setThemeInstant } from "./helpers.ts";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { projectId, revealSettingsDetail, signIn } from "./helpers.ts";

const destination = "/tmp/veltic-ui/security-merge";
let project: string;
const taskIds: string[] = [];

async function sql<T>(fn: (db: pg.Client) => Promise<T>) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

test.beforeAll(async () => {
  await mkdir(destination, { recursive: true });
  project = await sql(async (db) => {
    const id = randomUUID();
    await db.query(
      `insert into projects (id, account_id, slug, key, name, mark, color)
       select $1, account_id, $2, 'HOOK', 'Live triggers', mark, color from projects where slug = 'lumen'`,
      [id, `live-triggers-${id}`],
    );
    await db.query(
      `insert into project_members (account_id, project_id, user_id, role)
       select m.account_id, $1, m.user_id, m.role from project_members m
       join projects p on p.id = m.project_id where p.slug = 'lumen'`,
      [id],
    );
    return id;
  });
});

test.afterAll(async () => {
  await sql(async (db) => {
    await db.query("delete from tasks where id = any($1::uuid[])", [taskIds]);
    await db.query("delete from projects where id = $1", [project]);
  });
});

async function openIntegrations(page: Page) {
  await page.goto(`/settings/project/integrations?id=${project}`);
  await revealSettingsDetail(page);
  await expect(page.getByRole("region", { name: "Sentry integration", exact: true })).toBeVisible();
}

async function capture(page: Page, name: string, target: Locator) {
  const viewport = page.viewportSize()!;
  const originalTheme = await page.locator("html").getAttribute("data-theme");
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const theme of ["light", "dark"]) {
      await setThemeInstant(page, theme);
      await target.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      const content = page.getByRole("region", { name: "Settings content", exact: true });
      if (await content.isVisible()) {
        expect(await content.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        if (name.startsWith("sentry-"))
          await content.evaluate((element) => {
            for (let current: HTMLElement | null = element as HTMLElement; current; current = current.parentElement)
              current.scrollTop = 0;
          });
      }
      await page.screenshot({ path: `${destination}/${name}-${width}-${theme}.png`, animations: "disabled" });
    }
  }
  await page.setViewportSize(viewport);
  await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value ?? "dark"), originalTheme);
}

test("Sentry connects with a hidden secret and persists only safe setup state", async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page, "Pawel");
  await openIntegrations(page);
  const sentry = page.getByRole("region", { name: "Sentry integration", exact: true });
  await sentry.getByRole("button", { name: "Connect with a webhook" }).click();
  const form = sentry.getByRole("form", { name: "Sentry webhook setup" });
  const url = form.getByRole("code");
  await expect(url).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Copy webhook URL" })).toBeHidden();
  await expect(form).toContainText("Connect or replace the secret to display a new URL.");
  await expect(form).toContainText(
    "In Sentry: Settings → Developer Settings → Custom Integration (Internal) → Webhooks, paste this URL, enable Issue and Error alerts.",
  );
  const secret = form.getByLabel("Client Secret", { exact: true });
  await expect(secret).toHaveAttribute("type", "password");
  await secret.fill("sentry-browser-client-secret");
  await form.getByRole("button", { name: "Show value" }).click();
  await expect(secret).toHaveAttribute("type", "text");
  await form.getByRole("button", { name: "Show value" }).click();
  await capture(page, "sentry-connect", form);
  await form.getByRole("button", { name: "Connect Sentry", exact: true }).click();
  await expect(sentry).toContainText("Webhook connected");
  await expect(url).toHaveText(/\/integrations\/sentry\/[a-f0-9]+$/);
  const firstUrl = await url.textContent();
  await expect(secret).toHaveCount(0);
  await expect(form).toContainText("Copy the new URL now; it is shown once.");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await form.getByRole("button", { name: "Copy webhook URL", exact: true }).click();
  await expect(page.getByTestId("notification")).toHaveText("Copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(firstUrl);
  await capture(page, "sentry-new-url", form);
  const response = await page.request.get(`/v1/projects/${project}/sentry`);
  expect(response.ok()).toBe(true);
  const state = await response.json();
  expect(state.connected).toBe(true);
  expect(state.webhookUrl).toBe("");
  expect(JSON.stringify(state)).not.toContain("sentry-browser-client-secret");
  await page.reload();
  await revealSettingsDetail(page);
  await sentry.getByRole("button", { name: "Webhook settings" }).click();
  await expect(url).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Copy webhook URL" })).toBeHidden();
  await expect(secret).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Replace Client Secret" })).toBeVisible();
  await capture(page, "sentry-connected", form);
  await form.getByRole("button", { name: "Replace Client Secret" }).click();
  await expect(secret).toHaveValue("");
  await secret.fill("sentry-browser-replacement-secret");
  await form.getByRole("button", { name: "Save secret", exact: true }).click();
  await expect(url).toHaveText(/\/integrations\/sentry\/[a-f0-9]+$/);
  await expect(url).not.toHaveText(firstUrl!);
  await expect(secret).toHaveCount(0);
  const retired = await page.request.post(firstUrl!, { data: {} });
  expect(retired.status()).toBe(404);
  await form.getByRole("button", { name: "Disconnect", exact: true }).click();
  const confirmation = sentry.getByRole("group", {
    name: "Disconnect Sentry? Its issues and alerts will stop triggering automations.",
    exact: true,
  });
  await expect(confirmation.getByRole("button", { name: "Keep Sentry" })).toBeFocused();
  await confirmation.getByRole("button", { name: "Disconnect Sentry", exact: true }).click();
  await expect(sentry).toContainText("Not connected");
});

test("project admins configure review bots and see the pull request linking limit", async ({ page }) => {
  await signIn(page, "Pawel");
  await openIntegrations(page);
  const bots = page.getByRole("region", { name: "GitHub review bots", exact: true });
  await expect(bots).toContainText("Not linked to a GitHub pull request.");
  const field = bots.getByLabel("Review bots", { exact: true });
  await expect(field).toHaveValue("coderabbitai[bot]");
  await field.fill("coderabbitai[bot]\nsecurity-check[bot]");
  await bots.getByRole("button", { name: "Save review bots", exact: true }).click();
  await expect(bots.getByRole("button", { name: "Save review bots", exact: true })).toBeDisabled();
  await page.reload();
  await revealSettingsDetail(page);
  await expect(field).toHaveValue("coderabbitai[bot]\nsecurity-check[bot]");
  await capture(page, "review-bots", bots);
});

test("project members see safe integration state without setup controls", async ({ page }) => {
  await signIn(page, "Sarah");
  await openIntegrations(page);
  const sentry = page.getByRole("region", { name: "Sentry integration", exact: true });
  await expect(sentry).toContainText("Admins manage the Sentry webhook.");
  await expect(sentry.getByRole("button")).toHaveCount(0);
  await expect(sentry.getByRole("code")).toHaveCount(0);
  const bots = page.getByRole("region", { name: "GitHub review bots", exact: true });
  await expect(bots).toContainText("Admins manage review bots.");
  await expect(bots).toContainText("coderabbitai[bot]");
  await expect(bots.getByRole("textbox")).toHaveCount(0);
  const response = await page.request.get(`/v1/projects/${project}/sentry`);
  expect((await response.json()).webhookUrl).toBe("");
  await capture(page, "integrations-member", sentry);
});

test("bot feedback shows its author and commit on the current and previous snapshots", async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const task = await sql(async (db) => {
    const id = randomUUID();
    await db.query(
      `insert into tasks (id, account_id, project_id, key, title, status, repos)
       select $1, account_id, id, $2, 'Bot feedback follows its snapshot', 'review', array['lumen-web']
       from projects where id = $3`,
      [id, `LUM-BOT-${id.slice(0, 5)}`, lumen],
    );
    const source = (
      await db.query("select * from shared_changes where project_id = $1 order by created_at limit 1", [lumen])
    ).rows[0];
    for (const [version, status, sha, text] of [
      [1, "superseded", "a".repeat(40), "Check the error state before retrying this request."],
      [2, "review", "b".repeat(40), "Add an assertion for the successful retry."],
    ] as const) {
      const body = {
        ...source.body,
        version,
        merge: null,
        mergeResults: {},
        comments: [
          {
            id: randomUUID(),
            authorUserId: "github:coderabbitai[bot]",
            text,
            file: "src/login.ts",
            request: false,
            resolved: false,
            addressed: false,
            response: null,
            external: {
              provider: "github",
              authorLogin: "coderabbitai[bot]",
              bot: true,
              commitSha: sha,
              url: "https://github.com/veltic/lumen/pull/42#discussion_r123",
            },
          },
        ],
      };
      await db.query(
        `insert into shared_changes (account_id, project_id, task_id, author_user_id, status, body)
         values ($1, $2, $3, $4, $5, $6)`,
        [source.account_id, lumen, id, source.author_user_id, status, JSON.stringify(body)],
      );
    }
    return id;
  });
  taskIds.push(task);
  await page.goto(`/projects/${lumen}?task=${task}`);
  const dialog = page.getByRole("dialog");
  const current = dialog.getByRole("region", { name: /Snapshot from/ }).filter({ hasText: "Version 2" });
  await expect(current).toContainText("coderabbitai[bot]");
  await expect(current.getByText("Bot", { exact: true })).toBeVisible();
  await expect(current.getByText("bbbbbbb", { exact: true })).toHaveAttribute("title", "b".repeat(40));
  await expect(current.getByRole("link", { name: "View on GitHub" })).toBeVisible();
  await capture(page, "bot-feedback-current", current.getByText("coderabbitai[bot]", { exact: false }));
  await dialog.getByText(/Previous snapshot · version 1/).click();
  const previous = dialog.getByRole("region", { name: /Snapshot from/ }).filter({ hasText: "Version 1" });
  await expect(previous).toContainText("Check the error state before retrying this request.");
  await expect(previous.getByText("aaaaaaa", { exact: true })).toHaveAttribute("title", "a".repeat(40));
  await expect(previous.getByRole("textbox", { name: "Review comment" })).toHaveCount(0);
  await capture(page, "bot-feedback-previous", previous.getByText("coderabbitai[bot]", { exact: false }));
});
