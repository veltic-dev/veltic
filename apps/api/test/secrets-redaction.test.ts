import { encryptSecret, schema } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Draft } from "../../../packages/agents/src/store.ts";
import { PiRun } from "../../../packages/agents/src/live/pi-run.ts";
import { runTool } from "../../../packages/agents/src/live/tools.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
const appValue = "postgres://localhost/redaction-private-value";
const brokerValue = "sk_test_redaction-broker-private-value";
const values = [appValue, brokerValue];
const raw = values.join(" ");

beforeAll(async () => {
  ctx = await startApp();
  const sarah = await signIn(ctx.app, "sarah");
  pawel = await signIn(ctx.app, "pawel");
  ids = await loadIds(ctx.app, pawel, sarah);
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  for (const [name, value, mode] of [
    ["DATABASE_URL", appValue, "app"],
    ["STRIPE_KEY", brokerValue, "brokered"],
  ] as const) {
    const id = randomUUID();
    await ctx.db.insert(schema.secrets).values({
      id,
      accountId: row!.accountId,
      projectId: row!.projectId,
      ownerUserId: row!.ownerUserId,
      scope: "personal",
      name,
      mode,
      hosts: mode === "brokered" ? ["api.stripe.com"] : [],
      ...encryptSecret(value, { accountId: row!.accountId, id }),
      createdBy: row!.ownerUserId,
      updatedBy: row!.ownerUserId,
    });
  }
});
afterAll(() => ctx?.stop());

async function workspace() {
  return (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen)))[0]!;
}
function expectRedacted(value: unknown) {
  const json = JSON.stringify(value);
  for (const secret of values) expect(json).not.toContain(secret);
  expect(json).toContain("[secret:DATABASE_URL]");
  expect(json).toContain("[secret:STRIPE_KEY]");
}

describe("sandbox output redaction", () => {
  it("runs a command that prints secrets and redacts events, nested tool data, terminals, files and checkpoints before committing", async () => {
    const fake = { exec: vi.fn<Agentd["exec"]>(async () => ({ code: 0, stdout: raw, stderr: raw, timedOut: false })) };
    const result = await runTool(
      fake as unknown as Agentd,
      {
        id: "print-secret",
        type: "function",
        function: {
          name: "run",
          arguments: JSON.stringify({
            command: "printenv DATABASE_URL STRIPE_KEY",
            description: "Check credential redaction",
          }),
        },
      },
      ["lumen-web"],
    );
    expect(fake.exec).toHaveBeenCalledOnce();
    const row = await workspace();
    const draft = new Draft(row);
    draft.event(result.result, "command", { tool: { output: result.result }, [appValue]: brokerValue });
    draft.body.files["lumen-web"] = { "config.ts": raw };
    draft.body.terminals.push({
      id: "redaction-test",
      name: "Output",
      repo: "lumen-web",
      command: "printenv",
      status: "done",
      lines: [raw],
    });
    draft.body.checkpoints = [
      {
        id: "redaction-checkpoint",
        label: raw,
        time: "now",
        files: { "lumen-web": { "config.ts": raw } },
        baseSha: {},
        product: null,
        appData: {},
      },
    ];
    draft.body.live = { turn: "idle", steps: 0, draft: raw, error: raw };
    await ctx.db.transaction((tx) => draft.commit(tx));
    expectRedacted((await workspace()).body);
    const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, row.id));
    expectRedacted(events.at(-1));
  });

  it("redacts pi session tool results, draft streaming, file reads and recorded decisions", async () => {
    const row = await workspace();
    await ctx.db
      .insert(schema.agentTranscripts)
      .values({
        accountId: row.accountId,
        workspaceId: row.id,
        ownerUserId: row.ownerUserId,
        base: {},
        messages: [],
      })
      .onConflictDoNothing();
    const run = new PiRun(
      { db: ctx.db, secret: "redaction-test", gatewayUrl: "http://gateway.invalid", log: () => {} },
      row,
      {} as Agentd,
    );
    Object.assign(run, {
      session: {
        sessionManager: {
          getHeader: () => undefined,
          getEntries: () => [
            {
              type: "message",
              message: { role: "toolResult", content: [{ type: "text", text: raw }], details: { content: raw } },
            },
          ],
        },
      },
      draft: raw,
    });
    const internal = run as unknown as {
      persist(): Promise<void>;
      saveDraft(): Promise<void>;
      host(): { recordDecision(title: string, body: string): Promise<void> };
    };
    await internal.persist();
    await internal.saveDraft();
    await internal.host().recordDecision(raw, raw);
    const transcripts = await ctx.db
      .select()
      .from(schema.agentTranscripts)
      .where(eq(schema.agentTranscripts.workspaceId, row.id));
    expect(transcripts).toHaveLength(1);
    const notes = await ctx.db
      .select()
      .from(schema.agentNotes)
      .where(eq(schema.agentNotes.ownerUserId, row.ownerUserId));
    expectRedacted(transcripts);
    expectRedacted(notes);
    expectRedacted((await workspace()).body);
  });

  it("redacts legacy file and event reads on both transports", async () => {
    const row = await workspace();
    const body = structuredClone(row.body as WorkspaceBody);
    body.files["lumen-web"] = { "legacy.ts": raw };
    await ctx.db.update(schema.agentWorkspaces).set({ body }).where(eq(schema.agentWorkspaces.id, row.id));
    const input = { workspaceId: row.id };
    const reads = [
      await trpc(ctx.app, pawel, "query", "agents.get", input),
      await trpc(ctx.app, pawel, "query", "agents.changes", input),
      await trpc(ctx.app, pawel, "query", "agents.events", { ...input, after: 0 }),
      await v1(ctx.app, pawel, "GET", `/v1/workspaces/${row.id}`),
    ];
    expect(reads.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    for (const read of reads) expectRedacted(read);
  });

  it("refuses to publish a selected diff containing an app secret before creating a shared snapshot", async () => {
    const row = await workspace();
    for (const content of [appValue, "[secret:DATABASE_URL]"]) {
      const body = structuredClone(row.body as WorkspaceBody);
      body.files["lumen-web"] = { "unsafe.ts": content };
      await ctx.db.update(schema.agentWorkspaces).set({ body }).where(eq(schema.agentWorkspaces.id, row.id));
      const result = await trpc(ctx.app, pawel, "mutation", "board.shareChanges", {
        workspaceId: row.id,
        taskId: ids.lum24,
        files: [{ repo: "lumen-web", file: "unsafe.ts" }],
        idempotencyKey: key(),
      });
      expect(result.code).toBe("BAD_REQUEST");
      expect(result.message).toContain("lumen-web/unsafe.ts");
      expect(result.message).toContain("DATABASE_URL");
      expect(result.message).not.toContain(appValue);
    }
    expect(
      await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.sourceWorkspaceId, row.id)),
    ).toHaveLength(0);
  });
});

it("keeps encrypted delivery history for delayed output after rotation and deletion", async () => {
  const { recordDeliveredSecrets, resolveRedactionSecrets, resolveSecrets } = await import("@veltic/db");
  const row = await workspace();
  const delivered = await resolveSecrets(ctx.db, { ...row, workspaceId: row.id });
  await recordDeliveredSecrets(ctx.db, row, delivered);
  await recordDeliveredSecrets(ctx.db, row, delivered);
  const [transcript] = await ctx.db
    .select()
    .from(schema.agentTranscripts)
    .where(eq(schema.agentTranscripts.workspaceId, row.id));
  const history = transcript!.secretHistory as Array<{ name: string; ciphertext: string; id: string }>;
  expect(history).toHaveLength(2);
  for (const value of values) expect(JSON.stringify(history)).not.toContain(value);
  const app = delivered.find((secret) => secret.mode === "app")!;
  await ctx.db
    .update(schema.secrets)
    .set({ ...encryptSecret("rotated-fixture-value", app), revision: app.revision + 1 })
    .where(eq(schema.secrets.id, app.id));
  expect(
    (await resolveRedactionSecrets(ctx.db, { ...row, workspaceId: row.id })).map((secret) => secret.value),
  ).toContain(appValue);
  await ctx.db.delete(schema.secrets).where(eq(schema.secrets.accountId, row.accountId));
  const recovered = await resolveRedactionSecrets(ctx.db, { ...row, workspaceId: row.id });
  expect(recovered.map((secret) => secret.value)).toEqual(expect.arrayContaining(values));
  const draft = new Draft(await workspace());
  draft.event(raw, "command", { delayed: raw });
  draft.body.terminals.push({
    id: "delayed-output",
    name: "Delayed",
    repo: "lumen-web",
    command: "old-process",
    status: "done",
    lines: [raw],
  });
  await ctx.db.transaction((tx) => draft.commit(tx));
  expectRedacted((await workspace()).body);
  const response = await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: row.id });
  expectRedacted(response.data);
  expect(JSON.stringify(response)).not.toContain("ciphertext");
  for (const entry of history) expect(JSON.stringify(response)).not.toContain(entry.ciphertext);
});
