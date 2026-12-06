import { describe, expect, it } from "vitest";
import { meterSpend } from "./engine.ts";
import { Draft, type Row } from "./store.ts";

function workspace(source: string) {
  return new Draft({
    id: "workspace",
    accountId: "account",
    ownerUserId: "owner",
    projectId: "project",
    status: "running",
    model: "Claude Sonnet 5.5",
    body: {
      repos: [],
      terminals: [],
      files: {},
      collaborators: [],
      branch: "private",
      progress: "Working",
      usage: { model: 0, compute: 0, limit: 1 },
      aiAccess: { source, session: 1 },
    },
  } as Row);
}

describe("mock API-key spending limits", () => {
  it("counts externally billed inference and stops model work at the workspace limit", () => {
    const draft = workspace("anthropic");
    meterSpend(draft, 0.6);
    expect(draft.body.usage.model).toBe(0.6);
    expect(draft.status).toBe("running");
    meterSpend(draft, 0.6);
    expect(draft.body.usage.model).toBe(1);
    expect(draft.status).toBe("paused");
    expect(draft.body.pauseReason).toBe("limit");
  });
  it("keeps official subscription usage on its own accounting path", () => {
    const draft = workspace("claude");
    meterSpend(draft, 0.6);
    expect(draft.body.usage.model).toBe(0);
    expect(draft.status).toBe("running");
  });
});
