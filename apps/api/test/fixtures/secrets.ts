import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const secretFixtures: Fixtures = async ({ app, pawel, ids }) => {
  const saved = await trpc(app, pawel, "mutation", "secrets.set", {
    scope: "personal",
    projectId: ids.ferryman,
    name: "FIXTURE_KEY",
    value: "fixture-value-not-real",
    mode: "app",
    hosts: [],
    idempotencyKey: key(),
  });
  const id = (saved.data as { id: string }).id;
  return {
    "secrets.deviceSummary": { projectId: ids.ferryman },
    "secrets.list": { workspaceId: ids.pawelFerryman },
    "secrets.set": {
      scope: "personal",
      projectId: ids.ferryman,
      name: "FIXTURE_KEY",
      value: "fixture-new-value",
      mode: "app",
      hosts: [],
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "secrets.delete": { id, expectedRevision: 0, idempotencyKey: key() },
    "secrets.importEnv": {
      scope: "personal",
      projectId: ids.ferryman,
      text: "IMPORTED_KEY=fixture-value",
      idempotencyKey: key(),
    },
    "secrets.setMany": {
      scope: "personal",
      projectId: ids.ferryman,
      items: [{ name: "MANY_KEY", value: "fixture-value", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    },
    "secrets.uses": { id },
    "secrets.answer": {
      questionId: `${ids.pawelFerryman}:1`,
      expectedRevision: 1,
      network: ["api.fixture.example"],
      networkExpectedRevision: 0,
      scope: "personal",
      projectId: ids.ferryman,
      items: [
        { name: "FIXTURE_ASKED_KEY", value: "fixture-answer-value", mode: "app", hosts: [] },
        { name: "FIXTURE_OTHER_KEY", value: "fixture-second-value", mode: "app", hosts: [] },
      ],
      idempotencyKey: key(),
    },
  };
};
