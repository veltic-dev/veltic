import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { expect, it } from "vitest";
import { Telemetry, telemetrySpan, traceModelCall, withTelemetryScope } from "../src/telemetry.ts";

it("exports project rubric spans under the organization rules and excludes workspace scope", async () => {
  const operator = new InMemorySpanExporter();
  const organization = new InMemorySpanExporter();
  const runtime = new Telemetry({
    operatorExporter: operator,
    loadOrganization: async (accountId) => ({
      accountId,
      endpoint: "https://collector.example.test/v1/traces",
      protocol: "http/json",
      headers: {},
      captureContent: true,
      revision: 1,
    }),
    organizationExporter: () => organization,
  });
  try {
    await runtime.run(async () => {
      await withTelemetryScope(
        {
          accountId: "account-a",
          projectId: "project-a",
          projectService: "rubric.grade",
          runId: "grade-a",
          redact: (text) => text.replaceAll("SECRET", "[redacted]"),
        },
        () =>
          telemetrySpan(
            "rubric.grade",
            { "veltic.commit.sha": "a".repeat(40) },
            async () => {
              await traceModelCall({ messages: [{ role: "user", content: "Shared evidence SECRET" }] }, async () => ({
                message: { role: "assistant", content: "Assessment SECRET" },
                served: "deepseek",
                deployment: "test",
                finishReason: "stop",
                usage: { prompt: 10, completion: 5 },
                costUsd: 0.001,
              }));
            },
            { root: true },
          ),
      );
      await withTelemetryScope(
        {
          accountId: "account-a",
          projectId: "project-a",
          projectService: "rubric.grade",
          workspaceId: "private-workspace",
        },
        () => telemetrySpan("rubric.grade", {}, async () => {}),
      );
    });
    await runtime.flush();
    const exported = organization.getFinishedSpans();
    expect(exported.map((span) => span.name)).toEqual(["chat deepseek", "rubric.grade"]);
    expect(exported.every((span) => span.attributes["veltic.account.id"] === "account-a")).toBe(true);
    expect(JSON.stringify(exported.map((span) => span.attributes))).not.toContain("SECRET");
    expect(JSON.stringify(operator.getFinishedSpans().map((span) => span.attributes))).not.toContain("Shared evidence");
  } finally {
    await runtime.shutdown();
  }
});
