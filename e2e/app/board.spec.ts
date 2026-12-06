import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { projectId, signIn, workspaceId } from "./helpers.ts";

/* The shared board, task dialog, members and review snapshots against the real app. The
   run shares one seeded database, so each test prepares what it needs and leaves shared
   state usable for the next. Merges here move Lumen's published main, which other specs
   read as seeded, so the two repositories are put back afterwards. */
const LUMEN_REPOS = ["lumen-web", "lumen-api"];
let seededRepos: Array<Record<string, unknown>> = [];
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
  seededRepos = await sql(
    async (db) =>
      (
        await db.query("select id, files, sha, sync, ahead, settings from repositories where slug = any($1)", [
          LUMEN_REPOS,
        ])
      ).rows,
  );
});
test.afterAll(async () => {
  await sql(async (db) => {
    for (const r of seededRepos)
      await db.query(
        "update repositories set files = $2, sha = $3, sync = $4, ahead = $5, settings = $6, revision = revision + 1 where id = $1",
        [r.id, JSON.stringify(r.files), r.sha, r.sync, r.ahead, JSON.stringify(r.settings)],
      );
  });
});
type Task = { id: string; key: string; status: string };

async function api<T>(page: Page, method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ([method, url, body]) => {
      const res = await fetch(url as string, {
        method: method as string,
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return res.json();
    },
    [method, url, body] as const,
  ) as Promise<T>;
}
const tasksOf = (page: Page, project: string) => api<Task[]>(page, "GET", `/v1/projects/${project}/tasks`);
const taskByKey = async (page: Page, project: string, key: string) =>
  (await tasksOf(page, project)).find((t) => t.key === key)!;
async function share(page: Page, workspace: string, taskId: string) {
  const { files } = await api<{ files: Array<{ repo: string; file: string }> }>(
    page,
    "GET",
    `/v1/workspaces/${workspace}/shareable-changes`,
  );
  return api<{ id: string; stale: boolean }>(page, "POST", `/v1/workspaces/${workspace}/share`, {
    taskId,
    files: files.map(({ repo, file }) => ({ repo, file })),
  });
}
async function signOut(page: Page, who: string) {
  await page.getByRole("button", { name: `Account menu for ${who}` }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}
const column = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

test("filters and search live in the URL, and / focuses search", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await page.goto(`/projects/${lumen}`);
  await expect(page.getByRole("heading", { name: "Board", exact: true })).toBeVisible();
  await page.keyboard.press("/");
  await expect(page.getByLabel("Find a task")).toBeFocused();
  await page.keyboard.type("webhook");
  await expect(page).toHaveURL(/q=webhook/);
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(column(page, "To do")).toContainText("No matching tasks");
  await page.getByLabel("Find a task").fill("");
  await page.getByRole("button", { name: "Assigned to me" }).click();
  await expect(page).toHaveURL(/filter=mine/);
  await expect(page.getByRole("article", { name: /LUM-22/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Assigned to me" })).toHaveAttribute("aria-pressed", "true");
});

test("a deep link opens the task review-first, and closing clears it", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const lum19 = await taskByKey(page, lumen, "LUM-19");
  await page.goto(`/projects/${lumen}?task=${lum19.id}`);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "LUM-19" })).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Snapshot from Sarah" })).toContainText("Ready to merge");
  await expect(dialog.getByRole("heading", { name: "Task details" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/task=/);
});

test("a teammate's snapshot renders a line diff and merges into main", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await page.goto(`/projects/${lumen}`);
  await expect(column(page, "In review")).toContainText("Review · 2 files from Sarah");
  await page.getByRole("button", { name: "Remember dashboard filters", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("2 of 2 checks passed");
  await dialog.getByText("lumen-web / src/app.tsx", { exact: true }).first().click();
  const diff = dialog.getByRole("region", { name: "src/app.tsx changes" });
  await expect(diff).toContainText("FiltersProvider");
  await expect(diff).toContainText("import { Router }");
  await dialog.getByRole("button", { name: "Merge 2 files into main" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm merge", exact: true }).click();
  await expect(dialog).toContainText("Merged into main");
  await expect(page.getByTestId("notification")).toContainText("Selected changes merged into project main");
  await page.keyboard.press("Escape");
  await expect(column(page, "Done").getByRole("article", { name: /LUM-19/ })).toContainText("Merged into main");
});

test("a new task is shared with members and edited from its dialog", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await page.goto(`/projects/${lumen}`);
  await page.getByRole("button", { name: "Add task to In progress" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Task", { exact: true }).fill("Show export progress");
  await dialog.getByLabel("Description").fill("A small progress bar while the CSV builds.");
  await dialog.getByRole("checkbox", { name: /lumen-api/ }).uncheck();
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(page.getByTestId("notification")).toContainText("Task added to the shared board.");
  const card = column(page, "In progress").getByRole("article", { name: /Show export progress/ });
  await expect(card).toContainText("web");
  await card.getByRole("button", { name: "Show export progress" }).click();
  await expect(dialog.getByLabel("Task", { exact: true })).toBeFocused();
  await dialog.getByLabel("Status").selectOption("review");
  await dialog.getByText(/Scope and priority/).click();
  await dialog.getByLabel("Priority").selectOption("high");
  await dialog.getByRole("button", { name: "Save task" }).click();
  await expect(page.getByTestId("notification")).toContainText("Shared task updated.");
  await expect(column(page, "In review").getByRole("article", { name: /Show export progress/ })).toContainText("High");
  await signOut(page, "Pawel");
  await signIn(page, "Sarah");
  await page.goto(`/projects/${lumen}`);
  await expect(column(page, "In review").getByRole("article", { name: /Show export progress/ })).toBeVisible();
});

test("task discussion and attachments are shared with the other member", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await page.goto(`/projects/${lumen}`);
  await page.getByRole("button", { name: "Export a date range as CSV", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Task discussion", { exact: true }).click();
  await dialog.getByLabel("Task comment").fill("The report must include the selected date range.");
  await dialog.getByLabel("Attachment (optional)").setInputFiles({
    name: "example.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("date,event\n2026-09-19,signup"),
  });
  await dialog.getByRole("button", { name: "Post comment" }).click();
  await expect(dialog.getByRole("link", { name: "example.txt" })).toBeVisible();
  await page.keyboard.press("Escape");
  await signOut(page, "Pawel");
  await signIn(page, "Sarah");
  const lum24 = await taskByKey(page, lumen, "LUM-24");
  await page.goto(`/projects/${lumen}?task=${lum24.id}`);
  await expect(dialog).toContainText("The report must include the selected date range.");
  await expect(dialog.getByRole("link", { name: "example.txt" })).toBeVisible();
});

test("requested changes block merge; the author sends that thread to their own agent", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const lum25 = await taskByKey(page, lumen, "LUM-25");
  await share(page, await workspaceId(page, "auth-api"), lum25.id);
  await signOut(page, "Pawel");

  await signIn(page, "Sarah");
  await page.goto(`/projects/${lumen}?task=${lum25.id}`);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("region", { name: "Snapshot from Pawel" })).toBeVisible();
  await expect(dialog).not.toContainText("Auth API");
  await dialog.getByText("Review discussion", { exact: true }).click();
  await dialog.getByLabel("Review comment").fill("Trim whitespace in the email address before submitting.");
  await dialog.getByLabel("Review outcome").selectOption("request");
  await dialog.getByRole("button", { name: "Post review" }).click();
  await expect(dialog).toContainText("Changes requested. Address the open review threads");
  await expect(dialog.getByRole("button", { name: "Merge 1 file into main" })).toBeDisabled();
  await expect(dialog).not.toContainText("Send selected feedback to my agent");
  await page.keyboard.press("Escape");
  await signOut(page, "Sarah");

  await signIn(page, "Pawel");
  await page.goto(`/projects/${lumen}?task=${lum25.id}`);
  await dialog.getByRole("checkbox", { name: "Send this thread to my agent" }).check();
  await dialog.getByRole("button", { name: "Send selected feedback to my agent" }).click();
  await expect(dialog).toContainText("Auth API received 1 review threads and 0 check results.");
  await dialog.getByRole("link", { name: "Open agent feedback" }).click();
  await expect(page).toHaveURL(/\/agents\//);
});

test("a stale snapshot is reconciled privately, and an interrupted merge retries only what remains", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const lum19 = await taskByKey(page, lumen, "LUM-19");
  if (lum19.status !== "done") {
    await page.goto(`/projects/${lumen}?task=${lum19.id}`);
    await page.getByRole("dialog").getByRole("button", { name: "Merge 2 files into main" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Confirm merge", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Merged into main");
  }
  const lum21 = await taskByKey(page, lumen, "LUM-21");
  const emailSignin = await workspaceId(page, "email-signin");
  expect((await share(page, emailSignin, lum21.id)).stale).toBe(true);
  await page.goto(`/projects/${lumen}?task=${lum21.id}`);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Base moved");
  await expect(dialog.getByRole("button", { name: "Merge 3 files into main" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Update in my workspace" }).click();
  await expect(dialog.getByRole("heading", { name: "Reconcile in your workspace" })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Resolution", exact: true }).first()).toBeVisible();
  for (const resolution of await dialog.getByRole("combobox", { name: "Resolution", exact: true }).all()) {
    if (!(await resolution.inputValue())) await resolution.selectOption("incoming");
  }
  await dialog.getByRole("button", { name: "Apply resolution privately" }).click();
  await expect(page).toHaveURL(new RegExp(`/agents/${emailSignin}`));

  const revised = await share(page, emailSignin, lum21.id);
  expect(revised.stale).toBe(false);
  await page.goto(`/projects/${lumen}?task=${lum21.id}`);
  await expect(dialog).toContainText("Version 2");
  await expect(dialog).toContainText("Previous snapshot · version 1");
  await dialog.getByText("Try a merge interruption").click();
  await dialog.getByRole("button", { name: "Interrupt next merge" }).click();
  await expect(dialog.getByRole("button", { name: "Interruption armed" })).toBeVisible();
  await dialog.getByRole("button", { name: "Merge 3 files into main" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm merge", exact: true }).click();
  await expect(dialog).toContainText("Partially merged");
  await expect(dialog.getByLabel("Merge results")).toContainText("Not merged. Retry is available.");
  await dialog.getByRole("button", { name: "Retry remaining repositories" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirm merge", exact: true }).click();
  await expect(dialog.getByRole("region", { name: "Snapshot from Pawel" }).first()).toContainText("Merged into main");
});

test("removing a member revokes access until they accept a new invitation", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const inherited = await sql(
    async (db) => (await db.query("delete from team_members where user_id = $1 returning *", ["user_sarah"])).rows,
  );
  try {
    await page.goto(`/projects/${lumen}`);
    await page.getByRole("button", { name: "4 members" }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByText("sarah@example.com · Project member", { exact: true })
      .locator("../..")
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(dialog).toContainText("Remove Sarah from Lumen?");
    await dialog.getByRole("button", { name: "Remove member" }).click();
    await expect(dialog).not.toContainText("sarah@example.com · Project member");
    await dialog.getByLabel("Invite by email").fill("sarah@example.com");
    await dialog.getByRole("button", { name: "Send invite" }).click();
    await expect(dialog).toContainText("Invited · not yet accepted");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("button", { name: "3 members" })).toBeVisible();
    await signOut(page, "Pawel");

    await signIn(page, "Sarah");
    await page.goto(`/projects/${lumen}`);
    await expect(page.getByRole("heading", { name: "Project unavailable" })).toBeVisible();
    const [invitation] = await api<Array<{ id: string; projectName: string }>>(page, "GET", "/v1/invitations");
    expect(invitation?.projectName).toBe("Lumen");
    await api(page, "POST", `/v1/invitations/${invitation!.id}/respond`, { accept: true });
    await page.goto(`/projects/${lumen}`);
    await expect(page.getByRole("region", { name: "Project Kanban board" })).toBeVisible();
    await expect(page.getByRole("button", { name: "4 members" })).toBeVisible();
  } finally {
    await sql(async (db) => {
      for (const member of inherited)
        await db.query(
          "insert into team_members (account_id, team_id, user_id) values ($1, $2, $3) on conflict do nothing",
          [member.account_id, member.team_id, member.user_id],
        );
    });
  }
});

test("the board fits a phone, and the task opens as a sheet", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "lumen")}`);
  await expect(page.getByRole("navigation", { name: "Project views" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Export a date range as CSV", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("Task", { exact: true })).toBeVisible();
});
