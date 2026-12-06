import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const teamFixtures: Fixtures = async ({ ids }) => ({
  "teams.projectPeople": { projectId: ids.ferryman },
  "teams.list": {},
  "teams.create": { name: "Test team", settings: {}, expectedRevision: 0, idempotencyKey: key() },
  "teams.update": { teamId: ids.ferryman, name: "Renamed", expectedRevision: 0, idempotencyKey: key() },
  "teams.delete": { teamId: ids.ferryman, expectedRevision: 0, idempotencyKey: key() },
  "teams.setMember": {
    teamId: ids.ferryman,
    userId: "user_sarah",
    present: true,
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "teams.setProject": {
    teamId: ids.ferryman,
    projectId: ids.ferryman,
    present: true,
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "teams.members": {},
  "teams.updateMember": { userId: "user_sarah", role: "member", expectedRevision: 0, idempotencyKey: key() },
  "teams.removeMember": { userId: "user_sarah", expectedRevision: 0, idempotencyKey: key() },
  "teams.setProjectMember": {
    projectId: ids.ferryman,
    userId: "user_sarah",
    role: "member",
    present: true,
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "teams.spendVisibility": {},
  "teams.setSpendVisibility": { showMemberSpend: false, expectedRevision: 0, idempotencyKey: key() },
  "teams.spend": {},
  "teams.audit": {},
});
