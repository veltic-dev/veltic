import { setThemeInstant } from "./helpers.ts";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { Terminal } from "@veltic/shared";
import { signIn, workspaceId } from "./helpers.ts";
import { database, keysFixture, removeKeysFixtures } from "./keys-fixture.ts";

const directory = "/tmp/veltic-ui/polish-pass/workspace-simplify";
const created: string[] = [];
const createdRepositories: string[] = [];
const services: Terminal[] = [
  {
    id: "app-mockups",
    repo: "siftly",
    name: "mockups",
    port: 4180,
    status: "running",
    service: "web",
    command: "pnpm dev",
    lines: [],
    recommended: true,
  },
  {
    id: "app-site",
    repo: "siftly-web",
    name: "site",
    port: 4005,
    status: "running",
    service: "web",
    command: "pnpm dev",
    lines: [],
  },
  {
    id: "app-api",
    repo: "siftly-api",
    name: "api",
    port: 4000,
    status: "stopped",
    service: "api",
    command: "pnpm dev",
    lines: [],
  },
];
async function fixture(page: Page) {
  await signIn(page, "Pawel");
  const seedId = await workspaceId(page, "email-signin");
  const id = randomUUID();
  created.push(id);
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    const body = {
      ...seed.body,
      engine: "mock",
      product: undefined,
      live: undefined,
      question: undefined,
      work: undefined,
      workflow: undefined,
      collaborators: [],
      repos: ["siftly", "siftly-web", "siftly-api", "unconfigured"],
      terminals: services,
      progress: "Ready for your next request",
    };
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,'Siftly workspace','done',$6,$7)",
      [id, seed.account_id, seed.project_id, seed.owner_user_id, `workspace-simplify-${id}`, seed.model, body],
    );
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,1,'agent','The mockups and site are ready to preview. The API is not running.','{}')",
      [seed.account_id, id, seed.owner_user_id],
    );
  });
  await page.goto(`/agents/${id}`);
  await expect(page.getByRole("heading", { name: "Siftly workspace", level: 1 })).toBeVisible();
  return id;
}
async function capture(page: Page, surface: string, panel: "Chat" | "Preview", prepare?: () => Promise<void>) {
  await mkdir(directory, { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await setThemeInstant(page, theme);
      if (width === 390) await page.getByRole("tab", { name: panel, exact: true }).first().click();
      if (prepare) await prepare();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `${directory}/${surface}-${width}-${theme}.png`, animations: "disabled" });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
}
const chips = (page: Page) => page.getByRole("radiogroup", { name: "Preview services" });
const mockups = (page: Page) => chips(page).getByRole("radio", { name: /siftly · mockups, running/ });
const site = (page: Page) => chips(page).getByRole("radio", { name: /siftly-web · site, running/ });
const openMenu = async (page: Page) => {
  const menu = page.getByRole("menu", { name: "Open a service" });
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open a service", exact: true }).first().click();
  await expect(menu).toBeVisible();
  return menu;
};
test.afterEach(async () => {
  await database(async (client) => {
    for (const id of createdRepositories.splice(0)) await client.query("delete from repositories where id=$1", [id]);
    for (const id of created.splice(0)) await client.query("delete from agent_workspaces where id=$1", [id]);
  });
  await removeKeysFixtures();
});

test("composer infers work mode and sends no per-message mode", async ({ page }) => {
  await fixture(page);
  await expect(page.getByRole("combobox", { name: "Agent mode" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Context", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Attach image" })).toBeVisible();
  await capture(page, "composer", "Chat");
  await page.getByRole("textbox", { name: "Message Siftly workspace" }).fill("Explain the current workspace");
  const sent = page.waitForRequest((request) => request.method() === "POST" && request.url().includes("agents.send"));
  await page.getByRole("button", { name: "Send message" }).click();
  expect((await sent).postData()).not.toContain('"mode"');
});

test("closing preview chips selects and focuses neighbours, persists, and leaves processes running", async ({
  page,
}) => {
  const id = await fixture(page);
  await expect(mockups(page)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("button", { name: /keys missing.*Open keys/ })).toHaveCount(0);
  await capture(page, "chips-close", "Preview", async () => {
    if ((page.viewportSize()?.width ?? 0) > 760) await mockups(page).hover();
    await expect(page.getByRole("button", { name: "Close siftly · mockups", exact: true })).toHaveCSS("opacity", "1");
  });
  await page.getByRole("button", { name: "Close siftly · mockups", exact: true }).click();
  await expect(mockups(page)).toHaveCount(0);
  await expect(site(page)).toHaveAttribute("aria-checked", "true");
  await expect(site(page)).toBeFocused();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("veltic.mvp.layouts.v1") ?? "{}"));
  expect(Object.values(stored)).toEqual(
    expect.arrayContaining([expect.objectContaining({ closedPreviewServices: ["app-mockups"] })]),
  );
  await page.reload();
  await expect(mockups(page)).toHaveCount(0);
  const workspace = await (await page.request.get(`/v1/workspaces/${id}`)).json();
  expect(workspace.body.terminals.find((terminal: Terminal) => terminal.id === "app-mockups").status).toBe("running");
  // A service restart retains its identity and must not undo the owner's choice.
  await database((client) =>
    client.query("update agent_workspaces set body=jsonb_set(body,'{terminals,0,status}','\"starting\"') where id=$1", [
      id,
    ]),
  );
  await page.reload();
  await expect(page.getByRole("button", { name: "Close siftly · mockups", exact: true })).toHaveCount(0);
  await database((client) =>
    client.query("update agent_workspaces set body=jsonb_set(body,'{terminals,0,status}','\"running\"') where id=$1", [
      id,
    ]),
  );
  await page.reload();
  await capture(page, "open-service-menu", "Preview", async () => {
    const menu = await openMenu(page);
    await expect(menu.getByRole("menuitemradio", { name: /Reopen siftly · mockups/ })).toBeVisible();
    await expect(menu.getByRole("menuitemradio", { name: /siftly-api · not running/ })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Start siftly-api · api" })).toBeEnabled();
    await expect(menu.getByRole("menuitemradio", { name: /unconfigured · not running/ })).toBeDisabled();
  });
  const menu = await openMenu(page);
  await menu.getByRole("menuitemradio", { name: /Reopen siftly · mockups/ }).click();
  await expect(mockups(page)).toHaveAttribute("aria-checked", "true");
  await expect(mockups(page)).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(site(page)).toBeFocused();
  await page.keyboard.press("Backspace");
  const api = chips(page).getByRole("radio", { name: /siftly-api · not running/ });
  await expect(api).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("heading", { name: "No preview open" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open a service", exact: true }).first()).toBeFocused();
  await capture(page, "no-preview-open", "Preview");
  await page.getByRole("button", { name: "Open a service", exact: true }).last().click();
  await page.getByRole("menuitemradio", { name: /Reopen siftly-web · site/ }).click();
  await expect(site(page)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("heading", { name: "No preview open" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Preview", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Close siftly-web · site" })).toHaveCSS("opacity", "1");
  await expect(chips(page)).toHaveCSS("overflow-x", "hidden");
});

test("keys use one toolbar chip, then a durable completed conversation receipt", async ({ page }) => {
  const requests = Array.from({ length: 9 }, (_, i) => ({
    name: `APP_SERVICE_KEY_${i + 1}`,
    why: `Enable service ${i + 1}.`,
    mode: "app",
  }));
  const { id, projectId } = await keysFixture(page, "Pawel", { requests });
  await page.goto(`/agents/${id}`);
  await expect(page.getByRole("heading", { name: "Siftly needs 9 keys to run" })).toBeVisible();
  await page.getByRole("tab", { name: "Preview", exact: true }).last().click();
  const toolbarHeight = await chips(page).evaluate((element) => element.parentElement!.getBoundingClientRect().height);
  const chip = page.getByRole("button", { name: "9 keys missing. Some features are off. Open keys" });
  await expect(chip).toBeVisible();
  await expect(page.locator(".keys-banner")).toHaveCount(0);
  await chip.click();
  for (const request of requests.slice(0, 7))
    await page.getByLabel(`Value for ${request.name}`).fill("example-private-value-0123456789");
  await page.getByRole("button", { name: "Save keys", exact: true }).click();
  const partial = page.getByRole("article", { name: "Keys request from Get it running" });
  await expect(partial).toContainText("Added 7 keys · 2 skipped");
  await expect(partial.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await capture(page, "keys-chip", "Preview", async () => {
    await expect(page.getByRole("button", { name: "2 keys missing. Some features are off. Open keys" })).toBeVisible();
  });
  await page.getByRole("button", { name: "2 keys missing. Some features are off. Open keys" }).click();
  for (const request of requests.slice(7))
    await page.getByLabel(`Value for ${request.name}`).fill("example-private-value-0123456789");
  await page.getByRole("button", { name: "Save keys", exact: true }).click();
  await expect(partial).toContainText("Added 9 keys");
  await expect(page.getByRole("button", { name: /keys missing.*Open keys/ })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /Keys [0-9]/ })).toHaveCount(0);
  expect(await chips(page).evaluate((element) => element.parentElement!.getBoundingClientRect().height)).toBe(
    toolbarHeight,
  );
  await capture(page, "added-nine-keys", "Chat", async () => {
    await partial.scrollIntoViewIfNeeded();
    await expect(partial).toContainText("Added 9 keys");
  });
  await database((client) =>
    client.query("delete from secrets where project_id=$1 and name=$2", [projectId, requests[0]!.name]),
  );
  await page.reload();
  await expect(partial).toContainText("Added 9 keys");
  await expect(page.locator(".keys-banner")).toHaveCount(0);
});

test("closing the last selected service focuses the previous one and new services appear", async ({ page }) => {
  const id = await fixture(page);
  const api = chips(page).getByRole("radio", { name: /siftly-api · not running/ });
  await api.click();
  await page.keyboard.press("Delete");
  await expect(site(page)).toHaveAttribute("aria-checked", "true");
  await expect(site(page)).toBeFocused();
  await mockups(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(site(page)).toBeFocused();
  await page.getByRole("button", { name: "Close siftly · mockups", exact: true }).click();
  await expect(site(page)).toHaveAttribute("aria-checked", "true");
  const docs = { ...services[0]!, id: "app-docs", name: "documentation", port: 4100, recommended: false };
  await database((client) =>
    client.query(
      "update agent_workspaces set body=jsonb_set(body,'{terminals}',body->'terminals' || $2::jsonb) where id=$1",
      [id, JSON.stringify([docs])],
    ),
  );
  await page.reload();
  await expect(chips(page).getByRole("radio", { name: /siftly · documentation, running/ })).toBeVisible();
  await expect(mockups(page)).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Preview", exact: true }).first().click();
  await expect.poll(() => chips(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await chips(page).getByRole("radio").last().focus();
  await expect(
    chips(page)
      .getByRole("radio")
      .last()
      .locator("..")
      .getByRole("button", { name: /^Close / }),
  ).toHaveCSS("opacity", "1");
});

test("a repository with saved app setup can start after its terminal was closed", async ({ page }) => {
  const id = await fixture(page);
  const repository = await database((client) =>
    client.query(
      "insert into repositories (account_id,project_id,slug,name,settings) select account_id,project_id,'unconfigured','Unconfigured',$2::jsonb from agent_workspaces where id=$1 returning id",
      [
        id,
        JSON.stringify({
          importPending: true,
          sharedAppSetup: {
            processes: [{ name: "web", command: "pnpm dev", cwd: ".", port: 4300, readinessPath: "/" }],
          },
        }),
      ],
    ),
  );
  await page.reload();
  createdRepositories.push(repository.rows[0].id);
  const menu = await openMenu(page);
  await menu.getByRole("menuitem", { name: "Start unconfigured · web" }).click();
  const service = chips(page).getByRole("radio", { name: /unconfigured · web, running/ });
  await expect(service).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Close unconfigured · web" }).click();
  await page.getByRole("tab", { name: "web port 4300", exact: true }).click();
  await page.getByRole("button", { name: "Close web terminal", exact: true }).click();
  await expect(page.getByRole("tab", { name: "web port 4300", exact: true })).toHaveCount(0);
  const reopenedMenu = await openMenu(page);
  await reopenedMenu.getByRole("menuitem", { name: "Start unconfigured · web" }).click();
  await expect(page.getByRole("tab", { name: "web port 4300", exact: true })).toBeVisible();
  await expect(service).toHaveCount(0);
  const runningMenu = await openMenu(page);
  const closed = runningMenu.getByRole("menuitemradio", { name: /Reopen unconfigured · web, running/ });
  await expect(closed).toBeVisible();
  await closed.click();
  await expect(service).toHaveAttribute("aria-checked", "true");
});

for (const surface of ["native", "first-run"] as const) {
  test(`the keys chip stays in the ${surface} preview header`, async ({ page }) => {
    const { id } = await keysFixture(page);
    const setup = {
      preset: "fullstack",
      t0: new Date().toISOString(),
      source: "veltic",
      sourceName: "Veltic AI",
      target: "Veltic Cloud",
      repo: "lumen-web",
      repoName: "Siftly",
      remote: "",
      steps: {},
      blocked: null,
      databaseChoice: null,
      tasks: [],
      suggestions: "pending",
      added: [],
      done: false,
      seconds: null,
      mockup: null,
    };
    await database((client) =>
      client.query("update agent_workspaces set body=body || $2::jsonb where id=$1", [
        id,
        JSON.stringify(surface === "native" ? { mobileTargets: ["ios"] } : { setup }),
      ]),
    );
    await page.goto(`/agents/${id}`);
    await expect(page.getByRole("heading", { name: "Siftly needs 3 keys to run" })).toBeVisible();
    await page.getByRole("tab", { name: "Preview", exact: true }).last().click();
    const chip = page.getByRole("button", { name: "3 keys missing. Some features are off. Open keys" });
    await expect(chip).toBeVisible();
    await capture(page, `${surface}-keys-chip`, "Preview", async () => {
      await expect(chip).toBeVisible();
    });
    await chip.click();
    await expect(page.getByRole("heading", { name: "Siftly needs 3 keys to run" })).toBeVisible();
  });
}

test("an unconfigured service asks the agent to set up its app", async ({ page }) => {
  await fixture(page);
  await page.getByRole("button", { name: "Close siftly-web · site", exact: true }).click();
  await page.getByRole("button", { name: "Close siftly-api · api", exact: true }).click();
  await expect(mockups(page)).toHaveText(/mockups/);
  await expect(mockups(page)).not.toContainText("siftly");
  const menu = await openMenu(page);
  await expect(menu.getByRole("menuitemradio", { name: /unconfigured · not running/ })).toHaveText(
    "unconfigured · not running",
  );
  const sent = page.waitForRequest((request) => request.method() === "POST" && request.url().includes("agents.send"));
  await menu.getByRole("menuitem", { name: "Set up app in unconfigured", exact: true }).click();
  expect((await sent).postData()).toContain("Set up the app in unconfigured");
  await expect(page.getByTestId("notification")).toContainText("App setup requested.");
});
