import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

/* integrations area fixtures: a sample Linear install in Ferryman (private to
   Pawel), his account link, an MCP broker token for his Ferryman workspace and a
   Linear credential connection answered by the built-in test provider. */
export const integrationFixtures: Fixtures = async ({ app, pawel, ids }) => {
  const connected = await trpc(app, pawel, "mutation", "integrations.connect", {
    projectId: ids.ferryman,
    provider: "linear",
    idempotencyKey: key(),
  });
  const install = connected.data as { id: string; revision: number };
  await trpc(app, pawel, "mutation", "integrations.linkAccount", {
    installId: install.id,
    idempotencyKey: key(),
  });
  const minted = await trpc(app, pawel, "mutation", "integrations.createMcpToken", {
    workspaceId: ids.pawelFerryman,
    providers: ["linear"],
    idempotencyKey: key(),
  });
  const token = minted.data as { id: string; revision: number };
  const credentialed = await trpc(app, pawel, "mutation", "integrations.connectWithCredential", {
    projectId: ids.ferryman,
    scope: "project",
    credential: { provider: "linear", apiKey: "lin_api_privacy_fixture_key" },
    idempotencyKey: key(),
  });
  const real = credentialed.data as { id: string; revision: number };
  const realVersioned = { installId: real.id, expectedRevision: real.revision, idempotencyKey: key() };
  const versioned = { installId: install.id, expectedRevision: install.revision, idempotencyKey: key() };
  const mutation = { installId: install.id, idempotencyKey: key() };
  return {
    "integrations.listProviders": {},
    "integrations.myLinks": {},
    "integrations.listInstalls": { projectId: ids.ferryman },
    "integrations.connect": { projectId: ids.ferryman, provider: "slack", idempotencyKey: key() },
    "integrations.disconnect": versioned,
    "integrations.linkAccount": mutation,
    "integrations.unlinkAccount": mutation,
    "integrations.mapChannel": {
      installId: install.id,
      externalChannelId: "C_FIXTURE",
      externalChannelName: "ferryman",
      idempotencyKey: key(),
    },
    "integrations.listMappings": { installId: install.id },
    "integrations.listEvents": { installId: install.id },
    "integrations.simulate": {
      installId: install.id,
      scenario: "linear_issue_delegated",
      asGuest: false,
      idempotencyKey: key(),
    },
    "integrations.importNotionPage": {
      installId: install.id,
      externalPageId: "notion-page-spec-1",
      idempotencyKey: key(),
    },
    "integrations.createMcpToken": {
      workspaceId: ids.pawelFerryman,
      providers: ["linear"],
      idempotencyKey: key(),
    },
    "integrations.revokeMcpToken": { tokenId: token.id, expectedRevision: token.revision, idempotencyKey: key() },
    "integrations.mcpServers": { workspaceId: ids.pawelFerryman },
    "integrations.connectWithCredential": {
      projectId: ids.ferryman,
      scope: "personal",
      credential: { provider: "notion", token: "ntn_privacy_fixture_token" },
      idempotencyKey: key(),
    },
    "integrations.rotateCredential": {
      ...realVersioned,
      credential: { provider: "linear", apiKey: "lin_api_privacy_fixture_rotated" },
    },
    "integrations.checkConnection": realVersioned,
    "integrations.removeConnection": realVersioned,
    "integrations.searchItems": { installId: real.id, query: "" },
    "integrations.importItems": { installId: real.id, externalIds: ["ENG-101"], idempotencyKey: key() },
  };
};
