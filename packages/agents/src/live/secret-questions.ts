import { resolveSecrets, schema, type Db, type Executor } from "@veltic/db";
import {
  networkRequestsOf,
  requestSecretsInput,
  secretRequestsOf,
  secretQuestionData,
  secretQuestionText,
  type SecretRequest,
  type NetworkRequest,
} from "@veltic/shared";
import { DEFAULT_ALLOWED_HOSTS } from "@veltic/sandbox";
import { resolveWorkspaceEgress } from "./egress.ts";
import { and, eq } from "drizzle-orm";
import { refreshQuestion } from "../engine.ts";
import { redactWorkspaceData } from "../redaction.ts";
import { forEngine, type Draft, type Row } from "../store.ts";

export function openKeysQuestion(draft: Pick<Draft, "stored" | "events" | "body">) {
  const lastStored = draft.stored.at(-1)?.seq ?? 0;
  return [
    ...draft.stored,
    ...draft.events.map((event, index) => ({ ...event, seq: lastStored + index + 1, data: event.data ?? {} })),
  ].findLast(
    (event) =>
      event.kind === "question" &&
      event.data.kind === "secret" &&
      draft.body.answered?.[String(event.seq)] === undefined,
  );
}

/* This runs under the workspace lock so repeated tool calls update one question. */
export async function upsertKeysQuestion(
  tx: Executor,
  draft: Draft,
  input: SecretRequest[],
  network: NetworkRequest[] = [],
) {
  const existing = openKeysQuestion(draft);
  const candidates = [
    ...new Map([...networkRequestsOf(existing?.data), ...network].map((request) => [request.host, request])).values(),
  ];
  const requests = requestSecretsInput.parse({
    secrets: [
      ...new Map([...secretRequestsOf(existing?.data), ...input].map((request) => [request.name, request])).values(),
    ],
    network: candidates,
  }).secrets;
  const existingNames = new Set(
    (await resolveSecrets(tx, { ...draft.row, workspaceId: draft.id })).map((item) => item.name),
  );
  const missing = requests.filter((request) => !existingNames.has(request.name));
  const policy = candidates.length ? await resolveWorkspaceEgress(tx, draft.row, []) : null;
  const allowed = [...DEFAULT_ALLOWED_HOSTS, ...(policy?.allowedHosts ?? [])];
  const pendingNetwork = candidates.filter(
    (request) =>
      !allowed.some((host) => host === request.host || (host.startsWith("*.") && request.host.endsWith(host.slice(1)))),
  );
  if (!missing.length && !pendingNetwork.length) return;
  const seq = existing?.seq ?? draft.nextSeq;
  const data = secretQuestionData(missing, draft.id, seq, pendingNetwork);
  const text = secretQuestionText(missing, pendingNetwork);
  if (existing) {
    data.requestRevision = Number(existing.data.requestRevision ?? existing.seq) + 1;
    const safe = await redactWorkspaceData(tx, draft.row, { text, data });
    const pending = draft.events.find((_, index) => (draft.stored.at(-1)?.seq ?? 0) + index + 1 === seq);
    if (pending) {
      pending.text = safe.text;
      pending.data = safe.data;
    } else {
      await tx
        .update(schema.agentEvents)
        .set(safe)
        .where(and(eq(schema.agentEvents.workspaceId, draft.id), eq(schema.agentEvents.seq, existing.seq)));
      existing.text = safe.text;
      existing.data = safe.data;
    }
  } else {
    draft.event(text, "question", data);
  }
  refreshQuestion(draft);
  delete draft.body.keysSkipped;
}

export async function requestWorkspaceSecrets(
  db: Db,
  row: Pick<Row, "id" | "accountId">,
  requests: SecretRequest[],
  network: NetworkRequest[] = [],
) {
  await db.transaction(async (tx) => {
    const draft = await forEngine(tx, row.accountId, row.id);
    if (!draft) return;
    await upsertKeysQuestion(tx, draft, requests, network);
    await draft.commit(tx, { bump: false });
  });
}

export function waitForKeys(draft: Draft) {
  if (draft.status !== "running" || !openKeysQuestion(draft)) return false;
  draft.status = "waiting";
  draft.body.progress = "Waiting for keys";
  return true;
}
