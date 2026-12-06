import { productAgentSettings } from "@veltic/shared";
import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";
import { runDueJobs, schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { jobHandlers } from "../../src/jobs.ts";

export const productFixtures: Fixtures = async ({ app, db, pawel, ids }) => {
  const settings = productAgentSettings.parse({});
  const created = await trpc(app, pawel, "mutation", "product.create", {
    projectId: ids.ferryman,
    name: "Walkthrough",
    kind: "walkthrough",
    settings,
    idempotencyKey: key(),
  });
  const agentId = created.data.id as string;
  await runDueJobs(db, jobHandlers, new Date(Date.now() + 3000));
  const [suggestion] = await db
    .select()
    .from(schema.productSuggestions)
    .where(eq(schema.productSuggestions.agentId, agentId));
  const [shot] = await db
    .select()
    .from(schema.productShots)
    .where(and(eq(schema.productShots.projectId, ids.ferryman)));
  const [memory] = await db
    .insert(schema.productAgentMemory)
    .values({
      accountId: suggestion!.accountId,
      projectId: ids.ferryman,
      agentId,
      key: "rejected:privacy-fixture",
      value: { reason: "Not in scope" },
    })
    .returning();
  const agentMutation = { agentId, expectedRevision: 0, idempotencyKey: key() };
  const suggestionMutation = { suggestionId: suggestion!.id, expectedRevision: 0, idempotencyKey: key() };
  return {
    "product.impacts": { projectId: ids.ferryman },
    "product.agents": { projectId: ids.ferryman },
    "product.create": {
      projectId: ids.ferryman,
      name: "Fixture",
      kind: "walkthrough",
      settings,
      idempotencyKey: key(),
    },
    "product.update": { ...agentMutation, name: "Updated", settings, status: "active" },
    "product.delete": agentMutation,
    "product.run": agentMutation,
    "product.proposeJourneys": agentMutation,
    "product.runs": { agentId },
    "product.memory": { agentId },
    "product.forget": { ...agentMutation, memoryId: memory!.id },
    "product.scorecard": { agentId },
    "product.suggestions": { projectId: ids.ferryman },
    "product.accept": suggestionMutation,
    "product.reject": { ...suggestionMutation, reason: "Not relevant", revisitCondition: "After launch" },
    "product.snooze": { ...suggestionMutation, until: new Date(Date.now() + 86400_000).toISOString() },
    "product.prototype": { ...suggestionMutation, limit: 5 },
    "product.shot": { shotId: shot!.id },
  };
};
