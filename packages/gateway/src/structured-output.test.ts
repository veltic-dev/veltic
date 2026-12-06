import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import {
  chat,
  failedRequestCost,
  GatewayOutputError,
  requestBoundUsd,
  resetGatewayHealth,
  ROUTES,
  type GatewayLog,
} from "./index.ts";

const schema = z.object({ status: z.enum(["ready", "blocked"]), reason: z.string().nullable() });
const output = { name: "status", schema };
const request = { messages: [{ role: "user" as const, content: "Check readiness." }], output, log: () => {} };
const answer = (content: string | null, usage = { prompt_tokens: 1000, completion_tokens: 100 }) =>
  Response.json({
    choices: [{ message: { content }, finish_reason: "stop" }],
    usage,
  });
const bodyAt = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>, index = 0) =>
  JSON.parse(String(fetcher.mock.calls[index]?.[1]?.body));
const callCost = (1000 * 0.3 + 100 * 1.2) / 1_000_000;

beforeEach(() => {
  resetGatewayHealth();
  vi.stubEnv("FIREWORKS_API_KEY", "test-provider-key");
  vi.stubEnv("FIREWORKS_MODEL", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("structured model output", () => {
  it("sends a strict response format and returns schema-typed data with original metadata", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(answer('{"status":"ready","reason":null}'));
    vi.stubGlobal("fetch", fetcher);
    const result = await chat(request);
    expectTypeOf(result.data).toEqualTypeOf<z.output<typeof schema>>();
    expect(result).toMatchObject({
      data: { status: "ready", reason: null },
      message: { content: '{"status":"ready","reason":null}' },
      usage: { prompt: 1000, completion: 100 },
      served: "DeepSeek V4.1 Flash",
      deployment: "accounts/fireworks/models/deepseek-v4p1-flash",
    });
    expect(result.costUsd).toBeCloseTo(callCost, 12);
    expect(bodyAt(fetcher).response_format).toMatchObject({
      type: "json_schema",
      json_schema: {
        name: "status",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["status", "reason"],
          properties: { status: { type: "string", enum: ["ready", "blocked"] } },
        },
      },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(["not JSON", '{"status":"invented","reason":null}'])("repairs invalid output once: %s", async (invalid) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer(invalid))
      .mockResolvedValueOnce(answer('{"status":"blocked","reason":"Waiting"}'));
    vi.stubGlobal("fetch", fetcher);
    const result = await chat(request);
    expect(result.data).toEqual({ status: "blocked", reason: "Waiting" });
    expect(result.usage).toEqual({ prompt: 2000, completion: 200 });
    expect(result.costUsd).toBeCloseTo(callCost * 2, 12);
    expect(bodyAt(fetcher, 1).messages).toEqual([
      ...request.messages,
      { role: "assistant", content: invalid },
      { role: "user", content: expect.stringContaining("Return corrected JSON only") },
    ]);
    expect(bodyAt(fetcher, 1).response_format).toEqual(bodyAt(fetcher).response_format);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("reports the second invalid answer and all spent cost without logging raw output", async () => {
    const logs: GatewayLog[] = [];
    const rawText = '{"status":"confidential-model-output","reason":null}';
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer("first confidential answer"))
      .mockResolvedValueOnce(answer(rawText));
    vi.stubGlobal("fetch", fetcher);
    const failure = await chat({ ...request, log: (entry) => logs.push(entry) }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayOutputError);
    expect(failure).toMatchObject({ rawText, issues: [{ path: ["status"], code: "invalid_value" }] });
    expect((failure as GatewayOutputError).costUsd).toBeCloseTo(callCost * 2, 12);
    expect(failedRequestCost(failure, 1)).toBeCloseTo(callCost * 2, 12);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({
      reason: "output_validation",
      schemaName: "status",
      rawTextLength: rawText.length,
      issues: [{ path: ["status"], code: "invalid_value" }],
    });
    expect(JSON.stringify(logs)).not.toMatch(/confidential|test-provider-key|Check readiness/);
  });

  it("widens optional fields to nullable and removes only synthesized nulls, including nested array items", async () => {
    const row = z.object({ omitted: z.string().optional(), kept: z.string().nullable(), both: z.string().nullish() });
    const nested = z.object({ row: row.optional(), rows: z.array(row), fallback: z.string().default("default") });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      answer(
        JSON.stringify({
          row: null,
          rows: [{ omitted: null, kept: null, both: null }],
          fallback: null,
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await chat({ ...request, output: { name: "nested", schema: nested } });
    expect(result.data).toEqual({ rows: [{ kept: null, both: null }], fallback: "default" });
    expect(result.data).not.toHaveProperty("row");
    expect(result.data?.rows[0]).not.toHaveProperty("omitted");
    const sent = bodyAt(fetcher).response_format.json_schema.schema;
    expect(sent.required).toEqual(["row", "rows", "fallback"]);
    expect(sent.properties.rows.items).toMatchObject({
      additionalProperties: false,
      required: ["omitted", "kept", "both"],
      properties: { omitted: { anyOf: [{ type: "string" }, { type: "null" }] } },
    });
  });

  it.each(["union", "discriminated"])("preserves nullable fields in the matching %s branch", async (kind) => {
    const branches = [
      z.object({ kind: z.literal("optional"), value: z.string().optional() }),
      z.object({ kind: z.literal("nullable"), value: z.string().nullable() }),
    ] as const;
    const row = kind === "union" ? z.union(branches) : z.discriminatedUnion("kind", branches);
    const unionSchema = z.object({ rows: z.array(row) });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      answer(
        JSON.stringify({
          rows: [
            { kind: "nullable", value: null },
            { kind: "optional", value: null },
          ],
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await chat({ ...request, output: { name: "union", schema: unionSchema } });
    expect(result.data).toEqual({ rows: [{ kind: "nullable", value: null }, { kind: "optional" }] });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("normalizes optional fields inside named union definitions", async () => {
    const row = z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("optional"), value: z.string().optional() }),
        z.object({ kind: z.literal("nullable"), value: z.string().nullable() }),
      ])
      .meta({ id: "Row" });
    const namedSchema = z.object({ row });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(answer('{"row":{"kind":"optional","value":null}}'));
    vi.stubGlobal("fetch", fetcher);
    const result = await chat({ ...request, output: { name: "named", schema: namedSchema } });
    expect(result.data).toEqual({ row: { kind: "optional" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("normalizes recursive root references without removing explicit nulls", async () => {
    const recursive = z.object({
      value: z.string(),
      kept: z.string().nullable(),
      get child() {
        return recursive.optional();
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      answer(
        JSON.stringify({
          value: "parent",
          kept: null,
          child: { value: "child", kept: null, child: null },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await chat({ ...request, output: { name: "recursive", schema: recursive } });
    expect(result.data).toEqual({ value: "parent", kept: null, child: { value: "child", kept: null } });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("keeps repair and measured charges intact when a diagnostic callback throws", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => answer("invalid"));
    vi.stubGlobal("fetch", fetcher);
    const failure = await chat({
      ...request,
      log: () => {
        throw new Error("logger unavailable");
      },
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayOutputError);
    expect(failedRequestCost(failure, 1)).toBeCloseTo(callCost * 2, 12);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("caps the repair request with the remaining budget including the extra prompt and schema", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer("invalid"))
      .mockResolvedValueOnce(answer('{"status":"ready","reason":null}'));
    vi.stubGlobal("fetch", fetcher);
    const maxCostUsd = 0.012;
    const result = await chat({ ...request, maxTokens: 20_000, maxCostUsd });
    const repair = bodyAt(fetcher, 1);
    expect(repair.max_tokens).toBeLessThan(bodyAt(fetcher).max_tokens);
    expect(requestBoundUsd(repair, ROUTES.fireworks!.price)).toBeLessThanOrEqual(maxCostUsd - callCost);
    expect(result.costUsd).toBeCloseTo(callCost * 2, 12);
  });

  it("retains known cost without dispatching a repair that cannot fit the remaining budget", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      answer("invalid", {
        prompt_tokens: 35_000,
        completion_tokens: 0,
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const failure = await chat({ ...request, maxCostUsd: 0.011 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayOutputError);
    expect((failure as GatewayOutputError).costUsd).toBeCloseTo(0.0105, 12);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("includes known first-call cost when the repair fails before receiving a response", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer("invalid"))
      .mockResolvedValue(new Response("rate limited", { status: 429, headers: { "retry-after": "60" } }));
    vi.stubGlobal("fetch", fetcher);
    const failure = await chat({ ...request, maxCostUsd: 1 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayOutputError);
    expect(failedRequestCost(failure, 1)).toBeCloseTo(callCost, 12);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("retains timeout liability when a structured repair and its retry both time out", async () => {
    vi.useFakeTimers();
    vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "100");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer("invalid"))
      .mockImplementation(async () => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const call = chat({ ...request, maxCostUsd: 1 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(200);
    const failure = await call;
    expect(fetcher).toHaveBeenCalledTimes(3);
    const bound =
      callCost +
      [1, 2].reduce((sum, index) => sum + requestBoundUsd(bodyAt(fetcher, index), ROUTES.fireworks!.price), 0);
    expect(failedRequestCost(failure, 1)).toBeCloseTo(bound, 12);
    vi.useRealTimers();
  });
  it("retains the known cost and the repair request bound when its response breaks off", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer("invalid"))
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"choices":['));
            },
            pull(controller) {
              controller.error(new Error("connection reset"));
            },
          }),
        ),
      );
    vi.stubGlobal("fetch", fetcher);
    const maxCostUsd = 0.03;
    const failure = await chat({ ...request, maxCostUsd }).catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(GatewayOutputError);
    expect(failure).toMatchObject({ responseStarted: true });
    const bound = callCost + requestBoundUsd(bodyAt(fetcher, 1), ROUTES.fireworks!.price);
    expect(failedRequestCost(failure, maxCostUsd)).toBeCloseTo(bound, 12);
    expect(bound).toBeLessThanOrEqual(maxCostUsd);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("preserves tool calls for the research loop without attempting to validate them as final output", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "fetch-page",
                  type: "function",
                  function: { name: "fetch", arguments: "{}" },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
        usage: { prompt_tokens: 1000, completion_tokens: 100 },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await chat({
      ...request,
      tools: [
        {
          type: "function",
          function: {
            name: "fetch",
            description: "Fetch a page",
            parameters: { type: "object" },
          },
        },
      ],
    });
    expect(result.data).toBeUndefined();
    expect(result.message.tool_calls?.[0]?.function.name).toBe("fetch");
    expect(result.costUsd).toBeCloseTo(callCost, 12);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
