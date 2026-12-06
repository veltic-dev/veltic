import { describe, expect, it } from "vitest";
import { AGENTD_FILES, AGENTD_VERSION } from "./agentd.ts";
import { hostDriver, type HostControl } from "./host.ts";
import type { HostRequest } from "@veltic/shared";

it("uses the same agentd bundle on create and restart, and distinguishes offline from missing", async () => {
  const requests: HostRequest[] = [];
  let online = true;
  let state: "running" | "stopped" | null = "running";
  const destroyed: string[] = [];
  const control: HostControl = {
    authorizeWorkspace: async () => undefined,
    online: () => online,
    queueDestroy: async (hostId, workspaceId) => {
      destroyed.push(`${hostId}/${workspaceId}`);
    },
    request: async (_hostId, request) => {
      requests.push(request);
      return state === null
        ? null
        : {
            state,
            workspaceId: "workspace",
            path: "/tmp/workspace",
            agentdVersion: AGENTD_VERSION,
            startedAt: null,
            error: null,
          };
    },
  };
  const driver = hostDriver(control, () => "derived-token-for-restart");
  const ref = await driver.create(
    { accountId: "a", ownerUserId: "u", workspaceId: "workspace", hostId: "host" },
    "initial-token-for-workspace",
  );
  expect(requests[0]).toEqual({
    method: "workspace.start",
    params: {
      workspaceId: "workspace",
      token: "initial-token-for-workspace",
      agentd: { version: AGENTD_VERSION, files: AGENTD_FILES },
    },
  });
  await driver.start(ref);
  expect(requests[1]).toMatchObject({ method: "workspace.start", params: { token: "derived-token-for-restart" } });
  expect(await driver.status(ref)).toBe("running");
  state = "stopped";
  expect(await driver.status(ref)).toBe("stopped");
  state = null;
  expect(await driver.status(ref)).toBe("missing");
  online = false;
  expect(await driver.status(ref)).toBe("stopped");
  await driver.destroy(ref);
  expect(destroyed).toEqual(["host/workspace"]);
  online = true;
  await driver.suspend!(ref);
  expect(requests.at(-1)?.method).toBe("workspace.stop");
});

describe("scope and start failures", () => {
  it("refuses an unplaced workspace and a device that did not start agentd", async () => {
    const control: HostControl = {
      online: () => true,
      authorizeWorkspace: async () => {
        throw new Error("Not your device.");
      },
      queueDestroy: async () => undefined,
      request: async () => ({ state: "failed", error: "Node is missing." }),
    };
    const driver = hostDriver(control, () => "token");
    const scope = { accountId: "a", ownerUserId: "u", workspaceId: "w", hostId: "h" };
    await expect(driver.create(scope, "token")).rejects.toThrow("Not your device");
    control.authorizeWorkspace = async () => undefined;
    await expect(driver.create(scope, "token")).rejects.toThrow("Node is missing");
  });
});
