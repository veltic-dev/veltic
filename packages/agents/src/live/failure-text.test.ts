import { describe, expect, it } from "vitest";
import { failureLogHint, failureText } from "./failure-text.ts";

/* Raw driver and runner errors seen on a self-hosted server (2026-11-13), and what the
   owner reads instead. */
describe("owner-facing failure text", () => {
  it.each([
    [
      "start",
      "runner create failed: docker: Error response from daemon: failed to create task for container: OCI runtime create failed: exit status 1",
      "this server couldn't start the workspace",
    ],
    [
      "start",
      "The sandbox didn't come up in time: TypeError: fetch failed (connect ECONNREFUSED 172.30.212.141:7070)",
      "the workspace didn't respond in time",
    ],
    ["step", "connect ECONNREFUSED 10.0.3.7:7070", "Veltic couldn't reach the workspace"],
    [
      "backup",
      "agentd /git/sync failed (500): fatal: unable to access 'http://172.30.212.10:8787/git/w/app.git/': Could not resolve host: veltic",
      "the workspace couldn't reach Veltic Git on this server",
    ],
    [
      "backup",
      "agentd /exec failed (500): pg_dump: write error: No space left on device",
      "this server ran out of disk space",
    ],
    [
      "stop",
      'Fly POST /v1/apps/veltic-sandboxes/machines/abc/stop failed (503): {"error":"unavailable"}',
      "the server hasn't confirmed that compute stopped",
    ],
    [
      "restore",
      "Failed query: select * from sandbox_backups where id = $1 params: 4f1c",
      "Veltic couldn't save the workspace's progress",
    ],
    /* The runner keeps its own detail in its log and answers with a protocol code and an
       operator instruction (2026-11-14, a start whose workspace container was missing). */
    [
      "start",
      "failed: Runner operation failed. Check runner logs and resource limits.",
      "this server couldn't start the workspace",
    ],
    ["step", "expired: Request expired.", "an internal error interrupted the agent"],
  ] as const)("rewrites a raw %s failure", (context, raw, plain) => {
    const text = failureText(context, raw);
    expect(text).toBe(plain);
    expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+|:\/\/|agentd|docker|\(\d{3}\)/);
    expect(failureLogHint(raw)).toContain("can find the details in its logs");
  });

  it.each([
    "The fake runner stops here.",
    "Choose a device for this workspace.",
    "Could not back up app: connect the workspace to Veltic Git before checkpointing code",
    "Workspace stopped at its 10240 MiB disk limit.",
    "Anthropic rejected this API key. Check it in Personal → API keys.",
  ])("keeps a message Veltic wrote for the owner: %s", (message) => {
    expect(failureText("start", message)).toBe(message);
    expect(failureLogHint(message)).toBe("");
  });
});
