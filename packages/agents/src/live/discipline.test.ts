import { describe, expect, it } from "vitest";
import { Discipline, stateBlock } from "./discipline.ts";

describe("plans", () => {
  it("keep one step in progress and say what's next", () => {
    const d = new Discipline();
    const { plan, reply } = d.updatePlan([
      { text: "Audit", status: "in_progress" },
      { text: "Restyle", status: "in_progress" },
      { text: "Verify", status: "pending" },
    ]);
    expect(plan.map((i) => i.status)).toEqual(["in_progress", "pending", "pending"]);
    expect(reply).toContain("Only one step can be in progress");
    expect(reply).toContain("Working on: Audit");
    expect(d.openSteps()).toHaveLength(3);
  });

  it("are finished when every step is done or dropped", () => {
    const d = new Discipline();
    const { reply } = d.updatePlan([
      { text: "Audit", status: "done" },
      { text: "Icons", status: "dropped", note: "emoji were fine" },
    ]);
    expect(reply).toContain("Every step is done or dropped");
    expect(d.openSteps()).toHaveLength(0);
  });

  it("read the old 'doing' status as in progress", () => {
    const d = new Discipline();
    expect(d.updatePlan([{ text: "A", status: "doing" }]).plan[0]!.status).toBe("in_progress");
  });
});

describe("reminders", () => {
  it("point out a plan that stopped moving", () => {
    const d = new Discipline();
    d.startRequest("build", []);
    d.updatePlan([{ text: "Restyle the list", status: "in_progress" }]);
    d.after("plan", {}, false);
    for (let i = 0; i < 7; i++) d.after("read", { path: `f${i}` }, false);
    expect(d.reminders()).toEqual([]);
    d.after("write", { path: "x" }, false);
    expect(d.reminders().join()).toContain('the step in progress is "Restyle the list"');
    for (let i = 0; i < 10; i++) d.after("read", { path: `g${i}` }, false);
    expect(d.reminders().join()).not.toContain("hasn't changed");
  });

  it("stop a call that keeps failing the same way", () => {
    const d = new Discipline();
    d.startRequest("build", []);
    d.after("bash", { command: "npm tset" }, true);
    d.after("bash", { command: "npm tset" }, true);
    expect(d.reminders()).toEqual([]);
    d.after("bash", { command: "npm tset" }, true);
    expect(d.reminders().join()).toContain("failed 3 times");
  });

  it("call out a long stretch without progress", () => {
    const d = new Discipline();
    d.startRequest("build", []);
    for (let i = 0; i < 14; i++) d.after(i % 2 ? "read" : "bash", { i }, false);
    expect(d.reminders()).toEqual([]);
    d.after("read", { i: 99 }, false);
    expect(d.reminders().join()).toContain("without changing files");
  });

  it("ask for a plan once changes pile up without one", () => {
    const d = new Discipline();
    d.startRequest("build", []);
    for (let i = 0; i < 5; i++) d.after("edit", { path: `f${i}` }, false);
    expect(d.reminders().join()).toContain("Write one with the plan tool");
    expect(d.changedFiles()).toBe(true);
  });

  it("start again with each request", () => {
    const d = new Discipline();
    d.startRequest("build", []);
    for (let i = 0; i < 3; i++) d.after("bash", { command: "x" }, true);
    d.startRequest("build", []);
    expect(d.reminders()).toEqual([]);
    expect(d.changedFiles()).toBe(false);
  });
});

describe("writing style", () => {
  it("points out em dashes in written files and in replies, once each", () => {
    const d = new Discipline();
    d.startRequest("build", []);
    d.after("write", { path: "app/index.html", content: "<p>Fresh bread — every day</p>" }, false);
    expect(d.reminders().join()).toContain("app/index.html now has em dashes");
    d.after("edit", { path: "app/index.html", edits: [{ oldText: "a", newText: "b — c" }] }, false);
    expect(d.reminders()).toEqual([]);
    d.after("edit", { path: "app/README.md", edits: [{ oldText: "a", newText: "Ranges like 7–9 are fine" }] }, false);
    expect(d.reminders()).toEqual([]);
    d.replied("Done — the page is up.");
    expect(d.reminders().join()).toContain("Your last reply used em dashes");
  });
});

describe("modes", () => {
  it("refuse file changes in Plan mode and commands in Discuss mode", () => {
    const d = new Discipline();
    d.startRequest("plan", []);
    expect(d.before("write")).toContain("Plan mode");
    expect(d.before("bash")).toBeNull();
    d.setMode("discuss");
    expect(d.before("bash")).toContain("Discuss mode");
    expect(d.before("read")).toBeNull();
    d.setMode("build");
    expect(d.before("write")).toBeNull();
  });
});

describe("state", () => {
  it("tells the agent what's running, what changed and what's left of its last plan", () => {
    const block = stateBlock({
      body: {
        repos: ["app"],
        branch: "",
        collaborators: [],
        progress: "",
        usage: { model: 0.41, compute: 0, limit: 10 },
        files: {},
        terminals: [
          { id: "agent", name: "Agent", repo: "app", command: "", status: "done", lines: [] },
          {
            id: "app-web",
            name: "Web",
            repo: "app",
            command: "",
            status: "running",
            lines: [],
            port: 3000,
            service: "web",
          },
        ],
        workMode: "build",
      },
      changedFiles: ["app/src/App.tsx"],
      runMinutes: 30,
      previousPlan: [
        { text: "Audit", status: "done" },
        { text: "Polish the list", status: "pending" },
      ],
    });
    expect(block).toContain("web on port 3000 (running)");
    expect(block).toContain("$0.41 of $10.00");
    expect(block).toContain("1 file (app/src/App.tsx)");
    expect(block).toContain("Polish the list");
    expect(block).not.toContain("Audit;");
  });
});
