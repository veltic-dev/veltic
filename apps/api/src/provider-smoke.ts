import { randomUUID } from "node:crypto";
import { chat as tanstackChat, maxIterations, toolDefinition, type StreamChunk } from "@tanstack/ai";
import { encryptSecret, schema, type Executor } from "@veltic/db";
import {
  chat,
  embed,
  EMBEDDING_DIMENSIONS,
  GatewayBudgetError,
  ROUTES,
  velticText,
  withGatewayKey,
  type GatewayCredential,
  type MeteredUsage,
  type ModelPrice,
  type SpendScope,
} from "@veltic/gateway";
import { INTERNAL_MODEL_PROVIDERS, internalModel, type InternalModelProvider } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { askSpendScope } from "./domains/ask/spend.ts";
import { internalModelKey } from "./internal-model-key.ts";

/* Proves the metered gateway against real providers: the smallest real requests through the
   same code paths Ask, Desks and the agent loop use, metered into member_spend through the
   Ask spending scope. Each provider has its own spending cap; every request is bounded by
   its reservation, so the run can never spend more than the caps. */

export const PROVIDER_KEY_ENV: Record<InternalModelProvider, string> = {
  fireworks: "FIREWORKS_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};
export const DEFAULT_PROVIDER_CAP_USD = 0.05;
/* The Ask turn cap: no smoke request may reserve more than one Ask turn could. */
const CHECK_CAP_USD = 0.02;
const COST_TOLERANCE = 0.01;
/* OpenRouter bills the upstream's reported cost, which may differ from its listed price. */
const REPORTED_COST_TOLERANCE = 0.5;

export type CheckStatus = "pass" | "fail" | "n/a";
export interface CheckResult {
  check: string;
  status: CheckStatus;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  reservedUsd: number;
  note: string;
}
export interface ProviderReport {
  provider: InternalModelProvider;
  model?: string;
  tested: boolean;
  checks: CheckResult[];
  costUsd: number;
  capUsd: number;
}

interface Call {
  reservedUsd: number;
  usage?: MeteredUsage;
}
class SmokeFailure extends Error {}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SmokeFailure(message);
}

export function priceOf(provider: InternalModelProvider): ModelPrice {
  return provider === "fireworks" ? ROUTES.fireworks!.price : internalModel(provider).cost;
}
const listedCost = (price: ModelPrice, usage: MeteredUsage) =>
  (usage.input * price.input +
    usage.output * price.output +
    usage.cacheRead * price.cacheRead +
    usage.cacheWrite * price.cacheWrite) /
  1_000_000;

export const redact = (text: string, secrets: readonly string[]) =>
  secrets.filter((secret) => secret.length >= 8).reduce((out, secret) => out.split(secret).join("[redacted]"), text);

interface Context {
  db: Executor;
  accountId: string;
  userId: string;
  provider: InternalModelProvider;
  credential: GatewayCredential;
  remainingUsd: () => number;
  spend: (usd: number) => void;
}

/* The Ask spending scope over member_spend, additionally capped by this provider's
   remaining smoke budget (or a deliberately tiny cap). It keeps every call's reservation
   and metered usage for the assertions. */
function meteredScope(context: Context, calls: Call[], cap?: number): SpendScope {
  const inner = askSpendScope({ db: context.db, accountId: context.accountId, userId: context.userId }, null);
  return {
    label: `smoke:${context.provider}`,
    async reserve() {
      const allowed = await inner.reserve();
      if (!allowed.ok) return allowed;
      const reservedUsd = Math.min(allowed.maxCostUsd ?? CHECK_CAP_USD, CHECK_CAP_USD, cap ?? context.remainingUsd());
      calls.push({ reservedUsd });
      return { ok: true, maxCostUsd: reservedUsd };
    },
    async record(usage) {
      const call = calls.at(-1);
      if (call) call.usage = usage;
      context.spend(usage.costUsd);
      await inner.record(usage);
    },
  };
}

const ledgerTotal = async (context: Context) => {
  const [row] = await context.db
    .select({ total: sql<number>`coalesce(sum(${schema.memberSpend.amount}), 0)`, rows: sql<number>`count(*)` })
    .from(schema.memberSpend)
    .where(
      and(eq(schema.memberSpend.accountId, context.accountId), eq(schema.memberSpend.ownerUserId, context.userId)),
    );
  return { total: Number(row?.total ?? 0), rows: Number(row?.rows ?? 0) };
};

/* Shared assertions: usage came back, the metered cost follows the price table, no call
   spent more than its reservation, and member_spend holds exactly the metered amounts. */
async function verifyMetering(
  context: Context,
  calls: Call[],
  before: { total: number; rows: number },
  minCalls = 1,
  inputOnly = false,
  price = priceOf(context.provider),
): Promise<Omit<CheckResult, "check" | "status" | "note"> & { notes: string[] }> {
  const notes: string[] = [];
  assert(calls.length >= minCalls, `expected at least ${minCalls} metered call(s), saw ${calls.length}`);
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, reservedUsd: 0 };
  for (const call of calls) {
    const usage = call.usage;
    assert(usage, "a reserved call recorded no usage");
    assert(usage.input + usage.cacheRead + usage.cacheWrite > 0, "usage reported no input tokens");
    assert(inputOnly || usage.output > 0, "usage reported no output tokens");
    assert(
      usage.costUsd <= call.reservedUsd + 1e-12,
      `cost ${usage.costUsd} exceeded its reservation ${call.reservedUsd}`,
    );
    const expected = listedCost(price, usage);
    const reported = usage.providerCostUsd !== undefined;
    const tolerance = reported ? REPORTED_COST_TOLERANCE : COST_TOLERANCE;
    assert(
      Math.abs(usage.costUsd - expected) <= Math.max(1e-9, expected * tolerance),
      `metered ${usage.costUsd.toExponential(3)} vs price table ${expected.toExponential(3)}`,
    );
    if (reported) notes.push(`provider-reported cost, table ${(expected * 100).toFixed(4)}c`);
    totals.input += usage.input;
    totals.output += usage.output;
    totals.cacheRead += usage.cacheRead;
    totals.cacheWrite += usage.cacheWrite;
    totals.costUsd += usage.costUsd;
    totals.reservedUsd += call.reservedUsd;
  }
  const after = await ledgerTotal(context);
  assert(after.rows - before.rows === calls.length, `member_spend gained ${after.rows - before.rows} rows`);
  assert(
    Math.abs(after.total - before.total - totals.costUsd) <= 1e-9,
    `member_spend moved ${after.total - before.total}, metered ${totals.costUsd}`,
  );
  return { ...totals, notes };
}

const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, reservedUsd: 0 };
const modelOptions = (maxTokens: number) => ({ max_tokens: maxTokens, temperature: 0, reasoning_effort: "none" });
async function drain(events: AsyncIterable<StreamChunk>) {
  let text = "";
  let chunks = 0;
  for await (const event of events) {
    if (event.type === "RUN_ERROR") throw new SmokeFailure(`stream error: ${event.message}`);
    if (event.type === "TEXT_MESSAGE_CONTENT") {
      chunks++;
      text += event.delta;
    }
  }
  return { text, chunks };
}

type Check = (context: Context) => Promise<CheckResult>;
const check =
  (
    name: string,
    run: (
      context: Context,
      calls: Call[],
    ) => Promise<{ minCalls?: number; inputOnly?: boolean; price?: ModelPrice; note: string }>,
  ): Check =>
  async (context) => {
    const calls: Call[] = [];
    const before = await ledgerTotal(context);
    try {
      const { minCalls, inputOnly, price, note } = await run(context, calls);
      const metered = await verifyMetering(context, calls, before, minCalls, inputOnly, price);
      return { check: name, status: "pass", ...metered, note: [note, ...metered.notes].filter(Boolean).join("; ") };
    } catch (error) {
      const spent = calls.reduce(
        (sum, call) => ({
          input: sum.input + (call.usage?.input ?? 0),
          output: sum.output + (call.usage?.output ?? 0),
          cacheRead: sum.cacheRead + (call.usage?.cacheRead ?? 0),
          cacheWrite: sum.cacheWrite + (call.usage?.cacheWrite ?? 0),
          costUsd: sum.costUsd + (call.usage?.costUsd ?? 0),
          reservedUsd: sum.reservedUsd + call.reservedUsd,
        }),
        zeroUsage,
      );
      return {
        check: name,
        status: "fail",
        ...spent,
        note:
          error instanceof Error
            ? `${error.name === "SmokeFailure" ? "" : `${error.name}: `}${error.message}`
            : String(error),
      };
    }
  };

/* (a) One non-streamed turn through the gateway's own chat(), as the agent loop calls it. */
const nonStreaming = check("chat", async (context, calls) => {
  const scope = meteredScope(context, calls);
  const reserved = await scope.reserve();
  assert(reserved.ok, "reservation refused");
  let usage: MeteredUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
  try {
    const result = await withGatewayKey(context.credential, () =>
      chat({
        messages: [{ role: "user", content: "Reply with the single word: ready" }],
        maxTokens: 16,
        maxCostUsd: reserved.maxCostUsd,
      }),
    );
    const cacheRead = result.usage.cacheRead ?? 0;
    usage = {
      input: result.usage.prompt - cacheRead,
      output: result.usage.completion,
      cacheRead,
      cacheWrite: 0,
      costUsd: result.costUsd,
      served: result.served,
      deployment: result.deployment,
    };
    assert(result.message.content?.trim(), `empty answer (finish ${result.finishReason})`);
    return { note: `"${result.message.content!.trim().slice(0, 24)}"` };
  } finally {
    await scope.record(usage);
  }
});

/* (b) One streamed turn through velticText, as Ask writes its answer. */
const streaming = check("stream", async (context, calls) => {
  const { text, chunks } = await drain(
    tanstackChat({
      adapter: velticText(meteredScope(context, calls), { credential: context.credential }),
      threadId: `smoke-${randomUUID()}`,
      messages: [{ role: "user", content: "Count from one to five in words, separated by spaces." }],
      modelOptions: modelOptions(32),
      retry: { maxRetries: 0 },
    }),
  );
  assert(text.trim(), "the stream carried no text");
  return { note: `${chunks} chunks` };
});

/* (c) A tool call and its result, then the final answer, as Desks run tools. */
const toolRoundTrip = check("tools", async (context, calls) => {
  let executed = 0;
  const secretWord = toolDefinition({
    name: "secret_word",
    description: "Returns today's secret word.",
    inputSchema: z.object({}),
  }).server(async () => {
    executed++;
    return { word: "pelican" };
  });
  const { text } = await drain(
    tanstackChat({
      adapter: velticText(meteredScope(context, calls), { credential: context.credential }),
      threadId: `smoke-${randomUUID()}`,
      messages: [{ role: "user", content: "Call the secret_word tool, then reply with only the word it returned." }],
      tools: [secretWord],
      agentLoopStrategy: maxIterations(3),
      modelOptions: modelOptions(64),
      retry: { maxRetries: 0 },
    }),
  );
  assert(executed === 1, `the tool ran ${executed} times`);
  assert(/pelican/i.test(text), `the final answer did not use the tool result: "${text.slice(0, 60)}"`);
  return { minCalls: 2, note: `${calls.length} model calls` };
});

/* (d) Structured output, as Ask classifies a request. */
const structured = check("structured", async (context, calls) => {
  const Intent = z.object({
    intent: z.enum(["move_task", "ask_agent", "other"]),
    task: z.string().nullable(),
    column: z.enum(["todo", "doing", "review", "done"]).nullable(),
  });
  const answer = await tanstackChat({
    adapter: velticText(meteredScope(context, calls), { credential: context.credential }),
    threadId: `smoke-${randomUUID()}`,
    outputSchema: Intent,
    messages: [
      {
        role: "user",
        content:
          'Classify: "move LUM-12 to review". Reply with JSON only: {"intent": "move_task" | "ask_agent" | "other", "task": task key or null, "column": "todo" | "doing" | "review" | "done" | null}.',
      },
    ],
    modelOptions: modelOptions(80),
    retry: { maxRetries: 0 },
  });
  assert(Intent.safeParse(answer).success, "the answer does not match the schema");
  assert(answer.intent === "move_task" && answer.column === "review", `unexpected answer ${JSON.stringify(answer)}`);
  return { note: JSON.stringify(answer).slice(0, 48) };
});

/* (e) Embeddings for Desk finding memory. Only Fireworks has an embedding route; the other
   providers use local lexical vectors and must make no call and record no spend. */
const embeddings: Check = async (context) => {
  if (context.provider !== "fireworks") {
    const calls: Call[] = [];
    const before = await ledgerTotal(context);
    const vectors = await withGatewayKey(context.credential, () =>
      embed(["finding memory smoke"], meteredScope(context, calls)),
    );
    const after = await ledgerTotal(context);
    const ok = vectors[0]?.length === EMBEDDING_DIMENSIONS && !calls.length && after.rows === before.rows;
    return {
      check: "embed",
      status: ok ? "n/a" : "fail",
      ...zeroUsage,
      note: ok
        ? "no provider embeddings; local lexical vectors, no spend"
        : "lexical fallback reserved or recorded spend",
    };
  }
  return check("embed", async (inner, calls) => {
    const vectors = await withGatewayKey(inner.credential, () =>
      embed(["finding memory smoke", "a second finding"], meteredScope(inner, calls)),
    );
    assert(vectors.length === 2 && vectors.every((v) => v.length === EMBEDDING_DIMENSIONS), "wrong vector shape");
    return {
      inputOnly: true,
      price: ROUTES.fireworks_embedding!.price,
      note: `${vectors.length}x${EMBEDDING_DIMENSIONS}`,
    };
  })(context);
};

/* Cache reads and writes are metered at their own rates. A stable prefix above every
   provider's minimum cacheable length, sent twice: Anthropic must report a write and then a
   read; other providers cache automatically when they choose to. */
const STABLE_PREFIX = Array.from(
  { length: 120 },
  (_, index) =>
    `Rule ${index + 1}: when a task in column ${["todo", "doing", "review", "done"][index % 4]} mentions item ${index * 7 + 3}, keep its label unchanged and record the reason briefly.`,
).join("\n");
const cache = check("cache", async (context, calls) => {
  for (let round = 0; round < 2; round++)
    await drain(
      tanstackChat({
        adapter: velticText(meteredScope(context, calls), { credential: context.credential }),
        threadId: `smoke-${randomUUID()}`,
        systemPrompts: [`You follow these board rules.\n${STABLE_PREFIX}`],
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        modelOptions: modelOptions(8),
        retry: { maxRetries: 0 },
      }),
    );
  const [first, second] = calls.map((call) => call.usage);
  if (context.provider === "anthropic") {
    assert((first?.cacheWrite ?? 0) + (second?.cacheWrite ?? 0) > 0, "Anthropic reported no cache write");
    assert((second?.cacheRead ?? 0) > 0, "Anthropic reported no cache read on the repeated prefix");
  }
  const read = (first?.cacheRead ?? 0) + (second?.cacheRead ?? 0);
  const write = (first?.cacheWrite ?? 0) + (second?.cacheWrite ?? 0);
  return { minCalls: 2, note: read || write ? `cache read ${read}, write ${write}` : "provider did not cache" };
});

/* A deliberately tiny cap must refuse before any network call and record no spend, on both
   the streamed adapter and the gateway's own chat(). */
const tinyCap: Check = async (context) => {
  const calls: Call[] = [];
  const before = await ledgerTotal(context);
  const fail = (note: string): CheckResult => ({ check: "tiny cap", status: "fail", ...zeroUsage, note });
  let refusal = "";
  try {
    await drain(
      tanstackChat({
        adapter: velticText(meteredScope(context, calls, 1e-7), { credential: context.credential }),
        threadId: `smoke-${randomUUID()}`,
        messages: [{ role: "user", content: "Write a long essay about pelicans." }],
        modelOptions: modelOptions(4096),
        retry: { maxRetries: 0 },
      }),
    );
  } catch (error) {
    refusal = error instanceof Error ? error.message : String(error);
  }
  if (!/limit/i.test(refusal)) return fail(`the adapter did not refuse cleanly: "${refusal.slice(0, 80)}"`);
  if (calls.length !== 1 || calls[0]!.usage?.costUsd !== 0) return fail("a refused request recorded spend");
  let direct: unknown;
  try {
    await withGatewayKey(context.credential, () =>
      chat({ messages: [{ role: "user", content: "Write a long essay." }], maxTokens: 4096, maxCostUsd: 1e-7 }),
    );
  } catch (error) {
    direct = error;
  }
  if (!(direct instanceof GatewayBudgetError)) return fail("chat() with a tiny cap did not raise GatewayBudgetError");
  const after = await ledgerTotal(context);
  if (Math.abs(after.total - before.total) > 1e-12) return fail("member_spend changed for a refused request");
  return {
    check: "tiny cap",
    status: "pass",
    ...zeroUsage,
    reservedUsd: calls[0]!.reservedUsd,
    note: "refused before sending, $0 recorded",
  };
};

const CHECKS = [nonStreaming, streaming, toolRoundTrip, structured, embeddings, cache, tinyCap];

/* The organization key is stored and resolved exactly as Ask and Desks resolve it. */
async function storeKey(db: Executor, accountId: string, provider: InternalModelProvider, key: string) {
  await db.delete(schema.providerKeys).where(eq(schema.providerKeys.accountId, accountId));
  const id = randomUUID();
  await db.insert(schema.providerKeys).values({
    id,
    accountId,
    ownerUserId: null,
    scope: "organization",
    provider,
    ...encryptSecret(key, { id, accountId }),
    last4: key.slice(-4),
    enabled: true,
  });
}

export async function runProviderSmoke(input: {
  db: Executor;
  accountId: string;
  userId: string;
  providers?: readonly InternalModelProvider[];
  env?: NodeJS.ProcessEnv;
  capUsd?: number;
  onCheck?: (provider: InternalModelProvider, result: CheckResult) => void;
}): Promise<ProviderReport[]> {
  const env = input.env ?? process.env;
  const capUsd = input.capUsd ?? DEFAULT_PROVIDER_CAP_USD;
  const reports: ProviderReport[] = [];
  const secrets = INTERNAL_MODEL_PROVIDERS.map((provider) => env[PROVIDER_KEY_ENV[provider]] ?? "");
  for (const provider of input.providers ?? INTERNAL_MODEL_PROVIDERS) {
    const key = env[PROVIDER_KEY_ENV[provider]]?.trim();
    if (!key) {
      reports.push({ provider, tested: false, checks: [], costUsd: 0, capUsd });
      continue;
    }
    await storeKey(input.db, input.accountId, provider, key);
    const credential = await internalModelKey(input.db, { accountId: input.accountId }, {});
    const report: ProviderReport = {
      provider,
      model: provider === "fireworks" ? ROUTES.fireworks!.catalogModel : internalModel(provider).name,
      tested: true,
      checks: [],
      costUsd: 0,
      capUsd,
    };
    reports.push(report);
    if (credential?.provider !== provider) {
      report.checks.push({ check: "key", status: "fail", ...zeroUsage, note: "the stored key did not resolve" });
      continue;
    }
    const context: Context = {
      db: input.db,
      accountId: input.accountId,
      userId: input.userId,
      provider,
      credential,
      remainingUsd: () => Math.max(0, capUsd - report.costUsd),
      spend: (usd) => {
        report.costUsd += usd;
      },
    };
    for (const run of CHECKS) {
      const result = await run(context);
      result.note = redact(result.note, secrets);
      report.checks.push(result);
      input.onCheck?.(provider, result);
    }
    await input.db.delete(schema.providerKeys).where(eq(schema.providerKeys.accountId, input.accountId));
  }
  return reports;
}

const cents = (usd: number) => (usd * 100).toFixed(4);
export function formatReports(reports: readonly ProviderReport[]) {
  const rows = [["provider", "check", "result", "in", "out", "cache r/w", "cents", "reserved", "note"]];
  const lines: string[] = [];
  for (const report of reports) {
    if (!report.tested) continue;
    for (const result of report.checks)
      rows.push([
        report.provider,
        result.check,
        result.status,
        String(result.input),
        String(result.output),
        `${result.cacheRead}/${result.cacheWrite}`,
        cents(result.costUsd),
        cents(result.reservedUsd),
        result.note,
      ]);
  }
  const widths = rows[0]!.map((_, column) =>
    column === rows[0]!.length - 1 ? 0 : Math.max(...rows.map((row) => row[column]!.length)),
  );
  for (const row of rows)
    lines.push(
      row
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join("  ")
        .trimEnd(),
    );
  lines.push("");
  for (const report of reports) {
    if (!report.tested) {
      lines.push(`${report.provider}: not tested (set ${PROVIDER_KEY_ENV[report.provider]})`);
      continue;
    }
    const passed = report.checks.filter((result) => result.status !== "fail").length;
    lines.push(
      `${report.provider} (${report.model}): ${passed}/${report.checks.length} passed, spent ${cents(report.costUsd)} cents of a ${cents(report.capUsd)} cent cap`,
    );
  }
  const total = reports.reduce((sum, report) => sum + report.costUsd, 0);
  lines.push(`total spent: ${cents(total)} cents ($${total.toFixed(6)})`);
  return lines.join("\n");
}
export const smokeFailed = (reports: readonly ProviderReport[]) =>
  reports.some((report) => report.checks.some((result) => result.status === "fail"));
