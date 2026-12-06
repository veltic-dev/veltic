import type { ProcessInfo } from "@veltic/sandbox";
import { runningNow, toolActivity, toolDescription, type WorkspaceBody } from "@veltic/shared";
import { describe, expect, it } from "vitest";
import { appProcessName } from "./common.ts";
import { Draft, type Row } from "../store.ts";
import {
  systemPrompt,
  PREVIEW_INSTRUCTIONS,
  ENVIRONMENT_INSTRUCTIONS,
  STEP_COMMUNICATION_INSTRUCTIONS,
} from "./prompt.ts";
import { velticNotes } from "./cli/specs.ts";
import { runningNowReport, runningNowText } from "./running-now.ts";
import { activeStepId, toolFinished, toolStarted } from "./tool-activity.ts";
import { toolsFor } from "./tools.ts";

const body = (): WorkspaceBody => ({
  repos: ["siftly", "siftly-web"],
  branch: "private",
  collaborators: [],
  progress: "",
  files: {},
  terminals: [],
  usage: { limit: 10, model: 0, compute: 0 },
});
const process = (overrides: Partial<ProcessInfo> = {}): ProcessInfo => ({
  name: "site",
  command: "npm run dev",
  cwd: "/workspace/siftly-web",
  port: 4005,
  status: "running",
  exitCode: null,
  startedAt: 1,
  lastSeq: 0,
  ...overrides,
});

describe("truthful setup report", () => {
  it("lists a repository with no process as nothing running, even when stored terminals claim success", () => {
    const workspace = body();
    workspace.terminals.push({
      id: "app-mockups",
      name: "mockups",
      repo: "siftly",
      command: "server",
      port: 3000,
      status: "running",
      lines: [],
    });
    const report = runningNowReport(
      workspace,
      [process(), process({ name: "with-waitlist", port: 8788 })],
      "workspace",
      [{ name: "API_KEY", repo: "siftly", path: "mockups/api-key.txt" }],
    );
    expect(runningNow.parse(report).services).toMatchObject([
      { repo: "siftly", status: "nothing running", previewUrl: null },
      { repo: "siftly-web", name: "site", port: 4005, status: "running" },
      { repo: "siftly-web", name: "with-waitlist", port: 8788, status: "running" },
    ]);
    expect(runningNowText(report)).toContain("siftly |  |  | nothing running");
    expect(runningNowText(report)).toContain("siftly/mockups/api-key.txt");
    expect(report.services[1]!.previewUrl).toContain("/preview-app/w/workspace?service=app-site");
  });
  it("reports stopped processes without a preview link and unknown observations without inventing state", () => {
    expect(runningNowReport(body(), [process({ status: "exited" })], "workspace").services[1]).toMatchObject({
      status: "stopped",
      previewUrl: null,
    });
    expect(runningNowReport(body(), null, "workspace").services.every((service) => service.status === "unknown")).toBe(
      true,
    );
  });
});

describe("setup communication contract", () => {
  it("keeps a tool attached to the step active when it started across plan changes", () => {
    const workspace = body();
    workspace.live = { turn: "pending", steps: 0, plan: [{ id: "install", text: "Install", status: "in_progress" }] };
    const draft = new Draft({ id: "workspace", body: workspace } as Row);
    draft.event("Installing siftly-web's dependencies.");
    const tool = toolStarted(
      "command",
      "bash",
      { command: "cd siftly-web && npm ci", description: "Install the web dependencies" },
      "/workspace",
      1000,
      { stepId: activeStepId(workspace.live.plan), repos: workspace.repos },
    );
    workspace.live.plan = [{ id: "preview", text: "Preview", status: "in_progress" }];
    const finished = toolFinished(tool, { content: [{ type: "text", text: "Installed" }] }, false, 18000);
    expect(toolActivity.parse(finished)).toMatchObject({
      description: "Install the web dependencies",
      stepId: "install",
      repo: "siftly-web",
      kind: "command",
      status: "completed",
      durationMs: 18000,
    });
    expect(draft.events[0]!.data).toMatchObject({ stepId: "install" });
    draft.body.live!.plan![0]!.status = "done";
    draft.event("Installed in 18 s; type check and lint pass.", "agent", { stepId: "install" });
    expect(draft.events[1]!.data).toMatchObject({ stepId: "install" });
  });
  it("derives file and browser descriptions and requires short command/start descriptions", () => {
    expect(toolStarted("read", "read", { path: "/workspace/siftly-web/next.config.ts" }).description).toBe(
      "Read siftly-web/next.config.ts",
    );
    expect(
      toolStarted("browse", "browser", { port: 4005 }, "/workspace", 0, {
        processes: [{ name: "site", port: 4005, repo: "siftly-web" }],
      }).description,
    ).toBe("Looked at siftly-web's home page");
    for (const name of ["run", "start_app", "serve_static"])
      expect(toolsFor().find((tool) => tool.function.name === name)!.function.parameters.required).toContain(
        "description",
      );
    expect(toolDescription.safeParse("x".repeat(81)).success).toBe(false);
    expect(toolDescription.safeParse("two\nlines").success).toBe(false);
  });
  it("gives both harnesses preview/environment guidance and step-boundary communication", () => {
    const prompts = [
      systemPrompt({ agentName: "Setup", projectName: "Siftly", repos: [], body: body() }),
      velticNotes(),
    ];
    for (const prompt of prompts) {
      expect(prompt).toContain(PREVIEW_INSTRUCTIONS);
      expect(prompt).toContain(ENVIRONMENT_INSTRUCTIONS);
      expect(prompt).toContain(STEP_COMMUNICATION_INSTRUCTIONS);
      expect(prompt).toContain("first plan step maps every repository");
      expect(prompt).toContain("background commands");
      expect(prompt).toContain("do not restate that list");
    }
  });
});

it("keeps repository-scoped service identities stable, distinct and valid in preview links", () => {
  const name = "site".repeat(30);
  const first = appProcessName("repo-a".repeat(10), name);
  expect(first.length).toBeLessThanOrEqual(76);
  expect(appProcessName("repo-a".repeat(10), first)).toBe(first);
  expect(appProcessName("repo-a".repeat(10), name)).not.toBe(appProcessName("repo-b".repeat(10), name));
  expect(appProcessName("first", "site")).not.toBe(appProcessName("second", "site"));
});
