import { setThemeInstant } from "./helpers.ts";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";
import { signIn, revealSettingsDetail } from "./helpers.ts";

const directory = "/tmp/veltic-ui/security-merge";
test.beforeEach(async () => {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query("delete from signin_rate_limits where key like $1", ["device-code:%"]);
  } finally {
    await client.end();
  }
});
const codeFor = async (page: Page) => {
  const response = await page.request.post("/api/auth/device/code", {
    headers: { origin: WEB },
    data: { client_id: "veltic-ios" },
  });
  expect(response.status()).toBe(200);
  return response.json() as Promise<{ user_code: string; device_code: string }>;
};
async function signedPhone(page: Page) {
  const code = await codeFor(page);
  expect((await page.request.get(`/api/auth/device?user_code=${code.user_code}`)).ok()).toBe(true);
  expect(
    (
      await page.request.post("/api/auth/device/approve", {
        headers: { origin: WEB },
        data: { userCode: code.user_code },
      })
    ).ok(),
  ).toBe(true);
  const token = await page.request.post("/api/auth/device/token", {
    headers: { origin: WEB },
    data: {
      client_id: "veltic-ios",
      device_code: code.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    },
  });
  expect(token.ok()).toBe(true);
  return (await token.json()).access_token as string;
}
async function clearOtherSessions(page: Page) {
  const sessions = (await (await page.request.get("/v1/me/sessions")).json()) as Array<{
    id: string;
    current: boolean;
    revision: number;
  }>;
  const current = sessions.find((session) => session.current)!;
  const response = await page.request.post(`/v1/me/sessions/${current.id}/revoke-others`, {
    data: {},
    headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(current.revision) },
  });
  expect(response.ok()).toBe(true);
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test("signed-out device approval returns to its code after sign-in", async ({ page }) => {
  const code = await codeFor(page);
  await page.goto(`/device?user_code=${code.user_code}`);
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign in as Pawel" }).click();
  await expect(page.getByRole("heading", { name: "Sign in on your iPhone" })).toBeVisible();
  await expect(page.getByLabel("Code from your iPhone")).toHaveValue(code.user_code);
  await expect(page.getByText("Does your iPhone show this code?")).toBeVisible();
  await expect(page.getByText("Only approve a code you requested on your own iPhone just now.")).toBeVisible();
  await expect(page.getByText(/^Requested .* ago from /)).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await page.getByRole("checkbox", { name: "My iPhone shows this code." }).check();
  const otherCode = await codeFor(page);
  await page.getByLabel("Code from your iPhone").fill(otherCode.user_code);
  await expect(page.getByRole("checkbox", { name: "My iPhone shows this code." })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await page.getByLabel("Code from your iPhone").fill(code.user_code);
  await page.getByRole("checkbox", { name: "My iPhone shows this code." }).check();
  let releaseApproval!: () => void;
  const approvalGate = new Promise<void>((resolve) => (releaseApproval = resolve));
  await page.route("**/api/auth/device/approve", async (route) => {
    await approvalGate;
    await route.continue();
  });
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  try {
    await expect(page.getByRole("button", { name: "Approving…", exact: true })).toBeDisabled();
  } finally {
    releaseApproval();
  }
  await expect(page.getByRole("status").filter({ hasText: /iPhone/ })).toHaveText(
    "Your iPhone is signed in. You can go back to the app.",
  );
  const token = await page.request.post("/api/auth/device/token", {
    headers: { origin: WEB },
    data: {
      client_id: "veltic-ios",
      device_code: code.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    },
  });
  expect(token.ok()).toBe(true);
});
test("an editable code can be denied, and used or invalid codes show plain errors", async ({ page }) => {
  await signIn(page, "Pawel");
  const code = await codeFor(page);
  await page.goto("/device");
  await page.getByLabel("Code from your iPhone").fill(code.user_code.toLowerCase().replace("-", ""));
  await expect(page.getByLabel("Code from your iPhone")).toHaveValue(code.user_code);
  await page.getByRole("button", { name: "Deny", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: /iPhone/ })).toHaveText(
    "Sign-in denied. Your iPhone wasn't signed in.",
  );
  await page.goto(`/device?user_code=${code.user_code}`);
  await expect(page.getByRole("alert")).toContainText("invalid or has already been used");
  await page.getByLabel("Code from your iPhone").fill("ABCD-EFGH");
  await expect(page.getByRole("alert")).toContainText("invalid or has already been used");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
});
test("Sessions revokes an iPhone and other sessions while retaining this browser", async ({ page }) => {
  await signIn(page, "Pawel");
  await clearOtherSessions(page);
  const token = await signedPhone(page);
  await page.goto("/settings/personal/sessions");
  await expect(page.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Enter phone code", exact: true }).click();
  await expect(page).toHaveURL(/\/device$/);
  await page.goto("/settings/personal/sessions");
  await expect(page.getByText("This browser", { exact: true })).toBeVisible();
  await expect(page.getByText("Veltic for iPhone", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sign out Veltic for iPhone", exact: true }).click();
  await expect(page.getByText("Veltic for iPhone", { exact: true })).toHaveCount(0);
  expect((await page.request.get("/v1/me", { headers: { authorization: `Bearer ${token}` } })).status()).toBe(401);
  await signedPhone(page);
  await page.reload();
  await page.getByRole("button", { name: "Sign out other sessions", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your other sessions are signed out." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out This browser", exact: true })).toBeVisible();
  await expect(page.getByText("Veltic for iPhone", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out This browser", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
});
for (const theme of ["light", "dark"] as const)
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`device and Sessions at ${viewport.width} in ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await signIn(page, "Pawel");
      await clearOtherSessions(page);
      await setThemeInstant(page, theme);
      const token = await signedPhone(page);
      const code = await codeFor(page);
      await page.goto(`/device?user_code=${code.user_code}`);
      await expect(page.getByLabel("Code from your iPhone")).toBeVisible();
      await expect(page.getByLabel("Code from your iPhone")).toHaveCSS("font-size", "24px");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await noOverflow(page);
      await mkdir(directory, { recursive: true });
      await page.screenshot({
        path: `${directory}/device-${viewport.width}x${viewport.height}-${theme}.png`,
        fullPage: true,
      });
      await page.getByRole("checkbox", { name: "My iPhone shows this code." }).check();
      await page.getByRole("button", { name: "Approve", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: /iPhone/ })).toContainText("Your iPhone is signed in.");
      await page.goto("/settings/personal/sessions");
      await revealSettingsDetail(page);
      await expect(page.getByText("This browser", { exact: true })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await noOverflow(page);
      await page.screenshot({
        path: `${directory}/sessions-${viewport.width}x${viewport.height}-${theme}.png`,
        fullPage: true,
      });
      // Keep the screenshot list short and leave subsequent tests with just their own sessions.
      const response = await page.request.get("/v1/me/sessions");
      const sessions = (await response.json()) as Array<{
        id: string;
        name: string;
        current: boolean;
        revision: number;
      }>;
      for (const session of sessions.filter((s) => !s.current))
        await page.request.post(`/v1/me/sessions/${session.id}/revoke`, {
          data: {},
          headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(session.revision) },
        });
      expect((await page.request.get("/v1/me", { headers: { authorization: `Bearer ${token}` } })).status()).toBe(401);
    });
  }

test("Sessions stays private between developers sharing a project", async ({ page, browser }) => {
  await signIn(page, "Pawel");
  await clearOtherSessions(page);
  await signedPhone(page);
  const context = await browser.newContext();
  try {
    const teammate = await context.newPage();
    await signIn(teammate, "Sarah");
    await teammate.goto("/settings/personal/sessions");
    await expect(teammate.getByText("This browser", { exact: true })).toBeVisible();
    await expect(teammate.getByText("Veltic for iPhone", { exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
