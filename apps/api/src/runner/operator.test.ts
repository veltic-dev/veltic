import { INSTANCE_RUNNER_ID } from "@veltic/sandbox";
import type { RunnerMemory } from "@veltic/shared";
import { afterEach, expect, it, vi } from "vitest";
import type { HostHub } from "../hosts/hub.ts";
import { instanceRunnerMemory } from "./operator.ts";

const reading: RunnerMemory = {
  at: new Date().toISOString(),
  totalMb: 3809,
  availableMb: 1142,
  headroomMb: 512,
  budgetMb: 2856,
  reserveMb: 640,
  limitMb: 1536,
  sidecarLimitMb: 192,
  maxWorkspaces: 10,
  servicesMb: 770,
  workspaces: [
    { workspaceId: "00000000-0000-4000-8000-000000000001", usedMb: 207 },
    { workspaceId: "00000000-0000-4000-8000-000000000002", usedMb: 1186 },
  ],
  lastRefusal: null,
};

/* A hub whose runner answers after answerMs, failing the request at its timeout as the real hub does. */
const hub = (answerMs: number | null) => {
  const request = (_id: string, _request: unknown, timeoutMs = 30_000) =>
    new Promise((resolve, reject) => {
      if (answerMs !== null) setTimeout(() => resolve(reading), answerMs);
      setTimeout(() => reject(new Error("Host request timed out.")), timeoutMs);
    });
  return {
    runnerEnrollment: {} as HostHub["runnerEnrollment"],
    online: (id: string) => id === INSTANCE_RUNNER_ID,
    request: request as unknown as HostHub["request"],
  };
};

afterEach(() => {
  vi.useRealTimers();
});

/* docker stats --no-stream samples for about two seconds, so Organization → Instance must wait
   longer than that, or it never shows the admission numbers. */
it("shows the runner's memory when its docker stats reading takes two seconds", async () => {
  vi.useFakeTimers();
  const pending = instanceRunnerMemory(hub(2100));
  await vi.advanceTimersByTimeAsync(2100);
  await expect(pending).resolves.toMatchObject({ running: 2, workspacesUsedMb: 1393, admit: false, reason: "memory" });
});

it("gives up on a runner that does not answer", async () => {
  vi.useFakeTimers();
  const pending = instanceRunnerMemory(hub(null));
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(pending).resolves.toBeNull();
});
