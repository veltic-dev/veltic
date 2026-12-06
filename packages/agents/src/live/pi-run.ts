import { AgentExecutionTrace, agentTelemetrySpan, withAgentTelemetryScope } from "../telemetry.ts";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createExtensionRuntime,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type FileEntry,
  type ResourceLoader,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { jsonText, resolveSecrets, schema, type Db } from "@veltic/db";
import { gatewayToken } from "@veltic/gateway";
import type { Agentd } from "@veltic/sandbox";
import {
  friendlyModelError,
  type NativeImage,
  type PlanItem,
  type WorkspaceBody,
  type ToolActivity,
} from "@veltic/shared";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Row } from "../store.ts";
import { redactWorkspaceData, redactWorkspaceOutput } from "../redaction.ts";
import { workingFileContent } from "../file-store.ts";
import {
  agentTerminal,
  appProcessName,
  applyFiles,
  CONTAINER_WORKSPACE,
  liveOf,
  pushLines,
  reason,
  relativePath,
  registerApp,
  replacedBy,
  update,
  workingFiles,
  type Base,
  type WorkspaceEnvironment,
} from "./common.ts";
import { Discipline, stateBlock } from "./discipline.ts";
import {
  activeStepId,
  isPlanTool,
  interruptToolActivities,
  saveToolActivity,
  toolFinished,
  toolStarted,
  toolUpdated,
} from "./tool-activity.ts";
import { pruneEntryImages, pruneImages } from "./images.ts";
import { guarded, sandboxTools, velticTools, type VelticToolHost } from "./pi-tools.ts";
import { ownerText } from "./messages.ts";
import { appSetupTools } from "./app-setup.ts";
import { velticPrompt } from "./prompt.ts";
import { sharedTaskContext } from "./task-context.ts";
import { detectWorkspaceConfiguration } from "./configuration.ts";
import { requestWorkspaceSecrets, waitForKeys } from "./secret-questions.ts";
import { syncWorkspaceSecrets } from "./secrets.ts";
import { syncWorkspaceEgress } from "./egress.ts";
import { appendRunningNow } from "./running-now.ts";
import { proposeTasks } from "./task-proposals.ts";
import { pendingRun } from "./pending.ts";
import { workspacePiModel } from "./pi-model.ts";
import { repoOutline } from "./outline.ts";
import { saveShot } from "./shots.ts";
import { loadUploads } from "../uploads.ts";
import { IntegrationBrokerLease, integrationTools, type IntegrationBrokerFactory } from "./integrations.ts";

/* Veltic's own agent, built on pi (MIT): pi runs the loop, its compaction and retries in the
   control plane; its file and shell tools run in the workspace's sandbox through agentd;
   model calls go through Veltic's metered gateway with a token for this workspace only. The
   session lives in agent_transcripts, entry by entry, so a restarted API resumes it. Only
   what the model wrote is shown as the agent; Veltic's own notices are labelled as Veltic
   and reach the model at the start of its next prompt. */
const { agentTranscripts, agentEvents, agentWorkspaces, projects, agentNotes } = schema;

const RUN_MINUTES = Number(process.env.LIVE_RUN_MINUTES ?? 30);
type ThinkingLevel = NonNullable<Parameters<typeof createAgentSession>[0]>["thinkingLevel"];

export interface PiContext {
  db: Db;
  secret: string;
  gatewayUrl: string;
  egressOrigins?: string[];
  integrationBroker?: IntegrationBrokerFactory;
  log: (message: string, error?: unknown) => void;
  /* The workspace's compute: an instance runner reports whether it is connected. */
  driver?: { connected?(): boolean };
}

interface Stored {
  format: "pi";
  entries: FileEntry[];
  request?: {
    seq: number;
    state: "inflight" | "settled" | "waiting";
    resumed?: boolean;
    reply?: { id: string; text: string; stepId: string | null };
  };
}
const isStored = (value: unknown): value is Stored => (value as Stored | null)?.format === "pi";
const contentText = (value: unknown) => {
  const content = (value as { content?: string | Array<{ type: string; text?: string }> }).content;
  if (typeof content === "string") return content;
  return (content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");
};
const completedReply = (value: unknown) => {
  const message = value as { role?: string; stopReason?: string; content?: Array<{ type: string }> };
  return (
    message.role === "assistant" &&
    message.stopReason === "stop" &&
    !message.content?.some((part) => part.type === "toolCall")
  );
};
/* A limit stopped the agent (spend.ts): a model call refused after that is the stop itself. */
const stoppedAtLimit = (body: WorkspaceBody) => body.pauseReason === "limit" || Boolean(body.automationBudget?.stopped);

export function restoredPiRequest(messages: unknown, consumedSeq: number): Stored["request"] {
  if (!isStored(messages)) return undefined;
  const request = messages.request;
  const last = messages.entries.findLast((entry) => entry.type === "message");
  if (last?.type === "message" && completedReply(last.message))
    return {
      seq: consumedSeq,
      state: "settled",
      reply: { id: last.id, text: contentText(last.message).trim(), stepId: request?.reply?.stepId ?? null },
    };
  if (request?.state === "settled" && last?.type === "message") return { ...request, state: "inflight" };
  return request;
}

const MODE_NOTE = {
  build: "",
  plan: "[Plan mode: propose a plan and the files you'd change; don't change files yet.]\n",
  discuss: "[Discuss mode: answer and think it through; don't change files or run builds.]\n",
};

export class PiRun {
  readonly workspaceId: string;
  private readonly ctx: PiContext;
  private readonly agentd: Agentd;
  private workspace: WorkspaceEnvironment = CONTAINER_WORKSPACE;
  private session: AgentSession | null = null;
  private row: Row;
  private consumedSeq = 0;
  private deliveredSeq = 0;
  private inputs = new Map<string, number>();
  private request: Stored["request"];
  private unavailable = false;
  private draft = "";
  private draftSaved = 0;
  private persistTimer: NodeJS.Timeout | null = null;
  private limitTimer: NodeJS.Timeout | null = null;
  private queue: Promise<void> = Promise.resolve();
  private saving: Promise<void> = Promise.resolve();
  private turn = { dirty: false };
  private readonly toolShots = new AsyncLocalStorage<string[]>();
  private readonly shots = new Map<string, string[]>();
  private tools = new Map<string, ToolActivity>();
  private stopping: string | null = null;
  private readonly integrationBroker: IntegrationBrokerLease;
  asked = false;
  done: Promise<void> = Promise.resolve();

  constructor(ctx: PiContext, row: Row, agentd: Agentd) {
    this.ctx = ctx;
    this.row = row;
    this.agentd = agentd;
    this.workspaceId = row.id;
    this.integrationBroker = new IntegrationBrokerLease(ctx.integrationBroker, row.id);
  }

  /* ---------- Lifecycle ---------- */
  private readonly executionTrace = new AgentExecutionTrace();

  start() {
    this.done = withAgentTelemetryScope(
      { accountId: this.row.accountId, projectId: this.row.projectId, workspaceId: this.workspaceId },
      () =>
        agentTelemetrySpan(
          "invoke_agent",
          { "gen_ai.operation.name": "invoke_agent", "veltic.harness.kind": "pi" },
          async (span) => {
            try {
              await this.run();
              span.setAttribute(
                "veltic.turn.outcome",
                this.stopping ? "stopped" : this.asked ? "waiting" : "completed",
              );
            } finally {
              await this.executionTrace.close();
            }
          },
          { root: true },
        ),
    )
      .catch(async (error: unknown) => {
        /* This server's runner went away mid-run (an update or restart): the turn is kept and
           continues once the sandbox is back, as after an API restart. */
        if (this.stopping === "restart" || this.ctx.driver?.connected?.() === false) {
          this.stopping = "restart";
          await this.queue;
          await this.persist();
          return;
        }
        const safe = await redactWorkspaceData(
          this.ctx.db,
          this.row,
          error instanceof Error ? error.message : String(error),
        );
        this.ctx.log(`pi run for ${this.workspaceId} failed`, safe);
        const message = reason(new Error(safe));
        await update(this.ctx.db, this.row, (d) => {
          d.event(`Veltic: the agent stopped on an error (${message}). Send a message to try again.`, "system");
          d.body.live = { ...liveOf(d.body), turn: "idle", error: message };
          delete d.body.live.draft;
          if (d.status === "running") {
            d.status = "done";
            d.body.progress = "Stopped on an error · send a message to retry";
          }
        }).catch(() => undefined);
      })
      .finally(async () => {
        if (this.limitTimer) clearTimeout(this.limitTimer);
        await this.queue;
        if (this.tools.size) await interruptToolActivities(this.ctx.db, this.row);
        this.tools.clear();
        this.shots.clear();
        await this.closeIntegrationBroker();
      });
    return this;
  }

  /* Pause, stop or a limit: the run ends at the next safe point; nothing it does after is kept. */
  async stop(why: string) {
    if (this.stopping) return;
    this.stopping = why;
    await this.closeIntegrationBroker();
    await this.session?.abort().catch(() => undefined);
  }

  private async closeIntegrationBroker() {
    await this.integrationBroker
      .close()
      .catch(async (error: unknown) => this.logError("Couldn't revoke integration tools", error));
  }

  private async logError(message: string, error: unknown) {
    this.ctx.log(
      message,
      await redactWorkspaceData(this.ctx.db, this.row, error instanceof Error ? error.message : String(error)),
    );
  }

  /* New messages from the owner while the agent works steer the current run. */
  async steerNew() {
    if (!this.session || this.stopping) return;
    const fresh = await this.pendingMessages();
    if (!fresh.text) return;
    this.consumedSeq = fresh.seq;
    this.inputs.set(fresh.text, fresh.seq);
    this.discipline.setMode(this.mode());
    await this.session.steer(fresh.text, fresh.images.length ? fresh.images : undefined);
  }

  private async run() {
    const pending = await pendingRun(this.ctx.db, this.workspaceId);
    if (!pending) return;
    this.row = pending;
    this.workspace = await this.agentd.workspaceHealth();
    this.systemPrompt = await velticPrompt(this.ctx.db, this.row, this.workspace);
    this.session = await this.open();
    this.session.subscribe((event) => {
      const context = { stepId: activeStepId(liveOf(this.row.body as WorkspaceBody).plan), startedAt: Date.now() };
      this.queue = this.queue
        .then(() => this.handle(event, context))
        .catch((e: unknown) => this.logError("pi event failed", e));
    });
    this.limitTimer = setTimeout(() => {
      void this.notice(`Veltic stopped this run after ${RUN_MINUTES} minutes so you can check in.`).then(() =>
        this.stop("time"),
      );
    }, RUN_MINUTES * 60_000);
    /* A run starts only when the workspace has work pending. With no new message, the previous
       run was cut off (the API restarted), so the agent picks up where it stopped. */
    let resume = true;
    for (;;) {
      const next = await this.pendingMessages();
      if (!next.text && resume && (this.hasHistory || this.consumedSeq > 0)) {
        const current = await pendingRun(this.ctx.db, this.workspaceId);
        if (!current) {
          this.session.dispose();
          this.session = null;
          return;
        }
        this.row = current;
        await this.publishRecoveredReply();
        if (this.request?.state === "settled") {
          this.discipline.startRequest(this.mode(), liveOf(this.row.body as WorkspaceBody).plan ?? []);
          await this.completionCheck();
          break;
        }
        const waiting = this.request?.state === "waiting";
        if (this.request?.resumed && !waiting) {
          await update(this.ctx.db, this.row, (draft) => {
            const live = liveOf(draft.body);
            live.turn = "idle";
            draft.body.live = live;
            draft.status = "paused";
            draft.body.progress = "Interrupted again; send a message to continue";
            draft.event("Veltic restarted again before this turn finished. Send a message to continue.", "system", {
              veltic: true,
            });
          });
          this.session.dispose();
          this.session = null;
          return;
        }
        this.request = { seq: this.consumedSeq, state: "inflight", resumed: waiting ? this.request?.resumed : true };
        await this.persist();
        await update(this.ctx.db, this.row, (d) => {
          if (!waiting) d.event("Veltic restarted; continuing where the agent left off.", "system", { veltic: true });
          d.body.progress = waiting ? "Retrying the model call (1 of 1)" : "Continuing where the agent left off";
        });
        resume = false;
        this.discipline.startRequest(this.mode(), liveOf(this.row.body as WorkspaceBody).plan ?? []);
        await this.session.prompt(
          `${await this.state()}\n[${waiting ? "The model provider is available to try again." : "Veltic restarted while you were working."} Your last step may not have finished. Check the state of the files and running processes, then continue where you left off. Do not repeat completed work.]`,
        );
        await this.queue;
        if (await this.leaveUnavailable()) return;
        await this.completionCheck();
        continue;
      }
      resume = false;
      if (!next.text || this.stopping) break;
      await this.startRequest(next.seq);
      this.consumedSeq = next.seq;
      this.request = { seq: next.seq, state: "inflight" };
      await update(this.ctx.db, this.row, (d) => {
        d.body.progress = "Reading your message";
      });
      const text = `${await this.state()}\n${next.text}`;
      this.inputs.set(text, next.seq);
      await this.session.prompt(text, next.images.length ? { images: next.images } : undefined);
      await this.queue;
      if (await this.leaveUnavailable()) return;
      await this.completionCheck();
    }
    if (!(await this.leaveUnavailable())) await this.finish();
  }

  private async finish() {
    if (this.limitTimer) clearTimeout(this.limitTimer);
    await this.queue;
    await this.persist();
    const stopped = this.stopping;
    if (stopped === "restart") {
      this.session?.dispose();
      this.session = null;
      return;
    }
    let reportReady = false;
    await update(this.ctx.db, this.row, async (d) => {
      const [waiting] = await this.ctx.db
        .select({ seq: agentEvents.seq })
        .from(agentEvents)
        .where(
          and(
            eq(agentEvents.workspaceId, this.workspaceId),
            gt(agentEvents.seq, this.deliveredSeq),
            sql`(${agentEvents.kind} = 'user' or (${agentEvents.kind} = 'system' and ${agentEvents.data}->>'egress' = 'true' and ${agentEvents.data}->'knownHost'->>'safeToKeepBlocked' is distinct from 'true'))`,
          ),
        )
        .limit(1);
      const live = liveOf(d.body);
      delete live.draft;
      if (live.plan?.length) d.event(planSummary(live.plan), "system", { plan: live.plan, veltic: true });
      live.turn = waiting && d.status === "running" && !stopped ? "pending" : "idle";
      d.body.live = live;
      if (live.turn === "pending") d.body.progress = "Reading your message";
      if (live.turn === "idle" && d.status === "running" && !waitForKeys(d)) {
        d.status = "done";
        d.body.progress =
          stopped === "time" ? "Stopped by Veltic · send a message to continue" : "Ready for your next instruction";
      }
      reportReady = live.turn === "idle";
      const t = agentTerminal(d);
      if (t) t.status = d.status;
    });
    if (reportReady && !stopped && !this.asked)
      await appendRunningNow(this.ctx.db, this.row, this.agentd, this.consumedSeq);
    this.session?.dispose();
    this.session = null;
  }

  /* ---------- Session ---------- */
  private async open() {
    await interruptToolActivities(this.ctx.db, this.row);
    const dir = path.join(tmpdir(), "veltic-pi", this.workspaceId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const runtime = await ModelRuntime.create({
      authPath: path.join(dir, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const model = workspacePiModel(
      (this.row.body as WorkspaceBody).aiAccess?.source ?? "veltic",
      this.row.model,
      this.ctx.gatewayUrl,
    );
    await runtime.setRuntimeApiKey(model.provider, gatewayToken(this.ctx.secret, this.workspaceId));

    const [transcript] = await this.ctx.db
      .select()
      .from(agentTranscripts)
      .where(eq(agentTranscripts.workspaceId, this.workspaceId));
    const stored = isStored(transcript?.messages) ? transcript.messages.entries : undefined;
    this.hasHistory = Boolean(stored?.some((e) => e.type === "message"));
    this.consumedSeq = transcript?.consumedSeq ?? 0;
    this.deliveredSeq = this.consumedSeq;
    /* Older sessions have no checkpoint. A complete answer is already applied work. */
    this.request = restoredPiRequest(transcript?.messages, this.consumedSeq);
    const body = this.row.body as WorkspaceBody;
    const integrations = await integrationTools(await this.integrationBroker.open(), () => this.mode());
    const agentsFiles = (
      await Promise.all(
        body.repos.map(async (repo) => {
          const content = await workingFileContent(this.ctx.db, this.row, body, repo, "AGENTS.md");
          return content ? [{ path: `${this.workspace.root}/${repo}/AGENTS.md`, content }] : [];
        }),
      )
    ).flat();
    if (this.stopping) throw new Error("The agent stopped before its tools were ready.");
    const resourceLoader: ResourceLoader = {
      getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
      getSkills: () => ({ skills: [], diagnostics: [] }),
      getPrompts: () => ({ prompts: [], diagnostics: [] }),
      getThemes: () => ({ themes: [], diagnostics: [] }),
      getAgentsFiles: () => ({
        agentsFiles,
      }),
      getSystemPrompt: () => this.systemPrompt,
      getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => [],
      getAppendSystemPromptSources: () => [],
      extendResources: () => {},
      reload: async () => {},
    } as unknown as ResourceLoader;
    const { session } = await createAgentSession({
      cwd: this.workspace.root,
      agentDir: dir,
      model,
      thinkingLevel: (process.env.LIVE_THINKING ?? "low") as ThinkingLevel,
      modelRuntime: runtime,
      resourceLoader,
      noTools: "builtin",
      customTools: this.withShots(
        guarded(
          [
            ...sandboxTools(
              this.agentd,
              this.workspace.root,
              (text) => redactWorkspaceData(this.ctx.db, this.row, text),
              (text) => redactWorkspaceOutput(this.ctx.db, this.row, text, true),
            ),
            ...velticTools(this.host(), this.workspace),
            ...appSetupTools(this.ctx.db, this.row, this.agentd),
            ...integrations,
          ],
          this.discipline,
        ),
      ),
      sessionManager: SessionManager.inMemory(this.workspace.root, undefined, stored),
      settingsManager: SettingsManager.inMemory({
        compaction: { enabled: true },
        retry: { enabled: false, maxRetries: 0 },
      }),
    });
    const transform = session.agent.transformContext;
    session.agent.transformContext = async (messages, signal) => {
      await this.queue;
      await this.persist();
      return pruneImages(transform ? await transform(messages, signal) : messages);
    };
    return session;
  }
  private systemPrompt = "";
  private hasHistory = false;
  private readonly discipline = new Discipline();
  private requestSeq = 0;
  private appNudged = false;

  private async persist() {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    const saved = this.saving.then(() => this.writeTranscript());
    this.saving = saved.catch(() => undefined);
    await saved;
  }
  private async writeTranscript() {
    const manager = this.session?.sessionManager;
    if (!manager) return;
    const header = manager.getHeader();
    /* Stored sessions keep only the latest screenshots; the rest are saved as agent shots. */
    const entries = pruneEntryImages([...(header ? [header] : []), ...manager.getEntries()], 2);
    for (const entry of entries) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const seq = this.inputs.get(contentText(entry.message));
      if (seq) this.deliveredSeq = Math.max(this.deliveredSeq, seq);
    }
    const consumedSeq = this.deliveredSeq;
    const stored = await redactWorkspaceData(this.ctx.db, this.row, {
      format: "pi",
      entries,
      request: this.request,
    } satisfies Stored);
    await this.ctx.db
      .update(agentTranscripts)
      .set({
        messages: stored,
        consumedSeq,
        updatedAt: new Date(),
      })
      .where(eq(agentTranscripts.workspaceId, this.workspaceId));
  }
  private schedulePersist() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(
      () => void this.persist().catch(() => this.ctx.log("Could not persist the agent session.")),
      300,
    );
  }

  /* Owner messages not yet given to the agent, with any notices from Veltic first. */
  private async pendingMessages() {
    const fresh = await this.ctx.db
      .select()
      .from(agentEvents)
      .where(
        and(
          eq(agentEvents.workspaceId, this.workspaceId),
          gt(agentEvents.seq, this.consumedSeq),
          sql`(${agentEvents.kind} = 'user' or (${agentEvents.kind} = 'system' and ${agentEvents.data}->>'egress' = 'true' and ${agentEvents.data}->'knownHost'->>'safeToKeepBlocked' is distinct from 'true'))`,
        ),
      )
      .orderBy(asc(agentEvents.seq));
    if (!fresh.length) return { text: "", seq: this.consumedSeq, images: [] as ImageContent[] };
    const [row] = await this.ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, this.workspaceId));
    if (row) this.row = row;
    await syncWorkspaceEgress(this.ctx.db, this.row, this.agentd, this.ctx.egressOrigins ?? []);
    await syncWorkspaceSecrets(this.ctx.db, this.row, this.agentd, this.ctx.secret);
    const body = this.row.body as WorkspaceBody;
    const notices = liveOf(body).notices ?? [];
    if (notices.length)
      await update(this.ctx.db, this.row, (d) => {
        const live = liveOf(d.body);
        delete live.notices;
        d.body.live = live;
      });
    const parts = fresh.map((e) => ownerText(e));
    const { images, note } = await this.attachments(
      fresh.flatMap((e) => (e.data as { images?: string[] }).images ?? []),
    );
    const text = [...notices.map((n) => `[${n}]`), `${MODE_NOTE[body.workMode ?? "build"]}${parts.join("\n\n")}`, note]
      .filter(Boolean)
      .join("\n");
    return { text, seq: Math.max(...fresh.map((e) => e.seq)), images };
  }
  /* Images the owner sent: shown to the model with the message, and saved in the sandbox so
     the agent can use them in the project (a logo, a design to match). */
  private async attachments(ids: string[]) {
    const uploads = await loadUploads(this.ctx.db, this.workspaceId, ids);
    if (!uploads.length) return { images: [] as ImageContent[], note: "" };
    const files = Object.fromEntries(uploads.map((u) => [`.veltic/uploads/${uploadFileName(u)}`, u.data]));
    const saved = await this.agentd
      .writeFiles(files, { base64: true })
      .then(() => Object.keys(files).map((f) => `${this.workspace.root}/${f}`))
      .catch(() => []);
    const count = `${uploads.length} image${uploads.length === 1 ? "" : "s"}`;
    return {
      images: uploads.map((u) => ({ type: "image" as const, data: u.data, mimeType: u.mimeType })),
      note: `[Veltic: the owner attached ${count}, shown with this message${saved.length ? `, and saved at ${saved.join(", ")} if you need ${uploads.length === 1 ? "it" : "them"} in the project` : ""}.]`,
    };
  }
  private async leaveUnavailable() {
    if (!this.unavailable) return false;
    this.request = { seq: this.consumedSeq, state: "waiting", resumed: this.request?.resumed };
    await this.persist();
    this.session?.dispose();
    this.session = null;
    return true;
  }

  private async publishRecoveredReply() {
    const reply = this.request?.reply;
    if (!reply?.text) return;
    await update(this.ctx.db, this.row, (draft) => {
      if (
        !draft.stored.some(
          (event) => event.data.piMessageId === reply.id || (event.kind === "agent" && event.text === reply.text),
        )
      )
        draft.event(reply.text, "agent", { stepId: reply.stepId, piMessageId: reply.id });
    });
  }

  /* A notice from Veltic: shown as Veltic's, and queued for the agent's next prompt. */
  private async notice(text: string) {
    await update(this.ctx.db, this.row, (d) => {
      d.event(text, "system", { veltic: true });
      const live = liveOf(d.body);
      live.notices = [...(live.notices ?? []), text];
      d.body.live = live;
    });
  }

  private mode() {
    return (this.row.body as WorkspaceBody).workMode ?? "build";
  }

  /* A new request from the owner: the previous plan is closed, and the agent starts fresh. */
  private async startRequest(seq: number) {
    await this.executionTrace.close();
    const body = this.row.body as WorkspaceBody;
    const live = liveOf(body);
    this.previousPlan = live.plan?.length && live.planFor !== seq ? live.plan : undefined;
    this.requestSeq = seq;
    this.appNudged = false;
    this.discipline.startRequest(this.mode(), []);
    await update(this.ctx.db, this.row, (d) => {
      const state = liveOf(d.body);
      delete state.plan;
      delete state.planFor;
      state.nudges = 0;
      d.body.live = state;
    });
    this.row = { ...this.row, body: { ...body, live: { ...live, plan: undefined, planFor: undefined } } };
  }
  private previousPlan: PlanItem[] | undefined = undefined;
  private outlined = false;

  /* The workspace's state for the start of a prompt. */
  private async state() {
    const [row] = await this.ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, this.workspaceId));
    if (row) this.row = row;
    const body = this.row.body as WorkspaceBody;
    const changed = body.repos.flatMap((repo) => {
      const paths = new Set([
        ...Object.keys(body.files[repo] ?? {}),
        ...Object.entries(body.fileManifest?.[repo] ?? {})
          .filter(([, file]) => file.changed)
          .map(([name]) => name),
        ...(body.deletedFiles?.[repo] ?? []),
      ]);
      return [...paths].map((name) => `${repo}/${name}`);
    });
    const previousPlan = this.previousPlan;
    this.previousPlan = undefined;
    /* A fresh session starts knowing the repositories; later prompts don't repeat them. */
    const outline =
      this.hasHistory || this.outlined
        ? undefined
        : repoOutline(body.repos, body.files, this.workspace.root, body.fileManifest);
    this.outlined = true;
    return stateBlock({ body, changedFiles: changed, runMinutes: RUN_MINUTES, previousPlan, outline });
  }

  /* Before a run ends: open plan steps, or a preview app that stopped after the agent changed
     files, send the agent back (twice at most per request), visibly. */
  private async completionCheck() {
    for (;;) {
      if (this.stopping || this.asked) return;
      if (this.unavailable) return;
      const [row] = await this.ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, this.workspaceId));
      if (!row || row.status !== "running") return;
      this.row = row;
      const live = liveOf(row.body as WorkspaceBody);
      const nudges = live.nudges ?? 0;
      if (nudges >= 2) return;
      const open = this.discipline.openSteps();
      const stoppedApp = (row.body as WorkspaceBody).terminals.find(
        (t) => t.id.startsWith("app-") && t.service === "web" && t.status !== "running",
      );
      let reminder = "";
      let note = "";
      if (open.length) {
        reminder = `[Veltic: your plan still has ${open.length} open step${open.length === 1 ? "" : "s"}: ${open
          .map((i) => i.text)
          .join(
            "; ",
          )}. Finish them now, or mark them dropped with a short note if they're no longer needed. Then end with a summary that matches the plan.]`;
        note = `Veltic: ${open.length} plan step${open.length === 1 ? " was" : "s were"} still open, so it sent the agent back to finish ${open.length === 1 ? "it" : "them"} or say why not.`;
      } else if (stoppedApp && !this.appNudged && this.discipline.changedFiles()) {
        this.appNudged = true;
        reminder = `[Veltic: the preview app "${stoppedApp.id.replace(/^app-/, "")}" on port ${stoppedApp.port} isn't running after your changes. Restart it with start_app, or say why it's stopped.]`;
        note = "Veltic: the preview app had stopped after the agent's changes, so it asked the agent to restart it.";
      }
      if (!reminder) return;
      await update(this.ctx.db, this.row, (d) => {
        d.event(note, "system", { veltic: true });
        d.body.live = { ...liveOf(d.body), nudges: nudges + 1 };
      });
      this.request = { seq: this.consumedSeq, state: "inflight", resumed: this.request?.resumed };
      await this.session!.prompt(`${await this.state()}\n${reminder}`);
      await this.queue;
    }
  }

  /* ---------- Events ---------- */
  private async handle(event: AgentSessionEvent, context?: { stepId: string | null; startedAt: number }) {
    /* pi appends messages to the session without an entry event, so save whenever one lands. */
    if (["entry_appended", "message_end", "turn_end", "tool_execution_end", "agent_end"].includes(event.type))
      this.schedulePersist();
    if (this.stopping && event.type !== "agent_settled") return;
    switch (event.type) {
      case "message_update": {
        const e = event.assistantMessageEvent as { type: string; delta?: string };
        if (e.type !== "text_delta" || !e.delta) return;
        this.draft += e.delta;
        if (Date.now() - this.draftSaved > 700) await this.saveDraft();
        return;
      }
      case "message_end": {
        const message = event.message as {
          role: string;
          content?: Array<{ type: string; text?: string }>;
          stopReason?: string;
          errorMessage?: string;
        };
        if (message.role === "user") {
          this.request = { ...this.request, seq: this.consumedSeq, state: "inflight" };
          const text = contentText(message);
          const seq = this.inputs.get(text);
          if (seq) {
            this.deliveredSeq = Math.max(this.deliveredSeq, seq);
            this.inputs.delete(text);
          }
        }
        const text = contentText(message).trim();
        const entry = this.session?.sessionManager
          .getEntries()
          .findLast((item) => item.type === "message" && item.message === event.message);
        const messageId = entry?.id;
        if (message.role === "assistant")
          this.request = {
            seq: this.consumedSeq,
            state: completedReply(message) ? "settled" : "inflight",
            resumed: this.request?.resumed,
            ...(text && messageId ? { reply: { id: messageId, text, stepId: context?.stepId ?? null } } : {}),
          };
        await this.persist();
        if (message.role !== "assistant") return;
        this.draft = "";
        this.discipline.replied(text);
        await update(this.ctx.db, this.row, (d) => {
          if (text)
            d.event(text, "agent", {
              ...(context ? { stepId: context.stepId } : {}),
              ...(messageId ? { piMessageId: messageId } : {}),
            });
          if (message.stopReason === "error" && liveOf(d.body).modelCall?.phase === "unavailable") {
            this.unavailable = true;
            d.body.progress = "Waiting for Fireworks to recover";
          } else if (message.stopReason === "error" && stoppedAtLimit(d.body)) {
            /* The gateway refused the call for a limit and already paused the agent with a
               plain note naming the one action, raising the limit. Sending a message can't help. */
          } else if (message.stopReason === "error" && message.errorMessage) {
            /* Every client reads the same plain sentence; the provider's own words stay in the
               event's detail. */
            const plain = friendlyModelError(`model call failed (${message.errorMessage})`) ?? "The model call failed.";
            const failure = `${plain} Send a message to try again.`;
            d.event(failure, "system", { title: plain, detail: message.errorMessage });
            d.body.live = { ...liveOf(d.body), error: failure };
          }
          const live = liveOf(d.body);
          delete live.draft;
          d.body.live = live;
        });
        return;
      }
      case "tool_execution_start": {
        if (isPlanTool(event.toolName)) return;
        await this.executionTrace.tool(event.toolCallId, event.toolName, context?.stepId);
        const args = await redactWorkspaceData(this.ctx.db, this.row, event.args);
        await update(this.ctx.db, this.row, (d) => {
          const activity = toolStarted(
            event.toolCallId,
            event.toolName,
            args,
            this.workspace.root,
            context?.startedAt ?? Date.now(),
            {
              stepId: context ? context.stepId : activeStepId(liveOf(d.body).plan),
              repos: d.body.repos,
              processes: liveOf(d.body).processes,
            },
          );
          this.tools.set(event.toolCallId, activity);
          pushLines(agentTerminal(d), [`› ${activity.description}`]);
          d.body.progress = activity.description;
          d.event(activity.description, "tool", {
            stepId: activity.stepId,
            description: activity.description,
            repo: activity.repo,
            kind: activity.kind,
            tool: activity,
            live: true,
          });
        });
        return;
      }
      case "tool_execution_update": {
        const tool = this.tools.get(event.toolCallId);
        if (!tool) return;
        const result = await this.safeToolResult(event.partialResult);
        const activity = toolUpdated(tool, result);
        if (activity === tool) return;
        this.tools.set(event.toolCallId, activity);
        await saveToolActivity(this.ctx.db, this.row, activity);
        return;
      }
      case "tool_execution_end": {
        const raw = event.result as { structuredContent?: { exit_code?: number } };
        await this.executionTrace.toolEnd(event.toolCallId, event.isError, raw?.structuredContent?.exit_code);
        const tool = this.tools.get(event.toolCallId);
        this.tools.delete(event.toolCallId);
        if (!tool) return;
        const result = await this.safeToolResult(event.result);
        const activity = toolFinished(tool, result, event.isError, event.durationMs);
        const shots = this.shots.get(event.toolCallId);
        if (shots?.length) activity.shots = shots;
        this.shots.delete(event.toolCallId);
        await saveToolActivity(this.ctx.db, this.row, activity);
        if (["write", "edit", "bash"].includes(tool.name)) this.turn.dirty = true;
        if (event.isError)
          await update(this.ctx.db, this.row, (d) => pushLines(agentTerminal(d), [`  ! ${tool.label} failed`]));
        return;
      }
      case "turn_end": {
        const { dirty } = this.turn;
        this.turn = { dirty: false };
        const files = dirty ? await this.syncFiles() : null;
        if (files) await update(this.ctx.db, this.row, (d) => applyFiles(d, files));
        if (this.asked) setTimeout(() => void this.stop("asked"), 0);
        return;
      }
      case "compaction_end":
        if (event.result && !event.aborted)
          await update(this.ctx.db, this.row, (d) =>
            pushLines(agentTerminal(d), ["› Summarized earlier work to stay within the context window"]),
          );
        return;
      case "auto_retry_start":
        await update(this.ctx.db, this.row, (d) =>
          pushLines(agentTerminal(d), [`  model call failed, retrying (${event.attempt}/${event.maxAttempts})`]),
        );
        return;
      default:
        return;
    }
  }
  private withShots(tools: ToolDefinition[]): ToolDefinition[] {
    return tools.map((tool): ToolDefinition => ({
      ...tool,
      execute: async (id, args, signal, onUpdate, ctx) => {
        await this.queue;
        await this.persist();
        const shots: string[] = [];
        this.shots.set(id, shots);
        return this.toolShots.run(shots, () => tool.execute(id, args, signal, onUpdate, ctx));
      },
    }));
  }
  private async safeToolResult(result: unknown) {
    const value = result as { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown };
    return redactWorkspaceData(this.ctx.db, this.row, {
      content: value?.content?.filter((part) => part.type === "text") ?? [],
      structuredContent: { exit_code: (value?.structuredContent as { exit_code?: unknown })?.exit_code },
    });
  }
  private async saveDraft() {
    this.draftSaved = Date.now();
    const draft = (await redactWorkspaceData(this.ctx.db, this.row, this.draft)).slice(-8000);
    await this.ctx.db
      .update(agentWorkspaces)
      .set({
        body: sql`jsonb_set(${agentWorkspaces.body}, '{live,draft}', ${jsonText(draft)}::jsonb, true)`,
      })
      .where(eq(agentWorkspaces.id, this.workspaceId));
  }
  private async syncFiles() {
    const [transcript] = await this.ctx.db
      .select({ base: agentTranscripts.base })
      .from(agentTranscripts)
      .where(eq(agentTranscripts.workspaceId, this.workspaceId));
    return workingFiles(this.agentd, (transcript?.base ?? {}) as Base, (this.row.body as WorkspaceBody).repos);
  }

  /* ---------- Veltic's tools ---------- */
  private host(): VelticToolHost {
    const { db } = this.ctx;
    return {
      appleBuild: async (input) => {
        const result = await this.agentd.appleBuild(input);
        if (result.image) await this.nativeShot(result.image);
        return result;
      },
      simulator: async (input) => {
        const result = await this.agentd.simulator(input);
        if (result.image && result.mimeType && result.screen && result.viewport && result.url)
          await this.nativeShot({
            image: result.image,
            mimeType: result.mimeType,
            screen: result.screen,
            viewport: result.viewport,
            url: result.url,
          });
        return result;
      },
      /* android */
      androidBuild: async (input) => {
        const result = await this.agentd.androidBuild(input);
        if (result.image) await this.nativeShot(result.image);
        return result;
      },
      emulator: async (input) => {
        const result = await this.agentd.emulator(input);
        if (result.image && result.mimeType && result.screen && result.viewport && result.url)
          await this.nativeShot({
            image: result.image,
            mimeType: result.mimeType,
            screen: result.screen,
            viewport: result.viewport,
            url: result.url,
          });
        return result;
      },
      browse: async ({ app, port, ...request }) => {
        const [current] = await db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, this.workspaceId));
        const target = port ?? appPort((current?.body ?? this.row.body) as WorkspaceBody, app);
        const result = await this.agentd.browse({ ...request, port: target });
        const viewport = request.viewport ?? "desktop";
        this.toolShots.getStore()?.push(
          await saveShot(db, this.row, {
            path: result.url,
            viewport: `${viewport}${request.colorScheme === "dark" ? " · dark" : ""}`,
            mimeType: result.mimeType,
            data: result.image,
          }),
        );
        const size = `${result.viewport.width}×${result.viewport.height}`;
        const shown = result.page.top + result.viewport.height;
        const rest =
          result.page.height > shown + 40
            ? `The screenshot shows ${result.page.top}–${shown}px of a ${result.page.height}px page; scroll (an action) to see further down.`
            : "";
        return {
          text: [
            `Opened ${result.url} on port ${target}${result.status ? ` (HTTP ${result.status})` : ""}${result.title ? ` · "${result.title}"` : ""} · ${viewport} ${size}${request.colorScheme ? ` · ${request.colorScheme}` : ""}`,
            rest,
            result.steps.length ? `Steps:\n${result.steps.join("\n")}` : "",
            result.console.length
              ? `Console and network (${result.console.length}):\n${result.console.join("\n")}`
              : "No console errors or failed requests.",
            result.text ? `Page text (start):\n${result.text}` : "The page shows no text.",
            "The screenshot follows.",
          ]
            .filter(Boolean)
            .join("\n\n"),
          image: result.image,
          mimeType: result.mimeType,
        };
      },
      serveStatic: async (input) => {
        if (!(this.row.body as WorkspaceBody).repos.includes(input.repo))
          throw new Error("Select a repository in this workspace.");
        const process = await this.agentd.serveStatic({
          ...input,
          name: appProcessName(input.repo, input.name),
          displayName: input.name,
        });
        await update(db, this.row, (d) => {
          const live = liveOf(d.body);
          registerApp(d, live, {
            ...process,
            displayName: input.name,
            repo: input.repo,
            recommended: input.recommended,
            port: process.port!,
            service: "web",
            status: process.status === "running" ? "running" : "stopped",
          });
          d.body.live = live;
        });
        return `${process.name}: ${process.status} on port ${process.port}.`;
      },
      recommendPreview: async (name, repo) => {
        const processes = await this.agentd.processes();
        const matches = processes.filter(
          (process) => (!repo || process.repo === repo) && (process.name === name || process.displayName === name),
        );
        if (matches.length === 1) name = matches[0]!.name;
        if (!processes.some((process) => process.name === name && process.port && process.status === "running"))
          throw new Error("Choose a running preview app.");
        await update(db, this.row, (d) => {
          for (const process of d.body.live?.processes ?? []) process.recommended = process.name === name;
          for (const terminal of d.body.terminals) terminal.recommended = terminal.id === `app-${name}`;
        });
        return `Recommended ${name} as the first preview.`;
      },
      startApp: async (app) => {
        const cwd = relativePath(app.cwd, this.workspace.root);
        const repo =
          app.repo ??
          (this.row.body as WorkspaceBody).repos.find(
            (candidate) => cwd === candidate || cwd.startsWith(`${candidate}/`),
          );
        if (
          !repo ||
          !(this.row.body as WorkspaceBody).repos.includes(repo) ||
          !(cwd === repo || cwd.startsWith(`${repo}/`))
        )
          throw new Error("Start apps inside a repository in this workspace.");
        const name = appProcessName(repo, app.name);
        const occupied = (await this.agentd.processes()).find(
          (process) =>
            process.port === app.port && process.status === "running" && process.repo && process.repo !== repo,
        );
        if (occupied)
          throw new Error(
            `Port ${app.port} is used by ${occupied.repo}. Choose a distinct runtime port using the app's supported flags.`,
          );
        /* Whatever already serves this port goes first: Veltic's own processes, then strays. */
        const [current] = await db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, this.workspaceId));
        for (const old of replacedBy(liveOf((current?.body ?? {}) as WorkspaceBody), { name, port: app.port }))
          await this.agentd.stopProcess(old).catch(() => undefined);
        await this.agentd.stopProcess(name).catch(() => undefined);
        await this.agentd.freePort(app.port).catch(() => undefined);
        await this.agentd.startProcess({
          name,
          displayName: app.name,
          command: app.command,
          cwd,
          port: app.port,
          restartPolicy: app.restartPolicy,
          repo,
          recommended: app.recommended,
        });
        await new Promise((r) => setTimeout(r, 4000));
        const logs = await this.agentd.logs(name);
        const safeLog = await redactWorkspaceData(db, this.row, logs.lines.map((line) => line.text).join("\n"));
        await update(db, this.row, (d) => {
          const live = liveOf(d.body);
          registerApp(d, live, {
            ...app,
            displayName: app.name,
            repo,
            name,
            cwd,
            status: logs.status === "running" ? "running" : "stopped",
          });
          d.body.live = live;
        });
        return `${name}: ${logs.status}. Recent output:\n${safeLog.split("\n").slice(-40).join("\n")}`;
      },
      appLogs: async (name) => {
        const logs = await this.agentd.logs(name);
        const safeLog = await redactWorkspaceData(db, this.row, logs.lines.map((line) => line.text).join("\n"));
        return `${logs.status}\n${safeLog.split("\n").slice(-120).join("\n")}`;
      },
      ask: async (question, options) => {
        this.asked = true;
        await update(db, this.row, (d) => {
          d.event(question, "question", { options, live: true });
          d.body.question = question;
          d.status = "waiting";
          d.body.progress = "Waiting for your answer";
          const t = agentTerminal(d);
          if (t) t.status = "waiting";
        });
      },
      requestSecret: async (request) => requestWorkspaceSecrets(db, this.row, [request]),
      requestSecrets: async (requests, network) => requestWorkspaceSecrets(db, this.row, requests, network),
      detectConfiguration: async (repository) => {
        if (!(this.row.body as WorkspaceBody).repos.includes(repository))
          throw new Error("Select a repository in this workspace.");
        const existing = await resolveSecrets(db, { ...this.row, workspaceId: this.row.id });
        return detectWorkspaceConfiguration(
          this.agentd,
          repository,
          existing.map((secret) => secret.name),
        );
      },
      plan: async (items) => {
        const { plan, reply } = this.discipline.updatePlan(items);
        await this.executionTrace.plan(plan);
        await update(db, this.row, (d) => {
          d.body.live = { ...liveOf(d.body), plan, ...(this.requestSeq ? { planFor: this.requestSeq } : {}) };
        });
        this.row = {
          ...this.row,
          body: { ...(this.row.body as WorkspaceBody), live: { ...liveOf(this.row.body as WorkspaceBody), plan } },
        };
        return reply;
      },
      taskContext: async () => {
        const row = this.row;
        const taskContext = await sharedTaskContext(db, row);
        const [project] = await db.select().from(projects).where(eq(projects.id, row.projectId));
        const notes = await db
          .select()
          .from(agentNotes)
          .where(
            and(
              eq(agentNotes.projectId, row.projectId),
              eq(agentNotes.ownerUserId, row.ownerUserId),
              eq(agentNotes.include, true),
            ),
          );
        const brief = (project?.settings as { brief?: string } | undefined)?.brief;
        return [
          `Project: ${project?.name ?? "?"}${project?.description ? ` - ${project.description}` : ""}`,
          brief ? `Brief: ${brief}` : "",
          taskContext || "No shared task is attached to this workspace.",
          notes.length
            ? `Recorded decisions:\n${notes.map((n) => `- ${n.title}: ${n.body}`).join("\n")}`
            : "No decisions are recorded yet.",
        ]
          .filter(Boolean)
          .join("\n\n");
      },
      recordDecision: async (title, decision) => {
        const safe = await redactWorkspaceData(db, this.row, { title, decision, source: this.row.name });
        await db.insert(agentNotes).values({
          accountId: this.row.accountId,
          projectId: this.row.projectId,
          ownerUserId: this.row.ownerUserId,
          title: safe.title.slice(0, 120),
          body: safe.decision.slice(0, 2000),
          source: safe.source,
        });
        await update(db, this.row, (d) => {
          d.event("Recorded a decision.", "decision", {
            decision: `${safe.title.slice(0, 120)}: ${safe.decision.slice(0, 2000)}`,
          });
        });
      },
      suggestTasks: (tasks) => proposeTasks(db, this.row, { tasks }),
    };
  }

  private async nativeShot(image: NativeImage) {
    this.toolShots.getStore()?.push(
      await saveShot(this.ctx.db, this.row, {
        path: image.url,
        viewport: `native ${image.screen.width}×${image.screen.height} pt`,
        mimeType: image.mimeType,
        data: image.image,
      }),
    );
  }
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
/* A safe, unique file name for an upload in the sandbox. */
export function uploadFileName(u: { id: string; name: string; mimeType: string }) {
  const base =
    u.name
      .replace(/[^\w.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(-60) || "image";
  const ext = EXTENSIONS[u.mimeType] ?? "png";
  return `${u.id.slice(-8)}-${/\.\w{2,5}$/.test(base) ? base : `${base}.${ext}`}`;
}

/* The port of a named app, else the running web app, else Veltic's web port. */
function appPort(body: WorkspaceBody, name: string | undefined) {
  const apps = body.terminals.filter((t) => t.id.startsWith("app-") && t.port);
  const app = name
    ? apps.find((t) => t.id === `app-${name}`)
    : (apps.find((t) => t.service === "web" && t.status === "running") ?? apps.find((t) => t.service === "web"));
  if (name && !app) throw new Error(`No app named ${name} was started with start_app.`);
  return app?.port ?? 3000;
}

export function planSummary(plan: PlanItem[]) {
  const done = plan.filter((i) => i.status === "done").length;
  const dropped = plan.filter((i) => i.status === "dropped");
  const open = plan.filter((i) => i.status !== "done" && i.status !== "dropped");
  return [
    `Plan · ${done} of ${plan.length} done`,
    dropped.length ? `dropped: ${dropped.map((i) => `${i.text}${i.note ? ` (${i.note})` : ""}`).join("; ")}` : "",
    open.length ? `left: ${open.map((i) => i.text).join("; ")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
