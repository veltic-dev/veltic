import { INSTANCE_RUNNER_ID } from "@veltic/sandbox";
import { operatorMemoryOf, runnerMemory } from "@veltic/shared";
import type { HostHub } from "../hosts/hub.ts";
import type { RunnerEnrollmentChange } from "./enrollment.ts";

/* Call only after the instance operator authorization used by the operator page. */
export async function instanceRunnerStatus(hub: HostHub | undefined) {
  const active = (await hub?.runnerEnrollment?.active()) ?? false;
  const state = hub?.runnerStatus();
  return {
    kind: "runner" as const,
    scope: "instance" as const,
    driver: "runner" as const,
    status: !hub?.runnerEnrollment
      ? ("not_configured" as const)
      : !active
        ? ("revoked" as const)
        : hub.online(INSTANCE_RUNNER_ID)
          ? ("connected" as const)
          : ("offline" as const),
    lastSeenAt: state?.lastSeenAt ?? null,
    isolation: state?.isolation ?? null,
    sandboxImageDigest: state?.sandboxImageDigest ?? null,
    workspaceCount: state?.workspaceCount ?? null,
  };
}
/* How long Organization → Instance waits for the runner's memory reading. The Docker runner
   measures with `docker stats --no-stream`, which samples for about two seconds (2.05 s on a
   2 vCPU, 4 GB server), so a shorter wait never shows the numbers. Same bound as the owner's
   capacity dialog. */
export const RUNNER_MEMORY_TIMEOUT_MS = 5000;

/* Content-free memory admission numbers for Organization → Instance. */
export async function instanceRunnerMemory(hub: Pick<HostHub, "runnerEnrollment" | "online" | "request"> | undefined) {
  if (!hub?.runnerEnrollment || !hub.online(INSTANCE_RUNNER_ID)) return null;
  try {
    const memory = runnerMemory.parse(
      await hub.request(INSTANCE_RUNNER_ID, { method: "runner.memory", params: {} }, RUNNER_MEMORY_TIMEOUT_MS),
    );
    return operatorMemoryOf(memory);
  } catch {
    return null;
  }
}
export async function revokeInstanceRunner(hub: HostHub, operation?: RunnerEnrollmentChange) {
  return rotateInstanceRunner(hub, operation);
}
export async function rotateInstanceRunner(hub: HostHub, operation?: RunnerEnrollmentChange) {
  if (!hub.runnerEnrollment) throw new Error("The instance runner is not configured.");
  await hub.runnerEnrollment.rotate(operation);
  await hub.revokeUnauthorizedRunner();
  return instanceRunnerStatus(hub);
}
