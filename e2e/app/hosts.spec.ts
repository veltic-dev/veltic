import { expect, test } from "@playwright/test";
import { createDb } from "@veltic/db";
import pg from "pg";
import { enrollHost } from "../../apps/api/src/hosts/listener.ts";
import { fakeCapabilities } from "../../apps/api/test/host-device.ts";
import { HOST_DOWNLOADS_PUBLISHED, HOST_RELEASES_URL } from "../../apps/web/src/lib/host-downloads.ts";
import { DATABASE_URL, WEB } from "./env.ts";
import { projectId, signIn } from "./helpers.ts";

test("pairs a real device, copies a code, lists private devices and manages an offline device", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "Pawel");
  await page.goto("/settings/organization/compute");
  await page.getByRole("button", { name: "Install Veltic Host", exact: true }).click();
  const pairing = page.getByRole("dialog", { name: "Install Veltic Host" });
  const code = pairing.getByLabel("Pairing code");
  await expect(code).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await expect(pairing).toContainText("Works once, for you. Expires at");
  const download = pairing.getByRole("link", { name: "Download Veltic Host" });
  if (HOST_DOWNLOADS_PUBLISHED) {
    await expect(download).toHaveAttribute("href", HOST_RELEASES_URL);
  } else {
    await expect(download).toHaveCount(0);
    await expect(pairing).toContainText("apps/host/README.md");
    await expect(pairing).toContainText("Downloads are not published yet.");
  }
  await expect(pairing.getByLabel("Server address", { exact: true })).toHaveValue(WEB);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await pairing.getByRole("button", { name: "Copy address", exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(WEB);
  await pairing.getByRole("button", { name: "Copy code" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await code.textContent());
  const { db, pool } = createDb(DATABASE_URL);
  try {
    const enrolled = await enrollHost(db, {
      code: await code.textContent(),
      name: "Browser test Mac",
      os: "macos",
      arch: "arm64",
      osVersion: "27.0",
      version: "0.1.0",
    });
    expect(enrolled?.hostId).toBeTruthy();
    const client = new pg.Client({ connectionString: DATABASE_URL });
    await client.connect();
    try {
      const readings = {
        at: new Date().toISOString(),
        cpu: { cores: 8, usedPercent: 40, velticPercent: 10 },
        memory: { totalMb: 16384, usedMb: 8192, velticMb: 1024 },
        disk: { totalGb: 500, freeGb: 200, velticGb: 1 },
        battery: null,
        thermal: null,
      };
      await client.query("update hosts set capabilities = $1, readings = $2 where id = $3", [
        JSON.stringify(fakeCapabilities),
        JSON.stringify(readings),
        enrolled!.hostId,
      ]);
      await client.query(
        "update agent_workspaces set body = body || jsonb_build_object('hostId', $1::text, 'hostName', 'Browser test Mac') where slug = 'email-signin' and account_id = (select account_id from hosts where id = $1::uuid) and owner_user_id = (select owner_user_id from hosts where id = $1::uuid)",
        [enrolled!.hostId],
      );
    } finally {
      await client.end();
    }
  } finally {
    await pool.end();
  }
  await pairing.getByRole("button", { name: "Refresh devices" }).click();
  await expect(pairing).toContainText("Browser test Mac");
  await pairing.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto("/settings/organization/compute");
  const device = page.getByTestId("host-device").filter({ hasText: "Browser test Mac" });
  await expect(device).toContainText("Offline");
  await expect(device).toContainText("macOS 27.0 · Apple silicon");
  await expect(device).toContainText("Xcode 27.0 · 1 iOS simulator");
  await expect(device).toContainText("Veltic 10%");
  await expect(device.getByRole("link", { name: "Email sign-in" })).toBeVisible();
  await expect(device.getByRole("button", { name: "Pause hosting" })).toBeDisabled();
  await device.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/tmp/veltic-host-compute-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await device.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/tmp/veltic-host-compute-mobile.png" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await device.getByRole("button", { name: "Rename", exact: true }).click();
  await device.getByLabel("Device name").fill("Renamed browser Mac");
  await device.getByRole("button", { name: "Save name" }).click();
  await expect(device).toHaveCount(0);
  const renamed = page.getByTestId("host-device").filter({ hasText: "Renamed browser Mac" });
  await renamed.getByRole("link", { name: "Email sign-in" }).click();
  await expect(page.getByRole("heading", { name: "Email sign-in", exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText("on Renamed browser Mac", { exact: true }).first()).toBeVisible();
  await page.goto(`/projects/${await projectId(page, "lumen")}/agents`);
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const start = page.getByRole("dialog", { name: "Start an agent" });
  await expect(start.getByRole("radio", { name: /Renamed browser Mac/ })).toBeDisabled();
  await expect(start).toContainText("Offline. Open Veltic Host on this device.");
  await page.goto("/settings/organization/compute");
  await page
    .getByTestId("host-device")
    .filter({ hasText: "Renamed browser Mac" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  const remove = page.getByRole("dialog", { name: "Remove Renamed browser Mac?" });
  await expect(remove).toContainText("workspace folders stay on the device");
  await remove.getByRole("button", { name: "Remove device" }).click();
  await expect(remove).toBeHidden();
  await page.goto("/settings/organization/compute");
  await expect(page.getByTestId("host-device").filter({ hasText: "Renamed browser Mac" })).toContainText("Removed");
  await context.clearCookies();
  await signIn(page, "Sarah");
  await page.goto("/settings/organization/compute");
  await expect(page.getByTestId("host-device")).toHaveCount(0);
});
