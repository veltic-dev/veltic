import { test, expect, type Page } from "@playwright/test";
import { fork, type ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { API_PORT, DATABASE, DATABASE_URL, WEB_PORT } from "./env.ts";
import { signIn } from "./helpers.ts";

const port = WEB_PORT + 10000;
const web = `http://localhost:${port}`;
const shots = "selfhost-bootstrap";
const mergeShots = "selfhost-merge";
let fixture: ChildProcess;
let code: string;
let api: string;
test.beforeAll(async () => {
  fixture = fork(fileURLToPath(new URL("./bootstrap-api.ts", import.meta.url)), [], {
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      ...process.env,
      DATABASE_URL: DATABASE_URL.replace(`/${DATABASE}`, `/${DATABASE}_bootstrap`),
      NODE_ENV: "test",
      MODEL_MODE: "mock",
      SANDBOX_DRIVER: "runner",
      RUNNER_ENROLLMENT_FILE: `/tmp/${DATABASE}-bootstrap-enrollment/runner-enrollment`,
      VELTIC_DOMAIN: "",
      VELTIC_SETUP: "on",
      VELTIC_SIGNUPS: "closed",
      VELTIC_DEV_PASSWORDS: "0",
      VELTIC_SECRETS_KEY: Buffer.alloc(32, 37).toString("base64"),
      BETTER_AUTH_SECRET: "selfhost-bootstrap-browser-test-secret",
      API_ORIGIN: web,
      WEB_ORIGIN: web,
      WEB_PORT: String(port),
      API_PORT: String(API_PORT + 10000),
      VELTIC_GIT_DIR: `/tmp/${DATABASE}-bootstrap-git`,
      VELTIC_OPERATOR_EMAILS: "",
      SMTP_URL: "",
      RESEND_API_KEY: "",
      EMAIL_FROM: "",
    },
  });
  let failure = "";
  fixture.stderr?.on("data", (chunk) => {
    failure = (failure + chunk).slice(-2500);
  });
  const ready = await Promise.race([
    once(fixture, "message"),
    once(fixture, "exit").then(() => {
      throw new Error(`Setup fixture failed: ${failure}`);
    }),
  ]);
  ({ code, api } = ready[0]);
  await expect
    .poll(
      async () =>
        fetch(web)
          .then((r) => r.status)
          .catch(() => 0),
      { timeout: 30000 },
    )
    .toBe(200);
});
test.afterAll(async () => {
  if (!fixture || fixture.exitCode !== null) return;
  fixture.kill("SIGTERM");
  await once(fixture, "exit");
});
async function capture(page: Page, step: string, folder = shots) {
  const directory = test.info().outputPath(folder);
  await mkdir(directory, { recursive: true });
  await page.addStyleTag({
    content: "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  for (const theme of ["light", "dark"])
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(async (value) => {
        document.documentElement.setAttribute("data-theme", value);
        await document.fonts.ready;
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }, theme);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `${directory}/${step}-${width}x${height}-${theme}.png` });
      if (await page.evaluate(() => document.documentElement.scrollHeight > innerHeight))
        await page.screenshot({ path: `${directory}/${step}-${width}x${height}-${theme}-full.png`, fullPage: true });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("fresh instance setup, model key, optional email and operator settings", async ({ page, request }) => {
  test.setTimeout(90000);
  expect((await request.get(`${api}/v1/me`, { maxRedirects: 0 })).status()).toBe(307);
  await page.goto(web);
  await expect(page).toHaveURL(`${web}/setup`);
  await expect(page.getByRole("heading", { name: "Set up Veltic", exact: true })).toBeVisible();
  await capture(page, "01-setup-code");
  await page.getByLabel("Setup code", { exact: true }).fill("ZZZZ-ZZZZ");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("invalid");
  await page.getByLabel("Setup code", { exact: true }).fill(code);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Create your owner account" })).toBeVisible();
  await capture(page, "02-owner");
  await page.getByLabel("Your name", { exact: true }).fill("Alex Morgan");
  await page.getByLabel("Email", { exact: true }).fill("alex@bootstrap.example");
  await page.getByLabel("Password", { exact: true }).fill("river cabin lanterns 2026");
  await page.getByLabel("Organization name", { exact: true }).fill("Morgan Studio");
  await page.route("**/api/auth/sign-in/email", (route) => route.abort(), { times: 1 });
  await page.getByRole("button", { name: "Create owner account" }).click();
  await page.getByRole("link", { name: "Sign in to continue setup", exact: true }).click();
  await page.getByLabel("Email", { exact: true }).fill("alex@bootstrap.example");
  await page.getByLabel("Password", { exact: true }).fill("river cabin lanterns 2026");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Choose how agents sign in" })).toBeVisible();
  await page.request.post(`${web}/api/auth/sign-out`, { headers: { origin: web } });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill("alex@bootstrap.example");
  await page.getByLabel("Password", { exact: true }).fill("river cabin lanterns 2026");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(`${web}/setup`);
  await expect(page.getByRole("heading", { name: "Choose how agents sign in" })).toBeVisible();
  await capture(page, "03-models");
  await expect(
    page.getByText("New agents start on Claude Sonnet 5.5. Ask and Desks use Claude Haiku 5.5.", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("Model provider").selectOption("google");
  await expect(page.getByText(/Ask and Desks need an Anthropic, OpenAI, OpenRouter or Fireworks key/)).toBeVisible();
  await page.getByLabel("Model provider").selectOption("fireworks");
  await expect(page.getByText("New agents, Ask and Desks use DeepSeek V4.1 Flash.", { exact: true })).toBeVisible();
  await page.getByLabel("API key", { exact: true }).fill("fw-browser-fixture-model-key");
  await page.route("**/trpc/settings.checkProviderKey*", (route) => route.abort(), { times: 1 });
  await page.getByRole("button", { name: "Save and check key" }).click();
  await page.getByRole("button", { name: "Check saved key", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Fireworks key works" })).toBeVisible();
  await expect(page.getByText("New agents, Ask and Desks use DeepSeek V4.1 Flash.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connect your tools" })).toBeVisible();
  await capture(page, "04-connections");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: /Use official CLIs only/ }).click();
  await expect(page.getByRole("note")).toContainText(
    "Ask and Desks stay off until you add a model key in Organization → Models",
  );
  await capture(page, "04b-official-clis-only");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Continue with saved key", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Connect your tools" })).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);
  const popup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Connect GitHub" }).click();
  const github = await popup;
  await expect(github.getByRole("button", { name: "Set up the Veltic GitHub App" })).toBeVisible();
  await github.close();
  await page.getByLabel("Delivery provider").selectOption("smtp");
  await page.getByLabel("From address").fill("hello@bootstrap.example");
  await page.getByLabel("SMTP URL", { exact: true }).fill("smtps://fixture:password@mail.bootstrap.example:465");
  await capture(page, "05-smtp");
  await page.getByRole("button", { name: "Save email settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Email settings saved" })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).toHaveURL(`${web}/`);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect((await request.get(`${api}/setup`)).status()).toBe(404);
  const runnerConnected = once(fixture, "message");
  fixture.send("connect-runner");
  expect((await runnerConnected)[0]).toMatchObject({ type: "runner-connected", runner: { status: "connected" } });
  await page.goto(`${web}/settings/organization/instance`);
  await expect(page.getByRole("heading", { name: "Instance", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Settings content" })).toContainText("Up to date");
  await capture(page, "06-instance");
  const runner = page.getByRole("region", { name: "Instance runner", exact: true });
  await expect(runner).toContainText("Connected");
  await expect(runner).toContainText(`sha256:${"b".repeat(64)}`);
  await capture(page, "instance-connected", mergeShots);
  await page.setViewportSize({ width: 390, height: 844 });
  await runner.getByRole("button", { name: "Revoke runner", exact: true }).click();
  await expect(runner.getByRole("button", { name: "Keep runner", exact: true })).toBeFocused();
  await expect(runner.getByRole("group")).toHaveAccessibleName(
    "Revoke runner? Running agents stop. Restart the runner to enroll again.",
  );
  await capture(page, "instance-revoke", mergeShots);
  await runner.getByRole("button", { name: "Keep runner", exact: true }).click();
  await expect(runner.getByRole("button", { name: "Revoke runner", exact: true })).toBeFocused();
  await runner.getByRole("button", { name: "Rotate enrollment", exact: true }).click();
  await expect(runner.getByRole("button", { name: "Keep", exact: true })).toBeFocused();
  await expect(runner.getByRole("group")).toHaveAccessibleName(
    "Rotate the enrollment secret? The runner reconnects after a restart.",
  );
  await runner.getByRole("button", { name: "Rotate", exact: true }).click();
  await expect(runner.getByRole("status")).toHaveText("Enrollment rotated. Restart the runner to reconnect.");
  await expect(runner).toContainText("Offline");
  await page.reload();
  await expect(runner).toContainText("Offline");
  await runner.getByRole("button", { name: "Revoke runner", exact: true }).click();
  await runner.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(runner.getByRole("status")).toHaveText("Runner revoked. Restart the runner to enroll again.");
  await page.getByRole("switch", { name: "Sign in with password" }).focus();
  await page.getByRole("switch", { name: "Sign in with password" }).press("Space");
  await expect(page.getByRole("switch", { name: "Sign in with password" })).not.toBeChecked();
  await page.request.post(`${web}/api/auth/sign-out`, { headers: { origin: web } });
  await page.goto(`${web}/sign-in`);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
  await capture(page, "07-email-signin");
});

test("ordinary members cannot see the instance settings entry", async ({ page }) => {
  await signIn(page, "Sarah");
  await page.goto("/settings/organization/general");
  await expect(page.getByRole("dialog", { name: "Organization settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Instance", exact: true })).toHaveCount(0);
});
