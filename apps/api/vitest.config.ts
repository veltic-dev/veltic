import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: { MODEL_MODE: "mock" },
    globalSetup: ["./test/global-setup.ts"],
    // Real Postgres pools and Git subprocesses share the runner's two CPUs.
    maxWorkers: Number(process.env.VITEST_MAX_WORKERS ?? 2),
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
