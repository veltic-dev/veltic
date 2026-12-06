import { defineConfig } from "@playwright/test";
/* cleanup area */
import { API_PORT, DATABASE, DATABASE_URL, GITHUB_PORT, PREVIEW_ORIGIN, PREVIEW_PORT, WEB, WEB_PORT } from "./env.ts";

/* Browser tests for the real app: the API and web dev servers against a fresh database.
   The mockup suite keeps its own config (playwright.mvp.config.ts). */
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  workers: 1,
  globalSetup: "./single-worker.ts",
  retries: 0,
  reporter: "list",
  outputDir: "../test-results-app",
  use: {
    baseURL: WEB,
    viewport: { width: 1440, height: 900 },
    launchOptions: process.env.APP_BROWSER_PATH ? { executablePath: process.env.APP_BROWSER_PATH } : {},
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "node --import tsx github-fake.ts",
      url: `http://127.0.0.1:${GITHUB_PORT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "node --import tsx prepare-db.ts && node --import tsx api.ts",
      url: `http://127.0.0.1:${API_PORT}/health`,
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: "",
        OTEL_EXPORTER_OTLP_HEADERS: "operator-only=operator-secret-fixture",
        OTEL_EXPORTER_OTLP_TRACES_HEADERS: "operator-traces=trace-secret-fixture",
        OTEL_EXPORTER_OTLP_METRICS_HEADERS: "operator-metrics=metric-secret-fixture",
        API_PORT: String(API_PORT),
        DATABASE_URL,
        WEB_ORIGIN: WEB,
        API_ORIGIN: WEB,
        PREVIEW_PORT: String(PREVIEW_PORT),
        PREVIEW_ORIGIN,
        MODEL_MODE: "mock",
        VELTIC_GIT_DIR: `/tmp/${DATABASE}-git`,
        VELTIC_OPERATOR_EMAILS: "pawel@example.com",
        VELTIC_SECRETS_KEY: Buffer.alloc(32, 11).toString("base64"),
        GITHUB_API_ORIGIN: `http://127.0.0.1:${GITHUB_PORT}`,
        GITHUB_WEB_ORIGIN: `http://127.0.0.1:${GITHUB_PORT}`,
        GITHUB_APP_ID: "",
        GITHUB_APP_SLUG: "",
        GITHUB_APP_CLIENT_ID: "",
        GITHUB_APP_CLIENT_SECRET: "",
        GITHUB_APP_PRIVATE_KEY: "",
        GITHUB_APP_WEBHOOK_SECRET: "",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "pnpm -F @veltic/web exec vite",
      url: WEB,
      env: { WEB_PORT: String(WEB_PORT), API_URL: `http://127.0.0.1:${API_PORT}` },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
