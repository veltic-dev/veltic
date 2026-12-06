import type { Executor } from "@veltic/db";
import { failedRequestCost, GatewayRequestError, resetGatewayHealth } from "@veltic/gateway";
import { productAgentSettings } from "@veltic/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChargedRunError, runProductAgent, type ProductRunInput } from "./runners.ts";

vi.mock("./walkthrough.ts", async (original) => ({
  ...(await original<typeof import("./walkthrough.ts")>()),
  collectWalkthrough: vi.fn<typeof import("./walkthrough.ts").collectWalkthrough>(async () => ({
    observations: [
      {
        id: "observed",
        identity: "missing-label",
        kind: "rule",
        title: "Missing label",
        problem: "Missing label",
        evidence: [{ kind: "screenshot", shotId: "shot", note: "Verified screenshot" }],
        severity: "p2",
        proposedChange: "Add a label",
        predictedMetric: "Zero missing labels",
      },
    ],
    shots: [],
    checkComplete: true,
  })),
}));

afterEach(() => {
  resetGatewayHealth();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const input = (): ProductRunInput => ({
  db: { select: () => ({ from: () => ({ where: async () => [] }) }) } as unknown as Executor,
  accountId: "account",
  projectId: "project",
  serviceUserId: "service",
  agentId: "agent",
  runId: "run",
  kind: "walkthrough",
  settings: productAgentSettings.parse({}),
  budgetUsd: 0.25,
});

describe("product run model accounting", () => {
  it.each([false, true])("charges response-started failures at most their own worst case: %s", async (started) => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    vi.stubEnv("SANDBOX_DRIVER", "mock");
    const fetcher = vi.fn<typeof fetch>();
    let sent = false;
    if (started)
      fetcher.mockResolvedValue(
        new Response(
          new ReadableStream({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(new TextEncoder().encode('{"choices":['));
              } else controller.error(new Error("connection reset during response"));
            },
          }),
        ),
      );
    else fetcher.mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetcher);
    const error = await runProductAgent(input()).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ChargedRunError);
    const cause = (error as ChargedRunError).cause as GatewayRequestError;
    expect(cause).toBeInstanceOf(GatewayRequestError);
    /* A broken response costs at most that request's own worst case, never more than the run's budget. */
    const expected = started ? Math.min(cause.boundUsd!, 0.25) : 0;
    expect(error).toMatchObject({ uncertain: started, costUsd: expected });
    expect(failedRequestCost(cause, 0.25)).toBe(expected);
    expect(expected > 0).toBe(started);
    expect(fetcher).toHaveBeenCalledTimes(started ? 1 : 2);
  });
});
