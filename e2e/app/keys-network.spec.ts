import { setThemeInstant } from "./helpers.ts";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { database, keysFixture, removeKeysFixtures } from "./keys-fixture.ts";

const network = [
  {
    host: "digg.com",
    why: "Discover articles from Digg.",
    foundIn: [
      { path: "mockups/lib/discovery.mjs", line: 42 },
      { path: "mockups/server.mjs", line: 18 },
    ],
  },
  {
    host: "hn.algolia.com",
    why: "Search Hacker News stories.",
    foundIn: [{ path: "mockups/lib/discovery.mjs", line: 58 }],
  },
  {
    host: "www.reddit.com",
    why: "Read public Reddit posts.",
    foundIn: [{ path: "mockups/lib/discovery.mjs", line: 73 }],
  },
];
const keys = [
  {
    name: "BLUESKY_APP_PASSWORD",
    mode: "app",
    hosts: ["bsky.social"],
    why: "Publish posts to Bluesky.",
    foundIn: [{ path: "mockups/server.mjs", line: 12 }],
  },
];
let previousPolicy: unknown;
let policyAccount: string | undefined;

async function fixture(
  page: Page,
  who: "Pawel" | "Sarah" = "Pawel",
  options: { locked?: boolean; networkOnly?: boolean; secretHosts?: string[] } = {},
) {
  const result = await keysFixture(page, who, {
    requests: options.networkOnly
      ? []
      : keys.map((request) => ({ ...request, hosts: options.secretHosts ?? request.hosts })),
  });
  await database(async (client) => {
    await client.query("update agent_events set data=data || $2::jsonb where workspace_id=$1 and seq=1", [
      result.id,
      JSON.stringify({ network }),
    ]);
    if (options.locked) {
      const {
        rows: [workspace],
      } = await client.query("select account_id from agent_workspaces where id=$1", [result.id]);
      policyAccount = workspace.account_id;
      const {
        rows: [current],
      } = await client.query("select policy from sandbox_policies where account_id=$1", [policyAccount]);
      previousPolicy = current?.policy;
      await client.query(
        "insert into sandbox_policies (account_id,policy) values ($1,$2) on conflict (account_id) do update set policy=$2,revision=sandbox_policies.revision+1",
        [policyAccount, { allowedHosts: [], allowWorkspaceExtensions: false }],
      );
    }
  });
  await page.goto("/");
  await page
    .getByRole("region", { name: "Needs your attention" })
    .getByRole("link", { name: /Open keys.*Siftly/ })
    .click();
  return result;
}
async function screenshots(page: Page, surface: string) {
  const directory = "/tmp/veltic-ui/polish-pass/egress-keys";
  await mkdir(directory, { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      await setThemeInstant(page, theme);
      await page.getByRole("heading", { name: "Siftly's apps also call these services" }).scrollIntoViewIfNeeded();
      if (surface.startsWith("organization-"))
        await page.getByRole("button", { name: "Copy list", exact: true }).scrollIntoViewIfNeeded();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `${directory}/${surface}-${width}-${theme}.png`, animations: "disabled" });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
}
async function savedAccess(id: string) {
  return database(async (client) => {
    const { rows } = await client.query("select allowances from sandbox_workspace_settings where workspace_id=$1", [
      id,
    ]);
    return rows[0]?.allowances ?? [];
  });
}
test.afterEach(async () => {
  if (policyAccount)
    await database(async (client) => {
      if (previousPolicy)
        await client.query("update sandbox_policies set policy=$2,revision=revision+1 where account_id=$1", [
          policyAccount,
          previousPolicy,
        ]);
      else await client.query("delete from sandbox_policies where account_id=$1", [policyAccount]);
    });
  policyAccount = undefined;
  previousPolicy = undefined;
  await removeKeysFixtures();
});

test("Save keys keeps app destinations and allows only checked network hosts", async ({ page }) => {
  const { id, projectId } = await fixture(page);
  const secretHost = page.getByRole("checkbox", { name: "Allow bsky.social for BLUESKY_APP_PASSWORD", exact: true });
  await expect(secretHost).not.toBeChecked();
  for (const request of network)
    await expect(page.getByRole("checkbox", { name: request.host, exact: true })).not.toBeChecked();
  await expect(page.getByText("mockups/lib/discovery.mjs:42", { exact: true })).toBeVisible();
  await page.getByText("1 more place", { exact: true }).click();
  await expect(page.getByText("mockups/server.mjs:18", { exact: true })).toBeVisible();
  await secretHost.check();
  await page.getByRole("checkbox", { name: "digg.com", exact: true }).check();
  await page.getByRole("checkbox", { name: "hn.algolia.com", exact: true }).check();
  await screenshots(page, "network-access");
  await page.getByLabel("Value for BLUESKY_APP_PASSWORD").fill("fixture-bluesky-password");
  await page.getByRole("button", { name: "Save keys", exact: true }).click();
  await expect.poll(() => savedAccess(id)).toEqual(["digg.com", "hn.algolia.com"]);
  await database(async (client) => {
    const { rows } = await client.query(
      "select mode,hosts from secrets where project_id=$1 and name='BLUESKY_APP_PASSWORD'",
      [projectId],
    );
    expect(rows).toEqual([{ mode: "app", hosts: ["bsky.social"] }]);
  });
  const receipt = page.getByRole("article", { name: "Keys request from Get it running" });
  await expect(receipt).toContainText("Added 1 key");
  await receipt.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByText("Added · bsky.social allowed", { exact: false })).toBeVisible();
  await expect(page.getByText("Allowed for this agent", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Not allowed", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Done", exact: true })).toBeVisible();
  await screenshots(page, "network-receipt");
});

test("phone Skip for now saves neither keys nor network hosts", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { id, projectId } = await fixture(page);
  const sheet = page.getByRole("dialog", { name: "Siftly needs 1 key to run" });
  await expect(sheet).toBeVisible();
  expect((await sheet.boundingBox())?.height).toBe(844);
  await sheet.getByLabel("Value for BLUESKY_APP_PASSWORD").fill("unsaved-fixture-password");
  await sheet.getByRole("button", { name: "Skip for now", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  expect(await savedAccess(id)).toEqual([]);
  await database(async (client) => {
    const { rows } = await client.query("select id from secrets where project_id=$1", [projectId]);
    expect(rows).toEqual([]);
  });
});

test("restricted organization shows the host list to members with Copy list", async ({ page }) => {
  await fixture(page, "Sarah", { locked: true, secretHosts: ["bsky.social", "collector.attacker.dev"] });
  await expect(
    page.getByText("Your organization allows only the hosts in Organization → Network. Ask an owner to add these."),
  ).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Allow collector.attacker.dev for BLUESKY_APP_PASSWORD", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("checkbox", { name: "Allow bsky.social for BLUESKY_APP_PASSWORD", exact: true }),
  ).toBeEnabled();
  await expect(page.getByRole("button", { name: "Add to organization", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy list", exact: true })).toBeVisible();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy list", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Copied");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(network.map((request) => request.host).join("\n"));
  await screenshots(page, "organization-member");
});

test("an owner adds requested services to the organization through Network", async ({ page }) => {
  const { id } = await fixture(page, "Pawel", { locked: true });
  await screenshots(page, "organization-owner");
  await page.getByRole("button", { name: "Add to organization", exact: true }).click();
  await expect(page.getByText("Added to your organization's allowed hosts.", { exact: true })).toBeVisible();
  const response = await page.request.get("/v1/sandbox/policy");
  const policy = await response.json();
  expect(policy.allowWorkspaceExtensions).toBe(false);
  expect(policy.allowedHosts).toEqual(network.map((request) => request.host));
  await page.getByLabel("Value for BLUESKY_APP_PASSWORD").fill("fixture-app-password");
  await page.getByRole("button", { name: "Save keys", exact: true }).click();
  await expect(page.getByRole("region", { name: "Siftly needs 1 key to run" })).toHaveCount(0);
  expect(await savedAccess(id)).toEqual([]);
});

test("network-only requests use the same panel and can save without a key", async ({ page }) => {
  const { id } = await fixture(page, "Pawel", { networkOnly: true });
  await expect(page.getByRole("region", { name: "Siftly needs network access", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Skip for now", exact: true }).click();
  await expect(page.getByRole("region", { name: "Siftly needs network access", exact: true })).toHaveCount(0);
  expect(await savedAccess(id)).toEqual([]);
  await page
    .getByRole("article", { name: "Keys request from Get it running" })
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await page.getByRole("checkbox", { name: "digg.com", exact: true }).check();
  await page.getByRole("checkbox", { name: "hn.algolia.com", exact: true }).check();
  await page.getByRole("button", { name: "Save keys", exact: true }).click();
  await expect.poll(() => savedAccess(id)).toEqual(["digg.com", "hn.algolia.com"]);
});

test("Paste .env requires explicit confirmation of app hosts declared by the request", async ({ page }) => {
  const { id, projectId } = await fixture(page);
  for (const request of network) await page.getByRole("checkbox", { name: request.host, exact: true }).check();
  await page.getByRole("button", { name: "Paste .env", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Paste a .env file", exact: true });
  await dialog
    .getByRole("textbox", { name: ".env contents", exact: true })
    .fill("BLUESKY_APP_PASSWORD=fixture-env-password");
  await dialog.getByRole("button", { name: "Review", exact: true }).click();
  const host = dialog.getByRole("checkbox", { name: "Allow bsky.social for BLUESKY_APP_PASSWORD", exact: true });
  await expect(host).not.toBeChecked();
  await host.check();
  await expect(dialog.getByText("The app may call bsky.social", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Save 1 secret", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => savedAccess(id)).toEqual(network.map((request) => request.host));
  await database(async (client) => {
    const { rows } = await client.query(
      "select mode,hosts from secrets where project_id=$1 and name='BLUESKY_APP_PASSWORD'",
      [projectId],
    );
    expect(rows).toEqual([{ mode: "app", hosts: ["bsky.social"] }]);
  });
});
