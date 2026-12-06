import { schedule, type Executor } from "@veltic/db";
import { RUBRIC_CHECK_ID, RUBRIC_GRADE_CAP_USD } from "@veltic/shared";
import { randomUUID } from "node:crypto";
import type { ReviewBody, ShareRow, StoredCheck } from "./reviews.ts";

export const snapshotShas = (body: ReviewBody) =>
  Object.fromEntries(Object.entries(body.gitSnapshots ?? {}).map(([slug, snapshot]) => [slug, snapshot.sha]));

export async function queueRubricGrade(
  db: Executor,
  row: ShareRow,
  body: ReviewBody,
  requestingUserId = row.authorUserId,
) {
  const definition = body.rubricTask;
  if (!definition?.criteria.length) return;
  const rubric: NonNullable<StoredCheck["rubric"]> = {
    runId: randomUUID(),
    criteria: definition.criteria,
    capUsd: RUBRIC_GRADE_CAP_USD,
    costUsd: 0,
    state: "pending",
    grade: null,
    error: null,
    screenshots: [],
  };
  const shas = snapshotShas(body);
  body.checkRuns = body.checkRuns.filter((check) => check.checkId !== RUBRIC_CHECK_ID);
  body.checkRuns.push({
    checkId: RUBRIC_CHECK_ID,
    name: "Done when",
    status: "pending",
    required: false,
    result: "passed",
    output: "Grading…",
    candidate: body.candidate,
    snapshotShas: shas,
    rubric,
  });
  await schedule(db, {
    accountId: row.accountId,
    kind: RUBRIC_CHECK_ID,
    payload: { shareId: row.id, candidate: body.candidate, snapshotShas: shas, runId: rubric.runId, requestingUserId },
    delayMs: 1500,
  });
}
