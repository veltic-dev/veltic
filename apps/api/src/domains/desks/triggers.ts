import { createHash } from "node:crypto";
import { effectiveProjectIds, organizationMember, schema, type Executor } from "@veltic/db";
import { deskDefinition } from "@veltic/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import { reserveRun } from "../product/jobs.ts";
import { remember } from "../product/store.ts";

export interface DeskTriggerEvent {
  accountId: string;
  kind: string;
  sourceEventId: string;
  projectId?: string;
  variables?: Record<string, string>;
  releasedAt?: string;
}
export type DeskTriggerKind = "main_merge" | "lockfile_change" | "release_tag";
const DEBOUNCE_MS = 10 * 60_000;
const LAST_EVENT = "desk-trigger:last-queued";
const ALIASES: Record<string, DeskTriggerKind> = {
  main_merge: "main_merge",
  "main-merge": "main_merge",
  "merge-to-main": "main_merge",
  lockfile_change: "lockfile_change",
  "lockfile-change": "lockfile_change",
  release_tag: "release_tag",
  "release-tag": "release_tag",
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const deskTriggerKind = (kind: string): DeskTriggerKind | undefined => ALIASES[kind];

/* Use arrival time for debounce so a late provider delivery cannot reopen an earlier
   window. The source key remains durable after the ten minute window expires. */
export async function fireDeskTrigger(db: Executor, event: DeskTriggerEvent, now = new Date()) {
  const kind = deskTriggerKind(event.kind);
  if (!kind) return { enqueued: 0, debounced: 0 };
  if (!event.sourceEventId || event.sourceEventId.length > 500 || !Number.isFinite(now.getTime()))
    throw new Error("A desk trigger needs a source event ID and valid timestamp.");
  if (!event.projectId) return { enqueued: 0, debounced: 0 };
  const [project] = await db
    .select({ id: schema.projects.id, name: schema.projects.name })
    .from(schema.projects)
    .where(and(eq(schema.projects.id, event.projectId), eq(schema.projects.accountId, event.accountId)));
  if (!project) return { enqueued: 0, debounced: 0 };
  const candidates = await db
    .select({ id: schema.productAgents.id })
    .from(schema.productAgents)
    .where(and(eq(schema.productAgents.accountId, event.accountId), isNull(schema.productAgents.deletedAt)))
    .orderBy(asc(schema.productAgents.id));
  let enqueued = 0;
  let debounced = 0;
  for (const candidate of candidates) {
    const outcome = await db.transaction(async (tx) => {
      const [desk] = await tx
        .select()
        .from(schema.productAgents)
        .where(
          and(
            eq(schema.productAgents.id, candidate.id),
            eq(schema.productAgents.accountId, event.accountId),
            isNull(schema.productAgents.deletedAt),
          ),
        )
        .for("update");
      if (!desk || desk.status === "paused" || !desk.activeVersionId) return "skipped";
      const [version] = await tx
        .select()
        .from(schema.deskVersions)
        .where(
          and(
            eq(schema.deskVersions.id, desk.activeVersionId),
            eq(schema.deskVersions.deskId, desk.id),
            eq(schema.deskVersions.accountId, event.accountId),
          ),
        );
      const parsed = deskDefinition.safeParse(version?.definition);
      if (!version || !parsed.success) return "skipped";
      const definition = parsed.data;
      if (!definition.triggers.includes(kind)) return "skipped";
      if (kind === "lockfile_change" && definition.engine !== "security") return "skipped";
      if (desk.scope !== "personal" && definition.tools.includes("private_activity")) return "skipped";
      const covered =
        desk.scope === "project"
          ? desk.projectId === project.id
          : definition.coverage.allProjects || definition.coverage.projectIds.includes(project.id);
      if (!covered) return "skipped";
      if (desk.scope === "personal") {
        if (!desk.ownerUserId) return "skipped";
        const actor = { accountId: event.accountId, userId: desk.ownerUserId };
        if (!(await organizationMember(tx, actor)) || !(await effectiveProjectIds(tx, actor)).includes(project.id))
          return "skipped";
      }
      const source = `desk-trigger:source:${createHash("sha256").update(`${kind}:${event.sourceEventId}`).digest("hex")}`;
      const memory = await tx
        .select()
        .from(schema.productAgentMemory)
        .where(
          and(eq(schema.productAgentMemory.agentId, desk.id), eq(schema.productAgentMemory.accountId, event.accountId)),
        );
      if (memory.some((row) => row.key === source)) return "skipped";
      const last = object(memory.find((row) => row.key === LAST_EVENT)?.value);
      const queuedAt = typeof last.queuedAt === "string" ? Date.parse(last.queuedAt) : Number.NaN;
      if (Number.isFinite(queuedAt) && now.getTime() - queuedAt < DEBOUNCE_MS) {
        await remember(tx, desk, source, { kind, projectId: project.id, debounced: true, queuedAt: now.toISOString() });
        return "debounced";
      }
      const run = await reserveRun(tx, { ...desk, settings: definition.settings }, now, false, undefined, {
        versionId: version.id,
      });
      await remember(tx, desk, source, { kind, projectId: project.id, runId: run.id, queuedAt: now.toISOString() });
      if (run.status !== "queued") return "skipped";
      const reason =
        kind === "main_merge" ? "Merge to main" : kind === "lockfile_change" ? "Lockfile changed" : "Release tag";
      await tx
        .update(schema.productAgentRuns)
        .set({
          inputs: [
            ...run.inputs,
            {
              kind: "desk_run_reason",
              key: source,
              projectId: project.id,
              data: { reason: `${reason} in ${project.name}`, trigger: kind },
            },
          ],
        })
        .where(eq(schema.productAgentRuns.id, run.id));
      await remember(tx, desk, LAST_EVENT, { runId: run.id, queuedAt: now.toISOString() });
      return "enqueued";
    });
    if (outcome === "enqueued") enqueued++;
    if (outcome === "debounced") debounced++;
  }
  return { enqueued, debounced };
}
