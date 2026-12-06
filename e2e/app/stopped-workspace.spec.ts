import { setThemeInstant } from "./helpers.ts";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { database, keysFixture, names, removeKeysFixtures } from "./keys-fixture.ts";

const directory = "/tmp/veltic-ui/polish-pass/stopped-workspace";
const checkedAt = "2026-10-25T13:10:00.000Z";
async function fixture(page: Page, status = "stopped", openKeys = false) {
  const { id } = await keysFixture(page);
  await page.addInitScript((workspaceId) => {
    sessionStorage.setItem(`veltic:keys-shown:${workspaceId}`, "1");
  }, id);
  await database(async (client) => {
    const services = ["site", "api", "worker", "docs"].map((name, i) => ({
      repo: "siftly",
      name,
      port: 4000 + i,
      status: "running",
      previewUrl: null,
      recommended: i === 0,
    }));
    const terminals = services.map((service) => ({
      id: `app-${service.name}`,
      repo: service.repo,
      name: service.name,
      port: service.port,
      service: service.name === "site" ? "web" : "api",
      command: "pnpm dev",
      status: "stopped",
      lines: [],
    }));
    await client.query("update agent_workspaces set status=$2,body=body || $3::jsonb where id=$1", [
      id,
      status,
      JSON.stringify({
        repos: ["siftly"],
        terminals,
        answered: openKeys ? {} : { "1": "Keys requested earlier" },
        usage: { model: 0, compute: 0, limit: 10 },
        progress:
          status === "stopped"
            ? "Stopped · files and app data retained, no compute running"
            : "Restoring your workspace",
      }),
    ]);
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) select account_id,id,owner_user_id,2,'agent',$2,$3 from agent_workspaces where id=$1",
      [
        id,
        `Setup is ready.\n\n**Running now**\n\nMissing keys: ${names.join(", ")}.`,
        {
          runningNow: { checkedAt, services, missingKeys: names.map((name) => ({ name })) },
        },
      ],
    );
  });
  await page.goto(`/agents/${id}`);
  return id;
}
async function shots(page: Page, surface: string) {
  await mkdir(directory, { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width: width!, height: height! });
      await setThemeInstant(page, theme);
      if (width === 390) await page.getByRole("tab", { name: "Chat", exact: true }).click();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole("region", { name: "Running now", exact: true }).scrollIntoViewIfNeeded();
      if (surface === "keys-added")
        await page.getByText("All requested keys added", { exact: true }).scrollIntoViewIfNeeded();
      if (surface === "limit-queued") {
        const reason = page.getByRole("group", { name: "Workspace could not start" });
        await reason.evaluate((element) => element.scrollIntoView({ block: "end", behavior: "instant" }));
        await expect
          .poll(async () => {
            const notice = await reason.boundingBox();
            const composer = await page
              .getByRole("textbox", { name: "Message Get it running", exact: true })
              .boundingBox();
            return Boolean(notice && composer && notice.y + notice.height <= composer.y);
          })
          .toBe(true);
      }
      await page.screenshot({ path: `${directory}/${surface}-${width}-${theme}.png`, animations: "disabled" });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
}
test.afterEach(removeKeysFixtures);

test("stopped reports show present service states and sending wakes the workspace", async ({ page }) => {
  const id = await fixture(page);
  await expect(page.getByText("Sending starts the workspace", { exact: true })).toBeVisible();
  const report = page.getByRole("region", { name: "Running now", exact: true });
  await expect(report.getByRole("cell", { name: "Stopped", exact: true })).toHaveCount(4);
  await expect(report.getByText(/As of \d\d:\d\d · now stopped/)).toBeVisible();
  await expect(report.getByText("Unavailable now", { exact: true })).toHaveCount(0);
  await shots(page, "stopped");
  await page.getByRole("textbox", { name: "Message Get it running", exact: true }).fill("Start the app again");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByText("Starting the workspace · your message is queued", { exact: true })).toBeVisible();
  await expect(report.getByRole("cell", { name: "Starting", exact: true })).toHaveCount(4);
  await expect(page.getByText("Start the app again", { exact: true }).first()).toBeVisible();
  const queued = await database(
    async (client) =>
      (
        await client.query(
          "select count(*)::int as n from agent_events where workspace_id=$1 and kind='user' and text='Start the app again'",
          [id],
        )
      ).rows[0].n,
  );
  expect(queued).toBe(1);
});

test("starting footer and report remain truthful, and paused keeps its explicit resume", async ({ page }) => {
  const id = await fixture(page, "starting");
  await expect(page.getByText("Starting the workspace · your message is queued", { exact: true })).toBeVisible();
  const report = page.getByRole("region", { name: "Running now", exact: true });
  await expect(report.getByRole("cell", { name: "Starting", exact: true })).toHaveCount(4);
  await shots(page, "starting");
  await database(async (client) => {
    await client.query(
      "update agent_workspaces set status='paused', body=body || '{\"pauseReason\":\"user\"}'::jsonb where id=$1",
      [id],
    );
  });
  await page.reload();
  await expect(page.getByText("Queued until you resume", { exact: true })).toBeVisible();
});

test("saving stopped keys wakes the workspace and removes stale missing names", async ({ page }) => {
  const id = await fixture(page, "stopped", true);
  const report = page.getByRole("region", { name: "Running now", exact: true });
  await page.getByRole("tab", { name: "Keys 3" }).last().click();
  for (const name of names) await page.getByLabel(`Value for ${name}`).fill(`saved-fixture-${name}`);
  await page.getByRole("checkbox", { name: "Allow api.resend.com for RESEND_API_KEY", exact: true }).check();
  await page.getByRole("checkbox", { name: "Allow api.stripe.com for STRIPE_SECRET_KEY", exact: true }).check();
  await page.getByRole("button", { name: "Save keys", exact: true }).click();
  await expect(page.getByText("Added 3 keys", { exact: true })).toBeVisible();
  await expect(page.getByText("All requested keys added", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Missing keys:/)).toHaveCount(0);
  const state = await database(
    async (client) => (await client.query("select status from agent_workspaces where id=$1", [id])).rows[0].status,
  );
  expect(["starting", "running"]).toContain(state);
  // Retain the stopped view for review after keys have been saved.
  await database(async (client) => {
    await client.query(
      "update agent_workspaces set status='stopped', body=jsonb_set(body,'{terminals}',(select jsonb_agg(t || '{\"status\":\"stopped\"}'::jsonb) from jsonb_array_elements(body->'terminals') t)) where id=$1",
      [id],
    );
  });
  await page.reload();
  await expect(report.getByRole("cell", { name: "Stopped", exact: true })).toHaveCount(4);
  await expect(page.getByText("All requested keys added", { exact: true })).toBeVisible();
  await shots(page, "keys-added");
  const original = await database(
    async (client) =>
      (await client.query("select text,data from agent_events where workspace_id=$1 and seq=2", [id])).rows[0],
  );
  expect(original.text).toContain(`Missing keys: ${names.join(", ")}.`);
  expect(original.data.runningNow.services.every((service: { status: string }) => service.status === "running")).toBe(
    true,
  );
});

test("a blocked wake leaves a plain queued reason and the existing Raise limit action", async ({ page }) => {
  const id = await fixture(page);
  await database(async (client) => {
    await client.query(
      'update agent_workspaces set body=jsonb_set(body,\'{usage}\', \'{"model":10,"compute":0,"limit":10}\') where id=$1',
      [id],
    );
  });
  await page.reload();
  await page.getByRole("textbox", { name: "Message Get it running", exact: true }).fill("Continue after the idle stop");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const reason = page.getByRole("group", { name: "Workspace could not start" });
  await expect(reason).toContainText("Your message is queued until you raise the spending limit.");
  await expect(reason.getByRole("button", { name: "Raise limit", exact: true })).toBeVisible();
  await expect(page.getByText("Queued until you raise the limit", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Raise limit", exact: true })).toHaveCount(2);
  await expect(
    page
      .getByRole("group", { name: "Workspace actions", exact: true })
      .getByRole("button", { name: "Start workspace", exact: true }),
  ).toHaveCount(0);
  await shots(page, "limit-queued");
  await reason.getByRole("button", { name: "Raise limit", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Spending limit", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Spending limit", exact: true }).selectOption("20");
  await page.getByRole("button", { name: "Update limit", exact: true }).click();
  await expect(
    page
      .getByRole("group", { name: "Workspace actions", exact: true })
      .getByRole("button", { name: "Start workspace", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Queued until you raise the limit", { exact: true })).toHaveCount(0);
  await page
    .getByRole("group", { name: "Workspace actions", exact: true })
    .getByRole("button", { name: "Start workspace", exact: true })
    .click();
  await expect(page.getByText("Starting the workspace · your message is queued", { exact: true })).toBeVisible();
});
