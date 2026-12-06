import { setThemeInstant } from "./helpers.ts";
import { createServer, type Server } from "node:http";
import { mkdir } from "node:fs/promises";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { expect, test } from "@playwright/test";
import { revealSettingsDetail, signIn } from "./helpers.ts";

const destination = "/tmp/veltic-ui/security-merge";
let collector: Server;
let endpoint: string;
let rejected = false;
const received: Array<{ authorization?: string; body: string; headers: Record<string, unknown> }> = [];

test.beforeAll(async () => {
  await mkdir(destination, { recursive: true });
  collector = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    received.push({ authorization: request.headers.authorization, body, headers: request.headers });
    response.writeHead(rejected ? 503 : 200, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
  const address = collector.address();
  if (!address || typeof address === "string") throw new Error("The test collector did not start.");
  endpoint = `https://93.184.216.34:${address.port}/v1/traces`;
});

test.beforeEach(async () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query("delete from signin_rate_limits where key like $1", ["observability-test:%"]);
  } finally {
    await client.end();
  }
});

test.afterAll(async () => {
  await new Promise<void>((resolve, reject) => collector.close((error) => (error ? reject(error) : resolve())));
});

for (const width of [1440, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`organization observability saves, tests and disables at ${width}px in ${theme}`, async ({ page }) => {
      test.setTimeout(60_000);
      rejected = false;
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.addInitScript((value) => {
        localStorage.setItem("veltic.appearance.v1", JSON.stringify({ theme: value }));
      }, theme);
      await signIn(page, "Pawel");
      await page.goto("/settings/organization/observability");
      await revealSettingsDetail(page);
      await setThemeInstant(page, theme);
      const settings = page.getByRole("dialog", { name: "Organization settings" });
      const content = settings.getByRole("region", { name: "Settings content", exact: true });
      await expect(settings.getByRole("heading", { name: "Observability", exact: true })).toBeVisible();
      await expect(
        settings.getByText("Personal agents and personal Desks are never included.", { exact: false }),
      ).toBeVisible();
      const disable = settings.getByRole("button", { name: "Disable", exact: true });
      if (await disable.isVisible()) {
        await disable.click();
        await settings.getByRole("button", { name: "Turn off", exact: true }).click();
      }
      await expect(settings.getByRole("switch", { name: "Include prompts and responses" })).not.toBeChecked();
      await expect(settings.getByRole("button", { name: "Send test trace" })).toBeDisabled();
      await settings.getByRole("textbox", { name: "Endpoint", exact: true }).fill(endpoint);
      await settings.getByRole("button", { name: "Add header", exact: true }).click();
      await settings.getByRole("textbox", { name: "Header name 1", exact: true }).fill("Authorization");
      const value = settings.getByLabel("Header value 1", { exact: true });
      await value.fill("Bearer observability-browser-secret");
      await expect(value).toHaveAttribute("type", "password");
      await settings.getByRole("button", { name: "Show value", exact: true }).click();
      await expect(value).toHaveAttribute("type", "text");
      await settings.getByRole("button", { name: "Show value", exact: true }).click();
      await settings.getByText("Include prompts and responses", { exact: true }).click();
      await expect(settings.getByRole("switch", { name: "Include prompts and responses" })).toBeChecked();
      await settings.getByRole("button", { name: "Save", exact: true }).click();
      await expect(settings.getByText("Saved", { exact: true })).toBeVisible();
      await expect(settings.getByRole("button", { name: "Send test trace" })).toBeEnabled();
      try {
        const before = received.length;
        await settings.getByRole("button", { name: "Send test trace" }).click();
        await expect(settings.getByText(/^Delivered · \d+ ms$/)).toBeVisible({ timeout: 15_000 });
        expect(received.length).toBeGreaterThan(before);
        expect(received.at(-1)?.authorization).toBe("Bearer observability-browser-secret");
        expect(received.at(-1)?.headers).not.toHaveProperty("operator-only");
        expect(received.at(-1)?.headers).not.toHaveProperty("operator-traces");
        expect(received.at(-1)?.headers).not.toHaveProperty("operator-metrics");
        expect(JSON.parse(received.at(-1)!.body)).toHaveProperty("resourceSpans");
        await expect(settings.getByText(/Last export now · \d+ spans?/)).toBeVisible();
        const state = await page.request.get("/v1/organization/observability");
        expect(state.ok()).toBe(true);
        const saved = await state.json();
        expect(saved.headerNames).toEqual(["authorization"]);
        expect(JSON.stringify(saved)).not.toContain("observability-browser-secret");
        await expect(settings.getByRole("textbox", { name: "Header name 1", exact: true })).toHaveValue(
          "authorization",
        );
        await content.evaluate((element) => {
          let current: HTMLElement | null = element as HTMLElement;
          while (current) {
            current.scrollTop = 0;
            current = current.parentElement;
          }
        });
        await setThemeInstant(page, theme);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        expect(await content.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        await page.screenshot({ path: `${destination}/observability-${width}-${theme}.png`, animations: "disabled" });
        await disable.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: `${destination}/observability-controls-${width}-${theme}.png`,
          animations: "disabled",
        });
        await settings.getByRole("button", { name: "Replace Header value 1", exact: true }).click();
        await value.fill("Bearer draft-browser-secret");
        await settings
          .getByRole("textbox", { name: "Endpoint", exact: true })
          .fill(endpoint.replace("93.184.216.34", "8.8.8.8"));
        await expect(settings.getByText("Re-enter header values for the new endpoint", { exact: true })).toBeVisible();
        await expect(value).toHaveValue("");
        await page.screenshot({
          path: `${destination}/observability-new-endpoint-${width}-${theme}.png`,
          animations: "disabled",
        });
        await settings.getByRole("textbox", { name: "Endpoint", exact: true }).fill(endpoint);
        await expect(value).toHaveValue("");
        await value.fill("Bearer replaced-browser-secret");
        await settings.getByRole("button", { name: "Save", exact: true }).click();
        await expect(settings.getByText("Saved", { exact: true })).toBeVisible();
        await settings.getByRole("button", { name: "Send test trace" }).click();
        await expect(settings.getByText(/^Delivered · \d+ ms$/)).toBeVisible({ timeout: 15_000 });
        expect(received.at(-1)?.authorization).toBe("Bearer replaced-browser-secret");
        if (width === 1440 && theme === "light") {
          rejected = true;
          await settings.getByRole("button", { name: "Send test trace" }).click();
          await expect(settings.getByText(/Retrying$/)).toBeVisible({ timeout: 15_000 });
          await expect(
            settings.getByRole("status").filter({
              hasText: "Failed · The collector could not receive telemetry. Check its endpoint and headers.",
            }),
          ).toBeVisible();
          rejected = false;
          for (let attempt = 0; attempt < 2; attempt++) {
            await settings.getByRole("button", { name: "Send test trace" }).click();
            await expect(settings.getByText(/^Delivered · \d+ ms$/)).toBeVisible();
          }
          const beforeLimit = received.length;
          await settings.getByRole("button", { name: "Send test trace" }).click();
          await expect(
            settings.getByRole("status").filter({
              hasText: "Failed · Send at most 5 test traces per minute per organization.",
            }),
          ).toBeVisible();
          expect(received).toHaveLength(beforeLimit);
        }
      } finally {
        rejected = false;
        await disable.click();
        await expect(settings.getByRole("button", { name: "Keep exporting", exact: true })).toBeFocused();
        await page.screenshot({
          path: `${destination}/observability-confirm-${width}-${theme}.png`,
          animations: "disabled",
        });
        await settings.getByRole("button", { name: "Keep exporting", exact: true }).click();
        await expect(settings.getByRole("button", { name: "Send test trace" })).toBeEnabled();
        await disable.click();
        await settings.getByRole("button", { name: "Turn off", exact: true }).click();
      }
      await expect(disable).toBeHidden();
      await expect(settings.getByRole("button", { name: "Send test trace" })).toBeDisabled();
      await expect(settings.getByRole("switch", { name: "Include prompts and responses" })).not.toBeChecked();
      await expect(settings.getByRole("textbox", { name: "Header name 1", exact: true })).toBeHidden();
    });

    test(`members see the observability permission message at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await signIn(page, "Sarah");
      const telemetryRequests: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname.startsWith("/trpc/") && request.url().includes("observability."))
          telemetryRequests.push(request.url());
      });
      await page.goto("/settings/organization/observability");
      await revealSettingsDetail(page);
      await setThemeInstant(page, theme);
      const settings = page.getByRole("dialog", { name: "Organization settings" });
      await expect(settings.getByText("Owners and Admins manage observability.")).toBeVisible();
      await expect(settings.getByRole("textbox", { name: "Endpoint", exact: true })).toBeHidden();
      await expect(settings.getByRole("button", { name: "Send test trace" })).toBeHidden();
      await expect(settings.getByRole("button", { name: "Save", exact: true })).toBeHidden();
      expect(telemetryRequests).toEqual([]);
      expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await setThemeInstant(page, theme);
      await page.screenshot({
        path: `${destination}/observability-member-${width}-${theme}.png`,
        animations: "disabled",
      });
    });
  }
}
