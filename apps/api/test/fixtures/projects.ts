import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

/* Owner-scoped first-run actions address Pawel's own workspace in Lumen, which Sarah shares
   as a project but can never act in; project-scoped ones address Ferryman. */
export const projectFixtures: Fixtures = async ({ ids }) => ({
  /* Repository import */
  "projects.retryImport": { projectId: ids.ferryman, expectedRevision: 0, idempotencyKey: key() },
  /* Project deletion */
  "projects.delete": { projectId: ids.ferryman, confirmation: "Ferryman", expectedRevision: 0, idempotencyKey: key() },
  "projects.deletion": { projectId: ids.ferryman, jobId: ids.pawelFerryman },
  "projects.list": {},
  "projects.overview": {},
  "projects.create": {
    name: "Fixture",
    prompt: "A small static site for a local bakery",
    preset: "repo",
    remotes: ["Larkspur/fixture-api", "Larkspur/fixture-web"],
    source: "veltic",
    model: "GPT-6 Astra",
    idempotencyKey: key(),
  },
  "projects.answerSetup": { workspaceId: ids.pawelLumen, choice: "managed", idempotencyKey: key() },
  "projects.addSuggestedTasks": { workspaceId: ids.pawelLumen, selected: [0], idempotencyKey: key() },
  "projects.dismissSuggestedTasks": { workspaceId: ids.pawelLumen, idempotencyKey: key() },
  "projects.gettingStarted": { projectId: ids.ferryman },
  "projects.acceptProposedTasks": { workspaceId: ids.pawelLumen, seq: 1, selected: [0], idempotencyKey: key() },
  "projects.dismissProposedTasks": { workspaceId: ids.pawelLumen, seq: 1, idempotencyKey: key() },
  "projects.exploreSource": { projectId: ids.ferryman },
  "projects.publishExplore": { projectId: ids.ferryman, idempotencyKey: key() },
  "projects.startBuilding": {
    projectId: ids.ferryman,
    stack: "fullstack",
    screens: ["mockups/index.html"],
    questions: [],
    brief: "",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
});
