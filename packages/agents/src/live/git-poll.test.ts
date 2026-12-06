import type { WorkspaceBody } from "@veltic/shared";
import { describe, expect, it } from "vitest";
import { workspaceGitVersion, WorkspaceGitPolls } from "./git-poll.ts";

describe("workspace Git polling", () => {
  it("ignores app logs, terminal cursors, accounting and unrelated revision changes while idle", () => {
    const polls = new WorkspaceGitPolls();
    const row = {
      revision: 1,
      status: "done",
      body: {
        repos: ["app"],
        branch: "agent/app",
        collaborators: [],
        progress: "Ready",
        files: { app: { "index.html": "<title>App</title>" } },
        terminals: [{ id: "web", name: "Web", repo: "app", command: "npm start", status: "running", lines: [] }],
        usage: { model: 0, compute: 0, limit: 10 },
        live: { turn: "idle", steps: 1, processes: [{ name: "web", command: "npm start", cwd: "app", seq: 0 }] },
      } as WorkspaceBody,
    };
    const version = () => workspaceGitVersion(row.status, row.body, "machine");
    polls.due("workspace", version(), false, 0);
    polls.completed("workspace", true, 0);
    for (let at = 1_000; at < 151_000; at += 1_000) {
      row.revision++;
      row.body.terminals[0]!.lines.push(`App request at ${at}`);
      row.body.live!.processes![0]!.seq = at;
      row.body.live!.egressCursor = at;
      row.body.live!.secretsSyncedVersion = at;
      row.body.usage.compute++;
      row.body.progress = `Logs updated ${at}`;
      const scheduled = at === 30_000 || at === 150_000;
      expect(polls.due("workspace", version(), false, at)).toBe(scheduled);
      if (scheduled) polls.completed("workspace", true, at);
    }
  });

  it("wakes idle polling for source edits and explicit command or lifecycle changes", () => {
    const polls = new WorkspaceGitPolls();
    const body = {
      repos: ["app"],
      branch: "agent/app",
      collaborators: [],
      progress: "Ready",
      usage: { model: 0, compute: 0, limit: 10 },
      terminals: [],
      files: { app: { "index.html": "before" } },
      live: { turn: "idle", steps: 0 },
    } as WorkspaceBody;
    const version = () => workspaceGitVersion("done", body, "machine");
    polls.due("workspace", version(), false, 0);
    polls.completed("workspace", true, 0);
    body.files.app!["index.html"] = "after";
    expect(polls.due("workspace", version(), false, 1_000)).toBe(true);
    polls.completed("workspace", true, 1_000);
    body.live!.queue = [{ id: "command", type: "command", terminalId: "shell", command: "touch file" }];
    expect(polls.due("workspace", version(), true, 2_000)).toBe(true);
    polls.completed("workspace", true, 2_000);
    body.live!.queue = [];
    expect(polls.due("workspace", version(), false, 2_001)).toBe(true);
    polls.completed("workspace", true, 2_001);
    expect(polls.due("workspace", workspaceGitVersion("starting", body, "replacement-machine"), false, 2_002)).toBe(
      true,
    );
  });

  it("polls every three seconds during a turn independently of log reads", () => {
    const polls = new WorkspaceGitPolls();
    expect(polls.due("workspace", "revision-1", true, 0)).toBe(true);
    polls.completed("workspace", true, 0);
    expect(polls.due("workspace", "revision-1", true, 2_999)).toBe(false);
    expect(polls.due("workspace", "revision-1", true, 3_000)).toBe(true);
    polls.completed("workspace", true, 3_000);
    expect(polls.due("workspace", "revision-1", true, 5_999)).toBe(false);
    expect(polls.due("workspace", "revision-1", true, 6_000)).toBe(true);
  });

  it("checkpoints when a turn finishes, then backs off to thirty seconds and two minutes", () => {
    const polls = new WorkspaceGitPolls();
    polls.due("workspace", "revision-1", true, 0);
    polls.completed("workspace", true, 0);
    expect(polls.due("workspace", "revision-1", false, 1_000)).toBe(true);
    polls.completed("workspace", true, 1_000);
    expect(polls.due("workspace", "revision-1", false, 30_999)).toBe(false);
    expect(polls.due("workspace", "revision-1", false, 31_000)).toBe(true);
    polls.completed("workspace", true, 31_000);
    expect(polls.due("workspace", "revision-1", false, 150_999)).toBe(false);
    expect(polls.due("workspace", "revision-1", false, 151_000)).toBe(true);
  });

  it("wakes immediately for an owner edit, queued command or a new turn", () => {
    const polls = new WorkspaceGitPolls();
    polls.due("workspace", "revision-1", false, 0);
    polls.completed("workspace", true, 0);
    expect(polls.due("workspace", "revision-2", false, 1_000)).toBe(true);
    polls.completed("workspace", true, 1_000);
    expect(polls.due("workspace", "queued-command", true, 2_000)).toBe(true);
    polls.completed("workspace", true, 2_000);
    expect(polls.due("workspace", "command-finished", false, 2_001)).toBe(true);
    polls.completed("workspace", true, 2_001);
    expect(polls.due("workspace", "command-finished", true, 2_002)).toBe(true);
  });

  it("retries failures after three seconds even when the workspace is idle", () => {
    const polls = new WorkspaceGitPolls();
    polls.due("workspace", "revision-1", false, 0);
    polls.completed("workspace", false, 0);
    expect(polls.due("workspace", "revision-1", false, 2_999)).toBe(false);
    expect(polls.due("workspace", "revision-1", false, 3_000)).toBe(true);
    polls.completed("workspace", true, 3_000);
    expect(polls.due("workspace", "revision-1", false, 6_000)).toBe(false);
    expect(polls.due("workspace", "revision-1", false, 33_000)).toBe(true);
  });

  it("isolates workspace schedules and forgets deleted workspaces", () => {
    const polls = new WorkspaceGitPolls();
    polls.due("one", "revision-1", false, 0);
    polls.completed("one", true, 0);
    expect(polls.due("two", "revision-1", false, 1_000)).toBe(true);
    polls.completed("two", true, 1_000);
    polls.retain(new Set(["two"]));
    expect(polls.due("one", "revision-1", false, 2_000)).toBe(true);
    expect(polls.due("two", "revision-1", false, 2_000)).toBe(false);
  });
});
