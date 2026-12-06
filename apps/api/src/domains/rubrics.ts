import {
  appendTaskEvent,
  memberShare,
  queueRubricGrade,
  readBody,
  saveShare,
  snapshotShas,
  toReview,
} from "@veltic/board";
import { requireProjectRole, schema, redactSecrets, resolveRedactionSecrets, type JobHandler } from "@veltic/db";
import {
  contracts,
  RUBRIC_CHECK_ID,
  staleRevision,
  VelticError,
  modelAllowed,
  modelPolicy,
  OPEN_POLICY,
} from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { op } from "../op.ts";
import { asMutation, t } from "../procedures.ts";
import { telemetrySpan, withTelemetryScope } from "../telemetry.ts";
import {
  gradeCheck,
  publishedRubricInputs,
  runRubricGrade,
  validateRubricGrade,
  type RubricRunner,
} from "./rubrics/grade.ts";
import { rubricServiceUserId, rubricSpendScope } from "./rubrics/spend.ts";
import { withGatewayKey } from "@veltic/gateway";
import { internalModelKey } from "../internal-model-key.ts";

export const rubricOps = {
  regrade: op(contracts.regradeRubric, async (ctx, input) => {
    const { row, task, body } = await memberShare(ctx.db, ctx, input.shareId, { lock: true });
    await requireProjectRole(ctx.db, ctx, row.projectId, task.assigneeUserId === ctx.userId ? "member" : "admin");
    if (row.revision !== input.expectedRevision) throw staleRevision("This snapshot");
    if (!body.rubricTask) throw new VelticError("BAD_REQUEST", "This snapshot has no Done when criteria.");
    if (body.checkRuns.some((check) => check.rubric?.state === "pending")) return toReview(ctx.db, ctx, row, task.key);
    await queueRubricGrade(ctx.db, row, body, ctx.userId);
    const saved = await saveShare(ctx.db, row, body);
    await appendTaskEvent(ctx.db, ctx, row.projectId, row.taskId, "rubric-grading", { shareId: row.id });
    return toReview(ctx.db, ctx, saved, task.key);
  }),
};
export const rubricRouter = t.router({ regrade: asMutation(rubricOps.regrade) });

export const rubricJobs = (runner: RubricRunner = runRubricGrade): Record<string, JobHandler> => ({
  [RUBRIC_CHECK_ID]: async (db, job, resourcesDb) => {
    if (typeof job.payload.shareId !== "string") return;
    const [row] = await db
      .select()
      .from(schema.sharedChanges)
      .where(and(eq(schema.sharedChanges.id, job.payload.shareId), eq(schema.sharedChanges.accountId, job.accountId)))
      .for("no key update");
    if (!row) return;
    const body = readBody(row.body);
    const check = body.checkRuns.find(
      (entry) => entry.checkId === RUBRIC_CHECK_ID && entry.rubric?.runId === job.payload.runId,
    );
    if (!check?.rubric || check.rubric.state !== "pending") return;
    const ordered = (value: unknown) => JSON.stringify(Object.entries((value ?? {}) as Record<string, string>).sort());
    const matches =
      body.candidate === job.payload.candidate &&
      check.candidate === body.candidate &&
      ordered(snapshotShas(body)) === ordered(job.payload.snapshotShas) &&
      ordered(check.snapshotShas) === ordered(job.payload.snapshotShas);
    const scope = rubricSpendScope(
      resourcesDb ?? db,
      {
        accountId: row.accountId,
        projectId: row.projectId,
        shareId: row.id,
        candidate: body.candidate,
        snapshotShas: snapshotShas(body),
      },
      check.rubric,
      typeof job.payload.requestingUserId === "string" ? job.payload.requestingUserId : row.authorUserId,
    );
    try {
      if (!matches) throw new Error("The queued grade no longer matches this snapshot's exact revisions.");
      const input = await publishedRubricInputs(db, row, body);
      const recovered = await scope.recover();
      if (recovered) {
        gradeCheck(check, validateRubricGrade(recovered, input), input.screenshots);
      } else {
        const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, row.accountId));
        const policy = modelPolicy.safeParse((account?.settings as { models?: unknown })?.models);
        if (!modelAllowed("veltic", "DeepSeek V4.1 Flash", policy.success ? policy.data : OPEN_POLICY))
          throw new Error("Model blocked by organization policy.");
        const secrets = await resolveRedactionSecrets(db, {
          accountId: row.accountId,
          projectId: row.projectId,
          ownerUserId: rubricServiceUserId(row.projectId),
          projectAgent: true,
        });
        const raw = await withTelemetryScope(
          {
            accountId: row.accountId,
            projectId: row.projectId,
            runId: check.rubric.runId,
            projectService: RUBRIC_CHECK_ID,
            redact: (text) => redactSecrets(text, secrets),
          },
          () =>
            telemetrySpan(
              RUBRIC_CHECK_ID,
              {
                "veltic.commit.sha": Object.values(snapshotShas(body)),
              },
              async () =>
                withGatewayKey(
                  process.env.MODEL_MODE === "live"
                    ? await internalModelKey(db, { accountId: row.accountId })
                    : undefined,
                  () => runner(input, scope),
                ),
              { root: true },
            ),
        );
        const result = validateRubricGrade(raw, input);
        await scope.finish(result);
        gradeCheck(check, result, input.screenshots);
      }
    } catch (cause) {
      let chargeUncertain = false;
      try {
        await scope.finish();
      } catch {
        chargeUncertain = true;
      }
      const safeReason =
        cause instanceof Error &&
        [
          "Model blocked by organization policy.",
          "A previous grading attempt was interrupted. Re-grade to start a new capped run.",
          "The project budget or rubric grading limit was reached.",
          "Rubric grading model is not configured.",
          "The grader did not assess every criterion.",
          "The grader cited unavailable evidence.",
          "The grader did not cite evidence.",
          "The rubric grader exceeded its limit.",
        ].includes(cause.message)
          ? cause.message
          : "Grading failed. Check the project budget and grading model, then re-grade.";
      const error = chargeUncertain
        ? "Grading failed and its charge could not be confirmed. The capped allowance remains reserved."
        : matches
          ? safeReason
          : "The queued grade no longer matches this snapshot's exact revisions. Publish a new snapshot.";
      check.status = "failed";
      check.result = "failed";
      check.output = error;
      check.rubric.state = "failed";
      check.rubric.error = error;
    }
    await saveShare(db, row, body);
    await appendTaskEvent(
      db,
      { accountId: row.accountId, userId: row.authorUserId },
      row.projectId,
      row.taskId,
      "rubric-graded",
      {
        shareId: row.id,
        candidate: body.candidate,
        status: check.status,
      },
    );
  },
});
