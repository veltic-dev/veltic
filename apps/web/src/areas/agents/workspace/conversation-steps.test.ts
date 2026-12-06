import { describe, expect, it } from "vitest";
import type { AgentEvent, PlanItem, Workspace } from "@veltic/shared";
import { conversationRuns, isPlanUpdate, stepAssignments, stepSummary } from "./conversation-steps.ts";
import { currentServices, runningNowSection } from "./running-now.tsx";
import { defaultService } from "./preview-services.tsx";

const event = (seq: number, kind: string, data = {}): AgentEvent => ({
  seq,
  kind,
  data,
  text: kind,
  createdAt: "2026-10-20T10:00:00Z",
});
const tool = (seq: number, stepId?: string) =>
  event(seq, "tool", {
    tool: {
      id: String(seq),
      name: "bash",
      input: "pwd",
      label: "pwd",
      output: "",
      status: "completed",
      startedAt: "2026-10-20T10:00:00Z",
      stepId,
    },
  });
const plan: PlanItem[] = [
  { id: "read", text: "Read", status: "done" },
  { id: "start", text: "Start", status: "in_progress" },
];

describe("conversation history", () => {
  it("keeps saved plans on their request after a new request starts", () => {
    const runs = conversationRuns(
      [event(1, "user"), tool(2, "read"), event(3, "system", { plan }), event(4, "user"), tool(5, "check")],
      [{ id: "check", text: "Check", status: "in_progress" }],
      4,
    );
    expect(runs.map((run) => [run.key, run.plan.map((step) => step.id)])).toEqual([
      [1, ["read", "start"]],
      [4, ["check"]],
    ]);
  });
  it("keeps an active step attached while a follow-up instruction waits", () => {
    const runs = conversationRuns(
      [event(1, "user"), tool(2, "start"), event(3, "user", { queued: true }), tool(4, "start")],
      plan,
      1,
    );
    expect(runs).toHaveLength(1);
    expect(stepAssignments(runs[0]!).get(4)).toBe("start");
  });
  it("does not invent a step for legacy actions or an unknown identity", () => {
    const assigned = stepAssignments({ key: 1, plan, events: [tool(2), tool(3, "deleted-step")] });
    expect(assigned.size).toBe(0);
  });
  it("uses chronological plan identities even when steps are removed or reordered", () => {
    const previous = [
      { id: "removed", text: "Removed", status: "pending" },
      { id: "start", text: "Start", status: "in_progress" },
    ];
    const assigned = stepAssignments({
      key: 1,
      plan: [plan[1]!],
      events: [
        event(2, "system", { plan: [null, ...previous] }),
        tool(3),
        event(4, "system", { plan: [{ ...previous[0], status: "in_progress" }] }),
        tool(5),
      ],
    });
    expect(assigned.get(3)).toBe("start");
    expect(assigned.has(5)).toBe(false);
  });
  it("hides plan bookkeeping without hiding ordinary system events", () => {
    expect(isPlanUpdate(event(1, "system", { plan }))).toBe(true);
    expect(isPlanUpdate(event(2, "tool", { tool: { name: "plan" } }))).toBe(true);
    expect(isPlanUpdate(event(3, "system"))).toBe(false);
  });
});

describe("Running now receipts", () => {
  it("preserves the services and statuses recorded in the answer", () => {
    const section = runningNowSection(
      "Ready.\n\n## Running now\n- web · site · 4005\n- api · server · 4000 · starting\n\nNext, check the app.",
    );
    expect(section?.services).toEqual([
      { repo: "web", name: "site", port: 4005, status: "running" },
      { repo: "api", name: "server", port: 4000, status: "starting" },
    ]);
    expect(section?.before.trim()).toBe("Ready.");
    expect(section?.after).toBe("Next, check the app.");
  });
  it("keeps an unfamiliar block intact and supports structured receipts", () => {
    expect(runningNowSection("## Running now\nA service with an unfamiliar format.")).toBeNull();
    const section = runningNowSection("## Running now\n", {
      checkedAt: "2026-10-20T10:00:00Z",
      services: [
        { repo: "web", name: "site", port: 4005, status: "stopped", previewUrl: null, recommended: false },
        { repo: "api", name: null, port: null, status: "unknown", previewUrl: null, recommended: false },
      ],
      missingKeys: [],
    });
    expect(section?.services[0]?.status).toBe("stopped");
    expect(section?.services[1]).toMatchObject({ name: null, port: null, status: "unknown" });
  });
});

it("keeps ambiguous actions before an older completion receipt out of a later plan", () => {
  const oldPlan = [{ id: "start", text: "Start the old app", status: "done" }];
  const runs = conversationRuns(
    [
      event(1, "user"),
      tool(2, "start"),
      event(3, "user"),
      tool(4, "start"),
      event(5, "system", { plan: oldPlan }),
      tool(6, "start"),
    ],
    plan,
    3,
  );
  const assigned = stepAssignments(runs[1]!);
  expect(assigned.has(4)).toBe(false);
  expect(assigned.get(6)).toBe("start");
});

it("preserves unrelated bullets following the generated service list", () => {
  const section = runningNowSection(
    "## Running now\n- web · site · 4005\n\n- Telemetry stays blocked.\n- Add a key when ready.",
  );
  expect(section?.services).toHaveLength(1);
  expect(section?.after).toContain("- Telemetry stays blocked.");
  expect(section?.after).toContain("- Add a key when ready.");
});

it("consumes backend table rows with empty service and port cells without repeating them", () => {
  const section = runningNowSection(
    "**Running now**\n\n| Repository | Service | Port | Status | Preview |\n| --- | --- | --- | --- | --- |\n| web | web-site | 4005 | running | [Open preview](/preview-app/w/123?service=app-web-site) |\n| docs | | | nothing running | |\n\nMissing keys: MAIL_API_KEY.",
  );
  expect(section?.services).toEqual([
    { repo: "web", name: "web-site", port: 4005, status: "running" },
    { repo: "docs", name: null, port: null, status: "nothing running" },
  ]);
  expect(section?.after).toBe("Missing keys: MAIL_API_KEY.");
});

it("prefers a frontend over its API and retains the stopped frontend's recovery view", () => {
  const workspace = {
    body: {
      terminals: [
        { id: "api", name: "API", repo: "api", service: "api", port: 4000, status: "running" },
        { id: "web", name: "Site", repo: "web", service: "web", port: 4005, status: "running" },
      ],
    },
  } as unknown as Workspace;
  expect(defaultService(workspace, null)?.id).toBe("web");
  (workspace.body.terminals as Array<{ status: string }>)[1]!.status = "stopped";
  expect(defaultService(workspace, null)?.id).toBe("web");
  expect(defaultService(workspace, "api")?.id).toBe("api");
});

it("opens a recommended registered process before the conventional frontend", () => {
  const workspace = {
    body: {
      live: { processes: [{ name: "variant", port: 4006, recommended: true }] },
      terminals: [
        { id: "web", name: "Site", repo: "web", service: "web", port: 4005, status: "running" },
        { id: "app-variant", name: "With waitlist", repo: "web", service: "api", port: 4006, status: "running" },
      ],
    },
  } as unknown as Workspace;
  expect(defaultService(workspace, null)?.id).toBe("app-variant");
  expect(defaultService(workspace, "web")?.id).toBe("web");
});

it("uses registered process metadata and the terminal's current lifecycle status", () => {
  const workspace = {
    body: {
      live: {
        processes: [
          { name: "web-site", displayName: "Site", repo: "web", port: 4005, recommended: true, status: "running" },
        ],
      },
      terminals: [{ id: "app-web-site", name: "Old label", repo: "old", port: 4005, status: "stopped" }],
    },
  } as unknown as Workspace;
  expect(defaultService(workspace, null)).toMatchObject({
    name: "Site",
    repo: "web",
    recommended: true,
    status: "stopped",
  });
  (workspace.body.terminals as Array<{ status: string }>)[0]!.status = "starting";
  expect(defaultService(workspace, null)?.status).toBe("starting");
  (workspace.body.terminals as Array<{ status: string }>)[0]!.status = "";
  expect(defaultService(workspace, null)?.status).toBe("running");
});

it("uses only short plain step messages as summaries without truncating longer answers", () => {
  const message = { ...event(1, "agent"), text: "Dependencies are installed. I am starting the apps." };
  expect(stepSummary(message)).toBe(message.text);
  expect(stepSummary({ ...message, text: "First sentence. Second sentence. Third sentence." })).toBeNull();
  expect(stepSummary({ ...message, text: "Details:\n- One app\n- Another app" })).toBeNull();
  expect(stepSummary({ ...message, data: { images: ["upload"] } })).toBeNull();
  expect(stepSummary({ ...message, text: "a".repeat(321) })).toBeNull();
});

it("overlays receipt statuses with current services and workspace lifecycle", () => {
  const w = {
    status: "stopped",
    body: { terminals: [{ id: "app-site", repo: "web", name: "site", port: 4005, status: "running" }] },
  } as unknown as Workspace;
  const receipt = [{ repo: "web", name: "site", port: 4005, status: "running" }];
  expect(currentServices(w, receipt)[0]).toMatchObject({ status: "stopped", available: undefined });
  w.status = "starting";
  expect(currentServices(w, receipt)[0]).toMatchObject({ status: "starting", available: undefined });
  w.status = "waiting";
  expect(currentServices(w, receipt)[0]).toMatchObject({ status: "running", available: { id: "app-site" } });
  (w.body.terminals as Array<{ status: string }>)[0]!.status = "stopped";
  expect(currentServices(w, receipt)[0]).toMatchObject({ status: "stopped", available: undefined });
  expect(receipt[0]!.status).toBe("running");
});

it("follows the same named app when its current port changes", () => {
  const w = {
    status: "running",
    body: { terminals: [{ id: "app-web-site", repo: "web", name: "Site", port: 4006, status: "running" }] },
  } as unknown as Workspace;
  expect(currentServices(w, [{ repo: "web", name: "web-site", port: 4005, status: "running" }])[0]).toMatchObject({
    port: 4006,
    status: "running",
    available: { id: "app-web-site" },
  });
});
