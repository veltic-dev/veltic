import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { describe, expect, it } from "vitest";
import { Telemetry, telemetrySpan, traceTriggerDelivery, withTelemetryScope } from "../src/telemetry.ts";

describe("verified trigger delivery telemetry", () => {
  it.each([false, true])(
    "exports project deliveries without content or a private workspace with capture=%s",
    async (captureContent) => {
      const operator = new InMemorySpanExporter(),
        organization = new InMemorySpanExporter();
      const runtime = new Telemetry({
        operatorExporter: operator,
        loadOrganization: async (accountId) =>
          accountId === "account-a"
            ? {
                accountId,
                endpoint: "https://collector.example.test/v1/traces",
                headers: {},
                protocol: "http/json",
                captureContent,
                revision: 1,
              }
            : null,
        organizationExporter: () => organization,
      });
      try {
        await runtime.run(() =>
          withTelemetryScope({ accountId: "account-a", workspaceId: "private-workspace" }, () =>
            telemetrySpan("invoke_agent", {}, () =>
              traceTriggerDelivery(
                {
                  accountId: "account-a",
                  projectId: "project-a",
                  provider: "sentry",
                  kind: "sentry.issue",
                },
                async () => "done",
              ),
            ),
          ),
        );
        await runtime.flush();
        const spans = organization.getFinishedSpans();
        expect(spans).toHaveLength(1);
        expect(spans[0]!.name).toBe("veltic.trigger.delivery");
        expect(spans[0]!.parentSpanContext).toBeUndefined();
        expect(spans[0]!.attributes).toMatchObject({
          "veltic.account.id": "account-a",
          "veltic.project.id": "project-a",
          "veltic.trigger.provider": "sentry",
          "veltic.trigger.kind": "sentry.issue",
        });
        const serialized = JSON.stringify(spans[0]!.attributes);
        expect(serialized).not.toContain("private-workspace");
        expect(serialized).not.toContain("messages");
        expect(operator.getFinishedSpans()).toHaveLength(2);
      } finally {
        await runtime.shutdown();
      }
    },
  );
});
