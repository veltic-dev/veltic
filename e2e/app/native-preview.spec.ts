import { expect, test, type Page } from "@playwright/test";
import type { NativeBuildInput, NativeState, SimulatorInput } from "@veltic/shared";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";
import { signIn, workspaceId } from "./helpers.ts";

const DEVICE = "D71B4978-4302-4E96-9CF7-C8B50FB53005";
const image = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="195" height="422"><rect width="195" height="422" fill="#e4e7eb"/><text x="20" y="80" font-size="20">Native app</text></svg>',
).toString("base64");
const screenshot = {
  summary: "Simulator screenshot",
  image,
  mimeType: "image/svg+xml",
  screen: { width: 390, height: 844 },
  viewport: { width: 195, height: 422 },
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

async function nativeWorkspace(
  page: Page,
  options: {
    available?: boolean;
    withoutTargets?: boolean;
    stream?: boolean;
    captureError?: string;
    webOnly?: boolean;
    android?: boolean;
  } = {},
) {
  await signIn(page, "Pawel");
  const id = await workspaceId(page, "mobile-reader");
  const state: NativeState = {
    available: options.available ?? true,
    message: options.available === false ? "Native apps need a Mac with Xcode." : "",
    projects: options.webOnly
      ? []
      : options.android
        ? [{ path: "reader-android", kind: "gradle", schemes: ["app"], platform: "android" }]
        : [{ path: "kava-ios/Kava.xcodeproj", kind: "project", schemes: ["Kava"] }],
    devices: options.android
      ? [
          {
            udid: "veltic_test1234",
            name: "Veltic Android",
            runtime: "Android API 36 (google_apis/x86_64)",
            state: "Booted",
            platform: "android",
          },
        ]
      : [
          { udid: DEVICE, name: "Veltic test iPhone", runtime: "iOS 27.0", state: options.stream ? "Booted" : "Shutdown" },
        ],
    build: { status: "idle", summary: "No native build has run yet.", lines: [] },
    stream: options.stream ? { port: 41234, udid: DEVICE } : null,
  };
  const actions: SimulatorInput[] = [];
  const builds: NativeBuildInput[] = [];
  await page.route("**/native-test-viewer", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<html style="height:100%"><body style="margin:0;height:100%;display:flex;align-items:center;justify-content:center"><img alt="Device video" src="data:image/svg+xml;base64,${image}" style="max-width:100%;max-height:100%"></body></html>`,
    }),
  );
  await page.route("**/trpc/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const names = url.pathname.split("/trpc/")[1]!.split(",");
    const input =
      request.method() === "GET" ? JSON.parse(url.searchParams.get("input") ?? "{}") : request.postDataJSON();
    const nativeOnly = names.every((name) =>
      [
        "agents.nativeState",
        "agents.nativeBuild",
        "agents.nativeScreenshot",
        "agents.simulator",
        "agents.livePreview",
      ].includes(name),
    );
    const original = nativeOnly ? null : await route.fetch();
    const result = original ? await original.json() : names.map(() => ({}));
    for (const [index, name] of names.entries()) {
      const args = input[String(index)] ?? {};
      let data;
      if (name === "agents.nativeState") data = state;
      if (name === "agents.get" && result[index]?.result?.data?.id === id) {
        const workspace = result[index].result.data;
        workspace.body.engine = "live";
        if (options.withoutTargets || options.webOnly) {
          delete workspace.body.mobileTargets;
          workspace.body.terminals = workspace.body.terminals.filter(
            (terminal: { nativeTarget?: string }) => !terminal.nativeTarget,
          );
        }
        if (options.webOnly)
          workspace.body.terminals.push({
            id: "app-web",
            name: "Web",
            repo: "kava-ios",
            service: "web",
            port: 3000,
            command: "pnpm dev",
            status: "running",
            lines: [],
          });
      }
      if (name === "agents.livePreview") data = { url: `${WEB}/native-test-viewer`, message: "" };
      if (name === "agents.nativeBuild") {
        builds.push(args);
        state.build = {
          status: "running",
          summary: "Building Kava for iOS Simulator",
          lines: ["$ xcodebuild build -scheme Kava"],
        };
        data = { accepted: true };
      }
      if (name === "agents.simulator") {
        actions.push(args);
        data = args.action === "screenshot" ? screenshot : { summary: "Simulator action completed.", stream: null };
      }
      if (name === "agents.nativeScreenshot") {
        actions.push({ ...args, action: "screenshot" });
        data = options.captureError ? { summary: options.captureError } : screenshot;
      }
      if (data !== undefined) result[index] = { result: { data } };
    }
    await route.fulfill({
      response: original ?? undefined,
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(result),
    });
  });
  await page.goto(`/agents/${id}`);
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  const changed = async () => {
    const database = new pg.Client({ connectionString: DATABASE_URL });
    await database.connect();
    try {
      await database.query("update agent_workspaces set updated_at = now() where id = $1", [id]);
    } finally {
      await database.end();
    }
  };
  return { state, actions, builds, changed };
}

test("a workspace without Mac tooling keeps the interactive native concept", async ({ page }) => {
  await nativeWorkspace(page, { available: false });
  await expect(page.getByText("Interactive concept", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "iOS app concept" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Build and run", exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "iOS build", exact: true }).click();
  await expect(page.getByRole("log", { name: "iOS build terminal output" })).toContainText(
    "Concept only. No native build executed.",
  );
  await expect(page.getByText("Runner not connected", { exact: true })).toBeVisible();
});

test("a Mac workspace discovers native targets and only reports the real build result", async ({ page }) => {
  const harness = await nativeWorkspace(page, { withoutTargets: true });
  await expect(page.getByLabel("Xcode project")).toHaveValue("kava-ios/Kava.xcodeproj");
  await expect(page.getByLabel("Xcode scheme")).toHaveValue("Kava");
  await expect(page.getByLabel("Simulator device")).toHaveValue(DEVICE);
  await expect(page.getByText("Interactive concept", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Build and run", exact: true }).click();
  await expect(page.getByRole("button", { name: "Building…", exact: true })).toBeDisabled();
  expect(harness.builds).toHaveLength(1);
  expect(harness.builds[0]).toMatchObject({
    project: "kava-ios/Kava.xcodeproj",
    scheme: "Kava",
    device: DEVICE,
    platform: "ios",
  });
  await page.getByRole("tab", { name: "iOS build", exact: true }).click();
  await expect(page.getByRole("log", { name: "iOS build terminal output" })).toContainText(
    "$ xcodebuild build -scheme Kava",
  );
  await expect(page.getByText("Build succeeded", { exact: true })).toHaveCount(0);
  harness.state.build = {
    status: "failed",
    summary: "LibraryView.swift: Missing return",
    lines: ["error: LibraryView.swift: Missing return"],
  };
  await harness.changed();
  await expect(page.getByRole("status", { name: "Native build status" })).toContainText("Missing return");
  await expect(page.getByText("Build failed", { exact: true })).toBeVisible();
  await expect(page.getByRole("log", { name: "iOS build terminal output" })).toContainText("error: LibraryView.swift");
});

test("screenshot fallback sends taps and swipes in simulator points with typing and Home", async ({ page }) => {
  const harness = await nativeWorkspace(page);
  harness.state.devices[0]!.state = "Booted";
  await harness.changed();
  const screen = page.getByRole("img", { name: "Live iOS simulator screen", exact: true });
  await expect(screen).toBeVisible();
  await expect(page.getByText("Screenshots · up to 2 per second", { exact: true })).toBeVisible();
  const rect = (await screen.boundingBox())!;
  await screen.click({ position: { x: rect.width / 4, y: rect.height / 2 } });
  await expect.poll(() => harness.actions.some((action) => action.action === "tap")).toBe(true);
  const tap = harness.actions.find((action) => action.action === "tap")!;
  expect(tap.device).toBe(DEVICE);
  expect(tap.x).toBeCloseTo(97.5, 0);
  expect(tap.y).toBeCloseTo(422, 0);
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height * 0.8);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height * 0.2);
  await page.mouse.up();
  await expect.poll(() => harness.actions.some((action) => action.action === "swipe")).toBe(true);
  const swipe = harness.actions.find((action) => action.action === "swipe")!;
  expect(swipe.x).toBeCloseTo(195, 0);
  expect(swipe.y).toBeCloseTo(675.2, 0);
  expect(swipe.toY).toBeCloseTo(168.8, 0);
  await page.getByLabel("Type in simulator").fill("Hello Mac");
  await page.getByRole("button", { name: "Type text", exact: true }).click();
  await expect
    .poll(() => harness.actions.some((action) => action.action === "type" && action.text === "Hello Mac"))
    .toBe(true);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect
    .poll(() => harness.actions.some((action) => action.action === "button" && action.button === "home"))
    .toBe(true);
});

test("live video uses the scoped preview and can switch to screenshots", async ({ page }) => {
  const harness = await nativeWorkspace(page, { stream: true });
  await expect(page.getByTitle("Live iOS simulator")).toBeVisible();
  await expect(page.getByText("Live stream (MJPEG)", { exact: true })).toBeVisible();
  await expect.poll(() => harness.actions.some((action) => action.action === "screenshot")).toBe(true);
  await page.getByLabel("Simulator touch screen").click();
  await expect.poll(() => harness.actions.some((action) => action.action === "tap")).toBe(true);
  expect(harness.actions.find((action) => action.action === "tap")?.x).toBeCloseTo(195, 0);
  expect(harness.actions.find((action) => action.action === "tap")?.y).toBeCloseTo(422, 0);
  await page.getByRole("button", { name: "Use screenshots", exact: true }).click();
  await expect(page.getByRole("img", { name: "Live iOS simulator screen", exact: true })).toBeVisible();
  await expect(page.getByText("Screenshots · up to 2 per second", { exact: true })).toBeVisible();
  expect(harness.actions.some((action) => action.action === "screenshot")).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Preview", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Build and run", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "/tmp/veltic-native-preview-mobile.png" });
});

test("a web-only Mac workspace keeps Web selected and offers native targets", async ({ page }) => {
  await nativeWorkspace(page, { webOnly: true });
  await expect(page.getByLabel("App target")).toHaveValue("web");
  await expect(page.getByTitle("kava-ios live preview")).toBeVisible();
  await expect(page.getByRole("button", { name: "Build and run", exact: true })).toHaveCount(0);
  await page.getByLabel("App target").selectOption("ios");
  await expect(page.getByRole("button", { name: "Build and run", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Xcode project")).toHaveValue("");
});

test("a failed stream falls back only after a message from its scoped frame", async ({ page }) => {
  await nativeWorkspace(page, { stream: true });
  const viewer = page.getByTitle("Live iOS simulator");
  await expect(viewer).toBeVisible();
  await page.evaluate(
    (udid) => window.postMessage({ type: "veltic-native-stream-error", udid }, location.origin),
    DEVICE,
  );
  await expect(viewer).toBeVisible();
  const frame = (await viewer.elementHandle())!.contentFrame();
  await (await frame)!.evaluate(
    (udid) => parent.postMessage({ type: "veltic-native-stream-error", udid }, "*"),
    "other-device",
  );
  await expect(viewer).toBeVisible();
  await (await frame)!.evaluate(
    (udid) => parent.postMessage({ type: "veltic-native-stream-error", udid }, "*"),
    DEVICE,
  );
  await expect(page.getByRole("img", { name: "Live iOS simulator screen", exact: true })).toBeVisible();
  await expect(page.getByText("Screenshots · up to 2 per second", { exact: true })).toBeVisible();
});

test("an Android host builds for its emulator and sends taps, typing, Back and Home", async ({ page }) => {
  const harness = await nativeWorkspace(page, { android: true });
  await expect(page.getByLabel("App target")).toHaveValue("android");
  await expect(page.getByLabel("Gradle project")).toHaveValue("reader-android");
  await expect(page.getByLabel("Android app module")).toHaveValue("app");
  await expect(page.getByLabel("Emulator device")).toHaveValue("veltic_test1234");
  const screen = page.getByRole("img", { name: "Live Android emulator screen", exact: true });
  await expect(screen).toBeVisible();
  const rect = (await screen.boundingBox())!;
  await screen.click({ position: { x: rect.width / 2, y: rect.height / 2 } });
  await expect.poll(() => harness.actions.some((action) => action.action === "tap")).toBe(true);
  const tap = harness.actions.find((action) => action.action === "tap")!;
  expect(tap.platform).toBe("android");
  expect(tap.device).toBe("veltic_test1234");
  await page.getByLabel("Type in emulator").fill("Hello Android");
  await page.getByRole("button", { name: "Type text", exact: true }).click();
  await expect
    .poll(() => harness.actions.some((action) => action.action === "type" && action.text === "Hello Android"))
    .toBe(true);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect
    .poll(() => harness.actions.some((action) => action.action === "button" && action.button === "back"))
    .toBe(true);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect
    .poll(() => harness.actions.some((action) => action.action === "button" && action.button === "home"))
    .toBe(true);
  await page.getByRole("button", { name: "Build and run", exact: true }).click();
  await expect.poll(() => harness.builds.length).toBe(1);
  expect(harness.builds[0]).toMatchObject({ project: "reader-android", scheme: "app", platform: "android" });
});

test("macOS capture explains Screen Recording permission and has no simulator input", async ({ page }) => {
  const permission =
    "Allow Screen Recording for Veltic Host in System Settings > Privacy & Security > Screen Recording.";
  const harness = await nativeWorkspace(page, { captureError: permission });
  await page.getByLabel("App target").selectOption("macos");
  harness.state.build = {
    status: "succeeded",
    platform: "macos",
    summary: "Kava launched on macOS",
    lines: ["Build succeeded."],
  };
  await harness.changed();
  await expect(page.getByText(permission, { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("Simulator device")).toHaveCount(0);
  await expect(page.getByLabel("Type in simulator")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Home", exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "macOS build", exact: true }).click();
  await expect(page.getByRole("log", { name: "macOS build terminal output" })).toContainText("Build succeeded.");
  expect(harness.actions.every((action) => action.action === "screenshot")).toBe(true);
  expect(harness.actions.some((action) => action.platform === "macos")).toBe(true);
});
