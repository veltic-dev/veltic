import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";
import { signIn, setThemeInstant, revealSettingsDetail } from "./helpers.ts";

const directory = "/tmp/veltic-ui/pwa-platform";
async function standalone(page: Page) {
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      query === "(display-mode: standalone)"
        ? Object.defineProperty(original(query), "matches", { value: true })
        : original(query);
  });
}
async function capture(page: Page, surface: string) {
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `${directory}/${surface}.png`, fullPage: true, animations: "disabled" });
}
test.beforeEach(async () => {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    await db.query("delete from signin_rate_limits where key like $1", ["device-code:%"]);
  } finally {
    await db.end();
  }
});

test("code sign-in exchanges for a private cookie, restricts routes, and resumes without sending", async ({
  page,
  browser,
}) => {
  await signIn(page, "Pawel");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const phone = await context.newPage();
    await standalone(phone);
    await phone.goto("/sign-in");
    await expect(phone.getByLabel("Sign-in code", { exact: true })).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const code = await phone.getByLabel("Sign-in code", { exact: true }).innerText();
    await page.goto(`/device?user_code=${code}`);
    await expect(page.getByRole("heading", { name: "Sign in on your phone" })).toBeVisible();
    await expect(page.getByText("Veltic on your phone will see what you can see and act as you.")).toBeVisible();
    await page.getByRole("checkbox", { name: "My phone shows this code", exact: true }).check();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(phone).toHaveURL(/\/m$/);
    await expect(phone.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    const cookies = await context.cookies();
    expect(cookies.some((cookie) => cookie.httpOnly && cookie.sameSite === "Lax")).toBe(true);
    expect(await phone.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("access_token");
    const me = await phone.request.get("/v1/me");
    expect((await me.json()).phoneOnly).toBe(true);
    expect((await phone.request.get("/v1/access-tokens")).status()).toBe(401);
    await phone.goto("/settings/personal/sessions");
    await expect(phone).toHaveURL(/\/m$/);
    await phone.goto("/agents");
    await expect(phone).toHaveURL(/\/m\/agents$/);
    await phone.goto("/m");
    await expect(phone.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    let reads = 0;
    let mutations = 0;
    phone.on("request", (request) => {
      if (request.url().includes("/trpc/") && request.method() === "GET") reads++;
      if (request.url().includes("/trpc/") && request.method() === "POST") mutations++;
    });
    await phone.evaluate(() => {
      const field = document.createElement("textarea");
      field.setAttribute("aria-label", "Unsent draft");
      document.body.append(field);
      field.value = "Keep this draft";
      field.focus();
      window.dispatchEvent(new Event("online"));
    });
    await expect.poll(() => reads).toBeGreaterThan(0);
    expect(mutations).toBe(0);
    await expect(phone.getByRole("textbox", { name: "Unsent draft" })).toHaveValue("Keep this draft");
    await context.setOffline(true);
    await expect(phone.getByText("You're offline. What you see may be out of date.")).toBeVisible();
    await context.setOffline(false);
    await expect(phone.getByText("You're offline. What you see may be out of date.")).toHaveCount(0);
    expect(mutations).toBe(0);
  } finally {
    await context.close();
  }
});

test("a full session stays in a browser tab and maps standalone and install launches", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/agents");
  await expect(page).toHaveURL(/\/agents$/);
  await page.goto("/?source=pwa");
  await expect(page).toHaveURL(/\/m$/);
  await standalone(page);
  await page.goto("/agents");
  await expect(page).toHaveURL(/\/m\/agents$/);
  await page.goto("/m?ask=1&source=pwa");
  await expect(page).toHaveURL(/\/m\?ask=1$/);
});

test("polling respects slow_down, stops on denial, and cookie failures request a new code", async ({ page }) => {
  await standalone(page);
  test.setTimeout(40000);
  await page.route("**/api/auth/device/code", (route) =>
    route.fulfill({
      json: {
        user_code: "ABCD-EFGH",
        device_code: "polling-fixture",
        verification_uri: `${WEB}/device`,
        verification_uri_complete: `${WEB}/device?user_code=ABCD-EFGH`,
        expires_in: 600,
        interval: 5,
      },
    }),
  );
  let polls = 0;
  const started = Date.now();
  const polledAt: number[] = [];
  await page.route("**/api/auth/device/token", (route) => {
    polls++;
    polledAt.push(Date.now());
    return route.fulfill({ status: 400, json: { error: polls === 1 ? "slow_down" : "access_denied" } });
  });
  await page.goto("/sign-in");
  await expect(page.getByLabel("Sign-in code", { exact: true })).toBeVisible();
  await expect.poll(() => polls, { timeout: 20000 }).toBe(2);
  expect(polledAt[0]! - started).toBeGreaterThanOrEqual(5000);
  expect(polledAt[1]! - polledAt[0]!).toBeGreaterThanOrEqual(10000);
  await expect(page.getByText("Sign-in denied.", { exact: true })).toBeVisible();
  await page.route("**/api/auth/device/token", (route) => {
    polls++;
    return route.fulfill({ json: { access_token: "memory-only-fixture", token_type: "Bearer", expires_in: 600 } });
  });
  await page.route("**/api/auth/device/session", (route) => route.abort());
  await page.getByRole("button", { name: "Get a new code" }).click();
  await expect(page.getByLabel("Sign-in code", { exact: true })).toBeVisible();
  await expect(page.getByText("Could not finish signing in. Get a new code.", { exact: true })).toBeVisible({
    timeout: 10000,
  });
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    "memory-only-fixture",
  );
  expect(polls).toBe(3);
});

for (const theme of ["light", "dark"] as const) {
  test(`phone code and expired state in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(
      (value) => localStorage.setItem("veltic.appearance.v1", JSON.stringify({ theme: value })),
      theme,
    );
    await standalone(page);
    await page.goto("/sign-in");
    await expect(page.getByLabel("Sign-in code", { exact: true })).toBeVisible();
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await capture(page, `code-${viewport.width}-${theme}`);
    }
    await page.route("**/api/auth/device/code", (route) =>
      route.fulfill({
        json: {
          user_code: "ABCD-EFGH",
          device_code: "expired-fixture",
          verification_uri: `${WEB}/device`,
          verification_uri_complete: `${WEB}/device?user_code=ABCD-EFGH`,
          expires_in: 1,
          interval: 5,
        },
      }),
    );
    await page.reload();
    await expect(page.getByText("This code has expired.")).toBeVisible();
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await capture(page, `expired-${viewport.width}-${theme}`);
    }
    await page.getByRole("button", { name: "Get a new code" }).click();
    await expect(page.getByLabel("Sign-in code", { exact: true })).toHaveText("ABCD-EFGH");
    await expect(page.getByRole("button", { name: "Email me a link or code", exact: true })).toBeVisible();
  });
  test(`phone approval and Sessions in ${theme}`, async ({ page }) => {
    await signIn(page, "Pawel");
    await setThemeInstant(page, theme);
    const issued = await page.request.post("/api/auth/device/code", {
      headers: { origin: WEB },
      data: { client_id: "veltic-pwa" },
    });
    expect(issued.ok(), await issued.text()).toBe(true);
    const code = await issued.json();
    await page.goto(`/device?user_code=${code.user_code}`);
    await expect(page.getByRole("heading", { name: "Sign in on your phone" })).toBeVisible();
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      await capture(page, `device-${viewport.width}-${theme}`);
    }
    await page.getByRole("checkbox", { name: "My phone shows this code", exact: true }).check();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("Your phone is signed in. You can go back to the app.", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to Veltic", exact: true })).toHaveAttribute("href", "/");
    await expect(page.getByRole("link", { name: "Enter another code", exact: true })).toHaveAttribute("href", "/device");
    const polled = await page.request.post("/api/auth/device/token", {
      headers: { origin: WEB },
      data: {
        client_id: "veltic-pwa",
        device_code: code.device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      },
    });
    expect(polled.ok(), await polled.text()).toBe(true);
    const token = (await polled.json()).access_token;
    // Render the existing Sessions component with its real phone metadata for this screenshot.
    // The production route guard remains enabled and is tested above.
    await page.route("**/trpc/**", async (route) => {
      const names = new URL(route.request().url()).pathname.split("/").at(-1)!.split(",");
      const index = names.indexOf("sessions.list");
      if (index < 0) {
        await route.continue();
        return;
      }
      const original = await route.fetch();
      const data = await original.json();
      const response = await page.request.get("/v1/me/sessions", { headers: { authorization: `Bearer ${token}` } });
      data[index] = { result: { data: await response.json() } };
      await route.fulfill({ response: original, json: data });
    });
    await page.goto("/settings/personal/sessions");
    await revealSettingsDetail(page);
    await expect(page.getByText("This phone", { exact: true })).toBeVisible();
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      if (viewport.width === 390) await revealSettingsDetail(page);
      await capture(page, `sessions-${viewport.width}-${theme}`);
    }
    await page.goto(`/icons/launch-390x844@3x-${theme}.png`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${directory}/launch-${theme}.png` });
  });
}

test("the production shell, manifest, icons and service worker launch offline after one visit", async ({ browser }) => {
  test.setTimeout(60000);
  const root = fileURLToPath(new URL("../..", import.meta.url));
  execFileSync("pnpm", ["-F", "@veltic/web", "build"], {
    cwd: root,
    env: { ...process.env, VITEST_MAX_WORKERS: "2" },
    stdio: "pipe",
  });
  const dist = path.join(root, "apps/web/dist");
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".webmanifest": "application/manifest+json",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
  };
  const server: Server = createServer((request, response) => {
    void (async () => {
      const pathname = new URL(request.url!, "http://localhost").pathname;
      if (/^\/(api|trpc|v1)(\/|$)/.test(pathname)) {
        response.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify({ error: { message: "Sign in", data: { code: "UNAUTHORIZED" } } }));
        return;
      }
      const file = pathname.includes(".") ? pathname : "/index.html";
      try {
        const data = await readFile(path.join(dist, file));
        response.writeHead(200, {
          "content-type": types[path.extname(file)] || "application/octet-stream",
          "cache-control": "no-cache",
        });
        response.end(data);
      } catch {
        response.writeHead(404);
        response.end();
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/sign-in`);
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    const manifest = await (await page.request.get(`${origin}/manifest.webmanifest`)).json();
    expect(manifest).toMatchObject({ name: "Veltic", id: "/", display: "standalone", start_url: "/?source=pwa" });
    for (const icon of manifest.icons) expect((await page.request.get(`${origin}${icon.src}`)).ok()).toBe(true);
    await page.getByRole("textbox", { name: "Email", exact: true }).fill("draft@example.com");
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event("controllerchange")));
    await expect(page.getByText("Update ready ·", { exact: false })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Email", exact: true })).toHaveValue("draft@example.com");
    await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Reload", exact: true }).click()]);
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
    await Promise.all([
      page.waitForEvent("load"),
      page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event("controllerchange"))),
    ]);
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByText("You're offline. What you see may be out of date.")).toBeVisible();
    const cached = await page.evaluate(async () => {
      const keys = await caches.keys();
      return (
        await Promise.all(
          keys.map(async (key) =>
            (await (await caches.open(key)).keys()).map((request) => new URL(request.url).pathname),
          ),
        )
      ).flat();
    });
    expect(cached).toContain("/index.html");
    expect(cached).toContain("/favicon.svg");
    expect(cached).toContain("/fonts/geist-latin.woff2");
    expect(cached.some((path) => /^\/(api|v1|trpc)(\/|$)/.test(path))).toBe(false);
  } finally {
    await context.close();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
