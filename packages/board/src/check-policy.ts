import { schema, type Executor } from "@veltic/db";
import { and, eq, inArray } from "drizzle-orm";
import { RUBRIC_CHECK_ID } from "@veltic/shared";
import type { ReviewBody } from "./reviews.ts";

/* Required-check policy is always reread by the control plane at merge time. */
export async function applyCheckPolicy(db: Executor, accountId: string, body: ReviewBody) {
  const snapshots = Object.entries(body.gitSnapshots ?? {});
  if (!snapshots.length) return "";
  const repos = await db
    .select()
    .from(schema.repositories)
    .where(
      and(
        eq(schema.repositories.accountId, accountId),
        inArray(
          schema.repositories.id,
          snapshots.map(([, s]) => s.repoId),
        ),
      ),
    );
  const rubric = body.checkRuns.find((check) => check.checkId === RUBRIC_CHECK_ID);
  if (rubric) rubric.required = false;
  for (const [slug, snapshot] of snapshots) {
    const repo = repos.find((r) => r.id === snapshot.repoId);
    if (!repo) return "Review repository is unavailable.";
    const policy = (repo.settings as { requiredChecks?: string[] | null }).requiredChecks;
    const requiresRubric = policy?.includes(RUBRIC_CHECK_ID);
    if (rubric && requiresRubric) rubric.required = true;
    const runs = body.checkRuns.filter((c) => c.repoId === snapshot.repoId && !c.github);
    for (const check of body.checkRuns.filter((c) => c.github)) check.required = false;
    for (const check of runs)
      check.required =
        check.declarationMissing || !policy || policy.includes(check.checkId ?? check.command ?? check.name);
    if (
      !body.checkRuns.some((check) => !check.repoId && !check.rubric) &&
      !runs.some((check) => check.required && !check.declarationMissing) &&
      !requiresRubric
    )
      return `${slug}: add a required check in Configure app before merging.`;
    // Infrastructure failures cannot be made optional through repository policy.
    for (const check of body.checkRuns.filter((c) => !c.repoId && !c.rubric)) check.required = true;
    if (
      policy?.some((id) =>
        id === RUBRIC_CHECK_ID ? !rubric : !runs.some((c) => (c.checkId ?? c.command ?? c.name) === id),
      )
    )
      return `${slug}: required checks have not run for this candidate.`;
  }
  return "";
}
