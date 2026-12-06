import { defineConfig } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.MVP_PORT || 4180);
export default defineConfig({
  testDir: ".",
  testMatch: ["mvp.spec.ts", "*.flows.spec.ts"],
  fullyParallel: true,
  workers: 3,
  retries: 0,
  outputDir: "test-results-mvp",
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${port}/mockups-mvp/`,
    browserName: "chromium",
    launchOptions: process.env.MVP_BROWSER_PATH ? { executablePath: process.env.MVP_BROWSER_PATH } : {},
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `python3 -m http.server ${port} --bind 127.0.0.1 --directory "${root}"`,
    url: `http://127.0.0.1:${port}/mockups-mvp/`,
    reuseExistingServer: !process.env.CI,
  },
});
