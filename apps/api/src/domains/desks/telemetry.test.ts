import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { resetGatewayHealth, type MeteredUsage, type SpendScope } from "@veltic/gateway";
import { afterEach, expect, it, vi } from "vitest";
import { Telemetry, withTelemetryScope } from "../../telemetry.ts";
import { traceDeskEmbedding } from "./telemetry.ts";

afterEach(() => {
  resetGatewayHealth();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([true, false])(
  "traces embedding usage and redacted input even when vector validation succeeds=%s",
  async (valid) => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "fixture-key");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          data: [{ index: 0, embedding: Array<number>(valid ? 768 : 2).fill(1) }],
          usage: { prompt_tokens: 10 },
        }),
      ),
    );
    const record = vi.fn<(usage: MeteredUsage) => Promise<void>>(async () => {});
    const scope: SpendScope = {
      label: "desk:embedding-fixture",
      reserve: async () => ({ ok: true, maxCostUsd: 0.02 }),
      record,
    };
    const exporter = new InMemorySpanExporter();
    const operator = new InMemorySpanExporter();
    const telemetry = new Telemetry({
      operatorExporter: operator,
      loadOrganization: async () => ({
        accountId: "account",
        endpoint: "https://collector.example/v1/traces",
        protocol: "http/json",
        headers: {},
        captureContent: true,
        revision: 1,
      }),
      organizationExporter: () => exporter,
    });
    try {
      const value = await telemetry.run(() =>
        withTelemetryScope(
          {
            accountId: "account",
            deskId: "desk",
            runId: "run",
            deskScope: "project",
            projectId: "project",
            redact: (text) => text.replaceAll("secret-fixture", "[redacted]"),
          },
          () => traceDeskEmbedding(["Findings secret-fixture"], scope).catch((error: unknown) => error),
        ),
      );
      expect(value instanceof Error).toBe(!valid);
      expect(record).toHaveBeenCalledOnce();
      await telemetry.flush();
      const [span] = exporter.getFinishedSpans();
      expect(span!.name).toBe("embeddings Nomic Embed Text v1.5");
      expect(span!.attributes).toMatchObject({
        "gen_ai.operation.name": "embeddings",
        "gen_ai.usage.input_tokens": 10,
        "gen_ai.usage.cost": record.mock.calls[0]![0].costUsd,
        "veltic.charged_usd": record.mock.calls[0]![0].costUsd,
      });
      expect(span!.status.code).toBe(valid ? 0 : 2);
      expect(JSON.stringify(exporter.getFinishedSpans())).not.toContain("secret-fixture");
      expect(JSON.stringify(operator.getFinishedSpans())).not.toContain("Findings");
    } finally {
      await telemetry.shutdown();
    }
  },
);
