import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { WEB } from "./env.ts";
import { revealSettingsDetail, projectId, setPrefs, signIn, workspaceId } from "./helpers.ts";

// Opt in on a fresh mock instance: REVIEW_SHOTS=1 APP_BROWSER_PATH=/usr/bin/chromium pnpm test:app review-shots.
test.skip(process.env.REVIEW_SHOTS !== "1", "Set REVIEW_SHOTS=1 to capture the design review.");
test.use({ actionTimeout: 10_000, navigationTimeout: 15_000 });
const destination = process.env.REVIEW_SHOTS_DIR ?? "/tmp/veltic-deleg/review";
const surfaces = [
  "Home",
  "Board collapsed",
  "Board expanded",
  "Suggestion",
  "Task from suggestion",
  "Agent workspace",
  "Share changes summary",
  "Review checks and summary",
  "Project General",
  "Project Agents",
  "Project Integrations",
  "Project People",
  "Organization People",
  "Organization Billing",
  "Organization Network",
  "Organization Audit log",
  "Agent Runtime",
  "Repositories",
  "Start agent",
  "Sign in",
];

async function post(request: APIRequestContext, path: string, data: object, revision?: number) {
  const response = await request.post(`/v1${path}`, {
    headers: {
      "idempotency-key": crypto.randomUUID(),
      ...(revision === undefined ? {} : { "if-match": String(revision) }),
    },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

test("curated whole-app design review", async ({ page, request, browser }) => {
  test.setTimeout(180_000);
  await mkdir(destination, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await signIn(page, "Pawel");
  await setPrefs(page, { appearance: { theme: "dark" } });
  const lumen = await projectId(page, "lumen");
  const workspace = await workspaceId(page, "email-signin");
  const tasks: Array<{ id: string; key: string }> = await (
    await page.request.get(`/v1/projects/${lumen}/tasks`)
  ).json();
  const task = tasks.find((row) => row.key === "LUM-21")!;
  const captures: Array<{ surface: number; width: number; theme: string; path: string }> = [];
  const failures: string[] = [];
  const shot = async (surface: number, width = 1280, theme = "dark") => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const path = `${destination}/${String(surface).padStart(2, "0")}-${width}-${theme}.png`;
    await page.screenshot({ path, animations: "disabled" });
    captures.push({ surface, width, theme, path });
    const details = process.env.COHESION_SHOTS_DIR;
    if (!details || surface !== 8) return;
    await mkdir(details, { recursive: true });
    const viewport = page.viewportSize()!;
    const originalTheme = await page.locator("html").getAttribute("data-theme");
    for (const detailWidth of [1280, 390]) {
      await page.setViewportSize({ width: detailWidth, height: detailWidth === 390 ? 844 : 1000 });
      for (const detailTheme of ["dark", "light"]) {
        await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), detailTheme);
        await page.getByRole("dialog").getByRole("region", { name: "Checks", exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({
          path: `${details}/review-summary-${detailWidth}-${detailTheme}.png`,
          animations: "disabled",
        });
      }
    }
    await page.setViewportSize(viewport);
    await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value ?? "dark"), originalTheme);
  };
  const capture = async (surface: number, run: () => Promise<void>) => {
    await test.step(`${surface}. ${surfaces[surface - 1]}`, async () => {
      try {
        await run();
      } catch (error) {
        failures.push(`${surface}. ${surfaces[surface - 1]}: ${String(error)}`);
      }
    });
  };
  const board = async (expanded: boolean) => {
    await page.goto(`/projects/${lumen}`);
    await expect(page.getByRole("heading", { name: "Board", exact: true })).toBeVisible();
    if (page.viewportSize()!.width > 760) {
      const toggle = page.getByRole("button", { name: /(?:Expand|Collapse) Suggested/ });
      await expect(toggle).toBeVisible();
      if ((await toggle.getAttribute("aria-expanded")) !== String(expanded)) await toggle.click();
    }
  };
  const suggestion = async () => {
    await board(true);
    await page.getByRole("button", { name: "Urgent suggestion", exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Evidence", exact: true })).toBeVisible();
  };
  const settings = async (scope: string, section: string, id?: string) => {
    await page.goto(`/settings/${scope}/${section}${id ? `?id=${id}` : ""}`);
    await revealSettingsDetail(page);
    await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
    await expect(page.getByRole("dialog").getByText("Loading…", { exact: true })).toHaveCount(0);
  };
  const agent = async () => {
    await page.goto(`/agents/${workspace}`);
    await expect(page.getByRole("heading", { name: "Email sign-in", level: 1 })).toBeVisible();
    if (page.viewportSize()!.width > 760) {
      await expect(page.getByRole("region", { name: "Workspace terminals" })).toBeVisible();
      await expect(page.locator("iframe")).toBeVisible();
      await expect(page.frameLocator("iframe").getByLabel("Email address")).toBeVisible();
    }
  };

  // An actual pending invitation supplies the Home row, without modifying the seed or app.
  const signed = await request.post("/api/auth/sign-in/email", {
    headers: { origin: WEB },
    data: { email: "olga@example.com", password: "veltic-dev-password" },
  });
  expect(signed.ok()).toBe(true);
  const organization = await (await request.get("/v1/organization/settings")).json();
  await post(
    request,
    "/organization/join-invitations",
    { email: "pawel@example.com", role: "member", projects: [] },
    organization.revision,
  );

  await capture(1, async () => {
    await page.goto("/");
    await expect(page.getByRole("main")).toContainText("Orbit Co invited you");
    await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
    await shot(1);
  });
  await capture(2, async () => {
    await board(false);
    await shot(2);
  });
  await capture(3, async () => {
    await board(true);
    await shot(3);
  });
  await capture(4, async () => {
    await suggestion();
    await shot(4);
  });
  await capture(5, async () => {
    await page.goto(`/projects/${lumen}`);
    await page.getByRole("button", { name: "Add the workspace switcher", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("From a suggestion by Preview Walkthrough");
    await shot(5);
  });
  await capture(6, async () => {
    await agent();
    await shot(6);
  });
  await capture(7, async () => {
    await agent();
    await page.getByRole("button", { name: "Share changes", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "How it was built" })).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText("No checks ran yet");
    await expect(page.getByRole("dialog")).not.toContainText("unknown");
    await shot(7);
    await page.getByRole("dialog").getByRole("button", { name: "Share for review", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
  });
  await capture(8, async () => {
    await page.goto(`/projects/${lumen}?task=${task.id}`);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("How it was built", { exact: true })).toBeVisible();
    await dialog.getByText("How it was built", { exact: true }).click();
    await expect(dialog.getByRole("region", { name: "Checks", exact: true })).toContainText("No checks ran yet");
    await expect(dialog).not.toContainText("unknown");
    await dialog
      .getByText(/\d+ of \d+ checks? passed/)
      .first()
      .click();
    await shot(8);
  });
  for (const [surface, scope, section, id] of [
    [9, "project", "general", lumen],
    [10, "project", "agents", lumen],
    [11, "project", "integrations", lumen],
    [12, "project", "people", lumen],
    [13, "organization", "people"],
    [14, "organization", "billing"],
    [15, "organization", "network"],
    [16, "organization", "audit"],
    [17, "agent", "runtime", workspace],
  ] as const)
    await capture(surface, async () => {
      await settings(scope, section, id);
      await shot(surface);
    });
  await capture(18, async () => {
    await page.goto(`/projects/${lumen}/repositories`);
    await expect(page.getByRole("heading", { name: "Repositories", exact: true })).toBeVisible();
    await shot(18);
  });
  await capture(19, async () => {
    await page.goto(`/projects/${lumen}/agents`);
    await page.getByRole("button", { name: "Start agent", exact: true }).first().click();
    await expect(page.getByRole("dialog", { name: "Start an agent" })).toBeVisible();
    await expect(page.getByRole("dialog").getByLabel("What should it work on?")).toBeVisible();
    await expect(page.getByRole("dialog").getByLabel("Name", { exact: true })).toBeVisible();
    await shot(19);
  });
  const publicContext = await browser.newContext({
    baseURL: WEB,
    viewport: { width: 1280, height: 1000 },
    reducedMotion: "reduce",
  });
  const publicPage = await publicContext.newPage();
  for (const width of [1280, 390]) {
    await publicPage.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await publicPage.addInitScript(() =>
      localStorage.setItem("veltic.appearance.v1", JSON.stringify({ theme: "dark" })),
    );
    await publicPage.goto("/sign-in");
    await expect(publicPage.getByLabel("Password", { exact: true })).toBeVisible();
    await publicPage.evaluate(() => document.fonts.ready);
    const path = `${destination}/20-${width}-dark.png`;
    await publicPage.screenshot({ path, animations: "disabled" });
    captures.push({ surface: 20, width, theme: "dark", path });
  }
  await publicContext.close();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(2, async () => {
    await board(false);
    await shot(2, 390);
  });
  await capture(4, async () => {
    await suggestion();
    await shot(4, 390);
  });
  await capture(6, async () => {
    await agent();
    await shot(6, 390);
    for (const panel of ["Preview", "Terminals"]) {
      await page.getByRole("tab", { name: panel, exact: true }).click();
      if (panel === "Preview") await expect(page.frameLocator("iframe").getByLabel("Email address")).toBeVisible();
      await page.screenshot({ path: `${destination}/06-390-dark-${panel.toLowerCase()}.png`, animations: "disabled" });
    }
  });
  await capture(11, async () => {
    await settings("project", "integrations", lumen);
    await shot(11, 390);
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await setPrefs(page, { appearance: { theme: "light" } });
  for (const surface of [1, 3, 13])
    await capture(surface, async () => {
      if (surface === 1) {
        await page.goto("/");
        await expect(page.getByRole("region", { name: "Today" })).toBeVisible();
      }
      if (surface === 3) await board(true);
      if (surface === 13) await settings("organization", "people");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await shot(surface, 1280, "light");
    });
  const sheets = [
    captures.filter((c) => c.width === 1280 && c.theme === "dark" && c.surface <= 8),
    captures.filter((c) => c.width === 1280 && c.theme === "dark" && c.surface >= 9 && c.surface <= 16),
    captures.filter((c) => c.width === 1280 && (c.surface >= 17 || c.theme === "light")),
    captures.filter((c) => c.width === 390).sort((a, b) => a.surface - b.surface),
  ];
  await writeFile(`${destination}/manifest.json`, JSON.stringify({ captures, failures }, null, 2));
  const font =
    process.env.REVIEW_SHOTS_FONT ?? execFileSync("fc-match", ["-f", "%{file}", "sans-serif"], { encoding: "utf8" });
  for (const [index, sheet] of sheets.entries())
    execFileSync("montage", [
      "-font",
      font,
      "-pointsize",
      "20",
      "-fill",
      "white",
      "-background",
      "#222",
      ...sheet.flatMap((c) => [
        "-label",
        `${c.surface}. ${surfaces[c.surface - 1]}${c.theme === "light" ? " (light)" : ""}`,
        c.path,
      ]),
      "-tile",
      index === 3 ? "5x1" : "2x4",
      "-geometry",
      index === 3 ? "330x+4+4" : "900x+6+6",
      `${destination}/sheet-${index + 1}.png`,
    ]);
  expect(failures, "Surfaces that failed to render").toEqual([]);
});
