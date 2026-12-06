import { expect, test } from "@playwright/test";
import { projectId, signIn, revealSettingsDetail } from "./helpers.ts";
import { database } from "./keys-fixture.ts";

/* The repository a test adds to Kava is removed afterwards: its shared app setup would
   otherwise join every Kava agent another spec starts. */
const createdRepositories: string[] = [];
test.afterEach(async () => {
  await database(async (client) => {
    for (const id of createdRepositories.splice(0)) await client.query("delete from repositories where id=$1", [id]);
  });
});

test("live app setup saves named processes, keeps ports, and shares only on explicit choice", async ({ page }) => {
  await signIn(page, "Pawel");
  const project = await projectId(page, "kava");
  const repo = await page.evaluate(async (projectId) => {
    const response = await fetch(`/v1/projects/${projectId}/repositories`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({ source: "new", name: `setup-${Date.now()}` }),
    });
    return response.json();
  }, project);
  createdRepositories.push(repo.id);
  await page.route(
    (url) =>
      url.pathname.startsWith("/trpc/") &&
      (url.pathname.includes("repos.appSetup") || url.pathname.includes("repos.saveStartupCommands")),
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const entry of Array.isArray(body) ? body : [body]) {
        const setup = entry.result?.data;
        if (setup?.repoId === repo.id && "installCommand" in setup) {
          setup.live = true;
          if (!setup.processes.length)
            setup.processes = [{ name: "web", command: "pnpm dev", cwd: "apps/web", port: 12000, readinessPath: "/" }];
        }
      }
      await route.fulfill({ response, json: body });
    },
  );
  await page.goto(`/repositories/${repo.id}?setup=1`);
  const dialog = page.getByRole("dialog", { name: "Configure app" });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText("Local setup simulation");
  await dialog.getByLabel("Install command", { exact: true }).fill("pnpm install --frozen-lockfile");
  await dialog
    .getByRole("group", { name: "App process 1", exact: true })
    .getByLabel("Start command")
    .fill("pnpm dev:web");
  await dialog.getByRole("button", { name: "Add process" }).click();
  const api = dialog.getByRole("group", { name: "App process 2", exact: true });
  await api.getByLabel("Process name").fill("api");
  await api.getByLabel("Start command").fill("pnpm dev:api");
  await api.getByLabel("Directory inside repository").fill("apps/api");
  await api.getByLabel("Port", { exact: true }).fill("12001");
  await dialog.getByLabel("Check commands, one per line").fill("pnpm typecheck\npnpm lint\npnpm test");
  await dialog.getByRole("button", { name: "Save app setup", exact: true }).click();
  await expect(page.getByTestId("notification").filter({ hasText: "App setup saved." })).toBeVisible();
  await expect(
    dialog.getByRole("group", { name: "App process 2", exact: true }).getByLabel("Port", { exact: true }),
  ).toHaveValue("12001");
  await expect(dialog.getByRole("checkbox", { name: "Share these commands as the project default" })).not.toBeChecked();
  await dialog.getByText(repo.name, { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/tmp/flow-app-setup.png", fullPage: true });
  await dialog.getByRole("checkbox", { name: "Share these commands as the project default" }).check();
  await dialog.getByRole("button", { name: "Save app setup", exact: true }).click();
  await expect(dialog).toContainText("A project default is available.");
  const saved = await page.evaluate(
    async (repoId) => await (await fetch(`/v1/repositories/${repoId}/app-setup`)).json(),
    repo.id,
  );
  expect(saved.processes.map((p: { port: number }) => p.port)).toEqual([12000, 12001]);
  expect(saved.checks).toEqual(["pnpm typecheck", "pnpm lint", "pnpm test"]);
  expect(saved.shared).toBe(true);
  await dialog.getByRole("checkbox", { name: "Done when", exact: true }).check();
  await expect(dialog.getByRole("checkbox", { name: "Require all command checks", exact: false })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Save app setup", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: "Done when", exact: true })).toBeChecked();
  await expect
    .poll(async () => {
      const policy = await (await page.request.get(`/v1/repositories/${repo.id}/app-setup`)).json();
      return policy.requiredChecks;
    })
    .toEqual(expect.arrayContaining(["rubric.grade"]));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Start app workspace", exact: true })).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: "/tmp/flow-app-setup-mobile.png", fullPage: true });
  await page.unrouteAll({ behavior: "wait" });
  await dialog.getByRole("link", { name: "Open your Secrets", exact: true }).click();
  await revealSettingsDetail(page);
  await expect(page.getByRole("dialog").getByRole("region", { name: "Secrets", exact: true })).toBeVisible();
});

test("an undeclared review check opens Configure app at the check commands", async ({ page, request }) => {
  const { reviewFromSarah } = await import("./helpers.ts");
  await reviewFromSarah(request);
  await signIn(page, "Pawel");
  const project = await projectId(page, "lumen");
  const tasks: Array<{ id: string; key: string }> = await (
    await page.request.get(`/v1/projects/${project}/tasks`)
  ).json();
  const repos: Array<{ id: string; slug: string }> = await (
    await page.request.get(`/v1/projects/${project}/repositories`)
  ).json();
  const repo = repos.find((row) => row.slug === "lumen-api")!;
  await page.route(
    (url) =>
      url.pathname.startsWith("/trpc/") &&
      (url.pathname.includes("board.getTask") || url.pathname.includes("repos.appSetup")),
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const entry of Array.isArray(body) ? body : [body]) {
        const data = entry.result?.data;
        if (data?.reviews)
          for (const review of data.reviews) {
            review.checks = [];
            review.missingChecks = [{ repoId: repo.id, slug: repo.slug }];
            review.blocked = "Add a required check in Configure app before merging.";
          }
        if (data?.repoId === repo.id && "installCommand" in data) data.live = true;
      }
      await route.fulfill({ response, json: body });
    },
  );
  await page.goto(`/projects/${project}?task=${tasks.find((row) => row.key === "LUM-22")!.id}`);
  const review = page.getByRole("dialog", { name: "LUM-22", exact: true });
  await expect(review).toContainText("No checks yet");
  await expect(review.getByRole("button", { name: /Merge .* into main/ })).toBeDisabled();
  await review.getByRole("button", { name: "Add a check", exact: true }).click();
  const setup = page.getByRole("dialog", { name: "Configure app", exact: true });
  await expect(setup.getByLabel("Check commands, one per line")).toBeFocused();
  await page.screenshot({ path: "/tmp/hosted-add-review-check.png" });
});
