import type { WorkspaceBody } from "@veltic/shared";
import { describe, expect, it } from "vitest";
import { answer, applyBuild, message, startPlan } from "./engine.ts";
import { Draft, type Row } from "./store.ts";

const draft = () =>
  new Draft({
    id: "workspace",
    status: "running",
    name: "Builder",
    body: {
      repos: ["web", "api"],
      workMode: "build",
      branch: "private",
      collaborators: [],
      progress: "",
      files: { web: { "README.md": "Existing files" }, api: {} },
      terminals: [],
      usage: { limit: 10, model: 0, compute: 0 },
    } satisfies WorkspaceBody,
  } as Row);

const saved = (d: Draft) =>
  new Draft({ ...d.row, body: d.body, status: d.status }, [
    ...d.stored,
    ...d.events.map((event, index) => ({
      ...event,
      data: event.data ?? {},
      seq: (d.stored.at(-1)?.seq ?? 0) + index + 1,
    })),
  ]);

describe("scripted large request approval", () => {
  it.each(["answer", "message"])("writes nothing before approval through %s", (via) => {
    let d = draft();
    const files = structuredClone(d.body.files);
    startPlan(d, "Update the app across several repositories.");
    expect(d.body.product).toMatchObject({ scenario: "large", phase: "plan" });
    expect(d.events.map((event) => event.kind)).toEqual(["agent", "question"]);
    expect(d.events[0]!.data?.plan).toHaveLength(5);
    expect(d.events[1]).toMatchObject({
      text: "Ready to go ahead?",
      data: { options: ["Go ahead", "Change the plan"] },
    });
    expect(d.status).toBe("waiting");
    expect(d.steps).toEqual([]);
    expect(d.body.files).toEqual(files);
    d = saved(d);
    if (via === "answer") answer(d, 2, "Go ahead");
    else message(d, "Go ahead", "build");
    expect(d.body.question).toBeUndefined();
    expect(d.body.product?.phase).toBe("building");
    expect(d.steps).toMatchObject([{ step: "build" }]);
    expect(d.body.files).toEqual(files);
    applyBuild(d);
    expect(d.body.files).not.toEqual(files);
  });

  it("waits for a revised plan to be approved after Change the plan or a free text revision", () => {
    let d = draft();
    const files = structuredClone(d.body.files);
    startPlan(d, "Make a large change to the app.");
    d = saved(d);
    answer(d, 2, "Change the plan");
    expect(d.body.question).toBe("What would you like to change in the plan?");
    expect(d.body.files).toEqual(files);
    expect(d.steps).toEqual([]);
    d = saved(d);
    message(d, "Keep the existing API response compatible.", "build");
    expect(d.body.question).toBe("Ready to go ahead?");
    expect(d.body.product?.steps[0]).toContain("Keep the existing API response compatible.");
    expect(d.body.files).toEqual(files);
    expect(d.steps).toEqual([]);
    d = saved(d);
    answer(d, d.stored.at(-1)!.seq, "Go ahead");
    expect(d.steps).toMatchObject([{ step: "build" }]);
  });

  it.each(["plan", "discuss"] as const)("keeps pinned %s mode read-only after approval", (mode) => {
    let d = draft();
    d.body.workMode = mode;
    const files = structuredClone(d.body.files);
    startPlan(d, "Make a large change to the app.");
    d = saved(d);
    answer(d, 2, "Go ahead");
    expect(d.steps).toEqual([]);
    expect(d.body.files).toEqual(files);
    expect(d.body.product?.phase).toBe("plan");
  });
});
