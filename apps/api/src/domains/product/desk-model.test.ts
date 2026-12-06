import type { Executor } from "@veltic/db";
import {
  GatewayOutputError,
  resetGatewayHealth,
  velticText,
  type MeteredUsage,
  type SpendScope,
} from "@veltic/gateway";
import { productAgentSettings, productJudgeOutput, type ProductFinding } from "@veltic/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChargedRunError,
  judge,
  runProductAgent,
  structuredDeskCall,
  walkthroughVisionMessages,
  type ProductRunInput,
  type ProductShot,
} from "./runners.ts";
import { explainSecurityFindings } from "./security-explanation.ts";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { Telemetry, withTelemetryScope } from "../../telemetry.ts";

async function traced<T>(work: () => Promise<T>) {
  const exporter = new InMemorySpanExporter();
  const telemetry = new Telemetry({
    loadOrganization: async () => ({
      accountId: "account",
      endpoint: "https://collector.example/v1/traces",
      protocol: "http/json",
      headers: {},
      captureContent: false,
      revision: 1,
    }),
    organizationExporter: () => exporter,
  });
  try {
    const value = await telemetry.run(() =>
      withTelemetryScope(
        { accountId: "account", projectId: "project", deskId: "desk", runId: "run", deskScope: "project" },
        work,
      ),
    );
    await telemetry.flush();
    return { value, spans: [...exporter.getFinishedSpans()] };
  } finally {
    await telemetry.shutdown();
  }
}

const shot = (id: string, size = 24, viewport = 390): ProductShot => ({
  id,
  path: "/",
  viewport,
  mimeType: "image/jpeg",
  data: Buffer.alloc(size, id.charCodeAt(0)).toString("base64"),
});
const request = (patch: Partial<ProductRunInput> = {}): ProductRunInput => ({
  db: {} as Executor,
  accountId: "account",
  projectId: "project",
  serviceUserId: "service",
  agentId: "desk",
  runId: "run",
  kind: "walkthrough",
  settings: productAgentSettings.parse({}),
  budgetUsd: 0.25,
  ...patch,
});
const proposal = (observationId: string) => ({
  observationId,
  title: "The screenshot shows a clipped primary action",
  problem: "The phone screenshot shows the action clipped at the right edge.",
  severity: "p2",
  confidence: 0.8,
  proposedChange: "Wrap the primary action row.",
  predictedMetric: "No clipped action at 390 px.",
});
const scope = () => {
  const charges: MeteredUsage[] = [];
  const reserve = vi.fn<SpendScope["reserve"]>(async () => ({
    ok: true,
    maxCostUsd: 0.25 - charges.reduce((n, row) => n + row.costUsd, 0),
  }));
  return {
    charges,
    spend: {
      label: "desk:fixture",
      reserve,
      record: (usage: MeteredUsage) => {
        charges.push(usage);
      },
    } satisfies SpendScope,
  };
};
const live = () => {
  vi.stubEnv("MODEL_MODE", "live");
  vi.stubEnv("FIREWORKS_API_KEY", "fixture-key-never-sent");
};
const reply = (data: unknown) =>
  Response.json({
    choices: [{ message: { role: "assistant", content: JSON.stringify(data) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  });
afterEach(() => {
  resetGatewayHealth();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Desk structured calls and walkthrough vision", () => {
  it("keeps the cheap exact filter while allowing a known finding whose severity rose", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const first = (await runProductAgent(request())).findings[0]!;
    const novelty = { fingerprints: [first.fingerprint], titles: [first.title] };
    const onKnownFinding = vi.fn<(finding: ProductFinding) => void>();
    const same = await runProductAgent(request({ novelty, knownFindings: [first], onKnownFinding }));
    expect(same.findings.some((finding) => finding.fingerprint === first.fingerprint)).toBe(false);
    expect(onKnownFinding).toHaveBeenCalledExactlyOnceWith(first);
    onKnownFinding.mockClear();
    const raised = await runProductAgent(
      request({ novelty, knownFindings: [{ ...first, severity: "p2" }], onKnownFinding }),
    );
    expect(raised.findings.find((finding) => finding.fingerprint === first.fingerprint)?.severity).toBe("p1");
    expect(onKnownFinding).not.toHaveBeenCalled();
    const unknown = await runProductAgent(request({ novelty, onKnownFinding }));
    expect(unknown.findings.some((finding) => finding.fingerprint === first.fingerprint)).toBe(false);
    expect(onKnownFinding).toHaveBeenCalledExactlyOnceWith(first);
  });

  it("sends actual image data URLs, retains evidence hashes and meters one structured judge call", async () => {
    live();
    const shots = [shot("phone"), shot("desktop", 48, 1280)];
    const fetcher = vi.fn<typeof fetch>(async () => reply({ findings: [proposal("visual-phone")] }));
    vi.stubGlobal("fetch", fetcher);
    const meter = scope();
    const onSpend = vi.fn<(amount: number) => Promise<void>>(async () => undefined);
    const traces: unknown[] = [];
    const { value: result, spans } = await traced(() =>
      judge(
        request({
          scope: meter.spend,
          onSpend,
          alreadyReported: "Previously reported empty state",
          onInput: async (entry) => {
            traces.push(entry);
          },
        }),
        [],
        {},
        shots,
      ),
    );
    const models = spans.filter((span) => span.attributes["gen_ai.operation.name"] === "chat");
    expect(models).toHaveLength(1);
    expect(models[0]!.attributes["gen_ai.usage.cost"]).toBeCloseTo(result.costUsd, 12);
    expect(result.findings[0]?.title).toContain("screenshot");
    expect(result.findings[0]?.evidence[0]).toMatchObject({
      kind: "screenshot",
      shotId: "phone",
      note: expect.stringContaining("sha256"),
    });
    const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    const images = body.messages
      .flatMap((message: { content: unknown }) => (Array.isArray(message.content) ? message.content : []))
      .filter((part: { type: string }) => part.type === "image_url");
    expect(images.map((image: { image_url: { url: string } }) => image.image_url.url)).toEqual(
      shots.map((image) => `data:${image.mimeType};base64,${image.data}`),
    );
    expect(JSON.stringify(body.messages)).toContain("Previously reported empty state");
    expect(body.response_format.type).toBe("json_schema");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(meter.spend.reserve).toHaveBeenCalledTimes(1);
    expect(meter.charges[0]?.costUsd).toBeCloseTo(result.costUsd, 12);
    expect(onSpend).not.toHaveBeenCalled();
    expect(traces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "model_request" }),
        expect.objectContaining({ kind: "model_response" }),
      ]),
    );
    expect(JSON.stringify(traces)).not.toContain(shots[0]!.data);
  });

  it("limits images to four and drops the largest first when their 4096 token allowances exceed the budget", () => {
    const shots = [
      shot("largest", 4000, 1280),
      shot("medium", 2000),
      shot("small", 1000),
      shot("tiny", 100),
      shot("fifth", 50),
    ];
    const full = walkthroughVisionMessages([], {}, shots, 0.25);
    expect(full.shots.map((image) => image.id)).toEqual(["largest", "medium", "small", "tiny"]);
    const tight = walkthroughVisionMessages([], {}, shots, 0.014);
    expect(tight.shots.length).toBeGreaterThan(0);
    expect(tight.shots.length).toBeLessThan(4);
    expect(tight.shots.map((image) => image.id)).not.toContain("largest");
    expect(tight.maxTokens).toBeGreaterThanOrEqual(300);
    expect(walkthroughVisionMessages([], {}, shots, 0.001).shots).toEqual([]);
    const enlarged = walkthroughVisionMessages([], {}, [shot("oversize", 100, 2560)], 0.25);
    expect(enlarged.shots).toEqual([]);
  });

  it("meters invalid schema output before rejecting it with a known charge", async () => {
    live();
    const fetcher = vi.fn<typeof fetch>(async () => reply({ findings: [{ title: "Missing required fields" }] }));
    vi.stubGlobal("fetch", fetcher);
    const meter = scope();
    const { value: error, spans } = await traced(() =>
      judge(request({ scope: meter.spend }), [], {}, [shot("phone")]).catch((cause: unknown) => cause),
    );
    const model = spans.find((span) => span.attributes["gen_ai.operation.name"] === "chat")!;
    expect(model.attributes["gen_ai.usage.cost"]).toBeCloseTo(0.000054, 12);
    expect(model.attributes["gen_ai.usage.input_tokens"]).toBe(100);
    expect(model.attributes["gen_ai.usage.output_tokens"]).toBe(20);
    expect(spans.find((span) => span.name === "judge")!.status.code).toBe(2);
    expect(error).toBeInstanceOf(ChargedRunError);
    expect(error).toMatchObject({ uncertain: false, cause: expect.any(GatewayOutputError) });
    expect((error as ChargedRunError).costUsd).toBeCloseTo(0.000054, 12);
    expect(meter.charges[0]?.costUsd).toBeCloseTo(0.000054, 12);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps fake structured answers deterministic and grounded in the supplied screenshot", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const prepared = walkthroughVisionMessages([], {}, [shot("phone")], 0.25);
    const run = () =>
      structuredDeskCall({
        budgetUsd: 0.25,
        threadId: "desk:fake",
        systemPrompts: [],
        messages: prepared.messages,
        outputSchema: productJudgeOutput,
        maxTokens: 1000,
        adapter: (spend) =>
          velticText(spend, {
            responses: [
              ({ request: modelRequest }) => ({
                text: JSON.stringify({
                  findings: modelRequest.messages.some(
                    (message) =>
                      Array.isArray(message.content) && message.content.some((part) => part.type === "image"),
                  )
                    ? [proposal("visual-phone")]
                    : [],
                }),
              }),
            ],
          }),
      });
    expect(await run()).toEqual(await run());
    expect((await run()).data?.findings[0]?.problem).toContain("phone screenshot");
  });
});

describe("Security explanation structured adapter", () => {
  const finding: ProductFinding = {
    fingerprint: "advisory",
    title: "Pinned package advisory",
    problem: "The lockfile pins an affected package.",
    evidence: [{ kind: "code", path: "pnpm-lock.yaml", note: "Published pinned package" }],
    severity: "p1",
    confidence: 0.99,
    proposedChange: "Update the package.",
    predictedMetric: "No affected pinned package.",
  };
  it("uses the same metered structured adapter and preserves deterministic security facts", async () => {
    live();
    const fetcher = vi.fn<typeof fetch>(async () =>
      reply({ findings: [{ fingerprint: "advisory", problem: "The published dependency remains affected." }] }),
    );
    vi.stubGlobal("fetch", fetcher);
    const meter = scope();
    const onSpend = vi.fn<(amount: number) => Promise<void>>(async () => undefined);
    const { value: result, spans } = await traced(() =>
      explainSecurityFindings({
        findings: [finding],
        instructions: "Explain briefly",
        model: "DeepSeek V4.1 Flash",
        budgetUsd: 0.25,
        scope: meter.spend,
        onSpend,
      }),
    );
    const models = spans.filter((span) => span.attributes["gen_ai.operation.name"] === "chat");
    expect(models).toHaveLength(1);
    expect(models[0]!.attributes["gen_ai.usage.cost"]).toBeCloseTo(result.costUsd, 12);
    expect(result.findings[0]?.problem).toContain("Explanation: The published dependency remains affected.");
    expect(result.findings[0]).toMatchObject({
      severity: finding.severity,
      evidence: finding.evidence,
      proposedChange: finding.proposedChange,
    });
    expect(result.costUsd).toBeCloseTo(meter.charges[0]!.costUsd, 12);
    expect(onSpend).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).response_format.type).toBe("json_schema");
  });
});
