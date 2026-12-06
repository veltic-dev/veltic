import { boardJobs, readBody, snapshotShas, type ReviewBody } from "@veltic/board";
import { monthlyBudgetRoom, schema } from "@veltic/db";
import { hydrateRepository, publishToMain } from "@veltic/gitsvc";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { rubricJobs } from "../src/domains/rubrics.ts";
import {
  gradeCheck,
  mockRubricGrade,
  publishedRubricInputs,
  rubricMessages,
  validateRubricGrade,
  type RubricInputs,
  type RubricRunner,
} from "../src/domains/rubrics/grade.ts";
import { rubricServiceUserId, rubricSpendScope } from "../src/domains/rubrics/spend.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
});
afterAll(() => ctx?.stop());
const mutate = (session: Session, name: string, input: object) =>
  trpc(ctx.app, session, "mutation", name, { ...input, idempotencyKey: key() });
const stored = async (id: string) =>
  (await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, id)))[0]!;
const rubricOf = (body: ReviewBody) => body.checkRuns.find((check) => check.rubric)!;
const privateSecret = "PRIVATE-UNSHARED-RUBRIC-SECRET-731";

async function share(criteria = ["The selected file is published", "The check passes"]) {
  const found = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web")))[0]!;
  const repo = await hydrateRepository(ctx.db, found);
  const source = (
    await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(
        and(eq(schema.agentWorkspaces.projectId, repo.projectId), eq(schema.agentWorkspaces.ownerUserId, "user_pawel")),
      )
  )[0]!;
  const [task] = await ctx.db
    .insert(schema.tasks)
    .values({
      accountId: repo.accountId,
      projectId: repo.projectId,
      key: `RUB-${randomUUID()}`,
      title: "A published rubric task",
      description: "Assess the selected shared file.",
      rubric: criteria,
      assigneeUserId: "user_pawel",
      repos: [repo.slug],
    })
    .returning();
  const workspaceId = randomUUID();
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      ...source,
      id: workspaceId,
      slug: `rubric-${workspaceId}`,
      taskId: task!.id,
      body: {
        ...(source.body as object),
        engine: "mock",
        repos: [repo.slug],
        baseSha: { [repo.slug]: repo.sha },
        files: {
          [repo.slug]: { "selected.txt": "The selected published code.\n", "private-secret.txt": privateSecret },
        },
        fileManifest: {},
      },
    })
    .returning();
  const result = await mutate(pawel, "board.shareChanges", {
    workspaceId: workspace!.id,
    taskId: task!.id,
    files: [{ repo: repo.slug, file: "selected.txt" }],
  });
  expect(result.status, result.message).toBe(200);
  const row = await stored(result.data.id);
  return { row, body: readBody(row.body), task: task!, repo, workspace: workspace! };
}

async function grade(id: string, runner?: RubricRunner) {
  const [job] = (await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "rubric.grade")))
    .filter((entry) => (entry.payload as { shareId: string }).shareId === id)
    .reverse();
  await ctx.db.transaction((tx) =>
    rubricJobs(runner)["rubric.grade"]!(
      tx,
      {
        accountId: job!.accountId,
        payload: job!.payload as Record<string, unknown>,
      },
      ctx.db,
    ),
  );
  return readBody((await stored(id)).body);
}

it("schedules a durable SHA-bound named check on sharing and charges the project service", async () => {
  const r = await share();
  const pending = rubricOf(r.body);
  expect(pending).toMatchObject({
    status: "pending",
    required: false,
    candidate: r.body.candidate,
    snapshotShas: snapshotShas(r.body),
  });
  expect(Object.values(pending.snapshotShas!)[0]).toMatch(/^[a-f0-9]{40}$/);
  const completed = rubricOf(await grade(r.row.id));
  expect(completed).toMatchObject({ name: "Done when · 2 of 2 met", status: "passed", required: false });
  expect(completed.rubric).toMatchObject({ state: "completed", capUsd: 0.05, costUsd: 0.001 });
  const charges = await ctx.db
    .select()
    .from(schema.memberSpend)
    .where(
      and(
        eq(schema.memberSpend.projectId, r.row.projectId),
        eq(schema.memberSpend.ownerUserId, rubricServiceUserId(r.row.projectId)),
      ),
    );
  expect(charges).toEqual(expect.arrayContaining([expect.objectContaining({ amount: 0.001, workspaceId: null })]));
  const visible = await trpc(ctx.app, sarah, "query", "board.getReview", { shareId: r.row.id });
  expect(visible.data.checks.at(-1)).toMatchObject({
    rubric: { state: "completed" },
    snapshotShas: snapshotShas(r.body),
    outdated: false,
  });
  expect(visible.data.blocked).toBe("");
});

it("sends only shared files, exact-candidate checks, approved summaries and bound screenshots", async () => {
  const r = await share();
  const image = {
    id: "published-shot",
    name: "Shared preview",
    data: "data:image/png;base64,YQ==",
    candidate: r.body.candidate,
    snapshotShas: snapshotShas(r.body),
  };
  r.body.previewScreenshots = [image, { ...image, id: "stale-shot", candidate: "stale" }];
  r.body.checkRuns.push({
    name: "Private prior result",
    status: "passed",
    result: "passed",
    output: privateSecret,
    candidate: "stale",
  });
  await ctx.db.update(schema.sharedChanges).set({ body: r.body }).where(eq(schema.sharedChanges.id, r.row.id));
  await ctx.db.insert(schema.runSummaries).values({
    accountId: r.row.accountId,
    projectId: r.row.projectId,
    ownerUserId: "user_pawel",
    workspaceRevision: 0,
    shareId: r.row.id,
    candidate: r.body.candidate,
    content: { plan: [privateSecret], commands: [], checks: [], cost: null, decisions: [] },
  });
  const runner = vi.fn<RubricRunner>(async (input) => {
    expect(JSON.stringify(input)).not.toContain(privateSecret);
    expect(JSON.stringify(input)).not.toContain("private-secret.txt");
    expect(input.files.map((file) => file.ref)).toEqual(["lumen-web/selected.txt"]);
    expect(input.runSummary).toBeNull();
    expect(input.screenshots.map((shot) => shot.id)).toEqual(["published-shot"]);
    expect(JSON.stringify(rubricMessages(input))).toContain('"type":"image"');
    expect(JSON.stringify(rubricMessages(input))).toContain(image.data);
    return mockRubricGrade(input);
  });
  await grade(r.row.id, runner);
  expect(runner).toHaveBeenCalledOnce();
});

it("retains old snapshot results and schedules a separate grade for a replacement", async () => {
  const r = await share();
  const old = await grade(r.row.id);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      body: {
        ...(r.workspace.body as object),
        rvReplaces: r.row.id,
        files: { [r.repo.slug]: { "selected.txt": "Replacement shared code.\n", "private-secret.txt": privateSecret } },
      },
    })
    .where(eq(schema.agentWorkspaces.id, r.workspace.id));
  const result = await mutate(pawel, "board.shareChanges", {
    workspaceId: r.workspace.id,
    taskId: r.task.id,
    files: [{ repo: r.repo.slug, file: "selected.txt" }],
  });
  expect(result.status, result.message).toBe(200);
  const replacement = await stored(result.data.id);
  expect(replacement.id).not.toBe(r.row.id);
  expect(snapshotShas(readBody(replacement.body))).not.toEqual(snapshotShas(old));
  expect((await stored(r.row.id)).status).toBe("superseded");
  expect(rubricOf(readBody((await stored(r.row.id)).body))).toEqual(rubricOf(old));
  expect(rubricOf(await grade(replacement.id)).rubric?.state).toBe("completed");
});

it("never grades a different SHA set and records failures without exposing provider errors", async () => {
  const r = await share();
  r.body.gitSnapshots![r.repo.slug]!.sha = "f".repeat(40);
  await ctx.db.update(schema.sharedChanges).set({ body: r.body }).where(eq(schema.sharedChanges.id, r.row.id));
  const runner = vi.fn<RubricRunner>();
  const check = rubricOf(await grade(r.row.id, runner));
  expect(runner).not.toHaveBeenCalled();
  expect(check.rubric).toMatchObject({ state: "failed", costUsd: 0 });
  expect(check.output).toContain("exact revisions");
  const next = await share();
  const failed = rubricOf(
    await grade(next.row.id, async () => {
      throw new Error(privateSecret);
    }),
  );
  expect(failed).toMatchObject({ status: "failed", required: false, rubric: { state: "failed" } });
  expect(failed.output).not.toContain(privateSecret);
  const publicReview = await trpc(ctx.app, sarah, "query", "board.getReview", { shareId: next.row.id });
  expect(publicReview.data.blocked).toBe("");
});

it("caps reservations and recorded charges at five cents, including an excessive provider report", async () => {
  const r = await share();
  const completed = rubricOf(
    await grade(r.row.id, async (_input, scope) => {
      expect(await scope.reserve()).toEqual({ ok: true, maxCostUsd: 0.05 });
      expect((await scope.reserve()).ok).toBe(false);
      await scope.record({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0.06 });
      return {};
    }),
  );
  expect(completed.rubric).toMatchObject({ state: "failed", costUsd: 0.05 });
  const scope = rubricSpendScope(
    ctx.db,
    {
      accountId: r.row.accountId,
      projectId: r.row.projectId,
      shareId: r.row.id,
      candidate: r.body.candidate,
      snapshotShas: snapshotShas(r.body),
    },
    completed.rubric!,
    "user_pawel",
  );
  expect((await scope.reserve()).ok).toBe(false);
});

it("restricts re-grading to assignees and project admins, checks revisions and remains idempotent", async () => {
  const r = await share();
  await grade(r.row.id);
  const revision = (await stored(r.row.id)).revision;
  expect((await mutate(sarah, "rubrics.regrade", { shareId: r.row.id, expectedRevision: revision })).status).toBe(404);
  const request = { shareId: r.row.id, expectedRevision: revision, idempotencyKey: key() };
  const first = await trpc(ctx.app, pawel, "mutation", "rubrics.regrade", request);
  expect(first.status, first.message).toBe(200);
  expect((await trpc(ctx.app, pawel, "mutation", "rubrics.regrade", request)).data).toEqual(first.data);
  expect((await mutate(pawel, "rubrics.regrade", { shareId: r.row.id, expectedRevision: revision })).status).toBe(412);
  expect(first.data.checks.at(-1).rubric.state).toBe("pending");
});

it("preserves rubric results when ordinary checks are rerun", async () => {
  const r = await share();
  const original = rubricOf(await grade(r.row.id));
  const row = await stored(r.row.id);
  const queued = await mutate(pawel, "board.runChecks", { shareId: row.id, expectedRevision: row.revision });
  expect(queued.status, queued.message).toBe(200);
  const body = readBody((await stored(row.id)).body);
  await ctx.db.transaction((tx) =>
    boardJobs(publishToMain)["board.checks"]!(tx, {
      accountId: row.accountId,
      payload: { shareId: row.id, candidate: body.candidate, runId: body.checksRunId },
    }),
  );
  expect(rubricOf(readBody((await stored(row.id)).body))).toEqual(original);
});

it("requires rubric results only when repository policy names rubric.grade", async () => {
  const r = await share();
  const check = rubricOf(
    await grade(r.row.id, async (input) => ({
      ...mockRubricGrade(input),
      criteria: input.task.criteria.map((_text, index) => ({
        index,
        verdict: "unclear",
        reason: "No conclusive evidence.",
        evidence: [],
      })),
    })),
  );
  expect(check.status).toBe("neutral");
  await ctx.db
    .update(schema.repositories)
    .set({ settings: { ...(r.repo.settings as object), requiredChecks: ["rubric.grade"] } })
    .where(eq(schema.repositories.id, r.repo.id));
  const review = await trpc(ctx.app, pawel, "query", "board.getReview", { shareId: r.row.id });
  expect(review.data.checks.at(-1).required).toBe(true);
  expect(review.data.blocked).toContain("Required checks must pass");
  await ctx.db
    .update(schema.repositories)
    .set({ settings: r.repo.settings })
    .where(eq(schema.repositories.id, r.repo.id));
});

it("produces deterministic grades and validates criterion coverage and evidence references", async () => {
  const r = await share();
  const input: RubricInputs = await publishedRubricInputs(ctx.db, r.row, r.body);
  const raw = mockRubricGrade(input);
  expect(raw).toEqual(mockRubricGrade(structuredClone(input)));
  expect(validateRubricGrade(raw, input)).toEqual(raw);
  expect(() => validateRubricGrade({ ...raw, criteria: [raw.criteria[0]] }, input)).toThrow("every criterion");
  const invalid = structuredClone(raw);
  invalid.criteria[0]!.evidence = [{ kind: "file", ref: "private-secret.txt" }];
  expect(() => validateRubricGrade(invalid, input)).toThrow("unavailable evidence");
  const check = rubricOf(r.body);
  gradeCheck(
    check,
    {
      ...raw,
      criteria: raw.criteria.map((criterion, index) => ({ ...criterion, verdict: index ? "unclear" : "not_met" })),
    },
    [],
  );
  expect(check.status).toBe("failed");
});

it("recovers a persisted grade after the enclosing job transaction rolls back without paying again", async () => {
  const r = await share();
  const rubric = rubricOf(r.body).rubric!;
  const payload = {
    shareId: r.row.id,
    candidate: r.body.candidate,
    snapshotShas: snapshotShas(r.body),
    runId: rubric.runId,
  };
  const runner = vi.fn<RubricRunner>(async (input, scope) => {
    expect((await scope.reserve()).ok).toBe(true);
    await scope.record({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.003 });
    return mockRubricGrade(input);
  });
  await expect(
    ctx.db.transaction(async (tx) => {
      await rubricJobs(runner)["rubric.grade"]!(tx, { accountId: r.row.accountId, payload }, ctx.db);
      throw new Error("Simulated disconnect before job commit");
    }),
  ).rejects.toThrow("Simulated disconnect");
  expect(rubricOf(readBody((await stored(r.row.id)).body)).rubric?.state).toBe("pending");
  const [allocation] = await ctx.db
    .select()
    .from(schema.rubricGradeRuns)
    .where(eq(schema.rubricGradeRuns.id, rubric.runId));
  expect(allocation).toMatchObject({ status: "succeeded", costUsd: 0.003 });
  const chargesBefore = await ctx.db
    .select()
    .from(schema.memberSpend)
    .where(eq(schema.memberSpend.ownerUserId, rubricServiceUserId(r.row.projectId)));
  const completed = await grade(r.row.id, runner);
  expect(runner).toHaveBeenCalledOnce();
  expect(rubricOf(completed).rubric).toMatchObject({ state: "completed", costUsd: 0.003 });
  const chargesAfter = await ctx.db
    .select()
    .from(schema.memberSpend)
    .where(eq(schema.memberSpend.ownerUserId, rubricServiceUserId(r.row.projectId)));
  expect(chargesAfter).toEqual(chargesBefore);
});

it("never redispatches an interrupted allocation and conservatively settles its capped project charge", async () => {
  const r = await share();
  const rubric = rubricOf(r.body).rubric!;
  const scope = rubricSpendScope(
    ctx.db,
    {
      accountId: r.row.accountId,
      projectId: r.row.projectId,
      shareId: r.row.id,
      candidate: r.body.candidate,
      snapshotShas: snapshotShas(r.body),
    },
    rubric,
    "user_pawel",
  );
  const reservations = await Promise.all([scope.reserve(), scope.reserve()]);
  expect(reservations.filter((reservation) => reservation.ok)).toHaveLength(1);
  const runner = vi.fn<RubricRunner>();
  const completed = rubricOf(await grade(r.row.id, runner));
  expect(runner).not.toHaveBeenCalled();
  expect(completed.rubric).toMatchObject({ state: "failed", costUsd: 0.05 });
  expect(completed.output).toContain("interrupted");
  const [allocation] = await ctx.db
    .select()
    .from(schema.rubricGradeRuns)
    .where(eq(schema.rubricGradeRuns.id, rubric.runId));
  expect(allocation).toMatchObject({ status: "uncertain", costUsd: 0.05 });
});

it("honors organization model policy before reserving or dispatching a grader", async () => {
  const r = await share();
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, r.row.accountId));
  await ctx.db
    .update(schema.accounts)
    .set({
      settings: { ...(account!.settings as object), models: { kindsOff: ["managed", "api"], labsOff: ["deepseek"] } },
    })
    .where(eq(schema.accounts.id, r.row.accountId));
  const runner = vi.fn<RubricRunner>();
  const completed = rubricOf(await grade(r.row.id, runner));
  expect(runner).not.toHaveBeenCalled();
  expect(completed.rubric).toMatchObject({ state: "failed", costUsd: 0 });
  expect(completed.output).toBe("Model blocked by organization policy.");
  await ctx.db
    .update(schema.accounts)
    .set({ settings: account!.settings })
    .where(eq(schema.accounts.id, r.row.accountId));
});

it.each([false, true])(
  "retains accounting liability after usage persistence fails, settlement retry=%s",
  async (retry) => {
    const r = await share();
    const rubric = rubricOf(r.body).rubric!;
    const scope = rubricSpendScope(
      ctx.db,
      {
        accountId: r.row.accountId,
        projectId: r.row.projectId,
        shareId: r.row.id,
        candidate: r.body.candidate,
        snapshotShas: snapshotShas(r.body),
      },
      rubric,
      "user_pawel",
    );
    expect((await scope.reserve()).ok).toBe(true);
    const chargesBefore = await ctx.db
      .select()
      .from(schema.memberSpend)
      .where(eq(schema.memberSpend.ownerUserId, rubricServiceUserId(r.row.projectId)));
    const totalBefore = chargesBefore.reduce((sum, charge) => sum + charge.amount, 0);
    const transaction = vi.spyOn(ctx.db, "transaction").mockRejectedValueOnce(new Error("Usage ledger unavailable"));
    try {
      await expect(scope.record({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.002 })).rejects.toThrow(
        "Usage ledger unavailable",
      );
      if (retry) transaction.mockRejectedValueOnce(new Error("Settlement unavailable"));
      const failure = await scope.finish().then(
        () => null,
        (error: unknown) => String(error),
      );
      expect(failure).toBe(retry ? "Error: Settlement unavailable" : null);
      const [held] = await ctx.db
        .select()
        .from(schema.rubricGradeRuns)
        .where(eq(schema.rubricGradeRuns.id, rubric.runId));
      expect(held).toMatchObject({
        status: retry ? "running" : "uncertain",
        reservedUsd: 0.05,
        costUsd: retry ? 0 : 0.05,
      });
      await scope.finish();
      const [settled] = await ctx.db
        .select()
        .from(schema.rubricGradeRuns)
        .where(eq(schema.rubricGradeRuns.id, rubric.runId));
      expect(settled).toMatchObject({ status: "uncertain", reservedUsd: 0.05, costUsd: 0.05 });
      expect(rubric.costUsd).toBe(0.05);
      await scope.finish();
      const charges = await ctx.db
        .select()
        .from(schema.memberSpend)
        .where(eq(schema.memberSpend.ownerUserId, rubricServiceUserId(r.row.projectId)));
      expect(charges.reduce((sum, charge) => sum + charge.amount, 0) - totalBefore).toBeCloseTo(0.05);
    } finally {
      transaction.mockRestore();
    }
  },
);

it("shows a failed check while retaining the reservation when both accounting and settlement are unavailable", async () => {
  const r = await share();
  const rubric = rubricOf(r.body).rubric!;
  let restore = () => {};
  try {
    const result = rubricOf(
      await grade(r.row.id, async (_input, scope) => {
        expect((await scope.reserve()).ok).toBe(true);
        const transaction = vi
          .spyOn(ctx.db, "transaction")
          .mockRejectedValueOnce(new Error("Usage ledger unavailable"))
          .mockRejectedValueOnce(new Error("Settlement unavailable"));
        restore = () => transaction.mockRestore();
        await scope.record({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.002 });
        throw new Error("Unreachable after failed usage record");
      }),
    );
    expect(result.rubric?.state).toBe("failed");
    expect(result.output).toContain("allowance remains reserved");
    const [held] = await ctx.db
      .select()
      .from(schema.rubricGradeRuns)
      .where(eq(schema.rubricGradeRuns.id, rubric.runId));
    expect(held).toMatchObject({ status: "running", reservedUsd: 0.05, costUsd: 0 });
  } finally {
    restore();
  }
});

it("enforces the requesting member's monthly limit before rubric dispatch", async () => {
  const r = await share();
  const condition = and(
    eq(schema.accountMembers.accountId, r.row.accountId),
    eq(schema.accountMembers.userId, "user_pawel"),
  );
  const [member] = await ctx.db.select().from(schema.accountMembers).where(condition);
  await ctx.db.update(schema.accountMembers).set({ monthlyLimit: 0 }).where(condition);
  try {
    const completed = rubricOf(
      await grade(r.row.id, async (_input, scope) => {
        expect((await scope.reserve()).ok).toBe(false);
        throw new Error("Member limit blocked grading.");
      }),
    );
    expect(completed.rubric).toMatchObject({ state: "failed", costUsd: 0 });
    expect(
      await ctx.db.select().from(schema.rubricGradeRuns).where(eq(schema.rubricGradeRuns.id, completed.rubric!.runId)),
    ).toEqual([]);
  } finally {
    await ctx.db.update(schema.accountMembers).set({ monthlyLimit: member!.monthlyLimit }).where(condition);
  }
});

it("retains a member's charged rubric spend after snapshot deletion", async () => {
  const r = await share();
  const condition = and(
    eq(schema.accountMembers.accountId, r.row.accountId),
    eq(schema.accountMembers.userId, "user_pawel"),
  );
  const [member] = await ctx.db.select().from(schema.accountMembers).where(condition);
  await ctx.db.update(schema.accountMembers).set({ monthlyLimit: 100 }).where(condition);
  try {
    await grade(r.row.id);
    const budgetScope = { accountId: r.row.accountId, projectId: r.row.projectId, ownerUserId: "user_pawel" };
    const before = await ctx.db.transaction((tx) => monthlyBudgetRoom(tx, budgetScope));
    const [charge] = await ctx.db
      .select()
      .from(schema.memberSpend)
      .where(and(eq(schema.memberSpend.projectId, r.row.projectId), eq(schema.memberSpend.budgetUserId, "user_pawel")));
    expect(charge).toBeDefined();
    await ctx.db.delete(schema.sharedChanges).where(eq(schema.sharedChanges.id, r.row.id));
    expect(
      await ctx.db.select().from(schema.rubricGradeRuns).where(eq(schema.rubricGradeRuns.shareId, r.row.id)),
    ).toEqual([]);
    const after = await ctx.db.transaction((tx) => monthlyBudgetRoom(tx, budgetScope));
    expect(after.remaining).toBeCloseTo(before.remaining, 6);
  } finally {
    await ctx.db.update(schema.accountMembers).set({ monthlyLimit: member!.monthlyLimit }).where(condition);
  }
});
