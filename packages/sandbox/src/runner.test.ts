import { expect, it, vi } from "vitest";
import { INSTANCE_RUNNER_ID, runnerDriver } from "./runner.ts";
const scope = { workspaceId: "workspace", accountId: "account", ownerUserId: "owner" };
it("authorizes instance placement and preserves per-workspace egress credentials", async () => {
  const control = {
    request: vi.fn<() => Promise<unknown>>(async () => ({
      state: "running",
      connectionHeaders: { "x-veltic-egress-token": "scoped" },
    })),
    online: () => true,
    queueDestroy: vi.fn<() => Promise<void>>(),
    authorizeWorkspace: vi.fn<() => Promise<void>>(),
    scopeFor: vi.fn<() => Promise<typeof scope>>(async () => scope),
  };
  const driver = runnerDriver(control, () => "workspace-token");
  const ref = await driver.create(scope, "workspace-token");
  expect(control.authorizeWorkspace).toHaveBeenCalledWith(INSTANCE_RUNNER_ID, "workspace");
  expect(control.request).toHaveBeenCalledWith(
    INSTANCE_RUNNER_ID,
    expect.objectContaining({
      method: "workspace.start",
      params: expect.objectContaining({
        token: "workspace-token",
        sandbox: expect.objectContaining({ ownerUserId: "owner" }),
      }),
    }),
    120_000,
  );
  expect(ref).toMatchObject({ driver: "runner", headers: { "x-veltic-egress-token": "scoped" } });
  await expect(driver.create({ ...scope, ownerUserId: "other" }, "token")).rejects.toThrow("scope");
  await expect(driver.create({ ...scope, hostId: "personal-device" }, "token")).rejects.toThrow("scope");
  expect(control.request).toHaveBeenCalledTimes(1);
});
it("refuses lifecycle commands when disconnected instead of claiming compute stopped", async () => {
  const control = {
    request: vi.fn<() => Promise<unknown>>(async () => {
      throw new Error("offline");
    }),
    online: () => false,
    queueDestroy: vi.fn<() => Promise<void>>(),
    authorizeWorkspace: vi.fn<() => Promise<void>>(),
    scopeFor: vi.fn<() => Promise<typeof scope>>(async () => scope),
  };
  await expect(
    runnerDriver(control, () => "token").stop({
      driver: "runner",
      externalId: `${INSTANCE_RUNNER_ID}/workspace`,
      url: "http://runner.invalid",
      headers: {},
    }),
  ).rejects.toThrow("offline");
});
