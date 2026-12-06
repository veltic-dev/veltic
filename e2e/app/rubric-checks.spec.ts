import { setThemeInstant } from "./helpers.ts";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";
import { projectId, setPrefs, signIn, workspaceId } from "./helpers.ts";

const tasks: string[] = [];
const workspaces: string[] = [];
const destination = "/tmp/veltic-ui/polish-pass/rubric-checks";
async function post(page: Page, path: string, data: object, revision?: number) {
  const response = await page.request.post(`/v1${path}`, {
    data,
    headers: {
      "idempotency-key": crypto.randomUUID(),
      ...(revision === undefined ? {} : { "if-match": String(revision) }),
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function createTask(page: Page, rubric?: string[]) {
  const project = await projectId(page, "lumen");
  const task = await post(page, `/projects/${project}/tasks`, {
    title: "Verify email sign-in against this snapshot",
    description: "Check the selected email sign-in changes before review.",
    status: "doing",
    repos: ["lumen-web", "lumen-api"],
    ...(rubric ? { rubric } : {}),
  });
  tasks.push(task.id);
  return { task, project };
}
async function snapshot(page: Page, taskId: string) {
  const sourceId = await workspaceId(page, "email-signin");
  const project = await projectId(page, "lumen");
  const repositories = await (await page.request.get(`/v1/projects/${project}/repositories`)).json();
  const repo = repositories.find((item: { slug: string }) => item.slug === "lumen-web");
  const published = await (await page.request.get(`/v1/repositories/${repo.id}`)).json();
  const workspace = crypto.randomUUID();
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    const source = (
      await db.query("select account_id, owner_user_id, model from agent_workspaces where id = $1", [sourceId])
    ).rows[0];
    const body = {
      engine: "mock",
      repos: [repo.slug],
      baseSha: { [repo.slug]: published.sha },
      files: {
        [repo.slug]: {
          "src/pages/login.tsx": `${published.files["src/pages/login.tsx"] ?? 'export function Login() { return <form><input type="email" /></form>; }'}\n// Independent rubric review fixture.\n`,
        },
      },
    };
    await db.query(
      "insert into agent_workspaces (id, account_id, project_id, owner_user_id, task_id, slug, name, status, model, body) values ($1, $2, $3, $4, $5, $6, 'Rubric review', 'done', $7, $8)",
      [
        workspace,
        source.account_id,
        project,
        source.owner_user_id,
        taskId,
        `rubric-${workspace}`,
        source.model,
        JSON.stringify(body),
      ],
    );
    workspaces.push(workspace);
  } finally {
    await db.end();
  }
  const available = await (await page.request.get(`/v1/workspaces/${workspace}/shareable-changes`)).json();
  const review = await post(page, `/workspaces/${workspace}/share`, {
    taskId,
    files: available.files.map(({ repo, file }: { repo: string; file: string }) => ({ repo, file })),
  });
  await expect
    .poll(async () => {
      const latest = await (await page.request.get(`/v1/shared-changes/${review.id}`)).json();
      return latest.checks.find((check: { rubric?: { state: string } }) => check.rubric)?.rubric.state;
    })
    .toBe("completed");
  return (await page.request.get(`/v1/shared-changes/${review.id}`)).json();
}
async function openGrade(page: Page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/\d+ of \d+ checks? passed/, { exact: true }).click();
  await dialog.getByText(/^Done when · \d+ of \d+ met/, { exact: false }).click();
  return dialog;
}
async function addPublishedImageEvidence(reviewId: string) {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    const body = (await db.query("select body from shared_changes where id = $1", [reviewId])).rows[0].body;
    const check = body.checkRuns.find((item: { rubric?: unknown }) => item.rubric);
    const named = body.checkRuns.find((item: { rubric?: unknown }) => !item.rubric);
    check.rubric.screenshots = [
      {
        id: "phone-preview",
        name: "Phone preview",
        data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      },
    ];
    check.rubric.grade.criteria[0].evidence.push(
      { kind: "check", ref: named.name },
      { kind: "screenshot", ref: "phone-preview" },
    );
    await db.query("update shared_changes set body = $2, revision = revision + 1 where id = $1", [
      reviewId,
      JSON.stringify(body),
    ]);
  } finally {
    await db.end();
  }
}
async function signOut(page: Page, who: string) {
  await page.getByRole("button", { name: `Account menu for ${who}` }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}
test.afterEach(async () => {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    await db.query("delete from tasks where id = any($1::uuid[])", [tasks.splice(0)]);
    await db.query("delete from agent_workspaces where id = any($1::uuid[])", [workspaces.splice(0)]);
  } finally {
    await db.end();
  }
});

test("Done when criteria edit inline, save, and remain read-only for a viewer", async ({ page }) => {
  await signIn(page, "Pawel");
  const { task, project } = await createTask(page);
  await page.goto(`/projects/${project}?task=${task.id}`);
  const dialog = page.getByRole("dialog");
  const rubric = dialog.getByRole("region", { name: "Done when", exact: true });
  await rubric.getByRole("button", { name: "Add what done means" }).click();
  await rubric.getByLabel("Done when criterion 1").fill("The email sign-in form validates the email address.");
  await rubric.getByLabel("Done when criterion 1").press("Enter");
  await rubric.getByRole("button", { name: "Add criterion" }).click();
  await rubric.getByLabel("Done when criterion 2").fill("The selected snapshot has passing checks.");
  await rubric.getByLabel("Done when criterion 2").press("Enter");
  await rubric.getByRole("button", { name: "Edit criterion 1" }).click();
  await rubric.getByLabel("Done when criterion 1").fill("Changed by accident");
  await rubric.getByLabel("Done when criterion 1").press("Escape");
  await expect(rubric).toContainText("The email sign-in form validates the email address.");
  await dialog.getByRole("button", { name: "Save task" }).click();
  await expect(dialog).toBeHidden();
  await page.goto(`/projects/${project}?task=${task.id}`);
  await expect(rubric.getByRole("listitem")).toHaveCount(2);
  await expect(rubric.getByRole("checkbox")).toHaveCount(0);
  await rubric.getByRole("button", { name: "Edit criterion 1" }).click();
  await rubric.getByLabel("Done when criterion 1").fill("This draft is stale.");
  const latest = await (await page.request.get(`/v1/tasks/${task.id}`)).json();
  await post(
    page,
    `/tasks/${task.id}`,
    {
      ...latest.task,
      description: "Updated in another tab.",
      blockedBy: null,
    },
    latest.task.revision,
  );
  await dialog.getByRole("button", { name: "Save task" }).click();
  await expect(page.getByTestId("notification").filter({ hasText: "Someone changed this task first." })).toBeVisible();
  await expect(rubric.getByRole("textbox")).toHaveCount(0);
  await expect(rubric.getByRole("button", { name: "Add criterion" })).toBeVisible();
  await expect(rubric).not.toContainText("This draft is stale.");
  await page.keyboard.press("Escape");
  await signOut(page, "Pawel");
  const signed = await page.request.post("/api/auth/sign-in/email", {
    headers: { origin: WEB },
    data: { email: "viewer@example.com", password: "veltic-dev-password" },
  });
  expect(signed.ok()).toBe(true);
  await page.goto(`/projects/${project}?task=${task.id}`);
  await expect(rubric.getByRole("listitem")).toHaveCount(2);
  await expect(rubric.getByRole("button")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Save task" })).toHaveCount(0);
});

test("the review grade expands, opens file evidence, and limits re-grade to the assignee and admins", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  const { task, project } = await createTask(page, ["The snapshot has checks for the email sign-in change."]);
  const review = await snapshot(page, task.id);
  await addPublishedImageEvidence(review.id);
  await page.goto(`/projects/${project}?task=${task.id}`);
  const dialog = await openGrade(page);
  await expect(dialog).toContainText("Graded against");
  const check = review.checks.find((item: { rubric?: unknown }) => item.rubric);
  for (const sha of Object.values(check.snapshotShas) as string[])
    await expect(dialog.getByText(sha.slice(0, 7), { exact: true }).first()).toBeVisible();
  const regrade = dialog.getByRole("button", { name: "Re-grade · up to $0.05", exact: true });
  await expect(regrade).toHaveAttribute("title", /\$0.05/);
  const evidence = check.rubric.grade.criteria.flatMap(
    (criterion: { evidence: Array<{ kind: string; ref: string }> }) => criterion.evidence,
  );
  const file = evidence.find((item: { kind: string }) => item.kind === "file");
  expect(file).toBeTruthy();
  await dialog.getByRole("button", { name: file.ref, exact: true }).first().click();
  await expect(dialog.getByRole("region", { name: `${file.ref.split("/").slice(1).join("/")} changes` })).toBeVisible();
  await dialog.getByRole("button", { name: review.checks[0].name, exact: true }).click();
  await expect(dialog.getByText(review.checks[0].output, { exact: true }).first()).toBeVisible();
  await dialog.getByRole("button", { name: "Phone preview", exact: true }).click();
  await expect(dialog.getByRole("img", { name: "Phone preview", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close image", exact: true }).click();
  await expect(dialog.getByRole("img", { name: "Phone preview", exact: true })).toHaveCount(0);
  await regrade.click();
  await expect(dialog.getByText(/^Done when · Grading/)).toBeVisible();
  await expect(regrade).toBeVisible();
  await expect(regrade).toBeEnabled();
  await page.keyboard.press("Escape");
  await signOut(page, "Pawel");
  await signIn(page, "Sarah");
  await page.goto(`/projects/${project}?task=${task.id}`);
  await openGrade(page);
  await expect(dialog.getByRole("button", { name: "Re-grade · up to $0.05", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const latest = await (await page.request.get(`/v1/tasks/${task.id}`)).json();
  await post(
    page,
    `/tasks/${task.id}`,
    {
      ...latest.task,
      blockedBy: null,
      assigneeUserId: "user_sarah",
    },
    latest.task.revision,
  );
  await page.goto(`/projects/${project}?task=${task.id}`);
  await openGrade(page);
  await expect(dialog.getByRole("button", { name: "Re-grade · up to $0.05", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Re-grade · up to $0.05", exact: true }).click();
  await expect(dialog.getByText(/^Done when · Grading/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Re-grade · up to $0.05", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await signOut(page, "Sarah");
  await signIn(page, "Pawel");
  await page.goto(`/projects/${project}?task=${task.id}`);
  await openGrade(page);
  await expect(dialog.getByRole("button", { name: "Re-grade · up to $0.05", exact: true })).toBeEnabled();
});

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const) {
    test(`rubric surfaces at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await signIn(page, "Pawel");
      await setThemeInstant(page, theme);
      const { task, project } = await createTask(page, [
        "The published email sign-in form includes an email field.",
        "The candidate passes its named checks.",
        "The phone preview keeps the sign-in form within the viewport.",
        "The run summary explains the sign-in change.",
      ]);
      await page.goto(`/projects/${project}?task=${task.id}`);
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("region", { name: "Done when" })).toBeVisible();
      await mkdir(destination, { recursive: true });
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await page.screenshot({ path: `${destination}/task-rubric-${width}-${theme}.png`, animations: "disabled" });
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.keyboard.press("Escape");
      await snapshot(page, task.id);
      await page.goto(`/projects/${project}?task=${task.id}`);
      await openGrade(page);
      await expect(dialog.getByText("Graded against", { exact: false })).toBeVisible();
      await page.screenshot({ path: `${destination}/review-rubric-${width}-${theme}.png`, animations: "disabled" });
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await dialog.getByRole("button", { name: "Re-grade · up to $0.05", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `${destination}/review-rubric-details-${width}-${theme}.png`,
        animations: "disabled",
      });
    });
  }
