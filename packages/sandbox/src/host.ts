import type { HostRequest, HostWorkspace } from "@veltic/shared";
import { AGENTD_FILES, AGENTD_VERSION } from "./agentd.ts";
import type { SandboxDriver, SandboxRef, SandboxScope } from "./types.ts";

export interface HostControl {
  request(hostId: string, request: HostRequest, timeoutMs?: number): Promise<unknown>;
  online(hostId: string): boolean;
  queueDestroy(hostId: string, workspaceId: string): Promise<void>;
  authorizeWorkspace(hostId: string, workspaceId: string): Promise<void>;
  /* The workspace's name and project, which the device shows instead of its id. */
  labelFor?(workspaceId: string): Promise<{ name: string; project: string } | undefined>;
}
export function hostRefIds(ref: SandboxRef) {
  const [hostId, workspaceId] = ref.externalId.split("/");
  if (ref.driver !== "host" || !hostId || !workspaceId) throw new Error("Invalid Veltic Host workspace reference.");
  return { hostId, workspaceId };
}
export function hostDriver(control: HostControl, tokenFor: (workspaceId: string) => string): SandboxDriver {
  const start = async (hostId: string, workspaceId: string, token: string): Promise<SandboxRef> => {
    await control.authorizeWorkspace(hostId, workspaceId);
    const label = await control.labelFor?.(workspaceId).catch(() => undefined);
    const result = (await control.request(
      hostId,
      {
        method: "workspace.start",
        params: {
          workspaceId,
          token,
          agentd: { version: AGENTD_VERSION, files: AGENTD_FILES },
          ...(label ? { label } : {}),
        },
      },
      60_000,
    )) as HostWorkspace;
    if (result.state !== "running") throw new Error(result.error ?? "The workspace did not start on the device.");
    return {
      driver: "host",
      externalId: `${hostId}/${workspaceId}`,
      url: `http://host.invalid/${workspaceId}`,
      headers: {},
    };
  };
  const stop = async (ref: SandboxRef) => {
    const { hostId, workspaceId } = hostRefIds(ref);
    if (!control.online(hostId)) return;
    await control.authorizeWorkspace(hostId, workspaceId);
    await control.request(hostId, { method: "workspace.stop", params: { workspaceId } });
  };
  return {
    name: "host",
    create: (scope: SandboxScope, token: string) => {
      if (!scope.hostId) throw new Error("Choose a device for this workspace.");
      return start(scope.hostId, scope.workspaceId, token);
    },
    start: (ref) => {
      const { hostId, workspaceId } = hostRefIds(ref);
      return start(hostId, workspaceId, tokenFor(workspaceId));
    },
    stop,
    suspend: stop,
    destroy: (ref) => {
      const { hostId, workspaceId } = hostRefIds(ref);
      return control.queueDestroy(hostId, workspaceId);
    },
    status: async (ref) => {
      const { hostId, workspaceId } = hostRefIds(ref);
      if (!control.online(hostId)) return "stopped";
      await control.authorizeWorkspace(hostId, workspaceId);
      const result = (await control.request(hostId, {
        method: "workspace.status",
        params: { workspaceId },
      })) as HostWorkspace | null;
      return !result ? "missing" : result.state === "running" ? "running" : "stopped";
    },
  };
}
