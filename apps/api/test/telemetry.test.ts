import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemorySpanExporter, type ReadableSpan, type SpanExporter } from "@opentelemetry/sdk-trace-base";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { redactSecrets } from "@veltic/db";
import type { ChatResult, GatewayProgress, forward, MeteredUsage } from "@veltic/gateway";
import {
  chat as gatewayChat,
  GatewayOutputError,
  GatewayRequestError,
  resetGatewayHealth,
  velticText,
} from "@veltic/gateway";
import { chat as tanstackChat } from "@tanstack/ai";
import { z } from "zod";
import type { ObservabilityConfig } from "../src/observability-store.ts";
import {
  Telemetry,
  telemetrySpan,
  telemetryStage,
  telemetryTool,
  traceModelCall,
  traceGatewayCall,
  tracePersonalSpendScope,
  telemetryHttpConfiguration,
  withTelemetryScope,
} from "../src/telemetry.ts";
import { telemetryAgent, telemetryTarget } from "../src/telemetry-endpoint.ts";

const dns = vi.hoisted(() => ({ addresses: [{ address: "8.8.8.8", family: 4 }] }));
vi.mock("node:dns/promises", () => ({ lookup: async () => dns.addresses }));
const runtimes: Telemetry[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  resetGatewayHealth();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const seeded = [
  "PROMPT-CONTENT-613",
  "COMPLETION-CONTENT-912",
  "STEP-DESCRIPTION-481",
  "/private/source.ts",
  "person@example.test",
  "REPOSITORY-NAME",
  "AGENT-NAME",
  "PROJECT-NAME",
  "BROKERED-SECRET-528",
  "INLINE-IMAGE-BYTES",
];
const config: ObservabilityConfig = {
  accountId: "account-a",
  endpoint: "https://collector.example.test/v1/traces",
  protocol: "http/json",
  headers: { authorization: "header-secret" },
  captureContent: true,
  revision: 1,
};
const secret = { name: "BROKER", value: seeded[8]!, mode: "brokered" as const };
const result: ChatResult = {
  message: { role: "assistant", content: `${seeded[1]} ${secret.value}` },
  served: "deepseek",
  deployment: "deployment-1",
  finishReason: "stop",
  usage: { prompt: 12, completion: 9 },
  costUsd: 0.02,
};
const scope = {
  accountId: config.accountId,
  projectId: "project-a",
  deskId: "desk-a",
  runId: "run-a",
  deskScope: "project" as const,
  redact: (text: string) => redactSecrets(text, [secret]),
};
const model = () =>
  traceModelCall(
    {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: `${seeded[0]} ${secret.value}` },
            { type: "image_url", image_url: { url: `data:image/png;base64,${seeded[9]}` } },
          ],
        },
      ],
      maxTokens: 128,
      onProgress: undefined as ((event: GatewayProgress) => void | Promise<void>) | undefined,
    },
    async (input) => {
      await input.onProgress?.({
        type: "started",
        model: "deepseek",
        deployment: "deployment-1",
        startedAt: 0,
        attempt: 0,
        boundUsd: 0.1,
      });
      await input.onProgress?.({
        type: "response",
        model: "deepseek",
        deployment: "deployment-1",
        startedAt: 0,
        attempt: 0,
      });
      return result;
    },
  );
const serialize = (spans: ReadableSpan[]) =>
  JSON.stringify(spans.map((span) => ({ ...span, resource: span.resource.attributes, context: span.spanContext() })));
function setup(captureContent = true) {
  const operator = new InMemorySpanExporter();
  const organization = new InMemorySpanExporter();
  const operatorMetrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const organizationMetrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const runtime = new Telemetry({
    operatorExporter: operator,
    operatorMetricExporter: operatorMetrics,
    loadOrganization: async (id) => (id === config.accountId ? { ...config, captureContent } : null),
    organizationExporter: () => organization,
    organizationMetricExporter: () => organizationMetrics,
  });
  runtimes.push(runtime);
  return { runtime, operator, organization, operatorMetrics, organizationMetrics };
}

describe("telemetry privacy and span trees", () => {
  it.each([true, false])(
    "traces TanStack retries and truncated-stream charges with organization capture=%s",
    async (captureContent) => {
      vi.stubEnv("MODEL_MODE", "live");
      vi.stubEnv("FIREWORKS_API_KEY", "test-only-key");
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({ error: "rate limited" }, { status: 429, headers: { "retry-after": "0" } }),
        )
        .mockResolvedValueOnce(
          new Response(
            `data: ${JSON.stringify({
              choices: [{ index: 0, delta: { role: "assistant", content: seeded[1] }, finish_reason: "stop" }],
            })}\n\ndata: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          ),
        );
      vi.stubGlobal("fetch", fetcher);
      const { runtime, operator, organization, operatorMetrics, organizationMetrics } = setup(captureContent);
      const record = vi.fn<(usage: MeteredUsage) => void>();
      await runtime.run(() =>
        withTelemetryScope(scope, async () => {
          const traced = tracePersonalSpendScope(
            {
              label: "ask",
              reserve: async () => ({ ok: true, maxCostUsd: 0.02 }),
              record,
            },
            () => ({ accountId: config.accountId, projectId: "project-a" }),
          );
          for await (const _event of tanstackChat({
            threadId: "ask-telemetry-retry",
            adapter: velticText(traced.spend, { onProgress: traced.onProgress, log: () => {} }),
            messages: [{ role: "user", content: seeded[0]! }],
            modelOptions: { max_tokens: 24 },
          })) {
            /* Consume the stream through the real in-process forward path. */
          }
        }),
      );
      await runtime.flush();
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(record).toHaveBeenCalledOnce();
      const usage = record.mock.calls[0]![0] as MeteredUsage;
      const spans = operator.getFinishedSpans();
      expect(spans).toHaveLength(1);
      expect(spans[0]!.attributes["veltic.retries"]).toBe(1);
      expect(spans[0]!.attributes["veltic.charged_usd"]).toBeCloseTo(usage.costUsd, 12);
      expect(usage.costUsd).toBeGreaterThan(0);
      expect(usage.costUsd).toBeLessThan(0.02);
      expect(organization.getFinishedSpans()).toEqual([]);
      expect(organizationMetrics.getMetrics()).toEqual([]);
      const exported = serialize(spans) + JSON.stringify(operatorMetrics.getMetrics());
      expect(exported).not.toContain(seeded[0]);
      expect(exported).not.toContain(seeded[1]);
    },
  );

  it.each([true, false])(
    "traces structured attempts and sums their charges when repair succeeds=%s",
    async (validRepair) => {
      vi.stubEnv("FIREWORKS_API_KEY", "test-only-key");
      const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
      const answer = (content: string) =>
        Response.json({
          choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        });
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(answer(seeded[0]!))
        .mockResolvedValueOnce(answer(validRepair ? '{"ready":true}' : seeded[1]!));
      vi.stubGlobal("fetch", fetcher);
      const { runtime, operator, organization, operatorMetrics } = setup();
      const call = runtime.run(() =>
        withTelemetryScope(scope, () =>
          telemetryStage("judge", () =>
            traceModelCall(
              {
                messages: [{ role: "user" as const, content: seeded[0]! }],
                output: { name: "status", schema: z.object({ ready: z.boolean() }) },
                maxCostUsd: 0.02,
              },
              (request) => gatewayChat(request),
            ),
          ),
        ),
      );
      const outcome = await call.then(
        (response) => ({ data: response.data }),
        (error: unknown) => ({ error }),
      );
      const invalidResult = { error: expect.any(GatewayOutputError) };
      expect(outcome).toMatchObject(validRepair ? { data: { ready: true } } : invalidResult);
      expect(warnings).toHaveBeenCalledWith(
        "[gateway] output validation failed",
        expect.objectContaining({ reason: "output_validation", schemaName: "status", body: "" }),
      );
      await runtime.flush();
      const spans = operator.getFinishedSpans();
      const parent = spans.find((span) => span.name === "veltic.model.output")!;
      expect(parent).toBeDefined();
      const attempts = spans.filter((span) => span.name.startsWith("chat "));
      expect(attempts).toHaveLength(2);
      const cost = (100 * 0.3 + 20 * 1.2) / 1_000_000;
      for (const span of attempts) {
        expect(span.kind).toBe(SpanKind.CLIENT);
        expect(span.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
        expect(span.attributes["gen_ai.usage.cost"]).toBeCloseTo(cost, 12);
        expect(span.attributes["gen_ai.usage.input_tokens"]).toBe(100);
      }
      expect(parent.attributes["veltic.charged_usd"]).toBeCloseTo(cost * 2, 12);
      expect(parent.status.code).toBe(validRepair ? SpanStatusCode.UNSET : SpanStatusCode.ERROR);
      const metrics = operatorMetrics
        .getMetrics()
        .flatMap((metric) => metric.scopeMetrics.flatMap((entry) => entry.metrics));
      const costs = metrics.find((metric) => metric.descriptor.name === "veltic.model.cost")!;
      expect(costs.dataPoints.reduce((sum, point) => sum + Number(point.value), 0)).toBeCloseTo(cost * 2, 12);
      expect(organization.getFinishedSpans().filter((span) => span.name.startsWith("chat "))).toHaveLength(2);
      const exported = serialize(spans);
      expect(exported).not.toContain(seeded[0]);
      expect(exported).not.toContain(seeded[1]);
    },
  );

  it("records the model, duration and conservative charge when a gateway response fails", async () => {
    const { runtime, operator, operatorMetrics } = setup();
    const failure = new GatewayRequestError(seeded[0]!, true, undefined, 0.1);
    await runtime.run(() =>
      withTelemetryScope({ accountId: config.accountId, workspaceId: "private-workspace" }, () =>
        expect(
          traceGatewayCall(
            { route: "fireworks", path: "/v1/chat/completions", body: {}, headers: {}, maxCostUsd: 0.2 },
            async (input) => {
              await input.onProgress?.({
                type: "started",
                model: "deepseek",
                deployment: "deployment-1",
                startedAt: 0,
                attempt: 0,
              });
              throw failure;
            },
          ),
        ).rejects.toThrow(seeded[0]),
      ),
    );
    await runtime.flush();
    const span = operator.getFinishedSpans()[0]!;
    expect(span.attributes).toMatchObject({
      "gen_ai.request.model": "deepseek",
      "veltic.charged_usd": 0.1,
      "error.type": "GatewayRequestError",
    });
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    const metrics = operatorMetrics.getMetrics().flatMap((metric) => metric.scopeMetrics.flatMap((s) => s.metrics));
    const cost = metrics.find((metric) => metric.descriptor.name === "veltic.model.cost")!;
    expect(cost.dataPoints[0]).toMatchObject({ attributes: { "gen_ai.request.model": "deepseek" }, value: 0.1 });
    expect(metrics.some((metric) => metric.descriptor.name === "gen_ai.client.operation.duration")).toBe(true);
    expect(serialize(operator.getFinishedSpans())).not.toContain(seeded[0]);
  });

  it("returns a streaming response before usage arrives and ends its child span on final usage", async () => {
    const { runtime, operator, organization } = setup();
    let finish!: (usage: MeteredUsage) => void;
    const usage = new Promise<MeteredUsage>((resolve) => {
      finish = resolve;
    });
    const forwarded = {
      status: 200,
      served: "deepseek",
      deployment: "deployment-2",
      boundUsd: 0.1,
      headers: {},
      body: null,
      usage,
    };
    const call: typeof forward = async (input) => {
      input.onProgress?.({ type: "started", model: "deepseek", deployment: "deployment-1", startedAt: 0, attempt: 0 });
      input.onProgress?.({ type: "retry", model: "deepseek", deployment: "deployment-2", startedAt: 0, attempt: 1 });
      input.onProgress?.({ type: "response", model: "deepseek", deployment: "deployment-2", startedAt: 0, attempt: 1 });
      return forwarded;
    };
    await runtime.run(() =>
      withTelemetryScope({ accountId: config.accountId, workspaceId: "workspace-private" }, () =>
        telemetrySpan("invoke_agent", { "veltic.harness.kind": "pi" }, async () => {
          const response = await traceGatewayCall(
            { route: "fireworks", path: "/v1/chat/completions", body: {}, headers: {} },
            call,
          );
          expect(response).toBe(forwarded);
          finish({ input: 8, output: 3, cacheRead: 5, cacheWrite: 0, costUsd: 0.02, finishReasons: ["stop"] });
          await response.usage;
        }),
      ),
    );
    await runtime.flush();
    const spans = operator.getFinishedSpans();
    const chat = spans.find((span) => span.name === "chat deepseek")!;
    expect(chat.parentSpanContext?.spanId).toBe(
      spans.find((span) => span.name === "invoke_agent")?.spanContext().spanId,
    );
    expect(chat.attributes).toMatchObject({
      "veltic.retries": 1,
      "veltic.deployment": "deployment-2",
      "gen_ai.usage.cache_read.input_tokens": 5,
      "gen_ai.response.finish_reasons": ["stop"],
      "veltic.charged_usd": 0.02,
    });
    expect(organization.getFinishedSpans()).toHaveLength(0);
  });

  it("builds Desk stage/model/tool children and filters operator spans and metrics", async () => {
    const { runtime, operator, organization, operatorMetrics, organizationMetrics } = setup();
    await runtime.run(() =>
      withTelemetryScope(scope, () =>
        telemetrySpan(
          "veltic.desk.run",
          {
            "veltic.desk.version": 2,
            "veltic.desk.engine": "research",
            "veltic.desk.trigger": "manual",
            "veltic.commit.sha": "a".repeat(40),
            "user.name": seeded[6],
            "veltic.description": seeded.join(" "),
          },
          async (span) => {
            span.addEvent(seeded[2]!, { content: seeded[0] });
            await telemetryStage("search", () => telemetryTool("web_search", async () => undefined));
            await telemetryStage("fetch", () => telemetryTool("fetch", async () => undefined));
            await telemetryStage("judge", model);
            await telemetryStage("routing", async () => {
              span.setAttribute("veltic.routing.suggestions", 1);
            });
          },
          { root: true },
        ),
      ),
    );
    await runtime.flush();
    const spans = organization.getFinishedSpans();
    const root = spans.find((s) => s.name === "veltic.desk.run")!;
    expect(spans).toHaveLength(8);
    expect(new Set(spans.map((s) => s.spanContext().traceId)).size).toBe(1);
    for (const name of ["search", "fetch", "judge", "routing"])
      expect(spans.find((s) => s.name === name)?.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    const chat = spans.find((s) => s.name === "chat deepseek")!;
    expect(chat.kind).toBe(SpanKind.CLIENT);
    expect(chat.parentSpanContext?.spanId).toBe(spans.find((s) => s.name === "judge")?.spanContext().spanId);
    expect(chat.attributes).toMatchObject({
      "gen_ai.system": "fireworks",
      "gen_ai.operation.name": "chat",
      "gen_ai.request.max_tokens": 128,
      "gen_ai.usage.input_tokens": 12,
      "gen_ai.usage.output_tokens": 9,
      "gen_ai.usage.cost": 0.02,
      "gen_ai.response.finish_reasons": ["stop"],
      "veltic.reserved_usd": 0.1,
    });
    const orgJson = serialize(spans);
    expect(orgJson).toContain(seeded[0]);
    expect(orgJson).toContain(seeded[1]);
    expect(orgJson).toContain("[secret:BROKER]");
    expect(orgJson).not.toContain(secret.value);
    expect(orgJson).not.toContain(seeded[9]);
    const operatorJson = serialize(operator.getFinishedSpans()) + JSON.stringify(operatorMetrics.getMetrics());
    for (const text of seeded) expect(operatorJson).not.toContain(text);
    expect(operator.getFinishedSpans().every((s) => s.events.length === 0 && s.links.length === 0)).toBe(true);
    const metrics = organizationMetrics.getMetrics().flatMap((m) => m.scopeMetrics.flatMap((s) => s.metrics));
    expect(metrics.map((m) => m.descriptor.name)).toEqual(
      expect.arrayContaining([
        "gen_ai.client.operation.duration",
        "gen_ai.client.token.usage",
        "veltic.model.cost",
        "veltic.desk.runs",
      ]),
    );
    for (const metric of metrics)
      for (const point of metric.dataPoints) {
        expect(point.attributes["veltic.project.id"]).toBe("project-a");
        expect(Object.keys(point.attributes)).not.toEqual(
          expect.arrayContaining(["veltic.workspace.id", "veltic.desk.id", "veltic.run.id"]),
        );
      }
  });

  it.each([true, false])(
    "never routes personal workspace or Desk spans or metrics with capture=%s",
    async (capture) => {
      const { runtime, organization, organizationMetrics } = setup(capture);
      await runtime.run(async () => {
        for (const personal of [
          { ...scope, deskId: undefined, workspaceId: "workspace-private", deskScope: undefined },
          { ...scope, deskScope: "personal" as const },
          { ...scope, workspaceId: "workspace-private" },
        ])
          await withTelemetryScope(personal, () =>
            telemetrySpan("invoke_agent", {}, async () => {
              await model();
            }),
          );
        await withTelemetryScope(scope, model);
        await withTelemetryScope({ ...scope, accountId: "other-account" }, model);
      });
      await runtime.flush();
      expect(organization.getFinishedSpans()).toHaveLength(1);
      const output = serialize(organization.getFinishedSpans());
      expect(output).not.toContain("workspace-private");
      expect(output.includes(seeded[0]!)).toBe(capture);
      for (const metrics of organizationMetrics.getMetrics())
        expect(JSON.stringify(metrics)).not.toContain("workspace-private");
    },
  );

  it("redaction failure is closed and arbitrary error messages are omitted", async () => {
    const { runtime, operator, organization } = setup();
    await runtime.run(() =>
      withTelemetryScope(
        {
          ...scope,
          redact: () => {
            throw new Error(secret.value);
          },
        },
        async () => {
          await model();
          await expect(
            telemetrySpan("invoke_agent", {}, async () => {
              throw new Error(seeded[0]);
            }),
          ).rejects.toThrow(seeded[0]);
        },
      ),
    );
    await runtime.flush();
    for (const exporter of [operator, organization]) {
      const json = serialize(exporter.getFinishedSpans());
      expect(json).not.toContain(secret.value);
      expect(json).not.toContain(seeded[0]);
      const error = exporter.getFinishedSpans().find((s) => s.name === "invoke_agent")!;
      expect(error.status).toEqual({ code: SpanStatusCode.ERROR });
      expect(error.attributes["error.type"]).toBe("Error");
    }
  });

  it("does not capture content without an existing secrets redactor", async () => {
    const { runtime, organization } = setup();
    await runtime.run(() => withTelemetryScope({ ...scope, redact: undefined }, model));
    await runtime.flush();
    expect(serialize(organization.getFinishedSpans())).not.toContain(seeded[0]);
  });

  it("omits all image bytes in line-wrapped data URIs", async () => {
    const { runtime, organization } = setup();
    await runtime.run(() =>
      withTelemetryScope(scope, () =>
        traceModelCall(
          { messages: [{ role: "user", content: `data:image/png;base64,AAAA\n${seeded[9]}\nBBBB` }] },
          async () => result,
        ),
      ),
    );
    await runtime.flush();
    const output = serialize(organization.getFinishedSpans());
    expect(output).not.toContain(seeded[9]);
    expect(output).toContain("[image omitted]");
  });

  it("retries an initial organization configuration read failure", async () => {
    const organization = new InMemorySpanExporter();
    const load = vi
      .fn<(id: string) => Promise<ObservabilityConfig | null>>()
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockResolvedValue(config);
    const runtime = new Telemetry({ loadOrganization: load, organizationExporter: () => organization });
    runtimes.push(runtime);
    await runtime.run(() => withTelemetryScope(scope, model));
    await runtime.flush();
    await runtime.run(() => withTelemetryScope(scope, model));
    await runtime.flush();
    expect(organization.getFinishedSpans().length).toBeGreaterThan(0);
  });

  it("rebuilds org processors, drops obsolete queued exports and tolerates exporter failures", async () => {
    let saved: ObservabilityConfig | null = config;
    const first = new InMemorySpanExporter();
    const next = new InMemorySpanExporter();
    const status = vi.fn<(entry: ObservabilityConfig, count: number, error?: string) => Promise<void>>(async () => {});
    const nextExport = vi.spyOn(next, "export");
    const runtime = new Telemetry({
      loadOrganization: async () => saved,
      organizationExporter: (entry) => (entry.revision === 1 ? first : next),
      onExport: status,
    });
    runtimes.push(runtime);
    await runtime.run(() => withTelemetryScope(scope, model));
    saved = { ...config, revision: 2, captureContent: false };
    runtime.invalidate(config.accountId);
    await runtime.run(() => withTelemetryScope(scope, model));
    await runtime.flush();
    expect(first.getFinishedSpans()).toHaveLength(0);
    expect(next.getFinishedSpans()).toHaveLength(1);
    expect(serialize(next.getFinishedSpans())).not.toContain(seeded[0]);
    saved = null;
    runtime.invalidate(config.accountId);
    await runtime.run(() => withTelemetryScope(scope, model));
    await runtime.flush();
    expect(nextExport).toHaveBeenCalledTimes(1);
    const bad: SpanExporter = {
      export: () => {
        throw new Error(secret.value);
      },
      shutdown: async () => {},
    };
    const failed = new Telemetry({
      loadOrganization: async () => config,
      organizationExporter: () => bad,
      onExport: status,
    });
    runtimes.push(failed);
    await expect(failed.run(() => withTelemetryScope(scope, model))).resolves.toEqual(result);
    await failed.flush();
    expect(status).toHaveBeenLastCalledWith(config, 0, "Collector export failed.");
  });
});

describe("collector endpoint policy", () => {
  it("isolates headers from all operator environment fallbacks", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_HEADERS", "operator-auth=operator-secret");
    vi.stubEnv("OTEL_EXPORTER_OTLP_TRACES_HEADERS", "trace-auth=operator-trace-secret");
    vi.stubEnv("OTEL_EXPORTER_OTLP_METRICS_HEADERS", "metric-auth=operator-metric-secret");
    try {
      for (const endpoint of [config.endpoint, config.endpoint.replace("traces", "metrics")]) {
        const empty = telemetryHttpConfiguration(endpoint, {});
        expect(await empty.headers()).toEqual({ "content-type": "application/json" });
        const own = telemetryHttpConfiguration(endpoint, { authorization: "organization-secret" });
        expect(await own.headers()).toEqual({
          authorization: "organization-secret",
          "content-type": "application/json",
        });
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each([
    "https://127.0.0.1/v1/traces",
    "https://10.0.0.1/v1/traces",
    "https://169.254.169.254/latest",
    "https://[::1]/v1/traces",
    "https://[::ffff:7f00:1]/v1/traces",
    "https://[fc00::1]/v1/traces",
  ])("refuses private or metadata address %s", async (url) => {
    await expect(telemetryTarget(url, { NODE_ENV: "production" })).rejects.toThrow(/public internet/);
  });
  it("allows local development HTTP and explicit private HTTPS opt-in", async () => {
    await expect(
      telemetryTarget("http://localhost/v1/traces", {}, async () => [{ address: "127.0.0.1", family: 4 }], true),
    ).resolves.toBeDefined();
    await expect(
      telemetryTarget(
        "https://10.0.0.1/v1/traces",
        { NODE_ENV: "production", OTEL_ALLOW_PRIVATE_ENDPOINTS: "1" },
        undefined,
        true,
      ),
    ).resolves.toBeDefined();
    await expect(telemetryTarget("http://10.0.0.1/v1/traces", { OTEL_ALLOW_PRIVATE_ENDPOINTS: "1" })).rejects.toThrow(
      /HTTPS/,
    );
  });
  it("rechecks and pins DNS on each export connection", async () => {
    dns.addresses = [{ address: "8.8.8.8", family: 4 }];
    await expect(telemetryTarget(config.endpoint)).resolves.toBeDefined();
    const agent = await telemetryAgent(config.endpoint)("https:");
    const lookup = (
      agent as unknown as {
        options: { lookup: (host: string, options: object, callback: (...args: unknown[]) => void) => void };
      }
    ).options.lookup;
    const connect = () =>
      new Promise((resolve) => lookup("collector.example.test", {}, (...args: unknown[]) => resolve(args)));
    expect(await connect()).toEqual([null, "8.8.8.8", 4]);
    dns.addresses = [{ address: "169.254.169.254", family: 4 }];
    expect(((await connect()) as unknown[])[0]).toBeInstanceOf(Error);
    agent.destroy();
  });
});
