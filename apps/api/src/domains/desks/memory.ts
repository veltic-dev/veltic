import { schema, type Executor } from "@veltic/db";
import type { SpendScope } from "@veltic/gateway";
import type { DeskBriefItem, ProductFinding } from "@veltic/shared";
import { and, desc, eq } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";
import { authorizeDesk, visibleProjects, type DeskRow } from "./access.ts";
import { traceDeskEmbedding } from "./telemetry.ts";

export type MemoryRow = typeof schema.deskMemory.$inferSelect;
export type MemoryProduct = { projectId?: string; name: string; url?: string };
export type MemoryFinding = { product: MemoryProduct; finding: ProductFinding; embedding: number[] };
// Conservative boundary, calibrated by the near-duplicate and unrelated fixture pairs.
export const MEMORY_SIMILARITY = 0.88;
export const memoryProductKey = (p: MemoryProduct) => p.projectId ?? p.url ?? p.name;
export const findingSummary = (f: ProductFinding) => f.problem.replace(/\s+/g, " ").slice(0, 400);
const titleKey = (title: string) => title.trim().toLocaleLowerCase();

export function cosine(a: readonly number[], b: readonly number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    aa += a[i]! ** 2;
    bb += b[i]! ** 2;
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

export function matchMemory(finding: ProductFinding, vector: number[], memories: MemoryRow[]) {
  const exact = memories.find(
    (m) => m.fingerprint === finding.fingerprint || titleKey(m.title) === titleKey(finding.title),
  );
  const match =
    exact ??
    memories
      .map((m) => ({ m, score: cosine(vector, m.embedding) }))
      .filter(({ score }) => score >= MEMORY_SIMILARITY)
      .sort((a, b) => b.score - a.score)[0]?.m;
  const severityRaised = Boolean(match && finding.severity < match.severity);
  return {
    match,
    severityRaised,
    post: !match || (match.kind !== "dismissed" && (match.kind === "resolved" || severityRaised)),
  };
}

export async function deskMemories(db: Executor, desk: DeskRow, product?: MemoryProduct) {
  return db
    .select()
    .from(schema.deskMemory)
    .where(
      and(
        eq(schema.deskMemory.accountId, desk.accountId),
        eq(schema.deskMemory.deskId, desk.id),
        ...(desk.scope === "personal" ? [eq(schema.deskMemory.ownerUserId, desk.ownerUserId!)] : []),
        ...(product ? [eq(schema.deskMemory.productKey, memoryProductKey(product))] : []),
      ),
    )
    .orderBy(desc(schema.deskMemory.lastSeen));
}

export async function visibleDeskMemory(ctx: OpCtx, desk: DeskRow) {
  await authorizeDesk(ctx, desk);
  const allowed = await visibleProjects(ctx);
  return (await deskMemories(ctx.db, desk)).filter((m) => !m.projectId || allowed.has(m.projectId));
}

export async function prepareMemoryFindings(
  db: Executor,
  desk: DeskRow,
  entries: Array<{ product: MemoryProduct; finding: ProductFinding }>,
  scope: SpendScope,
): Promise<MemoryFinding[]> {
  const memories = await deskMemories(db, desk);
  const vectors = new Map<number, number[]>();
  const unseen: number[] = [];
  entries.forEach((entry, i) => {
    const exact = memories.find(
      (m) =>
        m.productKey === memoryProductKey(entry.product) &&
        (m.fingerprint === entry.finding.fingerprint || titleKey(m.title) === titleKey(entry.finding.title)),
    );
    if (exact) vectors.set(i, exact.embedding);
    else unseen.push(i);
  });
  if (unseen.length) {
    const embedded = await traceDeskEmbedding(
      unseen.map((i) => `${entries[i]!.finding.title}\n${findingSummary(entries[i]!.finding)}`),
      scope,
    );
    unseen.forEach((i, j) => vectors.set(i, embedded[j]!));
  }
  return entries.map((entry, i) => ({ ...entry, embedding: vectors.get(i)! }));
}

export async function noteMemorySeen(db: Executor, memory: MemoryRow, now = new Date()) {
  await db
    .update(schema.deskMemory)
    .set({ lastSeen: now, timesSeen: memory.timesSeen + 1 })
    .where(eq(schema.deskMemory.id, memory.id));
}

export async function storeFindingMemory(
  db: Executor,
  desk: DeskRow,
  entry: MemoryFinding,
  item: DeskBriefItem,
  match?: MemoryRow,
) {
  const values = {
    accountId: desk.accountId,
    deskId: desk.id,
    scope: desk.scope,
    ownerUserId: desk.ownerUserId,
    projectId: entry.product.projectId ?? null,
    productKey: memoryProductKey(entry.product),
    kind: "reported" as const,
    title: entry.finding.title,
    summary: findingSummary(entry.finding),
    fingerprint: entry.finding.fingerprint,
    embedding: entry.embedding,
    severity: entry.finding.severity,
    suggestionId: item.suggestionId ?? match?.suggestionId ?? null,
    taskId: item.taskId ?? match?.taskId ?? null,
    lastSeen: new Date(),
  };
  if (match) {
    await db
      .update(schema.deskMemory)
      .set({ ...values, timesSeen: match.timesSeen + 1 })
      .where(eq(schema.deskMemory.id, match.id));
    return;
  }
  await db
    .insert(schema.deskMemory)
    .values(values)
    .onConflictDoUpdate({
      target: [schema.deskMemory.deskId, schema.deskMemory.productKey, schema.deskMemory.fingerprint],
      set: values,
    });
}

export async function recallDeskMemory(
  db: Executor,
  desk: DeskRow,
  product: MemoryProduct,
  query: string,
  scope: SpendScope,
) {
  const memories = await deskMemories(db, desk, product);
  if (!memories.length) return "";
  const [vector] = await traceDeskEmbedding([`${product.name}\n${query.slice(0, 1000)}`], scope);
  const now = Date.now();
  // Plain scoped SQL keeps ownership, product boundaries and transactional triage in one place.
  return (
    "Already reported recently (avoid repeats; mention a material severity increase):\n" +
    memories
      .map((m) => ({
        m,
        rank: cosine(vector!, m.embedding) + 0.2 / (1 + Math.max(0, now - m.lastSeen.getTime()) / 86400_000),
      }))
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 20)
      .map(({ m }) => `- [${m.kind}, ${m.severity}] ${m.title.slice(0, 120)}: ${m.summary.slice(0, 160)}`)
      .join("\n")
      .slice(0, 6000)
  );
}
