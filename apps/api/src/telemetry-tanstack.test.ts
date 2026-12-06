import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { fakeText } from "@tanstack/ai/testing";
import type { AnyTextAdapter, RunErrorEvent, TextMessageContentEvent } from "@tanstack/ai";
import type { MeteredUsage } from "@veltic/gateway";
import { expect, it } from "vitest";
import { Telemetry } from "./telemetry.ts";
import { tanstackTelemetry } from "./telemetry-tanstack.ts";

const charge: MeteredUsage = {
  input: 100,
  output: 20,
  cacheRead: 0,
  cacheWrite: 0,
  costUsd: 0.000054,
  served: "fixture-model",
  deployment: "fixture-deployment",
};
const options = { model: "fixture-model", messages: [] } as unknown as Parameters<AnyTextAdapter["chatStream"]>[0];

it.each(["cancelled", "truncated", "error event", "synchronous failure", "structured failure"])(
  "ends %s model spans with the charge recorded by adapter cleanup",
  async (mode) => {
    let usage: MeteredUsage | undefined;
    const adapter: AnyTextAdapter = fakeText({ model: "fixture-model" });
    adapter.chatStream =
      mode === "synchronous failure"
        ? () => {
            usage = charge;
            throw new Error("Fixture failed before returning an iterator.");
          }
        : async function* () {
            try {
              yield {
                type: "TEXT_MESSAGE_CONTENT",
                messageId: "fixture-message",
                delta: "Fixture text",
                timestamp: 0,
              } as TextMessageContentEvent;
              if (mode === "error event")
                yield { type: "RUN_ERROR", message: "Fixture error", timestamp: 0 } as RunErrorEvent;
            } finally {
              await Promise.resolve();
              usage = charge;
            }
          };
    adapter.structuredOutput = async () => {
      usage = charge;
      throw new Error("Malformed structured fixture.");
    };
    const traced = tanstackTelemetry({ usage: () => usage, budgetUsd: () => 0.25 }).wrap(adapter);
    const exporter = new InMemorySpanExporter();
    const telemetry = new Telemetry({ operatorExporter: exporter });
    try {
      const work = () =>
        telemetry.run(async () => {
          if (mode === "structured failure")
            return traced.structuredOutput({ chatOptions: options, outputSchema: { type: "object" } });
          for await (const _chunk of traced.chatStream(options)) {
            if (mode === "cancelled") break;
          }
        });
      const error = await work().then(
        () => undefined,
        (cause: unknown) => cause,
      );
      expect(error instanceof Error).toBe(mode !== "cancelled");
      await telemetry.flush();
      const spans = exporter.getFinishedSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0]!.status.code).toBe(2);
      expect(spans[0]!.attributes).toMatchObject({
        "gen_ai.operation.name": "chat",
        "gen_ai.usage.input_tokens": 100,
        "gen_ai.usage.output_tokens": 20,
        "gen_ai.usage.cost": charge.costUsd,
        "veltic.charged_usd": charge.costUsd,
      });
    } finally {
      await telemetry.shutdown();
    }
  },
);
