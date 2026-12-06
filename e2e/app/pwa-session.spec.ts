import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { database } from "./keys-fixture.ts";
import { projectId, signIn, workspaceId } from "./helpers.ts";

const directory = `${process.env.PWA_REFINE_SHOTS_DIR ?? "/tmp/veltic-ui/pwa-refine"}/session`;
test.use({ viewport: { width: 393, height: 852 } });

async function capture(page: Page, name: string) {
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `${directory}/${name}.png`, animations: "disabled" });
}

async function unfussyTitle(page: Page, name: string) {
  const heading = page.getByRole("heading", { level: 1, name, exact: true });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveAttribute("tabindex", "-1");
  await expect(heading).toHaveCSS("outline-style", "none");
}

test("a real phone cookie can use every companion screen and action", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page, "Pawel");
  const seedId = await workspaceId(page, "csv-import");
  const runningSeedId = await workspaceId(page, "email-signin");
  const pid = await projectId(page, "kava");
  const waitingId = randomUUID(),
    agentId = randomUUID(),
    taskId = randomUUID();
  const prefs = await database(async (client) => {
    const original = (await client.query("select prefs from user_prefs where user_id='user_pawel'")).rows[0]?.prefs;
    await client.query("delete from signin_rate_limits where key like 'device-code:%'");
    for (const [id, source, name, status] of [
      [waitingId, seedId, "PWA question", "waiting"],
      [agentId, runningSeedId, "PWA agent", "running"],
    ]) {
      const seed = (await client.query("select * from agent_workspaces where id=$1", [source])).rows[0];
      const body = {
        ...seed.body,
        engine: "mock",
        work: undefined,
        live: undefined,
        workflow: undefined,
        product: undefined,
        fileManifest: undefined,
        fileOrder: undefined,
        fileStorageVersion: undefined,
        files: {
          ...seed.body.files,
          [seed.body.repos[0]]: {
            ...seed.body.files?.[seed.body.repos[0]],
            "pwa-session-note.txt": "A private change owned by this phone session test.\n",
          },
        },
        collaborators: [],
        progress: "Ready for your next request",
      };
      await client.query(
        "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [id, seed.account_id, seed.project_id, seed.owner_user_id, `pwa-${id}`, name, status, seed.model, body],
      );
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) select account_id,$1,owner_user_id,seq,kind,text,data from agent_events where workspace_id=$2",
        [id, source],
      );
    }
    await client.query(
      "insert into tasks (id,account_id,project_id,key,title,description,status,assignee_user_id,repos) select $1,account_id,project_id,$2,'PWA task','Add a small loading state.','todo',assignee_user_id,repos from tasks where project_id=$3 limit 1",
      [taskId, `PW-${taskId.slice(0, 6)}`, pid],
    );
    return original;
  });
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 393, height: 852 },
    hasTouch: true,
  });
  const phone = await context.newPage();
  const failures: string[] = [];
  const responses: Promise<void>[] = [];
  const used = new Set<string>();
  let authenticated = false;
  phone.on("response", (response) => {
    const pathname = new URL(response.url()).pathname;
    if (pathname === "/api/auth/device/session" && response.ok()) authenticated = true;
    if (!authenticated || !pathname.startsWith("/trpc/")) return;
    responses.push(
      (async () => {
        const procedures = new URL(response.url()).pathname.split("/").at(-1)!;
        procedures.split(",").forEach((name) => used.add(name));
        if (!response.ok()) failures.push(`${procedures}: HTTP ${response.status()}`);
        try {
          const body = await response.json();
          for (const item of Array.isArray(body) ? body : [body])
            if (item.error) failures.push(`${procedures}: ${JSON.stringify(item.error)}`);
        } catch (error) {
          failures.push(`${procedures}: unreadable response: ${String(error)}`);
        }
      })(),
    );
  });
  phone.on("requestfailed", (request) => {
    if (new URL(request.url()).pathname.startsWith("/trpc/") && !request.failure()?.errorText.includes("ERR_ABORTED"))
      failures.push(`${request.url()}: ${request.failure()?.errorText}`);
  });
  const clean = async () => {
    await expect(phone.getByText("Open Veltic on a computer to use this.", { exact: false })).toHaveCount(0);
    await Promise.all(responses);
    expect(failures).toEqual([]);
  };
  const nav = phone.getByRole("navigation", { name: "Phone navigation" });
  try {
    await phone.goto("/sign-in?standalone=1");
    await expect(phone.getByLabel("Sign-in code", { exact: true })).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    for (const theme of ["light", "dark"] as const) {
      await phone.emulateMedia({ colorScheme: theme });
      await phone.evaluate((value) => {
        localStorage.setItem("veltic.appearance.v1", JSON.stringify({ theme: value }));
        document.documentElement.dataset.theme = value;
      }, theme);
      await capture(phone, `code-sign-in-${theme}`);
    }
    const code = await phone.getByLabel("Sign-in code", { exact: true }).innerText();
    await page.goto(`/device?user_code=${code}`);
    await page.getByRole("checkbox", { name: "My phone shows this code", exact: true }).check();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(phone).toHaveURL(/\/m$/);
    expect((await context.cookies()).some((cookie) => cookie.httpOnly && cookie.sameSite === "Lax")).toBe(true);
    const identity = await (await phone.request.get("/v1/me")).json();
    expect(identity.phoneOnly).toBe(true);
    await unfussyTitle(phone, "Home");
    await clean();
    const question = phone.getByRole("article", { name: "Question: PWA question" });
    await question.getByRole("button", { name: "Ignore unknown columns", exact: true }).click();
    await expect(phone.getByTestId("notification")).toContainText("Answer sent.");
    expect(
      Object.values((await (await phone.request.get(`/v1/workspaces/${waitingId}`)).json()).body.answered),
    ).toContain("Ignore unknown columns");
    await clean();

    await nav.getByRole("link", { name: "Agents", exact: true }).click();
    await unfussyTitle(phone, "Agents");
    await phone.getByRole("article", { name: "PWA agent", exact: true }).getByRole("link").first().click();
    await unfussyTitle(phone, "PWA agent");
    await expect(nav).toHaveCount(0);
    await expect(phone.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    const composer = phone.getByRole("textbox", { name: "Message PWA agent" });
    await composer.fill("Add a loading indicator from the phone");
    await expect(phone.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await phone.getByRole("button", { name: "Send", exact: true }).click();
    await expect(composer).toHaveValue("");
    await expect(phone.getByRole("log", { name: "Agent conversation" })).toContainText(
      "Add a loading indicator from the phone",
    );
    for (const segment of ["Changes", "Preview", "Progress"]) {
      await phone.getByRole("tab", { name: segment, exact: true }).click();
      await expect(phone.getByRole("tab", { name: segment, exact: true })).toHaveAttribute("aria-selected", "true");
      if (segment === "Changes") await expect(phone.getByRole("region", { name: "Changed files" })).toBeVisible();
      if (segment === "Preview") await expect(phone.getByTitle("App preview")).toBeVisible();
      await clean();
    }
    await phone.getByRole("link", { name: "Back", exact: true }).click();
    await expect(nav).toBeVisible();
    await nav.getByRole("link", { name: "Projects", exact: true }).click();
    await unfussyTitle(phone, "Projects");
    await phone.getByRole("link", { name: /Kava/ }).click();
    await unfussyTitle(phone, "Kava");
    await expect(nav).toHaveCount(0);
    const doing = phone.getByRole("tab", { name: /^In progress/ });
    await doing.tap();
    await expect(doing).toHaveCSS("outline-style", "none");
    await phone.keyboard.press("ArrowLeft");
    await expect(phone.getByRole("tab", { name: /^To do/ })).toHaveCSS("outline-style", "solid");
    await phone.getByRole("tab", { name: /^To do/ }).tap();
    await phone.getByRole("button", { name: /PWA task/ }).click();
    const task = phone.getByRole("dialog");
    await expect(task).toContainText("Add a small loading state.");
    await task.getByLabel("Move to", { exact: true }).selectOption("doing");
    await expect(task.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
    expect((await (await phone.request.get(`/v1/tasks/${taskId}`)).json()).task.status).toBe("doing");
    await task.getByRole("button", { name: "Start my agent on this" }).click();
    const start = phone.getByRole("dialog", { name: "Start an agent", exact: true });
    await expect(start.getByLabel("What should it work on?")).toHaveValue("PWA task\n\nAdd a small loading state.");
    await expect(start.getByRole("button", { name: "Start agent", exact: true })).toBeEnabled();
    await start.getByRole("button", { name: /^Model / }).click();
    await expect(phone.getByRole("dialog", { name: "Choose a model" })).toBeVisible();
    await phone.keyboard.press("Escape");
    await clean();
    await phone.keyboard.press("Escape");
    // Closing Start restores the task sheet in its URL.
    if (await phone.getByRole("dialog").isVisible()) await phone.keyboard.press("Escape");
    await phone.getByRole("link", { name: "Back", exact: true }).click();
    await expect(nav).toBeVisible();
    await nav.getByRole("button", { name: "Ask or start" }).click();
    const opening = phone.getByRole("dialog", { name: "Ask or start", exact: true });
    await opening.getByRole("textbox", { name: "Ask Veltic", exact: true }).fill("What needs me?");
    await opening.getByRole("button", { name: "Open Ask" }).click();
    const ask = phone.getByRole("dialog", { name: "Ask Veltic", exact: true });
    await expect(ask.getByRole("log")).toContainText(/needs? you/);
    await clean();
    await phone.keyboard.press("Escape");
    await nav.getByRole("link", { name: "You", exact: true }).click();
    await unfussyTitle(phone, "You");
    await expect(phone.getByRole("region", { name: "Signed-in devices" })).toContainText("This phone");
    const completion = phone
      .getByRole("region", { name: "Notifications", exact: true })
      .getByRole("switch", { name: "Work completes", exact: true });
    const originalCompletion = await completion.isChecked();
    for (let toggle = 0; toggle < 2; toggle++) {
      const saved = phone.waitForResponse(
        (response) =>
          response.url().includes("deskDelivery.updatePreferences") && response.request().method() === "POST",
      );
      await completion.click();
      expect((await saved).ok()).toBe(true);
      await expect(completion).toBeEnabled();
    }
    expect(await completion.isChecked()).toBe(originalCompletion);
    await clean();
    const layout = phone.getByRole("region", { name: "Home layout", exact: true });
    await layout.getByRole("switch", { name: "Working now", exact: true }).uncheck();
    await nav.getByRole("link", { name: "Home", exact: true }).click();
    await expect(phone.getByRole("region", { name: "Working now", exact: true })).toHaveCount(0);
    await nav.getByRole("link", { name: "You", exact: true }).click();
    await layout.getByRole("switch", { name: "Working now", exact: true }).check();
    for (const theme of ["light", "dark"] as const) {
      const saved = phone.waitForResponse(
        (response) => response.url().includes("account.updatePrefs") && response.request().method() === "POST",
      );
      await phone
        .getByRole("group", { name: "Theme", exact: true })
        .getByRole("button", { name: theme === "light" ? "Light" : "Dark", exact: true })
        .click();
      expect((await saved).ok()).toBe(true);
      await clean();
      for (const [title, surface] of [
        ["Home", "home"],
        ["Projects", "projects"],
        ["You", "you"],
      ]) {
        await nav.getByRole("link", { name: title!, exact: true }).click();
        await unfussyTitle(phone, title!);
        await expect(phone.getByRole("status", { name: "Loading", exact: true })).toHaveCount(0);
        await capture(phone, `${surface}-${theme}`);
        await clean();
      }
      await nav.getByRole("link", { name: "Projects", exact: true }).click();
      await phone.getByRole("link", { name: /Kava/ }).click();
      await phone.getByRole("tab", { name: /^In progress/ }).tap();
      await phone.getByRole("button", { name: /PWA task/ }).click();
      await expect(phone.getByRole("dialog")).toContainText("PWA task");
      await capture(phone, `board-task-${theme}`);
      await clean();
      await phone.keyboard.press("Escape");
      await phone.getByRole("link", { name: "Back", exact: true }).click();
      await expect(nav).toBeVisible();
      await page.goto(`/icons/launch-390x844@3x-${theme}.png`);
      await capture(page, `launch-${theme}`);
      await nav.getByRole("link", { name: "You", exact: true }).click();
      await expect(phone.getByRole("region", { name: "Signed-in devices" })).toContainText("This phone");
      await clean();
    }
    await phone.goto("/settings/personal/sessions");
    await expect(phone).toHaveURL(/\/m$/);
    await clean();
    for (const operation of [
      "agents.get",
      "agents.events",
      "agents.changes",
      "agents.livePreview",
      "agents.answer",
      "agents.send",
      "board.moveTask",
      "hosts.list",
      "deskDelivery.preferences",
      "deskDelivery.updatePreferences",
      "account.updatePrefs",
      "sessions.list",
    ])
      expect(used.has(operation), `${operation} was exercised`).toBe(true);
  } finally {
    await context.close();
    await database(async (client) => {
      await client.query("delete from agent_workspaces where id=any($1::uuid[])", [[waitingId, agentId]]);
      await client.query("delete from tasks where id=$1", [taskId]);
      if (prefs)
        await client.query("update user_prefs set prefs=$1,revision=revision+1 where user_id='user_pawel'", [prefs]);
    });
  }
});
