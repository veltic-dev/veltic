import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const sandboxFixtures: Fixtures = async ({ ids }) => {
  const owner = { workspaceId: ids.pawelFerryman, expectedRevision: 0, idempotencyKey: key() };
  return {
    "sandboxes.settings": { workspaceId: owner.workspaceId },
    "sandboxes.allow": { ...owner, hostname: "api.stripe.com" },
    "sandboxes.declareData": { ...owner, databases: [] },
    "sandboxes.policy": {},
    "sandboxes.setPolicy": {
      expectedRevision: 0,
      idempotencyKey: key(),
      policy: { allowedHosts: [], allowWorkspaceExtensions: true },
    },
    "sandboxes.backups": { workspaceId: owner.workspaceId },
    "sandboxes.backup": owner,
    "sandboxes.restore": owner,
    "sandboxes.restores": { workspaceId: owner.workspaceId },
  };
};
