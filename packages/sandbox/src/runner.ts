import type { HostControl } from "./host.ts";
import { AGENTD_VERSION } from "./agentd.ts";
import type { SandboxDriver, SandboxRef, SandboxScope } from "./types.ts";
import type { HostWorkspace, RunnerMemory } from "@veltic/shared";

export const INSTANCE_RUNNER_ID = "a87a1912-286c-4eaf-9736-a447530da880";
export function runnerWorkspaceId(ref: SandboxRef) {
  const [runner, workspaceId, extra] = ref.externalId.split("/");
  if (ref.driver !== "runner" || runner !== INSTANCE_RUNNER_ID || extra || !workspaceId)
    throw new Error("Invalid instance runner workspace reference.");
  return workspaceId;
}
export interface RunnerControl extends HostControl {
  scopeFor(workspaceId: string): Promise<SandboxScope>;
  grantReview?(scope: SandboxScope): Promise<void>;
  authorizeDestroy?(workspaceId: string): Promise<void>;
  state?(runnerId: string): { capabilities: { isolation: string } | null } | null;
}
export function runnerDriver(control: RunnerControl, tokenFor: (workspaceId: string) => string): SandboxDriver {
  const start = async (scope: SandboxScope, token: string): Promise<SandboxRef> => {
    if (scope.purpose === "review") {
      if (!control.grantReview) throw new Error("Ephemeral review capacity is unavailable.");
      await control.grantReview(scope);
    }
    await control.authorizeWorkspace(INSTANCE_RUNNER_ID, scope.workspaceId);
    const actual = await control.scopeFor(scope.workspaceId);
    if (actual.accountId !== scope.accountId || actual.ownerUserId !== scope.ownerUserId || scope.hostId)
      throw new Error("The workspace scope does not match instance capacity.");
    const result = (await control.request(
      INSTANCE_RUNNER_ID,
      {
        method: "workspace.start",
        params: {
          workspaceId: scope.workspaceId,
          token,
          agentd: { version: AGENTD_VERSION, files: {} },
          sandbox: {
            accountId: scope.accountId,
            ownerUserId: scope.ownerUserId,
            egress: scope.egress,
            expiresAt: scope.expiresAt,
          },
        },
      },
      120_000,
    )) as HostWorkspace;
    if (result.state !== "running") throw new Error(result.error ?? "The runner did not start the workspace.");
    return {
      driver: "runner",
      externalId: `${INSTANCE_RUNNER_ID}/${scope.workspaceId}`,
      url: `http://runner.invalid/${scope.workspaceId}`,
      headers: result.connectionHeaders ?? {},
    };
  };
  const request = async (ref: SandboxRef, method: "workspace.stop" | "workspace.destroy" | "workspace.status") => {
    const workspaceId = runnerWorkspaceId(ref);
    if (method === "workspace.destroy" && control.authorizeDestroy) await control.authorizeDestroy(workspaceId);
    else await control.authorizeWorkspace(INSTANCE_RUNNER_ID, workspaceId);
    return control.request(INSTANCE_RUNNER_ID, { method, params: { workspaceId } });
  };
  return {
    name: "runner",
    get isolation() {
      return control.state?.(INSTANCE_RUNNER_ID)?.capabilities?.isolation === "gvisor" ? "gvisor" : "container";
    },
    connected: () => control.online(INSTANCE_RUNNER_ID),
    create: start,
    start: async (ref) => {
      const id = runnerWorkspaceId(ref);
      return start(await control.scopeFor(id), tokenFor(id));
    },
    stop: async (ref) => {
      await request(ref, "workspace.stop");
    },
    destroy: async (ref) => {
      await request(ref, "workspace.destroy");
    },
    status: async (ref) => {
      const result = (await request(ref, "workspace.status")) as HostWorkspace | null;
      return !result ? "missing" : result.state === "running" ? "running" : "stopped";
    },
    memory: async () =>
      (await control.request(INSTANCE_RUNNER_ID, { method: "runner.memory", params: {} }, 5000)) as RunnerMemory,
    resourceNotice: async (ref) => {
      const result = (await request(ref, "workspace.status")) as HostWorkspace | null;
      return result?.error ?? null;
    },
  };
}
