import { setObservabilityTestSender } from "../../apps/api/src/observability-store.ts";

if (process.env.MODEL_MODE !== "mock" || !process.env.DATABASE_URL?.includes("/veltic_e2e_"))
  throw new Error("The browser API fixture requires its isolated mock database.");
await import("../../apps/api/src/main.ts");

// Keep public-address validation real, and replace only the collector transport in tests.
setObservabilityTestSender(async (config) => {
  const target = new URL(config.endpoint);
  if (target.hostname !== "93.184.216.34" || !target.port) throw new Error("Unknown fixture collector.");
  const started = performance.now();
  const response = await fetch(`http://127.0.0.1:${target.port}/v1/traces`, {
    method: "POST",
    headers: { ...config.headers, "content-type": "application/json" },
    body: JSON.stringify({ resourceSpans: [] }),
    signal: AbortSignal.timeout(5000),
  });
  return { delivered: response.ok, durationMs: performance.now() - started, error: response.ok ? null : "Rejected" };
});
