import { chat, EventType, type StreamChunk } from "@tanstack/ai";
import { fakeText } from "@tanstack/ai/testing";
import { liveMode } from "@veltic/agents";
import { requireProjectMember, requireProjectModel, schema } from "@veltic/db";
import { gatewayConfigured, missingGatewayKey, velticText, type GatewayLog } from "@veltic/gateway";
import { internalModelKey } from "../../internal-model-key.ts";
import { modelAllowed, modelBackup, type AskInput, type AskRef, type AskReply, type ModelPolicy } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { OpCtx } from "../../op.ts";
import { askData, type AskData } from "./data.ts";
import { classify, write } from "./live.ts";
import { reply } from "./reply.ts";
import { askSpendScope } from "./spend.ts";
import { tracePersonalSpendScope } from "../../telemetry.ts";
import { parse } from "./understand.ts";

const TOKEN = /\[(agent|task|project):([A-Za-z0-9_-]+)\]/g;

export function refsFor(text: string, data: AskData) {
  const refs: Record<string, AskRef> = {};
  for (const [token, kind, key] of text.matchAll(TOKEN)) {
    if (kind === "agent") {
      const a = data.agents.find((x) => x.alias === key);
      if (a)
        refs[token] = {
          kind,
          id: a.id,
          label: a.name,
          status: a.question ? "waiting" : a.status,
          projectId: a.projectId,
          key: null,
        };
    } else if (kind === "task") {
      const task = data.tasks.find((x) => x.key.toUpperCase() === key!.toUpperCase());
      if (task)
        refs[token] = {
          kind,
          id: task.id,
          label: task.title,
          status: task.status,
          projectId: task.projectId,
          key: task.key,
        };
    } else {
      const p = data.projects.find((x) => x.alias === key);
      if (p) refs[token] = { kind: "project", id: p.id, label: p.name, status: null, projectId: p.id, key: null };
    }
  }
  return refs;
}

async function backupFor(ctx: OpCtx, projectId: string | null) {
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, ctx.accountId));
  const settings = account?.settings as { modelBackup?: unknown; models?: ModelPolicy } | undefined;
  const backup = modelBackup.safeParse(settings?.modelBackup);
  if (!backup.success || !backup.data.enabled || !modelAllowed("veltic", backup.data.model, settings?.models)) return;
  if (projectId) {
    try {
      await requireProjectModel(ctx.db, ctx, projectId, "veltic", backup.data.model);
    } catch {
      return;
    }
  }
  return backup.data.model;
}

/* Hold incomplete tokens until their closing bracket. Stream readable names, then let the
   final payload replace them with the same authorized links the operation always returned. */
function visibleText(text: string, data: AskData, partial: boolean) {
  const source = partial ? text.replace(/\[[^\]\n]*$/, "") : text;
  const refs = refsFor(source, data);
  return source.replace(TOKEN, (token: string, _kind: string, key: string) => refs[token]?.label ?? key);
}

export interface AskTurnOptions {
  threadId: string;
  runId?: string;
  abortController?: AbortController;
  log?: (record: GatewayLog) => void;
  revalidate?: () => Promise<void>;
  onFirstText?: (milliseconds: number) => void;
}

export async function* askTurn(ctx: OpCtx, input: AskInput, opts: AskTurnOptions): AsyncGenerator<StreamChunk> {
  const started = performance.now();
  const { threadId } = opts;
  const runId = opts.runId ?? randomUUID();
  const abortController = opts.abortController ?? new AbortController();
  const signal = abortController.signal;
  yield { type: EventType.RUN_STARTED, threadId, runId };
  if (input.projectId) await requireProjectMember(ctx.db, ctx, input.projectId);
  const data = await askData(ctx);
  let checked = performance.now();
  const check = async (force = false) => {
    signal.throwIfAborted();
    if (!force && performance.now() - checked < 1000) return;
    await opts.revalidate?.();
    for (const project of data.projects) await requireProjectMember(ctx.db, ctx, project.id);
    checked = performance.now();
    signal.throwIfAborted();
  };
  const scope = input.projectId;
  const live = liveMode();
  const credential = live
    ? await internalModelKey(ctx.db, { accountId: ctx.accountId, ownerUserId: ctx.userId })
    : undefined;
  if (live && !credential && !gatewayConfigured()) throw new Error(missingGatewayKey);
  // The Fireworks backup model never serves another provider's key.
  const backup = async () =>
    live && (credential?.provider ?? "fireworks") === "fireworks" ? await backupFor(ctx, projectForCall()) : undefined;
  let parsed = parse(input.question, data, scope);
  const pickAgent = () => {
    if (input.agentId) parsed.agent = data.agents.find((a) => a.id === input.agentId) ?? parsed.agent;
  };
  pickAgent();
  const projectForCall = () => scope ?? parsed.project?.id ?? parsed.task?.projectId ?? parsed.agent?.projectId ?? null;
  const traced = tracePersonalSpendScope(askSpendScope(ctx, projectForCall), () => ({
    accountId: ctx.accountId,
    projectId: projectForCall() ?? undefined,
  }));
  const spend = traced.spend;
  const adapter = velticText(spend, {
    credential,
    backupModel: await backup(),
    log: opts.log,
    onProgress: traced.onProgress,
  });
  if (live)
    parsed = (await classify(parsed, data, scope, adapter, threadId, abortController).catch(() => null)) ?? parsed;
  pickAgent();
  await check(true);
  const draft = reply(parsed, data, scope);
  const messageId = randomUUID();
  let text = "";
  let shown = "";
  let written = false;
  let first = true;
  yield { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" };

  const scripted = () => {
    const fake = fakeText({ tokensPerSecond: 240 });
    fake.setResponses([{ text: draft.text }]);
    const script = live ? fake : velticText(spend, { responses: [{ text: draft.text }], tokensPerSecond: 240 });
    return chat({ adapter: script, threadId, messages: [{ role: "user", content: input.question }], abortController });
  };
  const writer =
    live && draft.live
      ? velticText(spend, {
          credential,
          backupModel: await backup(),
          log: opts.log,
          onProgress: traced.onProgress,
        })
      : adapter;
  const events =
    live && draft.live
      ? await write(input.question, input.history, data, draft.dataScope ?? scope, writer, threadId, abortController)
      : scripted();
  const content = async function* (stream: AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk> {
    for await (const chunk of stream) {
      await check();
      if (chunk.type === EventType.RUN_ERROR) throw new Error("Ask could not finish the answer.");
      if (chunk.type !== EventType.TEXT_MESSAGE_CONTENT) continue;
      text += chunk.delta.replace(/[\u2014\u2013]/g, ",");
      const visible = visibleText(text, data, true);
      const delta = visible.slice(shown.length);
      shown = visible;
      if (!delta) continue;
      if (first) {
        first = false;
        opts.onFirstText?.(performance.now() - started);
      }
      yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta };
    }
  };
  try {
    yield* content(events);
    written = live && Boolean(draft.live) && Boolean(text.trim());
  } catch (error) {
    signal.throwIfAborted();
    if (text || !live || !draft.live) throw error;
    yield* content(scripted());
  }
  await check(true);
  if (!text.trim()) throw new Error("Ask returned no answer.");
  const tail = visibleText(text, data, false).slice(shown.length);
  if (tail) yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: tail };
  yield { type: EventType.TEXT_MESSAGE_END, messageId };
  const payload: AskReply = {
    text,
    refs: refsFor(text, data),
    followups: draft.followups ?? [],
    plan: draft.plan ?? null,
    handoff: draft.handoff ?? null,
    navigate: draft.navigate ?? null,
    live: written || parsed.live,
    ms: live ? Math.round(performance.now() - started) : 0,
  };
  yield { type: EventType.CUSTOM, name: "ask.reply", value: payload };
  yield { type: EventType.RUN_FINISHED, threadId, runId };
}

export async function askOnce(ctx: OpCtx, input: AskInput): Promise<AskReply> {
  for await (const event of askTurn(ctx, input, { threadId: randomUUID() }))
    if (event.type === EventType.CUSTOM && event.name === "ask.reply") return event.value as AskReply;
  throw new Error("Ask returned no reply.");
}
