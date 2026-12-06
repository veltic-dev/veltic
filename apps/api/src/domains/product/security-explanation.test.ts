import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayOutputError, GatewayRequestError, GatewayUnavailableError, type ChatResult } from "@veltic/gateway";
import { securityExplanationOutput, type ProductFinding, type SecurityExplanationModelOutput } from "@veltic/shared";
import { ChargedRunError } from "./runners.ts";
import {
  explainSecurityFindings,
  type SecurityExplanationClients,
  type SecurityExplanationInput,
} from "./security-explanation.ts";

const finding: ProductFinding = {
  fingerprint: "verified-fingerprint",
  title: "dependency: GHSA-fixture",
  problem: "dependency@1.0.0 matches GHSA-fixture in the published lockfile.",
  evidence: [
    { kind: "code", path: "web/package-lock.json", note: "Pinned dependency@1.0.0 at published-main." },
    { kind: "url", url: "https://osv.dev/vulnerability/GHSA-fixture", note: "Advisory retrieved from OSV." },
  ],
  severity: "p1",
  confidence: 0.99,
  proposedChange: "Upgrade dependency to fixed version 1.2.3 and regenerate the lockfile.",
  predictedMetric: "No affected pinned dependency.",
};
const response = (
  rows: unknown = [
    {
      fingerprint: finding.fingerprint,
      problem: "The published lockfile keeps an affected dependency installed.",
      proposedChange: "Upgrade to an invented version 99.99.99.",
    },
  ],
  costUsd = 0.001,
): ChatResult<SecurityExplanationModelOutput> => ({
  data: securityExplanationOutput.parse({ findings: rows }),
  message: { role: "assistant", content: JSON.stringify({ findings: rows }) },
  usage: { prompt: 200, completion: 100 },
  costUsd,
  served: "Served fixture model",
  deployment: "mock",
  finishReason: "stop",
});
const input = (patch: Partial<SecurityExplanationInput> = {}): SecurityExplanationInput => ({
  findings: [structuredClone(finding)],
  instructions: "Explain the risk concisely.",
  model: "Requested model",
  budgetUsd: 0.2,
  clients: { chat: async () => response() },
  ...patch,
});
const live = () => {
  vi.stubEnv("MODEL_MODE", "live");
  vi.stubEnv("FIREWORKS_API_KEY", "fixture-key-never-used");
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Security desk explanations", () => {
  it("keeps mock output unchanged without network, usage or input callbacks", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const model = vi.fn<SecurityExplanationClients["chat"]>(async () => response());
    const onSpend = vi.fn<NonNullable<SecurityExplanationInput["onSpend"]>>(async () => undefined);
    const onInput = vi.fn<NonNullable<SecurityExplanationInput["onInput"]>>(async () => undefined);
    const request = input({ clients: { chat: model }, onSpend, onInput });
    expect(await explainSecurityFindings(request)).toEqual({ findings: request.findings, costUsd: 0, inputs: [] });
    expect(model).not.toHaveBeenCalled();
    expect(onSpend).not.toHaveBeenCalled();
    expect(onInput).not.toHaveBeenCalled();
  });

  it("does no paid work without a configured gateway, findings or sufficient reservation", async () => {
    live();
    const model = vi.fn<SecurityExplanationClients["chat"]>(async () => response());
    for (const patch of [{ budgetUsd: 0 }, { budgetUsd: 0.000001 }, { budgetUsd: NaN }, { findings: [] }]) {
      const result = await explainSecurityFindings(input({ ...patch, clients: { chat: model } }));
      expect(result.costUsd).toBe(0);
    }
    vi.stubEnv("FIREWORKS_API_KEY", "");
    expect((await explainSecurityFindings(input({ clients: { chat: model } }))).costUsd).toBe(0);
    expect(model).not.toHaveBeenCalled();
  });

  it("appends explanations only to observed findings and preserves exact fixes, severity, title and evidence", async () => {
    live();
    const model = vi.fn<SecurityExplanationClients["chat"]>(async () =>
      response([
        { fingerprint: "invented-finding", problem: "New invented vulnerability", severity: "p0" },
        {
          fingerprint: finding.fingerprint,
          problem: "The published lockfile keeps an affected dependency installed.",
          proposedChange: "Upgrade to 99.99.99.",
          title: "Invented title",
          severity: "p0",
          evidence: [],
        },
      ]),
    );
    const before = structuredClone(finding);
    const result = await explainSecurityFindings(input({ clients: { chat: model } }));
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toEqual({
      ...before,
      problem: `${before.problem}\n\nExplanation: The published lockfile keeps an affected dependency installed.`,
    });
    expect(finding).toEqual(before);
    expect(result.findings[0]?.proposedChange).not.toContain("99.99.99");
    expect(model.mock.calls[0]?.[0]).toMatchObject({ requestedModel: "Requested model", maxCostUsd: 0.2 });
    expect(model.mock.calls[0]?.[0].output.schema).toBe(securityExplanationOutput);
    expect(model.mock.calls[0]?.[0].maxTokens).toBeLessThanOrEqual(2500);
    expect(model.mock.calls[0]?.[0].tools).toBeUndefined();
  });

  it("rejects explanations that introduce an unverified version, advisory or URL", async () => {
    live();
    for (const problem of [
      "Upgrade to 99.99.99 to fix this.",
      "CVE-2026-99999 also applies.",
      "See https://unverified.example.com for another fix.",
    ]) {
      const result = await explainSecurityFindings(
        input({ clients: { chat: async () => response([{ fingerprint: finding.fingerprint, problem }]) } }),
      );
      expect(result.findings).toEqual([finding]);
      expect(result.costUsd).toBe(0.001);
    }
  });

  it("records redacted requests and responses, actual served model and metered cost", async () => {
    live();
    const secret = "ghp_" + "x".repeat(36);
    const captured: unknown[] = [];
    const onSpend = vi.fn<NonNullable<SecurityExplanationInput["onSpend"]>>(async () => undefined);
    const result = await explainSecurityFindings(
      input({
        instructions: `Do not disclose ${secret}`,
        onSpend,
        onInput: async (record) => {
          captured.push(record);
        },
        clients: {
          chat: async () =>
            response([{ fingerprint: finding.fingerprint, problem: `The credential ${secret} must be redacted.` }]),
        },
      }),
    );
    expect(result.costUsd).toBe(0.001);
    expect(onSpend).toHaveBeenCalledWith(0.001);
    expect(result.inputs.map((record) => record.kind)).toEqual(["model_request", "model_response"]);
    expect(result.inputs[1]?.data).toMatchObject({
      served: "Served fixture model",
      requestedModel: "Requested model",
      costUsd: 0.001,
    });
    expect(JSON.stringify(captured)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.findings[0]?.problem).toContain("[redacted credential]");
  });

  it.each([
    { kind: "unknown failure", cause: new Error("Lost response") },
    { kind: "partial response", cause: new GatewayRequestError("Lost response", true, undefined, 0.003) },
  ])("holds the full reservation when a provider response is ambiguous: $kind", async ({ cause }) => {
    live();
    const failure = await explainSecurityFindings(
      input({
        clients: {
          chat: async () => {
            throw cause;
          },
        },
      }),
    ).catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(ChargedRunError);
    expect(failure).toMatchObject({ costUsd: 0.2, uncertain: true });
  });

  it.each([
    { kind: "rate limit", failure: new GatewayUnavailableError(60_000) },
    { kind: "connection failure", failure: new GatewayRequestError("Provider connection failed.", false) },
  ])("charges no model usage for a known pre-response $kind", async ({ failure }) => {
    live();
    const error = await explainSecurityFindings(
      input({
        clients: {
          chat: async () => {
            throw failure;
          },
        },
      }),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChargedRunError);
    expect(error).toMatchObject({ message: failure.message, costUsd: 0, uncertain: false, cause: failure });
  });

  it("charges only measured usage when both output attempts fail validation", async () => {
    live();
    const failure = new GatewayOutputError("not JSON", [{ path: [], code: "invalid_json" }], 0.003);
    const error = await explainSecurityFindings(
      input({
        clients: {
          chat: async () => {
            throw failure;
          },
        },
      }),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChargedRunError);
    expect(error).toMatchObject({ costUsd: 0.003, uncertain: false, cause: failure });
  });

  it("retains known charges if usage or response persistence fails", async () => {
    live();
    const usageFailure = await explainSecurityFindings(
      input({
        onSpend: async () => {
          throw new Error("Storage unavailable");
        },
      }),
    ).catch((error: unknown) => error);
    expect(usageFailure).toMatchObject({ costUsd: 0.001 });
    const responseFailure = await explainSecurityFindings(
      input({
        onInput: async (record) => {
          if (record.kind === "model_response") throw new Error("Storage unavailable");
        },
      }),
    ).catch((error: unknown) => error);
    expect(responseFailure).toMatchObject({ costUsd: 0.001 });
  });

  it("refuses a provider cost above its reservation and preserves findings for oversized or tool responses", async () => {
    live();
    const overrun = await explainSecurityFindings(input({ clients: { chat: async () => response([], 0.3) } })).catch(
      (error: unknown) => error,
    );
    expect(overrun).toMatchObject({ costUsd: 0.2 });
    for (const reply of [
      { ...response(), message: { role: "assistant" as const, content: "x".repeat(80_001) } },
      {
        ...response(),
        data: undefined,
        message: {
          role: "assistant" as const,
          content: null,
          tool_calls: [
            { id: "invented", type: "function" as const, function: { name: "post_outside", arguments: "{}" } },
          ],
        },
      },
    ]) {
      const result = await explainSecurityFindings(input({ clients: { chat: async () => reply } }));
      expect(result.findings).toEqual([finding]);
      expect(result.costUsd).toBe(0.001);
    }
  });
});
