import { schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const rubricFixtures: Fixtures = async ({ db }) => {
  const [project] = await db.select().from(schema.projects).where(eq(schema.projects.key, "ACU"));
  const [share] = await db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.projectId, project!.id));
  return { "rubrics.regrade": { shareId: share!.id, expectedRevision: 0, idempotencyKey: key() } };
};
