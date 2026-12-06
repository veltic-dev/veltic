import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { WEB } from "./env.ts";
import { revealSettingsDetail, setPrefs, signIn } from "./helpers.ts";

const destination = "/tmp/veltic-ui/hosted-host";
test.beforeAll(() => mkdir(destination, { recursive: true }));

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  for (const theme of ["light", "dark"] as const) {
    test(`device pairing explains the server and disabled instances at ${viewport.width}px in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await signIn(page, "Pawel");
      await setPrefs(page, { appearance: { theme } });
      await page.goto("/settings/organization/compute");
      await revealSettingsDetail(page);
      const devices = page.getByRole("region", { name: "Your devices", exact: true });
      await devices.getByRole("button", { name: "Install Veltic Host", exact: true }).click();
      const pairing = page.getByRole("dialog", { name: "Install Veltic Host", exact: true });
      await expect(pairing.getByLabel("Server address", { exact: true })).toHaveValue(WEB);
      await expect(pairing.getByLabel("Pairing code", { exact: true })).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      await expect(pairing).toContainText("Works once, for you. Expires at");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.screenshot({
        path: `${destination}/pairing-${viewport.width}x${viewport.height}-${theme}.png`,
        animations: "disabled",
      });
      expect(await pairing.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await pairing.getByRole("button", { name: "Done", exact: true }).click();

      let pairingRequests = 0;
      page.on("request", (request) => {
        const names = new URL(request.url()).pathname.split("/trpc/")[1]?.split(",") ?? [];
        if (names.includes("hosts.createPairing")) pairingRequests += 1;
      });
      await page.route("**/trpc/*", async (route) => {
        const names = new URL(route.request().url()).pathname.split("/trpc/")[1]?.split(",") ?? [];
        const index = names.indexOf("hosts.connection");
        if (index < 0) return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        const entries = Array.isArray(body) ? body : [body];
        entries[index] = { result: { data: { enabled: false, serverAddress: "https://app.veltic.dev" } } };
        await route.fulfill({ response, json: Array.isArray(body) ? entries : entries[0] });
      });
      await page.goto("/settings/organization/compute");
      await revealSettingsDetail(page);
      await expect(devices).toContainText("Devices aren't enabled on this instance.");
      await expect(devices.getByRole("button", { name: "Install Veltic Host", exact: true })).toBeDisabled();
      await devices.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `${destination}/compute-disabled-${viewport.width}x${viewport.height}-${theme}.png`,
        animations: "disabled",
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

      await page.getByRole("button", { name: "Connect compute", exact: true }).click();
      await page
        .getByRole("dialog", { name: "Connect compute", exact: true })
        .getByRole("button", { name: /^Install Veltic Host/ })
        .click();
      await expect(pairing).toContainText("Devices aren't enabled on this instance.");
      await expect(pairing).toContainText("Ask the instance operator to enable Veltic Host");
      await expect(pairing.getByLabel("Pairing code", { exact: true })).toHaveCount(0);
      await expect(pairing.getByLabel("Server address", { exact: true })).toHaveCount(0);
      expect(pairingRequests).toBe(0);
    });
  }
}
