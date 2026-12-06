import { schema, type Executor } from "@veltic/db";
import { isLive, liveMessage } from "./live/messages.ts";
import {
  secretRequestsOf,
  networkRequestsOf,
  VelticError,
  orderedPaths,
  type Attachment,
  type SecretMode,
  type SecretRequest,
  type WorkMode,
  type Workspace,
} from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import {
  answer as answerOpenQuestion,
  applyFix,
  checkpoint,
  discuss,
  interrupt as interruptWorker,
  message as sendMessage,
  meterSpend,
  openQuestion,
  queueBuild,
  ready,
  refreshQuestion,
  rerunChecks as rerun,
  startPlan,
  STEP_DELAY,
} from "./engine.ts";
import { clone, own, type Ctx, type Draft } from "./store.ts";
import { saveUploads, type ImageInput } from "./uploads.ts";
import { workingFileContent } from "./file-store.ts";
import { startDraft, queuedStartReason, type WorkspaceStartContext } from "./workspace-start.ts";

/* Working with the agent: messages, answers, plans, checks, queued instructions, context,
   checkpoints and recovery (mockups-mvp/workflows.js, lifecycle.js and app.js). */
type Act = { workspaceId: string };
type Versioned = Act & { expectedRevision: number };
const refuse = (message: string) => new VelticError("BAD_REQUEST", message);
const { agentNotes } = schema;

/* Your private notes for this project, captured when a new approach starts (cnInit). */
async function pinnedNotes(db: Executor, d: Draft) {
  const notes = await db
    .select()
    .from(agentNotes)
    .where(
      and(
        eq(agentNotes.accountId, d.accountId),
        eq(agentNotes.ownerUserId, d.ownerUserId),
        eq(agentNotes.projectId, d.row.projectId),
        eq(agentNotes.include, true),
      ),
    );
  return notes.map((n) => ({ title: n.title, body: n.body, source: n.source, updatedAt: n.updatedAt.toISOString() }));
}

export async function send(
  { db, ...ctx }: Ctx & WorkspaceStartContext,
  input: Act & {
    message: string;
    expectedRevision?: number | undefined;
    images?: ImageInput[] | undefined;
    mode?: WorkMode | undefined;
    timing?: "now" | "next" | undefined;
  },
): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  const images = await saveUploads(db, d, input.images ?? []);
  const extra = images.length ? { images } : {};
  const blocker = await startDraft(db, d, ctx);
  if (isLive(d)) {
    liveMessage(d, input.message, input.mode ?? d.body.workMode ?? "build", undefined, extra);
    queuedStartReason(d, blocker);
    return d.commit(db);
  }
  const notes = await pinnedNotes(db, d);
  sendMessage(d, input.message, input.mode ?? d.body.workMode ?? "build", input.timing ?? "now", {
    ...extra,
    ...(d.status === "starting" || blocker ? { deliverWhenReady: true } : {}),
  });
  queuedStartReason(d, blocker);
  if (d.body.product?.context && d.body.product.phase === "plan") d.body.product.context.pinnedNotes ??= notes;
  return d.commit(db);
}

export async function answer(
  { db, ...ctx }: Ctx,
  input: Act & { seq: number; answer: string; expectedRevision?: number | undefined },
) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.stored.some((event) => event.seq === input.seq && event.kind === "question" && event.data.kind === "secret"))
    throw refuse("Add the requested secret using the secure secret field, then confirm it to continue.");
  if (isLive(d)) {
    if (
      d.body.answered?.[String(input.seq)] !== undefined ||
      !d.stored.some((e) => e.seq === input.seq && e.kind === "question")
    )
      throw new VelticError(
        "STALE_REVISION",
        "This question was already answered or replaced. It now shows the latest.",
      );
    liveMessage(d, input.answer, d.body.workMode ?? "build", input.seq);
    return d.commit(db);
  }
  if (!answerOpenQuestion(d, input.seq, input.answer))
    throw new VelticError("STALE_REVISION", "This question was already answered or replaced. It now shows the latest.");
  return d.commit(db);
}

/* Only the secrets operation calls this after resolving the workspace's effective names. */
export async function answerSecretQuestion(
  { db, ...ctx }: Ctx & WorkspaceStartContext,
  input: Act & {
    seq: number;
    secrets: Array<{ name: string; mode: SecretMode; hosts: string[]; scope?: string; projectId?: string | null }>;
    missing: SecretRequest[];
    network?: string[];
    skip?: boolean;
  },
) {
  const d = await own(db, ctx, input.workspaceId);
  const question = [...d.stored].reverse().find((event) => event.kind === "question" && event.data.kind === "secret");
  const answered = d.body.answered?.[String(input.seq)] !== undefined;
  if (
    !question ||
    question.seq !== input.seq ||
    (answered &&
      !d.body.keysSkipped?.length &&
      !(question.data.skipped === true && networkRequestsOf(question.data).length))
  )
    throw new VelticError("STALE_REVISION", "This secret request was already answered or replaced.");
  const requests = secretRequestsOf(question.data);
  const added = input.secrets.map(
    (secret) =>
      `Added ${secret.name} · ${secret.hosts.length ? `${secret.hosts.join(", ")} allowed` : "visible to the app"}`,
  );
  const missingNames = input.missing.map((request) => request.name).join(", ");
  const message = input.skip
    ? `Skipped keys and network access. ${d.row.name} continues${missingNames || requests.length ? ` without ${missingNames || requests.map((request) => request.name).join(", ")}` : ""}.`
    : [
        added.join("\n"),
        ...(input.network?.length
          ? [`Allowed ${input.network.join(", ")} for this workspace.`]
          : networkRequestsOf(question.data).length
            ? ["No additional hosts allowed."]
            : []),
        ...(input.missing.length ? [`${d.row.name} continues without ${missingNames}. Some features are off.`] : []),
      ]
        .filter(Boolean)
        .join("\n");
  if (input.missing.length) d.body.keysSkipped = input.missing;
  else delete d.body.keysSkipped;
  const extra = {
    answers: question.seq,
    ...(!input.skip && input.secrets.length
      ? {
          instructions: `The owner added ${input.secrets.length} keys: ${input.secrets.map((secret) => secret.name).join(", ")}. Restart the apps that need them.`,
        }
      : {}),
    secretAnswers: input.secrets,
    secretsSkipped: input.missing,
    networkAllowed: input.skip ? [] : (input.network ?? []),
    ...(input.secrets.length === 1 ? { secretAnswer: input.secrets[0] } : {}),
  };
  d.body.answered = { ...d.body.answered, [String(question.seq)]: message };
  refreshQuestion(d);
  const remainingQuestion = openQuestion(d);
  const waitingForOtherQuestion =
    d.status === "waiting" && remainingQuestion !== undefined && remainingQuestion.seq > question.seq;
  const blocker = !input.skip ? await startDraft(db, d, ctx) : undefined;
  if (isLive(d) && !waitingForOtherQuestion) {
    liveMessage(d, message, d.body.workMode ?? "build", question.seq, extra);
  } else {
    d.event(message, "user", extra);
    if (!waitingForOtherQuestion && d.status === "waiting") {
      d.status = "running";
      const terminal = d.terminal("agent");
      if (terminal) terminal.status = "running";
      d.body.progress = "Continuing after your answer";
    }
  }
  queuedStartReason(d, blocker);
  await db
    .update(schema.agentEvents)
    .set({
      data: {
        ...question.data,
        skipped: Boolean(input.skip),
        requestRevision: Number(question.data.requestRevision ?? question.seq) + 1,
      },
    })
    .where(
      and(
        eq(schema.agentEvents.accountId, d.accountId),
        eq(schema.agentEvents.workspaceId, d.id),
        eq(schema.agentEvents.seq, question.seq),
      ),
    );
  await d.commit(db);
  return { questionId: `${d.id}:${question.seq}`, workspaceId: d.id, message };
}

export async function setMode({ db, ...ctx }: Ctx, input: Act & { mode: WorkMode }) {
  const d = await own(db, ctx, input.workspaceId);
  d.body.workMode = input.mode;
  return d.commit(db, { bump: false });
}

export async function build({ db, ...ctx }: Ctx, input: Versioned) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (!d.body.product) throw refuse("There is no approach to build yet.");
  if (!queueBuild(d)) throw refuse("Start or resume the workspace before building.");
  return d.commit(db);
}

export async function editPlan({ db, ...ctx }: Ctx, input: Versioned & { steps: string[] }) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.body.product?.phase !== "plan") throw refuse("The approach can change only before the build starts.");
  d.body.product.steps = input.steps.slice(0, 8);
  d.event("Updated the approach. I’ll follow the revised steps when you start the build.");
  return d.commit(db);
}

export async function fix({ db, ...ctx }: Ctx, input: Versioned) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.body.product?.phase !== "failed") throw refuse("No check needs a correction.");
  if (!applyFix(d)) throw refuse("Start or resume the workspace before fixing.");
  return d.commit(db);
}

export async function rerunChecks({ db, ...ctx }: Ctx, input: Versioned) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (!ready(d)) throw refuse("Start or resume the workspace to run checks.");
  rerun(d);
  return d.commit(db);
}

export async function runQueued({ db, ...ctx }: Ctx, input: Versioned & { instructionId: string }) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (!ready(d)) throw refuse("Start or resume the agent to run queued instructions.");
  const item = d.body.instructionQueue?.find((i) => i.id === input.instructionId);
  if (!item) throw refuse("That instruction is no longer queued.");
  d.body.instructionQueue = (d.body.instructionQueue ?? []).filter((i) => i !== item);
  d.body.workMode = item.mode;
  if (item.mode === "discuss") discuss(d);
  else startPlan(d, item.text, undefined, await pinnedNotes(db, d));
  meterSpend(d, 0.04);
  return d.commit(db);
}

export async function cancelQueued({ db, ...ctx }: Ctx, input: Act & { instructionId: string }) {
  const d = await own(db, ctx, input.workspaceId);
  d.body.instructionQueue = (d.body.instructionQueue ?? []).filter((i) => i.id !== input.instructionId);
  return d.commit(db);
}

export async function saveContext(
  { db, ...ctx }: Ctx,
  input: Act & { instructions: string; references: string[]; attachments: Attachment[] },
) {
  const d = await own(db, ctx, input.workspaceId);
  const files = new Set(d.body.repos.flatMap((r) => orderedPaths(d.body, r).map((f) => `${r}/${f}`)));
  const allowed = ["image/png", "image/jpeg", "image/webp", "text/plain", "text/markdown"];
  if (input.attachments.some((a) => !allowed.includes(a.type) || a.data.length > 280_000))
    throw refuse("Choose a PNG, JPEG, WebP, text or Markdown file under 200 KB.");
  d.body.context = {
    instructions: input.instructions,
    references: [...new Set(input.references.filter((r) => files.has(r)))],
    attachments: input.attachments,
  };
  return d.commit(db);
}

export async function saveCheckpoint({ db, ...ctx }: Ctx, input: Act) {
  const d = await own(db, ctx, input.workspaceId);
  checkpoint(d, `Saved attempt ${(d.body.checkpoints?.length ?? 0) + 1}`);
  return d.commit(db);
}

/* Restores working code; app data only if asked. Published reviews and the conversation
   stay as they are. */
export async function restoreCheckpoint(
  { db, ...ctx }: Ctx,
  input: Versioned & { checkpointId: string; keep: boolean; data: boolean },
) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  const cp = d.body.checkpoints?.find((c) => c.id === input.checkpointId);
  if (!cp) throw refuse("That checkpoint is no longer available.");
  if (input.keep) checkpoint(d, "Attempt kept before restore");
  d.supersede();
  d.body.files = clone(cp.files);
  d.body.fileManifest = clone(cp.fileManifest ?? {});
  d.body.deletedFiles = clone(cp.deletedFiles ?? {});
  d.body.baseSha = clone(cp.baseSha);
  for (const [repo, manifest] of Object.entries(d.body.fileManifest))
    for (const [path, file] of Object.entries(manifest))
      if (file.changed) {
        const content = await workingFileContent(db, d.row, d.body, repo, path);
        if (content === null) throw refuse(`Checkpoint content is unavailable: ${repo}/${path}.`);
        (d.body.files[repo] ??= {})[path] = content;
      }
  if (isLive(d)) d.body.live = { ...(d.body.live ?? { turn: "idle", steps: 0 }), resync: true };
  if (cp.product) d.body.product = clone(cp.product);
  else delete d.body.product;
  if (input.data) d.body.appData = clone(cp.appData);
  for (const q of d.stored.filter((e) => e.kind === "question" && e.data.workflow))
    if (!(String(q.seq) in (d.body.answered ?? {})))
      d.body.answered = { ...d.body.answered, [String(q.seq)]: "Superseded by checkpoint restore" };
  refreshQuestion(d);
  if (d.body.product?.phase === "building") d.body.product.phase = "plan";
  d.body.progress = `Checkpoint restored · ${input.data ? "working code and app data" : "app data unchanged"}`;
  if (d.status === "waiting") d.status = "running";
  d.event(
    `Restored ${cp.label}. ${input.data ? "App data restored too." : "App data is unchanged."} Published reviews are unaffected.`,
    "system",
  );
  return d.commit(db);
}

export async function interrupt({ db, ...ctx }: Ctx, input: Versioned) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (["stopped", "starting"].includes(d.status) || d.body.recovery) throw refuse("The worker isn’t running.");
  interruptWorker(d);
  return d.commit(db);
}

export async function recover({ db, ...ctx }: Ctx, input: Versioned) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.body.recovery !== "interrupted") throw refuse("The worker isn’t interrupted.");
  d.body.recovery = "pending";
  d.schedule("recover", STEP_DELAY.recover);
  return d.commit(db);
}

/* Sends a preview report to the agent as your message (sendPreviewFeedback). */
export async function sendFeedback({ db, ...ctx }: Ctx, input: Act & { reportId: string }) {
  const d = await own(db, ctx, input.workspaceId);
  const report = d.body.previewReports?.find((r) => r.id === input.reportId);
  if (!report) throw refuse("That feedback report isn’t available.");
  if (report.sent) return d.commit(db, { bump: false });
  d.event(`Preview feedback (revision ${report.revision}, ${report.target || "whole screen"}): ${report.body}`, "user");
  if (!d.body.product) startPlan(d, report.body, undefined, await pinnedNotes(db, d));
  else {
    (d.body.product.feedback ??= []).push({ id: report.id, body: report.body, revision: report.revision });
    d.event("I have the feedback and the version you viewed. I’ll include it in the next change.");
  }
  report.sent = true;
  return d.commit(db);
}

export async function planRevision({ db, ...ctx }: Ctx, input: Versioned & { prompt: string }) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (!ready(d)) throw refuse("Start or resume the workspace to plan a revision.");
  d.body.workMode = "plan";
  startPlan(d, input.prompt, d.body.product?.scenario, await pinnedNotes(db, d));
  return d.commit(db);
}
