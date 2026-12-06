import { expect, test, type Page } from "@playwright/test";
import { revealSettingsDetail, signIn } from "./helpers.ts";

/* Compute labels come from the server's compute profile. The test server runs in mock mode,
   so the self-hosted runner case replaces only the profile and infrastructure responses with
   what a live self-hosted instance returns. */
const runnerProfile = {
  mode: "live",
  driver: "runner",
  managedCloud: false,
  name: "This server's runner",
  operator: "instance",
  operatorLabel: "Operated by this server's administrator",
  location: "Self-hosted · this installation's Docker runner",
  cost: { basis: "none", hourly: 0, label: "No Veltic charge", note: "Runs on this server's own hardware" },
  isolation: "container",
  status: "connected",
  concepts: false,
};

async function asSelfHostedRunner(page: Page) {
  await page.route("**/trpc/*", async (route) => {
    const names = new URL(route.request().url()).pathname.split("/trpc/")[1]?.split(",") ?? [];
    const overrides = new Map<number, unknown>();
    names.forEach((name, index) => {
      if (name === "compute.profile") overrides.set(index, runnerProfile);
      if (name === "settings.listTargets")
        overrides.set(index, [
          {
            id: "managed",
            kind: "managed",
            provider: "runner",
            name: runnerProfile.name,
            location: runnerProfile.location,
            status: "online",
            labels: null,
            rate: "No Veltic charge",
            capabilities: ["Container per workspace, sharing the host kernel"],
            checks: [],
            mine: false,
            connectedAt: null,
            workspaces: [],
            revision: 0,
          },
        ]);
    });
    if (!overrides.size) return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    const entries = Array.isArray(body) ? body : [body];
    for (const [index, data] of overrides) entries[index] = { result: { data } };
    await route.fulfill({ response, json: Array.isArray(body) ? entries : entries[0] });
  });
}

test("mock mode shows the simulated pool and keeps the concept flows labelled as concepts", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto("/settings/organization/compute");
  await revealSettingsDetail(page);
  const builtIn = page.getByRole("region", { name: "Veltic Cloud", exact: true });
  await expect(builtIn).toContainText("Simulated in mock mode");
  await expect(builtIn).toContainText("Illustrative mock-mode rate; nothing runs or is billed");
  await expect(page.getByRole("region", { name: "Cloud and server concepts", exact: true })).toBeVisible();
});

test("a self-hosted runner instance never claims Veltic Cloud and offers the real ways to add a machine", async ({
  page,
}) => {
  await asSelfHostedRunner(page);
  await signIn(page, "Pawel");
  await page.goto("/settings/organization/compute");
  await revealSettingsDetail(page);
  const builtIn = page.getByRole("region", { name: "This server's runner", exact: true });
  await expect(builtIn).toContainText("Operated by this server's administrator");
  await expect(builtIn).toContainText("No Veltic charge");
  await expect(builtIn).toContainText("Container per workspace, sharing the host kernel");
  await expect(builtIn).toContainText("Connected");
  const content = page.getByRole("region", { name: "Settings content", exact: true });
  await expect(content).not.toContainText("Veltic Cloud");
  await expect(content).not.toContainText("/h");
  await expect(page.getByRole("region", { name: "Cloud and server concepts", exact: true })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /Your cloud/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Add your own machine", exact: true }).click();
  const chooser = page.getByRole("dialog", { name: "Connect compute", exact: true });
  await expect(chooser.getByRole("button", { name: /^Install Veltic Host/ })).toContainText("without a sandbox");
  await expect(chooser).not.toContainText("Fly.io");
  await expect(chooser).not.toContainText("Hetzner");
  await chooser.getByRole("button", { name: /^Run Veltic on your own server/ }).click();
  const own = page.getByRole("dialog", { name: "Run Veltic on your own server", exact: true });
  await expect(own.locator("code").filter({ hasText: "install.sh -o /tmp/veltic-install.sh" })).toBeVisible();
  await expect(own.getByRole("button", { name: "Copy install command" })).toBeVisible();
  await expect(own).toContainText("can't yet join another Veltic instance");
});

test("infrastructure shows this instance, the built-in sandboxes and only your own placements", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto("/settings/organization/general");
  await revealSettingsDetail(page);
  await page.getByRole("button", { name: "Manage infrastructure", exact: true }).click();
  const infrastructure = page.getByRole("dialog", { name: "Infrastructure", exact: true });
  await expect(infrastructure.getByRole("region", { name: "Where Veltic lives" })).toContainText(
    "Development server",
  );
  await expect(infrastructure.getByRole("region", { name: "Veltic Cloud" })).toContainText("Simulated in mock mode");
  const placement = infrastructure.getByRole("region", { name: "Your workspaces by placement" });
  await expect(placement).toContainText(/\d+ workspaces?/);
  await expect(placement).toContainText("Only your own workspaces are counted.");
  await expect(infrastructure).not.toContainText("topology illustration");
  await expect(infrastructure).not.toContainText("prepared self-hosted demo");
});
