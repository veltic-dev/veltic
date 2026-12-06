import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { runStep, setAgentTelemetry } from "@veltic/agents";
import { schema } from "@veltic/db";
import { DESK_TEMPLATES, deskDefinition, type WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeProductRun } from "../src/domains/product/jobs.ts";
import { Telemetry, telemetrySpan, traceModelCall, withTelemetryScope } from "../src/telemetry.ts";
import { loadIds } from "./fixtures/env.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";
import {
  AgentExecutionTrace,
  agentTelemetrySpan,
  withAgentTelemetryScope,
  withAgentWorkspaceTelemetry,
} from "../../../packages/agents/src/telemetry.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string;
const SECRET = "otel-brokered-value-4519283";
const CONTENT = "private-seeded-prompt-920138";

beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  ids = await loadIds(ctx.app, pawel, await signIn(ctx.app, "sarah"));
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  const saved = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
    scope: "organization",
    name: "OTEL_BROKERED_FIXTURE",
    value: SECRET,
    mode: "brokered",
    hosts: ["api.example.com"],
    idempotencyKey: key(),
  });
  if (saved.code) throw new Error(saved.message);
});
afterAll(async () => {
  setAgentTelemetry(undefined);
  await ctx?.stop();
});

async function capture(work: (runtime: Telemetry) => Promise<void>, content = true) {
  const operator = new InMemorySpanExporter();
  const organization = new InMemorySpanExporter();
  const runtime = new Telemetry({
    operatorExporter: operator,
    loadOrganization: async () => ({
      accountId,
      endpoint: "https://collector.example/v1/traces",
      protocol: "http/json",
      headers: {},
      captureContent: content,
      revision: 1,
    }),
    organizationExporter: () => organization,
  });
  setAgentTelemetry({ span: telemetrySpan, modelCall: traceModelCall, scope: withTelemetryScope });
  try {
    await runtime.run(() => work(runtime));
    await runtime.flush();
    return { operator: [...operator.getFinishedSpans()], organization: [...organization.getFinishedSpans()] };
  } finally {
    setAgentTelemetry(undefined);
    await runtime.shutdown();
  }
}
function byName(spans: ReadableSpan[], name: string) {
  const span = spans.find((candidate) => candidate.name === name);
  if (!span) throw new Error(`Missing span ${name}`);
  return span;
}
async function desk(scope: "project" | "personal") {
  const definition = deskDefinition.parse({
    ...DESK_TEMPLATES.find((template) => template.id === "market")!.definition,
    instructions: `Research useful findings. ${CONTENT} ${SECRET}`,
    tools: ["web_search", "fetch"],
    sources: { queries: ["onboarding"] },
    coverage: { projectIds: [ids.lumen] },
  });
  const created = await trpc(ctx.app, pawel, "mutation", "desks.create", {
    scope,
    ...(scope === "project" ? { projectId: ids.lumen } : {}),
    name: `Telemetry ${scope} desk`,
    templateId: "market",
    definition,
    idempotencyKey: key(),
  });
  expect(created.code, created.message).toBeUndefined();
  const queued = await trpc(ctx.app, pawel, "mutation", "desks.run", {
    deskId: created.data.id,
    expectedRevision: created.data.revision,
    idempotencyKey: key(),
  });
  expect(queued.code, queued.message).toBeUndefined();
  await executeProductRun(ctx.db, { accountId, payload: { runId: queued.data.id } });
  const [saved] = await ctx.db
    .select()
    .from(schema.productAgentRuns)
    .where(eq(schema.productAgentRuns.id, queued.data.id));
  expect(saved!.status, saved!.summary).toBe("succeeded");
  return queued.data.id as string;
}

describe("telemetry at execution boundaries", () => {
  it("routes TanStack project Desk model, tool and embedding spans to the organization, excluding personal runs", async () => {
    let projectRun = "";
    let personalRun = "";
    const result = await capture(async () => {
      projectRun = await desk("project");
      personalRun = await desk("personal");
    });
    const shared = result.organization.filter((span) => span.attributes["veltic.run.id"] === projectRun);
    const root = byName(shared, "veltic.desk.run");
    for (const operation of ["chat", "execute_tool", "embeddings"])
      expect(shared.some((span) => span.attributes["gen_ai.operation.name"] === operation)).toBe(true);
    expect(shared.every((span) => span.spanContext().traceId === root.spanContext().traceId)).toBe(true);
    expect(result.organization.some((span) => span.attributes["veltic.run.id"] === personalRun)).toBe(false);
    const personal = result.operator.filter((span) => span.attributes["veltic.run.id"] === personalRun);
    for (const operation of ["chat", "execute_tool", "embeddings"])
      expect(personal.some((span) => span.attributes["gen_ai.operation.name"] === operation)).toBe(true);
    for (const [runId, spans] of [
      [projectRun, shared],
      [personalRun, personal],
    ] as const) {
      const [saved] = await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.id, runId));
      const turns = saved!.inputs.filter((entry) => entry.kind === "model_request");
      expect(turns.length).toBeGreaterThan(0);
      expect(spans.filter((span) => span.attributes["gen_ai.operation.name"] === "chat")).toHaveLength(turns.length);
    }
    expect(JSON.stringify(result.operator)).not.toContain(CONTENT);
    expect(JSON.stringify(result.operator)).not.toContain(SECRET);
  });

  it("hashes model-written plan IDs and preserves event-driven span parents", async () => {
    const result = await capture(async (runtime) => {
      await withAgentTelemetryScope({ accountId, workspaceId: ids.pawelLumen }, () =>
        agentTelemetrySpan(
          "invoke_agent",
          { "veltic.harness.kind": "pi" },
          async () => {
            const execution = new AgentExecutionTrace();
            await execution.plan([{ id: CONTENT, text: CONTENT, status: "doing" }]);
            await execution.tool("private-tool-id", CONTENT, CONTENT);
            await execution.toolEnd("private-tool-id", true, 9);
            await execution.plan([{ id: CONTENT, text: CONTENT, status: "done" }]);
            await execution.plan([{ id: CONTENT, text: CONTENT, status: "done" }]);
            await runtime.run(() =>
              withAgentWorkspaceTelemetry(ids.pawelLumen, () =>
                traceModelCall({ messages: [{ role: "user", content: CONTENT }] }, async () => ({
                  message: { role: "assistant", content: CONTENT },
                  finishReason: "stop",
                  usage: { prompt: 12, completion: 3 },
                  costUsd: 0,
                  served: "fixture-model",
                  deployment: "fixture-deployment",
                })),
              ),
            );
            await execution.close();
          },
          { root: true },
        ),
      );
    });
    const root = byName(result.operator, "invoke_agent");
    const plan = byName(result.operator, "veltic.plan.step");
    const tool = byName(result.operator, "execute_tool other");
    const model = byName(result.operator, "chat fixture-model");
    expect(result.operator.filter((span) => span.name === "veltic.plan.step")).toHaveLength(1);
    expect(plan.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(tool.parentSpanContext?.spanId).toBe(plan.spanContext().spanId);
    expect(tool.attributes).toMatchObject({
      "veltic.tool.exit_code": 9,
      "veltic.tool.status": "error",
      "error.type": "ToolError",
    });
    expect(model.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(JSON.stringify(result.operator)).not.toContain(CONTENT);
    expect(result.organization).toEqual([]);
  });

  it("exports an actual mock agent step tree only to the operator", async () => {
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    const result = await capture(async () => {
      await runStep(ctx.db, accountId, {
        workspaceId: workspace!.id,
        generation: (workspace!.body as WorkspaceBody).generation ?? 0,
        step: "read",
      });
    });
    const root = byName(result.operator, "invoke_agent");
    const step = byName(result.operator, "veltic.plan.step");
    const tool = byName(result.operator, "execute_tool read");
    expect(step.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(tool.parentSpanContext?.spanId).toBe(step.spanContext().spanId);
    expect(root.attributes).toMatchObject({
      "veltic.workspace.id": ids.pawelLumen,
      "veltic.account.id": accountId,
      "veltic.harness.kind": "loop",
    });
    expect(step.attributes).toMatchObject({ "veltic.step.id": "read", "veltic.step.status": "completed" });
    expect(result.organization).toEqual([]);
  });

  it("exports a mock project Desk tree with scoped model/tools and redacted content", async () => {
    const result = await capture(async () => {
      await desk("project");
    });
    const root = byName(result.organization, "veltic.desk.run");
    const model = result.organization.find((span) => span.name.startsWith("chat "))!;
    expect(model).toBeDefined();
    expect(model.spanContext().traceId).toBe(root.spanContext().traceId);
    expect(byName(result.organization, "search").spanContext().traceId).toBe(root.spanContext().traceId);
    expect(byName(result.organization, "fetch").spanContext().traceId).toBe(root.spanContext().traceId);
    expect(byName(result.organization, "routing").parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(root.attributes).toMatchObject({
      "veltic.desk.scope": "project",
      "veltic.desk.engine": "research",
      "veltic.desk.version": 1,
      "veltic.desk.trigger": "manual",
      "veltic.desk.outcome": "succeeded",
    });
    const exported = JSON.stringify(result.organization);
    expect(exported).toContain(CONTENT);
    expect(exported).toContain("[secret:OTEL_BROKERED_FIXTURE]");
    expect(exported).not.toContain(SECRET);
    expect(JSON.stringify(result.operator)).not.toContain(CONTENT);
    expect(JSON.stringify(result.operator)).not.toContain(SECRET);
  });

  it("omits model text with capture disabled and never sends personal Desk spans", async () => {
    const without = await capture(async () => {
      await desk("project");
    }, false);
    expect(without.organization.some((span) => span.name.startsWith("chat "))).toBe(true);
    expect(JSON.stringify(without.organization)).not.toContain(CONTENT);
    const personal = await capture(async () => {
      await desk("personal");
    });
    expect(byName(personal.operator, "veltic.desk.run").attributes["veltic.desk.scope"]).toBe("personal");
    expect(personal.organization).toEqual([]);
  });
});
