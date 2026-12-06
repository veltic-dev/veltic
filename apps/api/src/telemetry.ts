import { AsyncLocalStorage } from "node:async_hooks";
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes, type Span } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import {
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
  type ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { OTLPMetricExporterBase } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPExporterBase } from "@opentelemetry/otlp-exporter-base";
import { createOtlpHttpExportDelegate } from "@opentelemetry/otlp-exporter-base/node-http";
import { JsonTraceSerializer, JsonMetricsSerializer } from "@opentelemetry/otlp-transformer";
import type { Db } from "@veltic/db";
import type {
  ChatInput,
  ChatResult,
  GatewayLog,
  GatewayProgress,
  MeteredUsage,
  SpendScope,
  forward,
} from "@veltic/gateway";
import { failedRequestCost } from "@veltic/gateway";
import { setAgentTelemetry } from "@veltic/agents";
import { telemetryAgent, telemetryTarget } from "./telemetry-endpoint.ts";
import {
  loadObservabilityConfig,
  recordObservabilityExport,
  setObservabilityChangedListener,
  setObservabilityTestSender,
  type ObservabilityConfig,
} from "./observability-store.ts";

export interface TelemetryScope {
  projectService?: "rubric.grade";
  accountId: string;
  projectId?: string;
  workspaceId?: string;
  deskId?: string;
  runId?: string;
  deskScope?: "personal" | "project" | "organization";
  projectTriggerDelivery?: boolean;
  redact?: (text: string) => string;
}
type State = { runtime?: Telemetry; scope?: TelemetryScope; parent?: Span };
const active = new AsyncLocalStorage<State>();
let installed: Telemetry | undefined;
const state = () => active.getStore() ?? { runtime: installed };
const orgOwned = (scope?: TelemetryScope) =>
  Boolean(
    !scope?.workspaceId &&
    ((scope?.projectService === "rubric.grade" && scope.projectId) ||
      (scope?.projectTriggerDelivery && scope.projectId) ||
      (scope?.deskId && (scope.deskScope === "project" || scope.deskScope === "organization"))),
  );

const allowed = new Set([
  "gen_ai.system",
  "gen_ai.operation.name",
  "gen_ai.request.model",
  "gen_ai.response.model",
  "gen_ai.request.max_tokens",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  "gen_ai.usage.cache_read.input_tokens",
  "gen_ai.usage.cost",
  "gen_ai.response.finish_reasons",
  "gen_ai.tool.name",
  "gen_ai.tool.type",
  "error.type",
  "veltic.account.id",
  "veltic.project.id",
  "veltic.workspace.id",
  "veltic.desk.id",
  "veltic.run.id",
  "veltic.desk.scope",
  "veltic.desk.version",
  "veltic.desk.engine",
  "veltic.desk.trigger",
  "veltic.commit.sha",
  "veltic.harness.kind",
  "veltic.turn.outcome",
  "veltic.step.id",
  "veltic.step.status",
  "veltic.duration_ms",
  "veltic.tool.status",
  "veltic.tool.exit_code",
  "veltic.deployment",
  "veltic.first_byte_ms",
  "veltic.retries",
  "veltic.fallback.kind",
  "veltic.reserved_usd",
  "veltic.charged_usd",
  "veltic.findings.count",
  "veltic.routing.suggestions",
  "veltic.routing.tasks",
  "veltic.desk.outcome",
  "veltic.harness.input_tokens",
  "veltic.harness.output_tokens",
  "veltic.harness.cost_usd",
  "veltic.trigger.provider",
  "veltic.trigger.kind",
]);
const tools = new Set([
  "run",
  "bash",
  "read",
  "read_file",
  "write",
  "write_file",
  "edit",
  "edit_file",
  "list",
  "list_files",
  "search",
  "grep",
  "find",
  "web_search",
  "fetch",
  "code_read",
  "board_read",
  "browser",
  "browser_open",
  "browser_action",
  "start_process",
  "stop_process",
  "serve_static",
  "update_plan",
  "request_secrets",
  "detect_configuration",
  "private_activity",
  "osv",
  "npm",
  "ls",
  "shell",
  "exec",
  "terminal",
  "hn_search",
  "github_public",
  "set_plan",
  "ask_question",
  "request_secret",
  "app_setup",
  "start_app",
  "stop_app",
  "screenshot",
  "check",
  "apply_patch",
  "other",
]);
const fixedTool = (name: string) => (tools.has(name) ? name : "other");
const finishReason = (value: string) =>
  [
    "stop",
    "length",
    "tool_calls",
    "function_call",
    "content_filter",
    "end_turn",
    "max_tokens",
    "stop_sequence",
    "tool_use",
    "refusal",
    "pause_turn",
  ].includes(value)
    ? value
    : "unknown";
const metricAllowed = new Set([
  "gen_ai.system",
  "gen_ai.operation.name",
  "gen_ai.request.model",
  "gen_ai.token.type",
  "veltic.project.id",
  "veltic.desk.outcome",
  "error.type",
]);
const pick = (attributes: Attributes, keys: Set<string>): Attributes =>
  Object.fromEntries(Object.entries(attributes).filter(([key]) => keys.has(key)));
const resource = (name: string) => resourceFromAttributes({ [ATTR_SERVICE_NAME]: name });
const safeError = (error: unknown) =>
  error instanceof Error &&
  [
    "AbortError",
    "TimeoutError",
    "GatewayBudgetError",
    "GatewayUnavailableError",
    "GatewayRequestError",
    "GatewayOutputError",
    "TypeError",
  ].includes(error.name)
    ? error.name
    : "Error";
const spanName = (span: ReadableSpan) => {
  if (span.name.startsWith("chat ")) return `chat ${span.attributes["gen_ai.request.model"] ?? "unknown"}`;
  if (span.name.startsWith("embeddings ")) return `embeddings ${span.attributes["gen_ai.request.model"] ?? "unknown"}`;
  if (span.name.startsWith("execute_tool "))
    return `execute_tool ${fixedTool(String(span.attributes["gen_ai.tool.name"] ?? "other"))}`;
  return [
    "invoke_agent",
    "veltic.desk.run",
    "rubric.grade",
    "veltic.plan.step",
    "veltic.model.output",
    "search",
    "fetch",
    "judge",
    "routing",
    "veltic.test",
    "veltic.trigger.delivery",
  ].includes(span.name)
    ? span.name
    : "veltic.operation";
};
export function operatorSpan(span: ReadableSpan, serviceName = "veltic"): ReadableSpan {
  const attrs = pick(span.attributes, allowed);
  if (attrs["gen_ai.tool.name"]) attrs["gen_ai.tool.name"] = fixedTool(String(attrs["gen_ai.tool.name"]));
  return {
    name: spanName(span),
    kind: span.kind,
    spanContext: () => {
      const { traceId, spanId, traceFlags } = span.spanContext();
      return { traceId, spanId, traceFlags };
    },
    parentSpanContext: span.parentSpanContext
      ? {
          traceId: span.parentSpanContext.traceId,
          spanId: span.parentSpanContext.spanId,
          traceFlags: span.parentSpanContext.traceFlags,
        }
      : undefined,
    startTime: span.startTime,
    endTime: span.endTime,
    duration: span.duration,
    attributes: attrs,
    status: { code: span.status.code },
    events: [],
    links: [],
    resource: resource(serviceName),
    instrumentationScope: { name: "veltic" },
    ended: span.ended,
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}
function organizationSpan(span: ReadableSpan, config: ObservabilityConfig) {
  const clean = operatorSpan(span);
  if (!config.captureContent) return clean;
  for (const key of ["gen_ai.input.messages", "gen_ai.output.messages"])
    if (span.attributes[key] !== undefined) clean.attributes[key] = span.attributes[key];
  return clean;
}
export function contentFreeMetrics(metrics: ResourceMetrics, serviceName = "veltic"): ResourceMetrics {
  return {
    resource: resource(serviceName),
    scopeMetrics: metrics.scopeMetrics.map((scope) => ({
      scope: { name: "veltic" },
      metrics: scope.metrics.map(
        (metric) =>
          ({
            ...metric,
            dataPoints: metric.dataPoints.map((point) => ({
              ...point,
              attributes: pick(point.attributes, metricAllowed),
            })),
          }) as typeof metric,
      ),
    })),
  };
}
type ExportResult = Parameters<Parameters<SpanExporter["export"]>[1]>[0];
const failure: ExportResult = { code: 1, error: new Error("Collector export failed.") };
const success: ExportResult = { code: 0 };
// The convenience exporter merges process-wide headers, which would cross organization boundaries.
export const telemetryHttpConfiguration = (
  endpoint: string,
  headers: Record<string, string>,
  env = process.env,
  operator = false,
) => ({
  url: endpoint,
  headers: async () => ({ ...headers, "content-type": "application/json" }),
  timeoutMillis: 10_000,
  concurrencyLimit: 1,
  compression: "none" as const,
  agentFactory: telemetryAgent(endpoint, env, operator),
});
function guardedTraces(
  config: { endpoint: string; headers: Record<string, string> },
  env: NodeJS.ProcessEnv,
  operator = false,
): SpanExporter {
  const exporter = new OTLPExporterBase(
    createOtlpHttpExportDelegate(
      telemetryHttpConfiguration(config.endpoint, config.headers, env, operator),
      JsonTraceSerializer,
    ),
  );
  return {
    export: (spans, callback) => {
      void telemetryTarget(config.endpoint, env, undefined, operator).then(
        () => {
          try {
            exporter.export(spans, (result) => callback(result.code === 0 ? success : failure));
          } catch {
            callback(failure);
          }
        },
        () => callback(failure),
      );
    },
    shutdown: () => exporter.shutdown(),
    forceFlush: () => exporter.forceFlush(),
  };
}
function guardedMetrics(
  endpoint: string,
  headers: Record<string, string>,
  env: NodeJS.ProcessEnv,
  serviceName = "veltic",
  operator = false,
): PushMetricExporter {
  const exporter = new OTLPMetricExporterBase(
    createOtlpHttpExportDelegate(telemetryHttpConfiguration(endpoint, headers, env, operator), JsonMetricsSerializer),
  );
  return {
    export: (metrics, callback) => {
      void telemetryTarget(endpoint, env, undefined, operator).then(
        () => {
          try {
            exporter.export(contentFreeMetrics(metrics, serviceName), (result) =>
              callback(result.code === 0 ? success : failure),
            );
          } catch {
            callback(failure);
          }
        },
        () => callback(failure),
      );
    },
    shutdown: () => exporter.shutdown(),
    forceFlush: () => exporter.forceFlush(),
  };
}
function instruments(exporter?: PushMetricExporter, serviceName = "veltic") {
  const provider = new MeterProvider({
    resource: resource(serviceName),
    readers: exporter
      ? [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 30_000, exportTimeoutMillis: 15_000 })]
      : [],
  });
  const meter = provider.getMeter("veltic");
  return {
    provider,
    duration: meter.createHistogram("gen_ai.client.operation.duration", { unit: "s" }),
    tokens: meter.createHistogram("gen_ai.client.token.usage", { unit: "{token}" }),
    cost: meter.createCounter("veltic.model.cost", { unit: "USD" }),
    desks: meter.createCounter("veltic.desk.runs", { unit: "{run}" }),
  };
}
type Instruments = ReturnType<typeof instruments>;
type Destination = { config: ObservabilityConfig; processor: BatchSpanProcessor; metrics: Instruments };
export interface TelemetryOptions {
  serviceName?: string;
  operatorExporter?: SpanExporter;
  operatorMetricExporter?: PushMetricExporter;
  loadOrganization?: (accountId: string) => Promise<ObservabilityConfig | null>;
  organizationExporter?: (config: ObservabilityConfig) => SpanExporter;
  organizationMetricExporter?: (config: ObservabilityConfig) => PushMetricExporter;
  onExport?: (config: ObservabilityConfig, count: number, error?: string) => Promise<void>;
}

export class Telemetry {
  readonly provider: BasicTracerProvider;
  readonly tracer;
  private readonly operator?: BatchSpanProcessor;
  private readonly metrics: Instruments;
  private readonly destinations = new Map<string, Promise<Destination | null>>();
  private readonly pending = new Set<Promise<unknown>>();
  private closed = false;
  private readonly options: TelemetryOptions;
  constructor(options: TelemetryOptions = {}) {
    this.options = options;
    if (options.operatorExporter) this.operator = new BatchSpanProcessor(options.operatorExporter);
    this.metrics = instruments(options.operatorMetricExporter, options.serviceName);
    const router: SpanProcessor = {
      onStart: () => {},
      onEnd: (span) => {
        if (this.closed) return;
        this.operator?.onEnd(operatorSpan(span, options.serviceName));
        const accountId = span.attributes["veltic.export.org"];
        if (typeof accountId !== "string") return;
        this.track(
          this.destination(accountId).then((destination) => {
            destination?.processor.onEnd(organizationSpan(span, destination.config));
          }),
        );
      },
      forceFlush: () => this.flush(),
      shutdown: () => this.closeDestinations(),
    };
    this.provider = new BasicTracerProvider({
      resource: resource(options.serviceName ?? "veltic"),
      spanProcessors: [router],
      spanLimits: { attributeValueLengthLimit: 100_000 },
    });
    this.tracer = this.provider.getTracer("veltic");
  }
  run<T>(callback: () => Promise<T>): Promise<T> {
    return active.run({ runtime: this }, callback);
  }
  private track(promise: Promise<unknown>) {
    const safe = promise.catch(() => {});
    this.pending.add(safe);
    void safe.finally(() => this.pending.delete(safe));
    return safe;
  }
  async destination(accountId: string): Promise<Destination | null> {
    if (this.closed) return null;
    let cached = this.destinations.get(accountId);
    if (!cached) {
      cached = (async () => {
        const config = await this.options.loadOrganization?.(accountId);
        if (!config || !this.options.organizationExporter) return null;
        const exporter = this.options.organizationExporter(config);
        const reported: SpanExporter = {
          export: (spans, callback) => {
            const done = (result: ExportResult) => {
              if (this.options.onExport)
                this.track(
                  this.options.onExport(
                    config,
                    result.code === 0 ? spans.length : 0,
                    result.code === 0 ? undefined : "Collector export failed.",
                  ),
                );
              callback(result.code === 0 ? success : failure);
            };
            void this.options.loadOrganization?.(accountId).then(
              (current) => {
                if (!current || current.revision !== config.revision) {
                  if (this.destinations.get(accountId) === cached) this.invalidate(accountId);
                  callback(success);
                  return;
                }
                try {
                  exporter.export(spans, done);
                } catch {
                  done(failure);
                }
              },
              () => done(failure),
            );
          },
          shutdown: () => exporter.shutdown(),
          forceFlush: () => exporter.forceFlush?.() ?? Promise.resolve(),
        };
        const metricExporter = this.options.organizationMetricExporter?.(config);
        const reportedMetrics: PushMetricExporter | undefined = metricExporter
          ? {
              export: (metrics, callback) => {
                void this.options.loadOrganization?.(accountId).then(
                  (current) => {
                    if (!current || current.revision !== config.revision) {
                      if (this.destinations.get(accountId) === cached) this.invalidate(accountId);
                      callback(success);
                      return;
                    }
                    const done = (result: ExportResult) => {
                      if (this.options.onExport)
                        this.track(
                          this.options.onExport(config, 0, result.code === 0 ? undefined : "Collector export failed."),
                        );
                      callback(result.code === 0 ? success : failure);
                    };
                    try {
                      metricExporter.export(contentFreeMetrics(metrics), done);
                    } catch {
                      done(failure);
                    }
                  },
                  () => callback(failure),
                );
              },
              forceFlush: () => metricExporter.forceFlush(),
              shutdown: () => metricExporter.shutdown(),
            }
          : undefined;
        return { config, processor: new BatchSpanProcessor(reported), metrics: instruments(reportedMetrics) };
      })().catch(() => {
        if (this.destinations.get(accountId) === cached) this.destinations.delete(accountId);
        return null;
      });
      this.destinations.set(accountId, cached);
    }
    return cached;
  }
  invalidate(accountId: string) {
    const previous = this.destinations.get(accountId);
    this.destinations.delete(accountId);
    if (previous)
      this.track(
        previous.then(async (entry) => {
          await entry?.processor.shutdown();
          await entry?.metrics.provider.shutdown();
        }),
      );
  }
  async capture(scope?: TelemetryScope) {
    if (!orgOwned(scope) || !scope?.redact) return false;
    return Boolean((await this.destination(scope.accountId))?.config.captureContent);
  }
  recordModel(attributes: Attributes, duration: number, usage?: { input: number; output: number; cost: number }) {
    const record = (m: Instruments) => {
      const attrs = pick(attributes, metricAllowed);
      m.duration.record(duration / 1000, attrs);
      if (!usage) return;
      m.tokens.record(usage.input, { ...attrs, "gen_ai.token.type": "input" });
      m.tokens.record(usage.output, { ...attrs, "gen_ai.token.type": "output" });
      m.cost.add(Math.max(0, usage.cost), attrs);
    };
    record(this.metrics);
    const scope = state().scope;
    if (orgOwned(scope))
      this.track(
        this.destination(scope!.accountId).then((entry) => {
          if (entry) record(entry.metrics);
        }),
      );
  }
  recordDesk(attributes: Attributes) {
    const attrs = pick(attributes, metricAllowed);
    this.metrics.desks.add(1, attrs);
    const scope = state().scope;
    if (orgOwned(scope))
      this.track(this.destination(scope!.accountId).then((entry) => entry?.metrics.desks.add(1, attrs)));
  }
  async flush() {
    await Promise.allSettled([...this.pending]);
    const destinations = await Promise.all([...this.destinations.values()]);
    await Promise.allSettled([
      this.operator?.forceFlush(),
      this.metrics.provider.forceFlush(),
      ...destinations.flatMap((entry) =>
        entry ? [entry.processor.forceFlush(), entry.metrics.provider.forceFlush()] : [],
      ),
    ]);
    await Promise.allSettled([...this.pending]);
  }
  private async closeDestinations() {
    await this.flush();
    this.closed = true;
    const entries = await Promise.all([...this.destinations.values()]);
    await Promise.allSettled([
      this.operator?.shutdown(),
      this.metrics.provider.shutdown(),
      ...entries.flatMap((entry) => (entry ? [entry.processor.shutdown(), entry.metrics.provider.shutdown()] : [])),
    ]);
  }
  async shutdown() {
    await this.provider.shutdown();
  }
}

export const withTelemetryScope = <T>(scope: TelemetryScope, callback: () => Promise<T>): Promise<T> => {
  const previous = state();
  const sameDesk =
    previous.scope?.accountId === scope.accountId &&
    previous.scope?.deskId === scope.deskId &&
    previous.scope?.runId === scope.runId;
  return active.run(
    {
      ...previous,
      scope: { ...scope, redact: scope.redact ?? (sameDesk ? previous.scope?.redact : undefined) },
      parent:
        previous.scope?.accountId === scope.accountId && orgOwned(previous.scope) === orgOwned(scope)
          ? previous.parent
          : undefined,
    },
    callback,
  );
};

const scopeAttributes = (scope?: TelemetryScope): Attributes =>
  scope
    ? {
        "veltic.account.id": scope.accountId,
        "veltic.project.id": scope.projectId,
        "veltic.workspace.id": scope.workspaceId,
        "veltic.desk.id": scope.deskId,
        "veltic.run.id": scope.runId,
        "veltic.desk.scope": scope.deskScope,
        ...(orgOwned(scope) ? { "veltic.export.org": scope.accountId } : {}),
      }
    : {};

export const traceTriggerDelivery = <T>(
  input: { accountId: string; projectId: string; provider: "github" | "sentry"; kind: string },
  callback: () => Promise<T>,
) =>
  withTelemetryScope({ accountId: input.accountId, projectId: input.projectId, projectTriggerDelivery: true }, () =>
    telemetrySpan(
      "veltic.trigger.delivery",
      {
        "veltic.trigger.provider": input.provider,
        "veltic.trigger.kind": input.kind,
      },
      callback,
      { root: true },
    ),
  );

export async function telemetrySpan<T>(
  name: string,
  attributes: Attributes,
  callback: (span: Span) => Promise<T>,
  options: { root?: boolean; kind?: SpanKind } = {},
): Promise<T> {
  const current = state();
  const tracer = current.runtime?.tracer ?? trace.getTracer("veltic.disabled");
  const parent = !options.root && current.parent ? trace.setSpan(ROOT_CONTEXT, current.parent) : ROOT_CONTEXT;
  const attrs = { ...attributes, ...scopeAttributes(current.scope) };
  delete attrs["veltic.export.org"];
  if (orgOwned(current.scope)) attrs["veltic.export.org"] = current.scope!.accountId;
  const span = tracer.startSpan(name, { kind: options.kind ?? SpanKind.INTERNAL, attributes: attrs }, parent);
  const started = performance.now();
  let outcome = "success";
  try {
    return await active.run({ ...current, parent: span }, () => callback(span));
  } catch (error) {
    outcome = "error";
    span.setStatus({ code: SpanStatusCode.ERROR });
    span.setAttribute("error.type", safeError(error));
    throw error;
  } finally {
    const recorded = span as Span & Partial<ReadableSpan>;
    if (recorded.attributes?.["error.type"]) {
      outcome = "error";
      span.setStatus({ code: SpanStatusCode.ERROR });
    }
    if (name.startsWith("execute_tool ") && !recorded.attributes?.["veltic.tool.status"])
      span.setAttribute("veltic.tool.status", outcome);
    span.setAttribute("veltic.duration_ms", performance.now() - started);
    if (name === "invoke_agent" && !recorded.attributes?.["veltic.turn.outcome"])
      span.setAttribute("veltic.turn.outcome", outcome);
    if (name === "veltic.desk.run") {
      outcome = String(recorded.attributes?.["veltic.desk.outcome"] ?? outcome);
      span.setAttribute("veltic.desk.outcome", outcome);
      current.runtime?.recordDesk({ ...attrs, "veltic.desk.outcome": outcome });
    }
    span.end();
  }
}
export const telemetryStage = <T>(name: string, callback: () => Promise<T>) => telemetrySpan(name, {}, callback);
export const telemetryTool = <T>(name: string, callback: () => Promise<T>, attributes: Attributes = {}) =>
  telemetrySpan(
    `execute_tool ${fixedTool(name)}`,
    {
      ...attributes,
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": fixedTool(name),
      "gen_ai.tool.type": "function",
    },
    async (span) => {
      try {
        const result = await callback();
        span.setAttribute("veltic.tool.status", "success");
        return result;
      } catch (error) {
        span.setAttribute("veltic.tool.status", "error");
        throw error;
      }
    },
  );

type ModelInput = {
  operation?: "chat" | "embeddings";
  recordedUsage?: () => MeteredUsage | undefined;
  output?: unknown;
  onAttempt?: ChatInput["onAttempt"];
  messages?: unknown;
  maxTokens?: number;
  maxCostUsd?: number;
  onProgress?: (event: GatewayProgress) => void | Promise<void>;
  log?: (event: GatewayLog) => void;
};
function safeContent(value: unknown, redact: (text: string) => string): string {
  // Select text fields explicitly. Image blocks, URL data and tool arguments are never serialized.
  const clean = (item: unknown): unknown => {
    if (typeof item === "string")
      return /data:image\//i.test(item) ? "[image omitted]" : redact(item).slice(0, 100_000);
    if (Array.isArray(item)) return item.map(clean);
    if (!item || typeof item !== "object") return undefined;
    const obj = item as Record<string, unknown>;
    if (obj.type && obj.type !== "text") return { type: "media", content: "[media omitted]" };
    return {
      ...(typeof obj.role === "string"
        ? { role: ["user", "system", "assistant", "tool"].includes(obj.role) ? obj.role : "other" }
        : {}),
      ...(typeof obj.text === "string" ? { text: clean(obj.text) } : {}),
      ...(obj.content !== undefined ? { content: clean(obj.content) } : {}),
    };
  };
  try {
    return JSON.stringify(clean(value)) ?? "[]";
  } catch {
    return "[redaction_failed]";
  }
}
export async function traceModelCall<I extends ModelInput, R extends ChatResult>(
  input: I,
  call: (patched: I) => Promise<R>,
): Promise<R> {
  const current = state();
  if (!current.runtime) return call(input);
  const operation = input.operation ?? "chat";
  return telemetrySpan(
    `${operation} unknown`,
    {
      "gen_ai.system": "fireworks",
      "gen_ai.operation.name": operation,
      "gen_ai.request.max_tokens": input.maxTokens ?? 8192,
    },
    async (span) => {
      const capture = await current.runtime!.capture(current.scope);
      if (capture) span.setAttribute("gen_ai.input.messages", safeContent(input.messages, current.scope!.redact!));
      const started = performance.now();
      const attrs: Attributes = {
        ...scopeAttributes(current.scope),
        "gen_ai.system": "fireworks",
        "gen_ai.operation.name": operation,
      };
      let retries = 0;
      let attempts = 0;
      try {
        const result = await call({
          ...input,
          ...(input.output
            ? {
                onAttempt: (request: ChatInput, attempt: (patched: ChatInput) => Promise<ChatResult>) => {
                  attempts++;
                  const { output: _output, onAttempt: _onAttempt, ...single } = request;
                  return traceModelCall(single, (patched) =>
                    input.onAttempt
                      ? input.onAttempt({ ...request, ...patched }, attempt)
                      : attempt({ ...request, ...patched }),
                  );
                },
              }
            : {}),
          onProgress: (event: GatewayProgress) => {
            modelProgress(span, event, started);
            if (event.type === "started") {
              attrs["gen_ai.request.model"] ??= event.model;
              span.updateName(`${operation} ${event.model}`);
            }
            if (event.type === "retry") span.setAttribute("veltic.retries", ++retries);
            return input.onProgress?.(event);
          },
        });
        attrs["gen_ai.request.model"] ??= result.served;
        span.updateName(attempts ? "veltic.model.output" : `${operation} ${attrs["gen_ai.request.model"]}`);
        span.setAttributes({
          ...attrs,
          "gen_ai.response.model": result.served,
          "veltic.deployment": result.deployment,
          "gen_ai.usage.input_tokens": result.usage.prompt,
          "gen_ai.usage.output_tokens": result.usage.completion,
          "gen_ai.usage.cache_read.input_tokens": result.usage.cacheRead ?? 0,
          "gen_ai.usage.cost": result.costUsd,
          "veltic.charged_usd": result.costUsd,
          "gen_ai.response.finish_reasons": [finishReason(result.finishReason)],
          "veltic.retries": retries,
        });
        if (capture) span.setAttribute("gen_ai.output.messages", safeContent([result.message], current.scope!.redact!));
        if (!attempts)
          current.runtime!.recordModel(attrs, performance.now() - started, {
            input: result.usage.prompt,
            output: result.usage.completion,
            cost: result.costUsd,
          });
        return result;
      } catch (error) {
        if (attempts) span.updateName("veltic.model.output");
        const usage = input.recordedUsage?.();
        const charged = usage?.costUsd ?? failedRequestCost(error, input.maxCostUsd ?? Infinity);
        if (usage?.served) {
          attrs["gen_ai.request.model"] ??= usage.served;
          if (!attempts) span.updateName(`${operation} ${attrs["gen_ai.request.model"]}`);
        }
        span.setAttributes({
          ...attrs,
          "gen_ai.usage.cost": charged,
          "veltic.charged_usd": charged,
          ...(usage
            ? {
                "gen_ai.response.model": usage.served,
                "veltic.deployment": usage.deployment,
                "gen_ai.usage.input_tokens": usage.input + usage.cacheRead + usage.cacheWrite,
                "gen_ai.usage.output_tokens": usage.output,
                "gen_ai.usage.cache_read.input_tokens": usage.cacheRead,
              }
            : {}),
        });
        if (!attempts)
          current.runtime!.recordModel({ ...attrs, "error.type": safeError(error) }, performance.now() - started, {
            input: usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0,
            output: usage?.output ?? 0,
            cost: charged,
          });
        throw error;
      }
    },
    { kind: input.output ? SpanKind.INTERNAL : SpanKind.CLIENT },
  );
}
export function modelProgress(span: Span, event: GatewayProgress, started = performance.now()) {
  if (!(span as Span & Partial<ReadableSpan>).attributes?.["gen_ai.request.model"])
    span.setAttribute("gen_ai.request.model", event.model);
  span.setAttribute("veltic.deployment", event.deployment);
  if (event.boundUsd !== undefined) span.setAttribute("veltic.reserved_usd", event.boundUsd);
  if (event.type === "response") span.setAttribute("veltic.first_byte_ms", Math.max(0, performance.now() - started));
  if (event.reason) span.setAttribute("veltic.fallback.kind", event.reason);
}

export function tracePersonalSpendScope(
  spend: SpendScope,
  scope: () => Pick<TelemetryScope, "accountId" | "projectId">,
) {
  let pending:
    | {
        span?: Span;
        started: number;
        retries: number;
        responded: boolean;
        model?: string;
        deployment?: string;
        finish: (usage: MeteredUsage) => void;
        completed: Promise<void>;
      }
    | undefined;
  return {
    spend: {
      label: spend.label,
      reserve: async () => {
        const reservation = await spend.reserve();
        const runtime = state().runtime;
        if (!reservation.ok || !runtime) return reservation;
        let ready!: () => void;
        const started = new Promise<void>((resolve) => (ready = resolve));
        const usage = new Promise<MeteredUsage>((resolve) => {
          pending = {
            started: performance.now(),
            retries: 0,
            responded: false,
            finish: resolve,
            completed: Promise.resolve(),
          };
        });
        const call = pending!;
        const { accountId, projectId } = scope();
        call.completed = withTelemetryScope({ accountId, projectId }, () =>
          telemetrySpan(
            "chat unknown",
            {
              "gen_ai.system": "fireworks",
              "gen_ai.operation.name": "chat",
              "veltic.reserved_usd": reservation.maxCostUsd,
            },
            async (span) => {
              call.span = span;
              ready();
              const result = await usage;
              const attrs: Attributes = {
                ...scopeAttributes(state().scope),
                "gen_ai.system": "fireworks",
                "gen_ai.operation.name": "chat",
                "gen_ai.request.model": result.served ?? call.model ?? "unknown",
              };
              span.updateName(`chat ${attrs["gen_ai.request.model"]}`);
              span.setAttributes({
                ...attrs,
                "gen_ai.response.model": result.served,
                "veltic.deployment": result.deployment ?? call.deployment,
                "gen_ai.usage.input_tokens": result.input,
                "gen_ai.usage.output_tokens": result.output,
                "gen_ai.usage.cache_read.input_tokens": result.cacheRead,
                "gen_ai.usage.cost": result.costUsd,
                "veltic.charged_usd": result.costUsd,
                "veltic.retries": call.retries,
                ...(result.finishReasons ? { "gen_ai.response.finish_reasons": result.finishReasons } : {}),
                ...(!call.responded ? { "error.type": "GatewayRequestError" } : {}),
              });
              runtime.recordModel(attrs, performance.now() - call.started, {
                input: result.input,
                output: result.output,
                cost: result.costUsd,
              });
            },
            { root: true, kind: SpanKind.CLIENT },
          ),
        );
        void call.completed.catch(() => {});
        await started;
        return reservation;
      },
      record: async (usage: MeteredUsage) => {
        const call = pending;
        pending = undefined;
        try {
          await spend.record(usage);
        } catch (error) {
          call?.span?.setAttribute("error.type", safeError(error));
          throw error;
        } finally {
          call?.finish(usage);
          await call?.completed;
        }
      },
    } satisfies SpendScope,
    onProgress: (event: GatewayProgress) => {
      if (!pending?.span) return;
      modelProgress(pending.span, event, pending.started);
      pending.model ??= event.model;
      pending.deployment = event.deployment;
      if (event.type === "retry") pending.retries++;
      if (event.type === "response") pending.responded = true;
    },
  };
}

export function traceGatewayCall(
  input: Parameters<typeof forward>[0],
  call: typeof forward,
): ReturnType<typeof forward> {
  const runtime = state().runtime;
  if (!runtime) return call(input);
  let ready!: (result: Awaited<ReturnType<typeof forward>>) => void;
  let failed!: (error: unknown) => void;
  const response = new Promise<Awaited<ReturnType<typeof forward>>>((resolve, reject) => {
    ready = resolve;
    failed = reject;
  });
  const started = performance.now();
  let chargedOnFailure = 0;
  let requestedModel: string | undefined;
  void telemetrySpan(
    "chat unknown",
    {
      "gen_ai.system": input.route,
      "gen_ai.operation.name": "chat",
      "gen_ai.request.max_tokens": typeof input.body.max_tokens === "number" ? input.body.max_tokens : 8192,
    },
    async (span) => {
      let retries = 0;
      const result = await call({
        ...input,
        onProgress: (event) => {
          modelProgress(span, event, started);
          requestedModel ??= event.model;
          if (event.type === "retry") span.setAttribute("veltic.retries", ++retries);
          return input.onProgress?.(event);
        },
      }).catch((error: unknown) => {
        chargedOnFailure = failedRequestCost(error, input.maxCostUsd ?? Infinity);
        span.setAttribute("veltic.charged_usd", chargedOnFailure);
        throw error;
      });
      span.updateName(`chat ${result.served}`);
      span.setAttributes({
        "gen_ai.request.model": result.served,
        "gen_ai.response.model": result.served,
        "veltic.deployment": result.deployment,
        "veltic.reserved_usd": result.boundUsd,
        "veltic.retries": retries,
      });
      ready(result);
      try {
        const usage = await result.usage;
        span.setAttributes({
          "gen_ai.usage.input_tokens": usage.input,
          "gen_ai.usage.output_tokens": usage.output,
          "gen_ai.usage.cache_read.input_tokens": usage.cacheRead,
          "gen_ai.usage.cost": usage.costUsd,
          "veltic.charged_usd": usage.costUsd,
          ...(usage.finishReasons ? { "gen_ai.response.finish_reasons": usage.finishReasons } : {}),
        });
        runtime.recordModel(
          {
            ...scopeAttributes(state().scope),
            "gen_ai.system": input.route,
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": result.served,
          },
          performance.now() - started,
          { input: usage.input, output: usage.output, cost: usage.costUsd },
        );
      } catch (error) {
        chargedOnFailure = result.boundUsd;
        span.setAttribute("veltic.charged_usd", result.boundUsd);
        throw error;
      }
    },
    { kind: SpanKind.CLIENT },
  ).catch((error: unknown) => {
    runtime.recordModel(
      {
        ...scopeAttributes(state().scope),
        "gen_ai.system": input.route,
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": requestedModel ?? "unknown",
        "error.type": safeError(error),
      },
      performance.now() - started,
      { input: 0, output: 0, cost: chargedOnFailure || failedRequestCost(error, input.maxCostUsd ?? Infinity) },
    );
    failed(error);
  });
  return response;
}

export async function startTelemetry(db: Db, env = process.env) {
  const headers = Object.fromEntries(
    (env.OTEL_EXPORTER_OTLP_HEADERS ?? "")
      .split(",")
      .filter(Boolean)
      .map((pair) => {
        const at = pair.indexOf("=");
        try {
          return [pair.slice(0, at).trim(), decodeURIComponent(pair.slice(at + 1).trim())];
        } catch {
          return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
        }
      }),
  );
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.replace(/\/$/, "");
  const metricsEndpoint = (value: string) => value.replace(/\/v1\/traces\/?$/, "") + "/v1/metrics";
  const runtime = new Telemetry({
    serviceName: env.OTEL_SERVICE_NAME ?? "veltic",
    ...(endpoint
      ? {
          operatorExporter: guardedTraces({ endpoint: `${endpoint}/v1/traces`, headers }, env, true),
          operatorMetricExporter: guardedMetrics(`${endpoint}/v1/metrics`, headers, env, env.OTEL_SERVICE_NAME, true),
        }
      : {}),
    loadOrganization: (accountId) => loadObservabilityConfig(db, accountId),
    organizationExporter: (config) => guardedTraces(config, env),
    organizationMetricExporter: (config) => guardedMetrics(metricsEndpoint(config.endpoint), config.headers, env),
    onExport: (config, spanCount, error) =>
      recordObservabilityExport(db, config.accountId, { revision: config.revision, spanCount, error }),
  });
  installed = runtime;
  setAgentTelemetry({ span: telemetrySpan, modelCall: traceModelCall, scope: withTelemetryScope });
  setObservabilityChangedListener((accountId) => runtime.invalidate(accountId));
  setObservabilityTestSender(async (config) => {
    const exporter = guardedTraces(config, env);
    const spans: ReadableSpan[] = [];
    const provider = new BasicTracerProvider({
      spanProcessors: [
        {
          onStart: () => {},
          onEnd: (span) => {
            spans.push(operatorSpan(span));
          },
          forceFlush: async () => {},
          shutdown: async () => {},
        },
      ],
    });
    provider
      .getTracer("veltic")
      .startSpan("veltic.test", { attributes: { "veltic.account.id": config.accountId } })
      .end();
    const began = performance.now();
    const result = await new Promise<ExportResult>((resolve) => exporter.export(spans, resolve));
    await exporter.shutdown();
    await provider.shutdown();
    return {
      delivered: result.code === 0,
      durationMs: Math.round(performance.now() - began),
      error: result.code === 0 ? null : "The collector could not receive the test trace.",
    };
  });
  return async () => {
    setAgentTelemetry(undefined);
    setObservabilityChangedListener(null);
    setObservabilityTestSender(null);
    if (installed === runtime) installed = undefined;
    await runtime.shutdown();
  };
}
