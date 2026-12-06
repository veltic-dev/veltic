import { schema } from "@veltic/db";
import { secretQuestionData, secretQuestionText, type SecretRequest, type WorkspaceBody } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(async () => ctx?.stop());

async function requestSecret(request: SecretRequest | SecretRequest[], host = false, workspaceId?: string) {
  const [row] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, workspaceId ?? ids.pawelFerryman));
  const [last] = await ctx.db
    .select({ seq: sql<number>`coalesce(max(${schema.agentEvents.seq}), 0)` })
    .from(schema.agentEvents)
    .where(eq(schema.agentEvents.workspaceId, row!.id));
  const seq = Number(last!.seq) + 1;
  const question = secretQuestionText(request);
  await ctx.db.insert(schema.agentEvents).values({
    accountId: row!.accountId,
    workspaceId: row!.id,
    ownerUserId: row!.ownerUserId,
    seq,
    kind: "question",
    text: question,
    data: secretQuestionData(request, row!.id, seq),
  });
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status: "waiting",
      body: {
        ...(row!.body as WorkspaceBody),
        engine: "live",
        question,
        live: { turn: "idle", steps: 0 },
        computeTarget: host ? { kind: "host", id: "test-device" } : { kind: "cloud", id: "managed" },
      },
    })
    .where(eq(schema.agentWorkspaces.id, row!.id));
  return { questionId: `${row!.id}:${seq}`, expectedRevision: seq };
}

describe("secure secret questions", () => {
  it("declines a request without storing a value and refuses another developer", async () => {
    const request = { name: "DECLINED_SECRET", why: "Optional integration", hosts: ["api.example.com"] };
    const question = await requestSecret(request);
    const input = { ...question, skip: true, idempotencyKey: key() };
    expect((await trpc(ctx.app, sarah, "mutation", "secrets.answer", input)).code).toBe("NOT_FOUND");
    const result = await trpc(ctx.app, pawel, "mutation", "secrets.answer", input);
    expect(result.status, result.message).toBe(200);
    expect(result.data.message).toMatch(/^Skipped keys and network access\..* continues without DECLINED_SECRET\.$/);
    const workspace = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: ids.pawelFerryman });
    expect(workspace.data.body.answered[String(question.expectedRevision)]).toBe(result.data.message);
    const metadata = await trpc(ctx.app, pawel, "query", "secrets.list", { projectId: ids.ferryman });
    expect(metadata.data.some((item: { name: string }) => item.name === request.name)).toBe(false);
  });
  it("requires a stored effective secret and resumes with metadata only", async () => {
    const request = { name: "BRAVE_REQUEST_TEST_KEY", why: "Search for sources", hosts: ["api.search.brave.com"] };
    const question = await requestSecret(request);
    const send = (who: Session, input = question) =>
      trpc(ctx.app, who, "mutation", "secrets.answer", { ...input, idempotencyKey: key() });
    expect((await send(pawel)).code).toBe("BAD_REQUEST");
    expect((await send(sarah)).code).toBe("NOT_FOUND");
    expect((await send(pawel, { ...question, expectedRevision: question.expectedRevision + 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    const generic = await trpc(ctx.app, pawel, "mutation", "agents.answer", {
      workspaceId: ids.pawelFerryman,
      seq: question.expectedRevision,
      answer: "Please continue",
      idempotencyKey: key(),
    });
    expect(generic.code).toBe("BAD_REQUEST");
    const value = "request-secret-test-value-123456789";
    const saved = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      scope: "personal",
      projectId: ids.ferryman,
      name: request.name,
      mode: "brokered",
      hosts: request.hosts,
      value,
      idempotencyKey: key(),
    });
    expect(saved.status, saved.message).toBe(200);
    const answered = await send(pawel);
    expect(answered.status, answered.message).toBe(200);
    expect(answered.data).toMatchObject({
      questionId: question.questionId,
      workspaceId: ids.pawelFerryman,
      message: `Added ${request.name} · api.search.brave.com allowed`,
    });
    expect((await send(pawel)).code).toBe("PRECONDITION_FAILED");
    const events = await ctx.db
      .select()
      .from(schema.agentEvents)
      .where(eq(schema.agentEvents.workspaceId, ids.pawelFerryman));
    const workspace = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: ids.pawelFerryman });
    const operations = await ctx.db.select().from(schema.operations).where(eq(schema.operations.name, "secrets.set"));
    for (const output of [saved, answered, events, workspace, operations]) {
      expect(JSON.stringify(output)).not.toContain(value);
      expect(JSON.stringify(output)).not.toContain("ciphertext");
    }
    expect(workspace.data.status).toBe("running");
    expect(workspace.data.body.answered[String(question.expectedRevision)]).toBe(answered.data.message);
  });

  it("supports /v1 confirmation and refuses brokered values on Host devices", async () => {
    const request = { name: "HOST_REQUEST_TEST_KEY", why: "Run the app", hosts: ["api.example.com"] };
    const question = await requestSecret(request, true);
    const saved = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      scope: "personal",
      name: request.name,
      mode: "brokered",
      hosts: request.hosts,
      value: "host-secret-test-value-123456",
      idempotencyKey: key(),
    });
    expect(saved.status, saved.message).toBe(200);
    const blocked = await v1(ctx.app, pawel, "POST", "/v1/secrets/questions/answer", {
      body: { questionId: question.questionId },
      headers: { "idempotency-key": key(), "if-match": String(question.expectedRevision) },
    });
    expect(blocked.status).toBe(400);
    expect(JSON.stringify(blocked.body)).toContain("unavailable on this device");
    const updated = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      scope: "personal",
      name: request.name,
      mode: "app",
      hosts: [],
      expectedRevision: saved.data.revision,
      idempotencyKey: key(),
    });
    expect(updated.status, updated.message).toBe(200);
    const answered = await v1(ctx.app, pawel, "POST", "/v1/secrets/questions/answer", {
      body: { questionId: question.questionId },
      headers: { "idempotency-key": key(), "if-match": String(question.expectedRevision) },
    });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(JSON.stringify(answered.body)).toContain("visible to the app");
    const events = await ctx.db
      .select()
      .from(schema.agentEvents)
      .where(
        and(
          eq(schema.agentEvents.workspaceId, ids.pawelFerryman),
          eq(schema.agentEvents.seq, question.expectedRevision + 1),
        ),
      );
    expect(JSON.stringify(events)).not.toContain("host-secret-test-value-123456");
  });
});

describe("atomic multi-key answers", () => {
  it("saves all provided rows, resumes once, and keeps values out of every persisted event and ledger", async () => {
    const requests = [
      {
        name: "BATCH_PROVIDER_KEY",
        why: "Read account data",
        hosts: ["api.batch.example"],
        foundIn: [{ path: ".env.example", line: 4 }],
      },
      { name: "NEXT_PUBLIC_BATCH_URL", why: "Find the app backend", foundIn: [{ path: ".env.example", line: 5 }] },
      { name: "BATCH_OPTIONAL_KEY", why: "Enable analytics", optional: true },
    ];
    const question = await requestSecret(requests);
    const values = ["multi-provider-value-1478930", "https://batch-backend.example/unique-safe-fixture"];
    const input = {
      ...question,
      scope: "personal",
      projectId: ids.ferryman,
      items: [
        { name: requests[0]!.name, value: values[0], mode: "brokered", hosts: ["api.batch.example"] },
        { name: requests[1]!.name, value: values[1], mode: "app", hosts: [] },
      ],
      idempotencyKey: key(),
    };
    const first = await trpc(ctx.app, pawel, "mutation", "secrets.answer", input);
    expect(first.status, first.message).toBe(200);
    expect((await trpc(ctx.app, pawel, "mutation", "secrets.answer", input)).data).toEqual(first.data);
    const workspace = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: ids.pawelFerryman });
    expect(workspace.data.status).toBe("running");
    expect(workspace.data.body.live.turn).toBe("pending");
    expect(workspace.data.body.keysSkipped).toEqual([expect.objectContaining(requests[2]!)]);
    const events = await ctx.db.select().from(schema.agentEvents);
    const answers = events.filter(
      (event) =>
        event.workspaceId === ids.pawelFerryman &&
        (event.data as Record<string, unknown>).answers === question.expectedRevision,
    );
    expect(answers).toHaveLength(1);
    expect(answers[0]!.data).toMatchObject({
      secretAnswers: [
        { name: requests[0]!.name, mode: "brokered", hosts: ["api.batch.example"] },
        { name: requests[1]!.name, mode: "app", hosts: [] },
      ],
    });
    const operations = await ctx.db.select().from(schema.operations);
    const otherPersistedOutputs = await Promise.all([
      ctx.db.select().from(schema.taskEvents),
      ctx.db.select().from(schema.realtimeEvents),
      ctx.db.select().from(schema.realtimePending),
      ctx.db.select().from(schema.deskDeliveries),
      ctx.db.select().from(schema.deskInbox),
      ctx.db.select().from(schema.emailOutbox),
      ctx.db.select().from(schema.jobs),
    ]);
    for (const output of [first, workspace, events, operations, ...otherPersistedOutputs]) {
      const serialized = JSON.stringify(output, (_key, value) =>
        typeof value === "bigint" ? value.toString() : value,
      );
      for (const value of values) expect(serialized).not.toContain(value);
      expect(serialized).not.toContain("ciphertext");
    }
    const op = operations.find((operation) => operation.idempotencyKey === input.idempotencyKey)!;
    expect(op.scope).toBe("owner");
    expect(op.result).toEqual(first.data);
  });

  it("rolls back every value and the answer on stale item revisions or a stale question", async () => {
    const question = await requestSecret([
      { name: "ATOMIC_A_KEY", why: "Run the API" },
      { name: "ATOMIC_Z_KEY", why: "Run the worker" },
    ]);
    const saved = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      name: "ATOMIC_Z_KEY",
      value: "existing-atomic-fixture",
      mode: "app",
      hosts: [],
      scope: "personal",
      projectId: ids.ferryman,
      idempotencyKey: key(),
    });
    expect(saved.status, saved.message).toBe(200);
    const input = {
      ...question,
      scope: "personal",
      projectId: ids.ferryman,
      items: [
        { name: "ATOMIC_A_KEY", value: "new-atomic-fixture", mode: "app", hosts: [] },
        { name: "ATOMIC_Z_KEY", value: "replacement-atomic-fixture", mode: "app", hosts: [], expectedRevision: 99 },
      ],
      idempotencyKey: key(),
    };
    const stale = await trpc(ctx.app, pawel, "mutation", "secrets.answer", input);
    expect(stale.code).toBe("PRECONDITION_FAILED");
    expect(await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, "ATOMIC_A_KEY"))).toHaveLength(0);
    const workspace = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: ids.pawelFerryman });
    expect(workspace.data.status).toBe("waiting");
    expect(workspace.data.body.answered?.[String(question.expectedRevision)]).toBeUndefined();
    await ctx.db
      .update(schema.agentEvents)
      .set({
        data: {
          ...secretQuestionData(
            [{ name: "ATOMIC_A_KEY", why: "Changed repository requirement" }],
            ids.pawelFerryman,
            question.expectedRevision,
          ),
          requestRevision: question.expectedRevision + 1,
        },
      })
      .where(
        and(
          eq(schema.agentEvents.workspaceId, ids.pawelFerryman),
          eq(schema.agentEvents.seq, question.expectedRevision),
        ),
      );
    expect(
      (
        await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
          ...input,
          items: [input.items[0]],
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("PRECONDITION_FAILED");
    expect(await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, "ATOMIC_A_KEY"))).toHaveLength(0);
  });

  it("resumes after a partial save or skip and supports finishing from the quiet reminder", async () => {
    const requests = [
      { name: "PARTIAL_A_KEY", why: "Run account sync" },
      { name: "PARTIAL_B_KEY", why: "Run reports" },
    ];
    const question = await requestSecret(requests);
    const first = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
      ...question,
      items: [{ name: requests[0]!.name, value: "partial-a-fixture", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    });
    expect(first.status, first.message).toBe(200);
    expect(first.data.message).toContain("continues without PARTIAL_B_KEY");
    expect(
      (
        await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
          ...question,
          items: [{ name: requests[1]!.name, value: "partial-b-fixture", mode: "app", hosts: [] }],
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("PRECONDITION_FAILED");
    const finished = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
      ...question,
      expectedRevision: question.expectedRevision + 1,
      items: [{ name: requests[1]!.name, value: "partial-b-fixture", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    });
    expect(finished.status, finished.message).toBe(200);
    let workspace = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: ids.pawelFerryman });
    expect(workspace.data.body.keysSkipped).toBeUndefined();
    const skippedQuestion = await requestSecret([
      { name: "SKIP_ALL_A_KEY", why: "Optional search" },
      { name: "SKIP_ALL_B_KEY", why: "Optional billing" },
    ]);
    const skipped = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
      ...skippedQuestion,
      skip: true,
      idempotencyKey: key(),
    });
    expect(skipped.status, skipped.message).toBe(200);
    workspace = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: ids.pawelFerryman });
    expect(workspace.data.status).toBe("running");
    expect(workspace.data.body.keysSkipped.map((request: SecretRequest) => request.name)).toEqual([
      "SKIP_ALL_A_KEY",
      "SKIP_ALL_B_KEY",
    ]);
    const addedAfterSkip = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
      ...skippedQuestion,
      expectedRevision: skippedQuestion.expectedRevision + 1,
      items: [{ name: "SKIP_ALL_A_KEY", value: "after-skip-fixture", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    });
    expect(addedAfterSkip.status, addedAfterSkip.message).toBe(200);
  });

  it("enforces project-admin saves and keeps project-scoped answers private", async () => {
    const memberQuestion = await requestSecret(
      [{ name: "MEMBER_PROJECT_KEY", why: "Run the API" }],
      false,
      ids.sarahLumen,
    );
    const memberInput = {
      ...memberQuestion,
      scope: "project",
      projectId: ids.lumen,
      items: [{ name: "MEMBER_PROJECT_KEY", value: "member-permission-fixture", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    };
    expect((await trpc(ctx.app, sarah, "mutation", "secrets.answer", memberInput)).code).toBe("NOT_FOUND");
    const personal = await trpc(ctx.app, sarah, "mutation", "secrets.answer", {
      ...memberInput,
      scope: "personal",
      idempotencyKey: key(),
    });
    expect(personal.status, personal.message).toBe(200);
    const question = await requestSecret([
      { name: "SHARED_BATCH_A_KEY", why: "Run the API" },
      { name: "SHARED_BATCH_B_KEY", why: "Run the worker" },
    ]);
    const input = {
      ...question,
      scope: "project",
      projectId: ids.ferryman,
      items: [{ name: "SHARED_BATCH_A_KEY", value: "shared-a-fixture", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    };
    expect((await trpc(ctx.app, sarah, "mutation", "secrets.answer", input)).code).toBe("NOT_FOUND");
    expect(
      (
        await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
          ...input,
          projectId: ids.lumen,
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("NOT_FOUND");
    const saved = await trpc(ctx.app, pawel, "mutation", "secrets.answer", input);
    expect(saved.status, saved.message).toBe(200);
    const [operation] = await ctx.db
      .select()
      .from(schema.operations)
      .where(eq(schema.operations.idempotencyKey, input.idempotencyKey));
    expect(operation?.scope).toBe("owner");
  });
});

describe("keys alongside other agent work", () => {
  it.each(["save", "skip"] as const)(
    "resolves a keys request on %s while preserving a newer ordinary question",
    async (action) => {
      const name = action === "save" ? "CONCURRENT_SAVE_KEY" : "CONCURRENT_SKIP_KEY";
      const question = await requestSecret([{ name, why: "Enable the integration" }]);
      const [workspace] = await ctx.db
        .select()
        .from(schema.agentWorkspaces)
        .where(eq(schema.agentWorkspaces.id, ids.pawelFerryman));
      const otherSeq = question.expectedRevision + 1;
      const otherQuestion = "Which database should the app use?";
      await ctx.db.insert(schema.agentEvents).values({
        accountId: workspace!.accountId,
        workspaceId: workspace!.id,
        ownerUserId: workspace!.ownerUserId,
        seq: otherSeq,
        kind: "question",
        text: otherQuestion,
        data: { options: ["SQLite", "Postgres"], live: true },
      });
      await ctx.db
        .update(schema.agentWorkspaces)
        .set({ body: { ...(workspace!.body as WorkspaceBody), question: otherQuestion } })
        .where(eq(schema.agentWorkspaces.id, workspace!.id));
      const result = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
        ...question,
        ...(action === "save"
          ? { items: [{ name, value: "concurrent-key-fixture", mode: "app", hosts: [] }] }
          : { skip: true }),
        idempotencyKey: key(),
      });
      expect(result.status, result.message).toBe(200);
      const after = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: workspace!.id });
      expect(after.data.body.answered[String(question.expectedRevision)]).toBe(result.data.message);
      expect(after.data.body.answered[String(otherSeq)]).toBeUndefined();
      expect(after.data.body.question).toBe(otherQuestion);
      expect(after.data.status).toBe("waiting");
      expect(after.data.body.live.turn).toBe("idle");
      const answered = await trpc(ctx.app, pawel, "mutation", "agents.answer", {
        workspaceId: workspace!.id,
        seq: otherSeq,
        answer: "SQLite",
        idempotencyKey: key(),
      });
      expect(answered.status, answered.message).toBe(200);
      expect(answered.data.status).toBe("running");
      expect(answered.data.body.answered[String(otherSeq)]).toBe("SQLite");
      expect(answered.data.body.question).not.toBe(otherQuestion);
    },
  );

  it("queues a metadata-only answer while installation is still running without interrupting that work", async () => {
    const question = await requestSecret([{ name: "ACTIVE_RUN_KEY", why: "Start the app after installation" }]);
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelFerryman));
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({
        status: "running",
        body: {
          ...(workspace!.body as WorkspaceBody),
          progress: "Installing dependencies",
          generation: 17,
          live: { turn: "pending", steps: 2 },
        },
      })
      .where(eq(schema.agentWorkspaces.id, workspace!.id));
    const result = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
      ...question,
      items: [{ name: "ACTIVE_RUN_KEY", value: "active-run-key-fixture", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    });
    expect(result.status, result.message).toBe(200);
    const after = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: workspace!.id });
    expect(after.data.status).toBe("running");
    expect(after.data.body.progress).toBe("Installing dependencies");
    expect(after.data.body.generation).toBe(17);
    expect(after.data.body.live.turn).toBe("pending");
    const events = await ctx.db
      .select()
      .from(schema.agentEvents)
      .where(eq(schema.agentEvents.workspaceId, workspace!.id));
    expect(
      events.filter((event) => (event.data as Record<string, unknown>).answers === question.expectedRevision),
    ).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("active-run-key-fixture");
  });

  it("rejects an old skipped request after a newer keys question replaces it", async () => {
    const old = await requestSecret([{ name: "OLDER_SKIPPED_KEY", why: "Old integration" }]);
    expect(
      (await trpc(ctx.app, pawel, "mutation", "secrets.answer", { ...old, skip: true, idempotencyKey: key() })).status,
    ).toBe(200);
    const newer = await requestSecret([{ name: "NEWER_REQUIRED_KEY", why: "New integration" }]);
    const result = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
      ...old,
      expectedRevision: old.expectedRevision + 1,
      items: [{ name: "OLDER_SKIPPED_KEY", value: "stale-skipped-key-fixture", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    });
    expect(result.code).toBe("PRECONDITION_FAILED");
    const after = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: ids.pawelFerryman });
    expect(after.data.body.answered?.[String(newer.expectedRevision)]).toBeUndefined();
    expect(await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, "OLDER_SKIPPED_KEY"))).toHaveLength(
      0,
    );
  });
});

it("saves from two workspaces and Settings concurrently without reversing workspace locks", async () => {
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelFerryman));
  const secondId = randomUUID();
  await ctx.db.insert(schema.agentWorkspaces).values({
    ...workspace!,
    id: secondId,
    slug: `keys-concurrency-${secondId}`,
    taskId: null,
    name: "Parallel setup",
    body: { ...(workspace!.body as WorkspaceBody), answered: {} },
  });
  const first = await requestSecret([{ name: "CONCURRENT_FIRST_KEY", why: "Run the first app" }]);
  const second = await requestSecret([{ name: "CONCURRENT_SECOND_KEY", why: "Run the second app" }], false, secondId);
  const answer = (question: typeof first, name: string) =>
    trpc(ctx.app, pawel, "mutation", "secrets.answer", {
      ...question,
      items: [{ name, value: "concurrent-save-fixture", mode: "app", hosts: [] }],
      idempotencyKey: key(),
    });
  const results = await Promise.all([
    answer(first, "CONCURRENT_FIRST_KEY"),
    answer(second, "CONCURRENT_SECOND_KEY"),
    trpc(ctx.app, pawel, "mutation", "secrets.set", {
      scope: "personal",
      projectId: ids.ferryman,
      name: "CONCURRENT_SETTINGS_KEY",
      value: "concurrent-settings-fixture",
      mode: "app",
      hosts: [],
      idempotencyKey: key(),
    }),
  ]);
  for (const result of results) expect(result.status, result.message).toBe(200);
  const secrets = await trpc(ctx.app, pawel, "query", "secrets.list", { workspaceId: workspace!.id });
  expect(secrets.data).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "CONCURRENT_FIRST_KEY" }),
      expect.objectContaining({ name: "CONCURRENT_SECOND_KEY" }),
      expect.objectContaining({ name: "CONCURRENT_SETTINGS_KEY" }),
    ]),
  );
});

it("inherits a requested file destination, saves metadata only and keeps the secret owner-only", async () => {
  const [repository] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, ids.ferryman));
  const delivery = { repo: repository!.slug, path: "mockups/service-key.txt" };
  const request = { name: "FILE_DELIVERY_KEY", why: "Start the mockup AI server", mode: "app" as const, delivery };
  const question = await requestSecret(request);
  const value = "fixture-file-credential-content";
  const input = {
    ...question,
    items: [{ name: request.name, value, mode: "app", hosts: [] }],
    idempotencyKey: key(),
  };
  const answer = await trpc(ctx.app, pawel, "mutation", "secrets.answer", input);
  expect(answer.status, answer.message).toBe(200);
  const metadata = await trpc(ctx.app, pawel, "query", "secrets.list", { projectId: ids.ferryman });
  expect(metadata.data).toEqual(expect.arrayContaining([expect.objectContaining({ name: request.name, delivery })]));
  const [secret] = await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, request.name));
  expect(secret?.delivery).toEqual(delivery);
  expect(secret?.ciphertext).not.toContain(value);
  expect(JSON.stringify(answer)).not.toContain(value);
  expect(JSON.stringify(metadata)).not.toContain(value);
  const forbidden = await trpc(ctx.app, sarah, "query", "secrets.list", { workspaceId: ids.pawelFerryman });
  expect(forbidden.code).toBe("NOT_FOUND");
  for (const destination of [
    { repo: "missing-repository", path: "service-key.txt" },
    { repo: repository!.slug, path: ".env.local" },
  ]) {
    const result = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      scope: "personal",
      projectId: ids.ferryman,
      name: "INVALID_FILE_DESTINATION",
      value,
      mode: "app",
      hosts: [],
      delivery: destination,
      idempotencyKey: key(),
    });
    expect(result.code).toBe("BAD_REQUEST");
  }
});
