import { setThemeInstant } from "./helpers.ts";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { revealSettingsDetail, setPrefs, signIn } from "./helpers.ts";

const destination = "/tmp/veltic-ui/polish-pass/pr-mirror";
const headSha = "b".repeat(40);
const pullRequestUrl = "https://github.com/acme/storefront/pull/42";
const checkUrl = "https://github.com/acme/storefront/actions/runs/123";
let project: string;
let repository: string;
let task: string;
let review: string;
let slug: string;

async function sql<T>(run: (db: pg.Client) => Promise<T>) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await run(db);
  } finally {
    await db.end();
  }
}

test.beforeEach(async () => {
  project = randomUUID();
  repository = randomUUID();
  task = randomUUID();
  review = randomUUID();
  slug = `mirror-${repository.slice(0, 8)}`;
  await sql(async (db) => {
    await db.query(
      `insert into projects (id, account_id, slug, key, name, mark, color)
       select $1, account_id, $2, 'MIR', 'Review mirrors', mark, color from projects where slug = 'lumen'`,
      [project, `mirror-${project}`],
    );
    await db.query(
      `insert into project_members (account_id, project_id, user_id, role)
       select m.account_id, $1, m.user_id, m.role from project_members m
       join projects p on p.id = m.project_id where p.slug = 'lumen'`,
      [project],
    );
    await db.query(
      `insert into repositories (id, account_id, project_id, slug, name, sha, github, sync, files)
       select $1, account_id, id, $2, 'storefront', $3, 'acme/storefront', 'synced', $4 from projects where id = $5`,
      [repository, slug, "a".repeat(40), JSON.stringify({ "README.md": "# Storefront\n" }), project],
    );
    await db.query(
      `insert into tasks (id, account_id, project_id, key, title, description, status, repos)
       select $1, account_id, id, 'MIR-1', 'Check the shared storefront snapshot',
       'GitHub Actions and review bots check this published snapshot.', 'review', $2 from projects where id = $3`,
      [task, [slug], project],
    );
    await db.query(
      `insert into shared_changes (id, account_id, project_id, task_id, author_user_id, body)
       select $1, p.account_id, p.id, $2, m.user_id, $3 from projects p
       join project_members m on m.project_id = p.id and m.role = 'admin' where p.id = $4 limit 1`,
      [
        review,
        task,
        JSON.stringify({
          changes: [
            {
              repo: slug,
              file: "README.md",
              base: "# Storefront\n",
              baseSha: "a".repeat(40),
              content: "# Storefront\n\nA published snapshot for review.\n",
            },
          ],
          checks: { passed: 2, failed: 0 },
        }),
        project,
      ],
    );
  });
});

test.afterEach(async () => {
  await sql(async (db) => {
    await db.query("delete from projects where id = $1", [project]);
  });
});

async function openRepositorySettings(page: Page) {
  await page.goto(`/settings/repository/sync?id=${repository}`);
  await revealSettingsDetail(page);
  await expect(page.getByRole("region", { name: "GitHub review pull requests", exact: true })).toBeVisible();
  return page.getByRole("dialog", { name: "Repository settings", exact: true });
}

async function capture(page: Page, name: string, target: Locator) {
  await mkdir(destination, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const theme of ["light", "dark"] as const) {
      await setThemeInstant(page, theme);
      await target.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.getByRole("dialog").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      if (width === 390 && ["repository-switch", "review-pull-request"].includes(name))
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: `${destination}/${name}-${width}-${theme}.png`, animations: "disabled" });
    }
  }
}

async function linkedSnapshot(page: Page) {
  const response = await page.request.get(`/v1/shared-changes/${review}`);
  expect(response.ok()).toBe(true);
  const snapshot = await response.json();
  await sql(async (db) => {
    await db.query(
      `insert into github_review_mirrors (account_id, project_id, repository_id, share_id, branch, head_sha,
       installation_id, github_repository_id, remote, pr_number, url, state)
       select account_id, project_id, $2, id, 'veltic/review/MIR-1-1', $3, '4242', '11',
       'acme/storefront', 42, $4, 'draft' from shared_changes where id = $1`,
      [review, repository, headSha, pullRequestUrl],
    );
    await db.query(`update shared_changes set body = jsonb_set(body, '{checkRuns}', $2::jsonb) where id = $1`, [
      review,
      JSON.stringify([
        {
          name: "GitHub · Browser tests",
          status: "passed",
          result: "passed",
          required: false,
          output: "The published snapshot passed the GitHub browser checks.",
          candidate: snapshot.candidate,
          snapshotShas: { [slug]: headSha },
          detailsUrl: checkUrl,
        },
      ]),
    ]);
  });
}

test("project admins enable review pull requests and keep the switch after reload on desktop and phone", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  await setPrefs(page, { appearance: { theme: "light" } });
  const dialog = await openRepositorySettings(page);
  const toggle = dialog.getByRole("switch", { name: "Open a GitHub pull request for each review", exact: true });
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeEnabled();
  await expect(dialog).toContainText(
    "Lets GitHub Actions and review bots such as CodeRabbit check the shared snapshot. Merging still happens in Veltic.",
  );
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeEnabled();
  await page.reload();
  await expect(toggle).toBeChecked();
  await capture(page, "repository-switch", toggle);
  await toggle.focus();
  await toggle.press("Space");
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeEnabled();
  await page.reload();
  await revealSettingsDetail(page);
  await expect(toggle).not.toBeChecked();
});

test("members see the saved mirror state without being able to change it", async ({ page }) => {
  await sql(async (db) => {
    await db.query("update repositories set settings = settings || '{\"reviewMirror\":true}'::jsonb where id = $1", [
      repository,
    ]);
  });
  await signIn(page, "Sarah");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const dialog = await openRepositorySettings(page);
    const toggle = dialog.getByRole("switch", { name: "Open a GitHub pull request for each review", exact: true });
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeDisabled();
    await expect(dialog).toContainText("Project Admins manage GitHub review pull requests.");
  }
  await page.goto(`/projects/${project}?task=${task}`);
  await expect(page.getByRole("dialog").getByRole("button", { name: "Close review", exact: true })).toHaveCount(0);
});

test("the author closes a review after the focused safe confirmation", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${project}?task=${task}`);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Close review", exact: true }).click();
  const confirmation = dialog.getByRole("group", { name: "Close review confirmation", exact: true });
  await expect(confirmation.getByRole("button", { name: "Keep review", exact: true })).toBeFocused();
  await confirmation.getByRole("button", { name: "Close review", exact: true }).click();
  await expect(dialog.getByText(/^Closed review · version 1/)).toBeVisible();
  await dialog.getByText(/^Closed review · version 1/).click();
  await expect(dialog.getByRole("button", { name: /^Merge .* into main$/ })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Close review", exact: true })).toHaveCount(0);
});

test("the review shows its pull request state, candidate-bound GitHub check and details link", async ({ page }) => {
  await signIn(page, "Pawel");
  await linkedSnapshot(page);
  await page.goto(`/projects/${project}?task=${task}`);
  const dialog = page.getByRole("dialog");
  const chip = dialog.getByRole("link", { name: "GitHub PR #42 Draft", exact: true });
  await expect(chip).toHaveAttribute("href", pullRequestUrl);
  await expect(chip).toHaveAttribute("title", `${slug}: ${headSha}`);
  await dialog.getByText("1 of 1 check passed", { exact: true }).click();
  const githubCheck = dialog.getByTestId(`review-check-${review}-0`);
  await expect(githubCheck).toContainText("GitHub · Browser tests");
  await githubCheck.click();
  await expect(dialog.getByRole("link", { name: "View on GitHub", exact: true })).toHaveAttribute("href", checkUrl);
  await expect(dialog.getByText(headSha.slice(0, 7), { exact: true }).first()).toBeVisible();
  await capture(page, "review-pull-request", chip);
  await capture(page, "review-github-check", dialog.getByRole("link", { name: "View on GitHub", exact: true }));
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const state of ["open", "merged", "closed"]) {
    await sql(async (db) => {
      await db.query("update github_review_mirrors set state = $2 where share_id = $1", [review, state]);
    });
    await page.reload();
    await expect(
      dialog.getByRole("link", { name: `GitHub PR #42 ${state[0].toUpperCase()}${state.slice(1)}`, exact: true }),
    ).toBeVisible();
  }
});

test("review bots describe the trusted mirror link and a disconnected repository has no switch", async ({ page }) => {
  await signIn(page, "Pawel");
  await linkedSnapshot(page);
  await page.goto(`/settings/project/integrations?id=${project}`);
  const bots = page.getByRole("region", { name: "GitHub review bots", exact: true });
  await expect(bots).toContainText("Linked to GitHub pull requests.");
  await expect(bots).toContainText("Enable review pull requests in Repository settings → GitHub.");
  await capture(page, "review-bots-linked", bots);
  await sql(async (db) => {
    await db.query("update repositories set github = null, sync = 'none' where id = $1", [repository]);
  });
  await page.goto(`/settings/repository/sync?id=${repository}`);
  await revealSettingsDetail(page);
  await expect(page.getByRole("button", { name: "Connect GitHub", exact: true })).toBeVisible();
  await expect(
    page.getByRole("switch", { name: "Open a GitHub pull request for each review", exact: true }),
  ).toHaveCount(0);
});
