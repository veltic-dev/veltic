import { expect, test, type Page } from "@playwright/test";
import { projectId, signIn } from "./helpers.ts";

/* Repositories, simulated GitHub sync and your private app environment. Flows that change
   shared state use Pawel's own projects (BugNest, Aldera), so the shared Lumen board and its
   repositories stay as seeded for other specs. */
async function repoId(page: Page, project: string, slug: string) {
  return page.evaluate(
    async ({ project, slug }) => {
      const projects = await (await fetch("/v1/projects")).json();
      const id = projects.find((p: { slug: string }) => p.slug === project).id;
      const repos = await (await fetch(`/v1/projects/${id}/repositories`)).json();
      return repos.find((r: { slug: string }) => r.slug === slug).id as string;
    },
    { project, slug },
  );
}
const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const toast = (page: Page) => page.getByTestId("notification");

test("the repositories list shows each repository's branch, revision and GitHub sync", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "lumen")}/repositories`);
  await expect(page.getByRole("heading", { name: "Repositories", level: 1 })).toBeVisible();
  await expect(page.getByText("2 repositories hosted in Veltic · shared with project members")).toBeVisible();
  const web = page.getByRole("article", { name: "lumen-web" });
  await expect(web.getByText(/^main [0-9a-f]{7}$/)).toBeVisible();
  await expect(web).toContainText("Larkspur/lumen-web");
  await expect(web).toContainText(/\d+ commits to sync/);
  await expect(web.getByRole("button", { name: "GitHub sync" })).toBeVisible();
  const api = page.getByRole("article", { name: "lumen-api" });
  await expect(api).toContainText("GitHub not connected");
  await api.getByRole("link", { name: "Open files" }).click();

  await expect(page.getByRole("heading", { name: "lumen-api", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Open src/server.ts", exact: true }).click();
  await expect(page.getByRole("region", { name: "File viewer" })).toContainText("src/server.ts");
  await page.getByRole("button", { name: "Open AGENTS.md" }).click();
  await expect(page.getByRole("region", { name: "File viewer" })).toContainText(
    "Add a route test for every new endpoint.",
  );
  await expect(page.getByLabel("Workspace status")).toContainText("GitHub not connected");
});

test("a repository opens on the file in its URL", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/repositories/${await repoId(page, "lumen", "lumen-web")}?file=AGENTS.md`);
  await expect(page.getByRole("region", { name: "File viewer" })).toContainText("Agent instructions for lumen-web");
});

test("connecting GitHub syncs the published branch, and a disconnect can be undone", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "bugnest")}/repositories`);
  const row = page.getByRole("article", { name: "bugnest-web" });
  await row.getByRole("button", { name: "Connect GitHub" }).click();
  const sync = dialog(page, "bugnest-web · GitHub");
  await sync.getByRole("textbox", { name: "GitHub repository" }).fill("Larkspur/bugnest-web");
  await sync.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(toast(page)).toContainText("Syncing published main…");
  await expect(sync).toContainText("Up to date. Private workspaces and unshared branches are excluded.");
  await expect(row).toContainText("Larkspur/bugnest-web");

  await sync.getByRole("button", { name: "Disconnect" }).click();
  await expect(sync).toBeHidden();
  await expect(toast(page)).toContainText("GitHub disconnected. Veltic repository retained.");
  await expect(row).toContainText("GitHub not connected");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("GitHub connection restored.");
  await expect(row).toContainText("Larkspur/bugnest-web");
  await expect(row).toContainText("Up to date");
});

test("a diverged GitHub branch blocks sync until it's reconciled in a private workspace", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/repositories/${await repoId(page, "aldera", "aldera-web")}`);
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  const sync = dialog(page, "aldera-web · GitHub");
  await sync.getByRole("textbox", { name: "GitHub repository" }).fill("Larkspur/aldera-web");
  await sync.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(sync).toContainText("Up to date.");
  await sync.getByRole("button", { name: "Check for changes" }).click();
  await expect(sync.getByRole("status")).toContainText("No new commits on GitHub as of");
  await sync.getByText("Try a diverged GitHub branch").click();
  await sync.getByRole("button", { name: "Simulate incoming changes" }).click();
  await expect(sync).toContainText("The remote has new commits.");
  await expect(sync.getByRole("button", { name: "Sync main" })).toBeDisabled();
  await expect(page.getByLabel("Workspace status")).toContainText("Remote has changes");
  await sync.getByRole("button", { name: "Reconcile in my workspace" }).click();
  const reconcile = dialog(page, "Reconcile in your workspace");
  await expect(reconcile.getByRole("button", { name: "Apply resolution privately" })).toBeVisible();
});

test("importing from GitHub copies the repository into Veltic with simulated progress", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "bugnest")}/repositories`);
  await page.getByRole("button", { name: "Add repository" }).click();
  const add = dialog(page, "Add repository");
  await add.getByText("Import from GitHub").click();
  await add.getByRole("textbox", { name: "GitHub repository" }).fill("https://github.com/acme/storefront");
  await page.getByRole("button", { name: "Import repositories", exact: true }).click();

  await expect(add).toBeHidden();
  const imported = page.getByRole("article", { name: "storefront", exact: true });
  await expect(imported).toContainText("acme/storefront");
  await expect(imported).toContainText("Up to date", { timeout: 20_000 });
  await imported.getByRole("link", { name: "Open files", exact: true }).click();
  await expect(page.getByRole("heading", { name: "storefront", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "File viewer" })).toContainText("Imported from acme/storefront");
  await expect(page.getByLabel("Workspace status")).toContainText("Up to date");
});

test("a new repository refuses a name already used in the project", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "bugnest")}/repositories`);
  await page.getByRole("button", { name: "Add repository" }).click();
  await dialog(page, "Add repository").getByRole("textbox", { name: "Repository name" }).fill("bugnest");
  await page.getByRole("button", { name: "Create repository" }).click();
  await expect(toast(page)).toContainText("A repository with that name already exists in this project.");
  await expect(dialog(page, "Add repository")).toBeVisible();
});

test("a repository with sample source walks its app setup from missing configuration to ready", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "bugnest")}/repositories`);
  await page.getByRole("button", { name: "Add repository" }).click();
  const add = dialog(page, "Add repository");
  await add.getByRole("textbox", { name: "Repository name" }).fill("checkout");
  await add.getByText("App setup (optional)").click();
  await add.getByRole("combobox", { name: "Sample source" }).selectOption("imported");
  await page.getByRole("button", { name: "Create repository" }).click();

  const setup = dialog(page, "Configure app");
  await expect(setup).toContainText("Setup in progress");
  await expect(setup).toContainText("Missing MAIL_API_KEY");
  await setup.getByRole("button", { name: "Use sample value" }).click();
  await setup.getByRole("button", { name: "Prepare demo database" }).click();
  await expect(setup).toContainText("Database prepared");
  await setup.getByRole("button", { name: "Retry setup" }).click();
  await expect(setup).toContainText("Build failed");
  await expect(setup).toContainText('ERR_PNPM_NO_SCRIPT: Missing script "build"');
  let releaseBuild!: () => void;
  const buildResponse = new Promise<void>((resolve) => {
    releaseBuild = resolve;
  });
  await page.route(
    (url) => url.pathname.includes("repos.resolveSetupStep"),
    async (route) => {
      const response = await route.fetch();
      await buildResponse;
      await route.fulfill({ response });
    },
  );
  try {
    await setup.getByRole("button", { name: "Add demo build script" }).click();
    await expect(setup.getByRole("button", { name: "Retry setup" })).toBeDisabled();
  } finally {
    releaseBuild();
  }
  await setup.getByRole("button", { name: "Retry setup" }).click();
  await expect(setup).toContainText("Build passed · app services ready");
  await expect(setup.getByRole("button", { name: "Start app workspace" })).toBeVisible();
  await setup.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByText("App setup needs attention")).toBeHidden();
  await page.unrouteAll({ behavior: "wait" });
});

test("configuring an app without a repository yet creates a starter and opens its setup", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "bugnest")}/repositories?do=configure`);
  const choose = dialog(page, "Choose an app repository");
  await expect(choose.getByRole("button", { name: /bugnest-web/ })).toBeVisible();
  await choose.getByRole("button", { name: "Create starter" }).click();
  const starter = dialog(page, "Create a starter app");
  await starter.getByRole("textbox", { name: "Repository name" }).fill("landing");
  await starter.getByRole("combobox", { name: "Starter" }).selectOption("static");
  await starter.getByRole("button", { name: "Create starter" }).click();

  await expect(page.getByRole("heading", { name: "landing", level: 1 })).toBeVisible();
  const setup = dialog(page, "Configure app");
  await expect(setup).toContainText("Setup in progress");
  await expect(setup).not.toContainText("Postgres");
  await setup.getByRole("button", { name: "Retry setup" }).click();
  await expect(setup).toContainText("Ready");
});

test("your app setup stays private to you", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumenWeb = await repoId(page, "lumen", "lumen-web");
  await page.goto(`/repositories/${lumenWeb}`);
  await page.getByRole("button", { name: "Configure app" }).click();
  const setup = dialog(page, "Configure app");
  await setup.getByRole("button", { name: "Inspect setup" }).click();
  await expect(setup).toContainText("Setup in progress");
  await setup.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByText("App setup needs attention")).toBeVisible();

  await page.getByRole("button", { name: /Account menu for Pawel/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await signIn(page, "Sarah");
  await page.goto(`/repositories/${lumenWeb}`);
  await expect(page.getByRole("heading", { name: "lumen-web", level: 1 })).toBeVisible();
  await expect(page.getByText("App setup needs attention")).toBeHidden();
  await page.getByRole("button", { name: "Configure app" }).click();
  await expect(dialog(page, "Configure app")).toContainText("Detected");
});

test("a connected sample account brings its guide to your agent and its issue onto the shared board", async ({
  page,
}) => {
  await signIn(page, "Pawel");
  const aldera = await projectId(page, "aldera");
  await page.goto(`/projects/${aldera}/repositories?do=connections`);
  const connections = dialog(page, "Project connections");
  await expect(connections).toContainText("Not connected");
  await connections.getByRole("combobox", { name: "Read access" }).selectOption("issues-docs");
  await connections.getByRole("button", { name: "Connect demo account" }).click();
  await expect(connections).toContainText("Connected");
  await expect(toast(page)).toContainText("Demo connection updated for the selected repository.");
  await connections.getByRole("button", { name: "Read guide" }).click();
  const guide = dialog(page, "Analytics integration guide");
  await expect(guide).toContainText("Keep filters in the URL");
  await expect(guide.getByRole("combobox", { name: "Send context to" })).toContainText("Review navigation");
  await guide.getByRole("button", { name: "Back" }).click();
  await dialog(page, "Project connections").getByRole("button", { name: "Read guide" }).click();
  await dialog(page, "Analytics integration guide").getByRole("button", { name: "Send guide to agent" }).click();
  await expect(page).toHaveURL(/\/agents\/[0-9a-f-]{36}$/);

  await page.goto(`/projects/${aldera}/repositories?do=connections`);
  await dialog(page, "Project connections").getByRole("button", { name: "Import issue" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${aldera}\\?task=`));
  await expect(toast(page)).toContainText("Sample issue imported into the shared board.");
});

test("your usage lists only your workspaces, with an idle policy for each", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "aldera")}/repositories?do=usage`);
  const usage = dialog(page, "Account usage");
  await expect(usage).toContainText("Your usage across 5 projects.");
  await expect(usage).toContainText("$8.71");
  const estimates = usage.getByRole("list", { name: "Your infrastructure estimates" });
  await expect(estimates.getByRole("listitem")).toHaveCount(6);
  await expect(estimates).not.toContainText("Webhook signatures");
  await usage.getByRole("button", { name: "Idle policy for Review navigation" }).click();

  const policy = dialog(page, "Environment and idle policy");
  await expect(policy).toContainText("Execution target: Veltic Cloud");
  await policy.getByRole("combobox", { name: "When this workspace is idle" }).selectOption("30");
  await policy.getByRole("button", { name: "Save idle policy" }).click();
  await expect(toast(page)).toContainText("Idle policy saved.");
  await policy.getByRole("button", { name: "Simulate idle timeout" }).click();
  await expect(policy.getByRole("status")).toContainText("Agent is active. Idle shutdown skipped");
});

test("export downloads the published revision as a tar archive", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/repositories/${await repoId(page, "lumen", "lumen-web")}`);
  await page.getByRole("button", { name: "Export code" }).click();
  const exporter = dialog(page, "Export published code");
  await expect(exporter.getByRole("combobox", { name: "Repository" })).toHaveValue(
    await repoId(page, "lumen", "lumen-web"),
  );
  const download = page.waitForEvent("download");
  await exporter.getByRole("button", { name: "Download source archive" }).click();
  const fileName = (await download).suggestedFilename();
  expect(fileName).toMatch(/^lumen-web-[0-9a-f]{40}\.tar$/);
  const sha = fileName.slice("lumen-web-".length, -".tar".length);
  await expect(toast(page)).toContainText(`Downloaded published lumen-web at ${sha.slice(0, 7)}.`);
});

test("Sarah can't open a repository in a project she isn't in", async ({ page }) => {
  await signIn(page, "Pawel");
  const ferrymanCore = await repoId(page, "ferryman", "ferryman-core");
  await page.getByRole("button", { name: /Account menu for Pawel/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await signIn(page, "Sarah");
  await page.goto(`/repositories/${ferrymanCore}`);
  await expect(page.getByRole("heading", { name: "Repository unavailable" })).toBeVisible();
});
