import { AgentExecutionTrace, agentTelemetrySpan, withAgentTelemetryScope } from "../../telemetry.ts";
import { planItems, requestSecretInput, requestSecretsInput } from "@veltic/shared";
import { requestWorkspaceSecrets, waitForKeys } from "../secret-questions.ts";
import { syncWorkspaceSecrets, workspaceSecretInstructions } from "../secrets.ts";
import { syncWorkspaceEgress } from "../egress.ts";
import { redactWorkspaceData } from "../../redaction.ts";
import { jsonText, schema, type Db } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import type { CliState, CodingCli, WorkspaceBody, ToolActivity } from "@veltic/shared";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Row } from "../../store.ts";
import { loadUploads } from "../../uploads.ts";
import {
  agentTerminal,
  applyFiles,
  CONTAINER_WORKSPACE,
  liveOf,
  pushLines,
  reason,
  registerApp,
  update,
  workingFiles,
  type Base,
  type WorkspaceEnvironment,
} from "../common.ts";
import { appendRunningNow } from "../running-now.ts";
import {
  activeStepId,
  isPlanTool,
  toolStarted,
  toolFinished,
  saveToolActivity,
  interruptToolActivities,
} from "../tool-activity.ts";
import { ownerText } from "../messages.ts";
import { sharedTaskContext } from "../task-context.ts";
import { repoOutline } from "../outline.ts";
import { planSummary, uploadFileName } from "../pi-run.ts";
import { saveShot } from "../shots.ts";
import { meterCliUsage } from "../meter.ts";
import { IntegrationBrokerLease, type IntegrationBrokerFactory, type LiveIntegrationServer } from "../integrations.ts";
import { changesFiles, parseLines, parserFor, type CliEvent, type CliParser } from "./parse.ts";
import { CLI_DIR, cliEnv, CLIS, EVENTS_FILE, RUN_PROCESS, SIGNIN_PROCESS, velticNotes, type CliSpec } from "./specs.ts";
/* Dogfood flow: repository app setup is shared by the native and CLI harnesses. */
import { saveAgentAppSetup, appSetupInstructions } from "../app-setup.ts";

/* An official coding CLI as a Veltic agent. Each owner message (with any that arrived during
   the previous run) becomes one headless run of the CLI in the sandbox, resuming its session.
   The run writes its event stream to a file; this follows the file from a saved offset, so a
   restarted control plane picks up where it was while the CLI keeps working. What the CLI
   says is shown as the agent; its tool calls become activity rows, its todo list the plan,
   and Veltic's MCP tools (agentd/mcp.mjs) add apps, screenshots and questions. Signing in
   runs the CLI's own flow in the sandbox; its credentials never leave the sandbox. */
const { agentTranscripts, agentEvents, agentWorkspaces } = schema;
const RUN_MINUTES = Number(process.env.LIVE_RUN_MINUTES ?? 30);
const POLL_MS = 700;
const SYNC_MS = 4000;
const SIGNIN_MINUTES = 15;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface CliContext {
  db: Db;
  secret: string;
  egressOrigins?: string[];
  integrationBroker?: IntegrationBrokerFactory;
  log: (message: string, error?: unknown) => void;
  /* The workspace's compute: an instance runner reports whether it is connected. */
  driver?: { connected?(): boolean };
}

const MODE_NOTE = {
  build: "",
  plan: "[Veltic: Plan mode. Propose a plan and the files you'd change; don't change files yet.]\n",
  discuss: "[Veltic: Discuss mode. Answer and think it through; don't change files or run builds.]\n",
};

const cliOf = (body: WorkspaceBody): CliState => liveOf(body).cli ?? {};
const outFile = (n: number) => `${CLI_DIR}/run-${n}.jsonl`;
const errFile = (n: number) => `${CLI_DIR}/run-${n}.err`;
const promptFile = (n: number) => `${CLI_DIR}/prompt-${n}.md`;

export class CliRun {
  readonly workspaceId: string;
  private readonly ctx: CliContext;
  private readonly agentd: Agentd;
  private readonly spec: CliSpec;
  private workspace: WorkspaceEnvironment = CONTAINER_WORKSPACE;
  private integrationBroker: IntegrationBrokerLease | null = null;
  private row: Row;
  private parser: CliParser;
  private stopping: string | null = null;
  private limitTimer: NodeJS.Timeout | null = null;
  private draft = "";
  private draftSaved = 0;
  private notes: string[] = [];
  private shots: string[] = [];
  private tools = new Map<string, ToolActivity>();
  private dirty = false;
  private synced = 0;
  private asked: { question: string; options: string[] } | null = null;
  private ended: Extract<CliEvent, { type: "end" }> | null = null;
  private errors: string[] = [];
  private tokens = { input: 0, output: 0, cacheRead: 0 };
  private unmetered: string | undefined;
  private consumedSeq = 0;
  done: Promise<void> = Promise.resolve();

  constructor(ctx: CliContext, row: Row, agentd: Agentd, cli: CodingCli) {
    this.ctx = ctx;
    this.row = row;
    this.agentd = agentd;
    this.spec = CLIS[cli];
    this.parser = parserFor(cli);
    this.workspaceId = row.id;
  }

  private readonly executionTrace = new AgentExecutionTrace();

  start() {
    this.done = withAgentTelemetryScope(
      { accountId: this.row.accountId, projectId: this.row.projectId, workspaceId: this.workspaceId },
      () =>
        agentTelemetrySpan(
          "invoke_agent",
          { "gen_ai.operation.name": "invoke_agent", "veltic.harness.kind": this.spec.id },
          async (span) => {
            try {
              await this.run();
              span.setAttributes({
                "veltic.turn.outcome": this.stopping
                  ? "stopped"
                  : this.asked
                    ? "waiting"
                    : this.ended?.ok === false
                      ? "error"
                      : "completed",
                "gen_ai.usage.input_tokens": this.tokens.input,
                "gen_ai.usage.output_tokens": this.tokens.output,
                "gen_ai.usage.cache_read.input_tokens": this.tokens.cacheRead,
              });
            } finally {
              await this.executionTrace.close();
            }
          },
          { root: true },
        ),
    )
      .catch(async (error: unknown) => {
        if (this.limitTimer) clearTimeout(this.limitTimer);
        const safe = await redactWorkspaceData(
          this.ctx.db,
          this.row,
          error instanceof Error ? error.message : String(error),
        );
        this.ctx.log(`${this.spec.name} run for ${this.workspaceId} failed`, safe);
        /* This server's runner went away mid-run (an update or restart) and stopped the
           sandbox the CLI ran in: that is not the CLI failing. */
        const restarted = this.ctx.driver?.connected?.() === false;
        const message = restarted
          ? `This server restarted while ${this.spec.name} was working`
          : reason(new Error(safe));
        await update(this.ctx.db, this.row, (d) => {
          d.event(
            restarted
              ? `${message}, so its run stopped. Your files and changes are kept. Send a message to continue once the server is back.`
              : `Veltic: ${this.spec.name} stopped on an error (${message}). Send a message to try again.`,
            "system",
            {
              veltic: true,
            },
          );
          const live = liveOf(d.body);
          delete live.draft;
          if (live.cli) delete live.cli.run;
          d.body.live = { ...live, turn: "idle", error: restarted ? `${message}.` : message };
          if (d.status === "running") d.status = "done";
          d.body.progress = restarted
            ? "Stopped: this server restarted · send a message to continue"
            : "Stopped on an error · send a message to retry";
        }).catch(() => undefined);
      })
      .finally(() => {
        if (this.limitTimer) clearTimeout(this.limitTimer);
        return this.closeIntegrationBroker();
      });
    return this;
  }

  /* Pause, stop or the time limit: the CLI is stopped; its session stays for the next run. */
  async stop(why: string) {
    if (this.stopping) return;
    this.stopping = why;
    await this.closeIntegrationBroker();
    await this.agentd.stopProcess(RUN_PROCESS).catch(() => undefined);
  }

  private async closeIntegrationBroker() {
    const broker = this.integrationBroker;
    this.integrationBroker = null;
    await broker
      ?.close()
      .catch(async (error: unknown) =>
        this.ctx.log(
          "Couldn't revoke integration tools",
          await redactWorkspaceData(this.ctx.db, this.row, error instanceof Error ? error.message : String(error)),
        ),
      );
  }

  /* Messages sent while the CLI works wait for this run to end, then start the next one. */
  async steerNew() {}

  private async run() {
    this.workspace = await this.agentd.workspaceHealth();
    const [transcript] = await this.ctx.db
      .select({ consumedSeq: agentTranscripts.consumedSeq })
      .from(agentTranscripts)
      .where(eq(agentTranscripts.workspaceId, this.workspaceId));
    this.consumedSeq = transcript?.consumedSeq ?? 0;
    const current = cliOf(this.row.body as WorkspaceBody).run;
    /* A run the control plane was following when it restarted: carry on following it. */
    if (!current) {
      if (!(await this.ready())) return;
      if (!(await this.signedIn())) return this.startSignIn();
    }
    this.limitTimer = setTimeout(() => {
      void update(this.ctx.db, this.row, (d) => {
        d.event(`Veltic stopped this run after ${RUN_MINUTES} minutes so you can check in.`, "system", {
          veltic: true,
        });
      }).then(() => this.stop("time"));
    }, RUN_MINUTES * 60_000);
    if (current) await this.follow(current);
    while (!this.stopping && !this.asked) {
      const next = await this.pendingMessages();
      if (!next.text) break;
      const run = await this.launch(next);
      if (!run) break;
      try {
        await this.follow(run);
      } finally {
        await this.closeIntegrationBroker();
      }
    }
    await this.finish();
  }

  /* ---------- Before a run ---------- */
  /* The CLI is in the sandbox's image, and its settings and Veltic's notes are in place. */
  private async ready() {
    const bin = this.spec.id;
    const found = await this.agentd.exec(`command -v ${bin}`, { timeoutMs: 10_000 });
    if (found.code !== 0) {
      await this.halt(
        this.workspace.host
          ? `Veltic: ${this.spec.name} is not installed on this host. Install its official CLI on the host, then send a message to try again.`
          : `Veltic: this sandbox was created before ${this.spec.name} was added to Veltic's sandbox image, so it can't run here. Start a new agent with ${this.spec.name}.`,
      );
      return false;
    }
    await this.configure();
    return true;
  }

  private async configure(integrations: LiveIntegrationServer[] = []) {
    const notes = [
      velticNotes(this.workspace),
      await workspaceSecretInstructions(this.ctx.db, this.row, this.workspace.host),
      await appSetupInstructions(this.ctx.db, this.row),
      await sharedTaskContext(this.ctx.db, this.row),
      ...integrations.map((server) => `Linked account: ${server.name}.`),
    ].join("\n");
    const files = Object.fromEntries(
      Object.entries(this.spec.setup(notes, this.workspace, integrations)).map(([file, content]) => [
        `.veltic/home/${file}`,
        content,
      ]),
    );
    await this.agentd.writeFiles(files);
  }

  private async signedIn() {
    const result = await this.agentd.exec(this.spec.status, { env: this.env(), timeoutMs: 30_000 });
    return result.code === 0;
  }

  /* The CLI's own sign-in, in the sandbox: the owner opens its page and enters the code it
     shows (Codex, Grok Build), or approves and pastes Anthropic's code back (Claude Code).
     The runner notices when it finishes (pollSignIn). */
  private async startSignIn() {
    const running = (await this.agentd.processes()).find((p) => p.name === SIGNIN_PROCESS && p.status === "running");
    if (!running)
      await this.agentd.startProcess({
        name: SIGNIN_PROCESS,
        command: this.spec.login,
        env: this.env(),
        stdin: this.spec.paste,
        pty: this.spec.paste,
      });
    let found: ReturnType<typeof signinDetails> = {};
    let output = "";
    for (let i = 0; i < (this.spec.signinWaitMs ?? 20_000) / 500; i++) {
      const logs = await this.agentd.logs(SIGNIN_PROCESS);
      output = logs.lines.map((l) => l.text).join("\n");
      found = signinDetails(this.spec, output);
      if ((found.url && (this.spec.paste || found.code)) || logs.status !== "running") break;
      await sleep(500);
    }
    const { name } = this.spec;
    output = await redactWorkspaceData(this.ctx.db, this.row, output);
    if (!found.url)
      return this.halt(
        `Veltic: ${name}'s sign-in didn't start (${output.split("\n").slice(-3).join(" ").slice(0, 300) || "no output"}). Send a message to try again.`,
      );
    const signin = {
      url: found.url,
      ...(found.code ? { code: found.code } : {}),
      paste: this.spec.paste,
      startedAt: Date.now(),
    };
    await update(this.ctx.db, this.row, (d) => {
      const live = liveOf(d.body);
      const previous = live.cli?.signin;
      const alreadyPosted = Boolean(running && previous?.url === signin.url && previous.code === signin.code);
      if (alreadyPosted) signin.startedAt = previous!.startedAt;
      live.cli = { ...live.cli, signin };
      d.body.live = live;
      if (!alreadyPosted)
        d.event(
          this.spec.paste
            ? `Sign in to ${name} to continue: open ${this.spec.company}'s sign-in page, approve, then paste the code it shows here. The code you paste goes to ${name} in this workspace; Veltic doesn't keep it.`
            : `Sign in to ${name} to continue: open ${this.spec.company}'s sign-in page and enter the code ${found.code}. ${name} keeps the sign-in in this workspace's sandbox; Veltic never sees it.`,
          "system",
          {
            veltic: true,
            signin: { tool: this.spec.id, name, url: found.url, code: found.code ?? null, paste: this.spec.paste },
          },
        );
      d.status = "waiting";
      d.body.progress = `Waiting for you to sign in to ${name}`;
      const t = agentTerminal(d);
      if (t) t.status = "waiting";
    });
  }

  /* Owner messages not yet given to the CLI, with Veltic's notices first. */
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
    if (!fresh.length) return { text: "", seq: this.consumedSeq, images: [] as string[] };
    const [row] = await this.ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, this.workspaceId));
    if (row) this.row = row;
    await syncWorkspaceEgress(this.ctx.db, this.row, this.agentd, this.ctx.egressOrigins ?? []);
    await syncWorkspaceSecrets(this.ctx.db, this.row, this.agentd, this.ctx.secret);
    const body = this.row.body as WorkspaceBody;
    const notices = liveOf(body).notices ?? [];
    const uploads = await loadUploads(
      this.ctx.db,
      this.workspaceId,
      fresh.flatMap((e) => (e.data as { images?: string[] }).images ?? []),
    );
    const files = Object.fromEntries(uploads.map((u) => [`.veltic/uploads/${uploadFileName(u)}`, u.data]));
    if (uploads.length) await this.agentd.writeFiles(files, { base64: true });
    const images = Object.keys(files).map((f) => `${this.workspace.root}/${f}`);
    const first = !cliOf(body).session;
    const text = [
      this.spec.id === "muse" ? velticNotes(this.workspace) : "",
      ...notices.map((n) => `[Veltic: ${n}]`),
      first
        ? `[Veltic: the workspace as it starts.\n${await this.state(true)}]`
        : `[Veltic: ${await this.state(false)}]`,
      `${MODE_NOTE[body.workMode ?? "build"]}${fresh.map((e) => ownerText(e)).join("\n\n")}`,
      images.length
        ? `[Veltic: the owner attached ${images.length === 1 ? "an image" : `${images.length} images`}: ${images.join(", ")}. Open ${images.length === 1 ? "it" : "them"} to see.]`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    return { text, seq: Math.max(...fresh.map((e) => e.seq)), images };
  }

  /* The workspace now: repositories (on a first run), apps and working changes. */
  private async state(first: boolean) {
    const body = this.row.body as WorkspaceBody;
    const apps = body.terminals.filter((t) => t.id.startsWith("app-") && t.port);
    const lines = [
      await sharedTaskContext(this.ctx.db, this.row),
      `Apps in the preview: ${apps.length ? apps.map((t) => `${t.id.replace(/^app-/, "")} on port ${t.port} (${t.status})`).join(", ") : "none yet"}.`,
      first ? `Repositories:\n${repoOutline(body.repos, body.files, this.workspace.root, body.fileManifest)}` : "",
    ];
    return lines.filter(Boolean).join("\n");
  }

  /* ---------- A run ---------- */
  private async launch(next: { text: string; seq: number; images: string[] }) {
    await this.executionTrace.close();
    this.integrationBroker = new IntegrationBrokerLease(this.ctx.integrationBroker, this.workspaceId);
    const integrations = await this.integrationBroker.open();
    if (this.stopping) return null;
    await this.configure(integrations);
    const body = this.row.body as WorkspaceBody;
    const cli = cliOf(body);
    const n = (cli.runs ?? 0) + 1;
    const [repo, ...others] = body.repos;
    await this.agentd.writeFiles({ [promptFile(n)]: next.text });
    await this.agentd.deleteFiles([outFile(n), errFile(n)]).catch(() => undefined);
    const events = (await this.agentd.tail(EVENTS_FILE, 0).catch(() => null))?.size ?? 0;
    const command = this.spec.command(
      {
        n,
        session: cli.session ?? (this.spec.presetSession ? randomUUID() : undefined),
        resume: Boolean(cli.session),
        model: this.spec.models[this.row.model],
        mode: body.workMode ?? "build",
        extraDirs: others.map((r) => `${this.workspace.root}/${r}`),
        images: next.images,
      },
      {
        prompt: `${this.workspace.root}/${promptFile(n)}`,
        out: `${this.workspace.root}/${outFile(n)}`,
        err: `${this.workspace.root}/${errFile(n)}`,
      },
      this.workspace,
    );
    if (this.stopping) return null;
    await this.agentd.startProcess({ name: RUN_PROCESS, command, cwd: repo ?? ".", env: this.env() });
    const run = { n, offset: 0, events, startedAt: Date.now() };
    this.consumedSeq = next.seq;
    this.parser = parserFor(this.spec.id);
    this.ended = null;
    this.errors = [];
    await this.ctx.db
      .update(agentTranscripts)
      .set({ consumedSeq: next.seq, updatedAt: new Date() })
      .where(eq(agentTranscripts.workspaceId, this.workspaceId));
    await update(this.ctx.db, this.row, (d) => {
      const live = liveOf(d.body);
      delete live.notices;
      delete live.plan;
      delete live.planFor;
      live.cli = { ...live.cli, run, runs: n };
      d.body.live = live;
      d.body.progress = "Reading your message";
      pushLines(agentTerminal(d), [`$ ${this.spec.name} · run ${n}`]);
    });
    return run;
  }

  /* Reads the run's events and Veltic's tool events as they're written, until the CLI exits
     and both are read. */
  private async follow(run: NonNullable<CliState["run"]>) {
    let { offset, events } = run;
    for (;;) {
      const out = await this.agentd.tail(outFile(run.n), offset);
      const extra = await this.agentd.tail(EVENTS_FILE, events);
      for (const event of parseLines(this.parser, out.text)) await this.handle(event);
      if (extra.text) await this.velticEvents(extra.text);
      if (out.offset !== offset || extra.offset !== events) {
        offset = out.offset;
        events = extra.offset;
        await this.saveRun({ ...run, offset, events });
      }
      if (this.dirty && Date.now() - this.synced > SYNC_MS) await this.syncFiles();
      if (out.text || extra.text) continue;
      const proc = (await this.agentd.processes()).find((p) => p.name === RUN_PROCESS);
      if (proc?.status === "running" || proc?.status === "stopping") {
        await sleep(POLL_MS);
        continue;
      }
      const last = await this.agentd.tail(outFile(run.n), offset);
      if (last.text) continue;
      for (const event of this.parser.flush()) await this.handle(event);
      if (!this.ended && !this.stopping) {
        const err = await this.agentd.tail(errFile(run.n), 0).catch(() => null);
        const safeOutput = await redactWorkspaceData(this.ctx.db, this.row, err?.text ?? "");
        const why = safeOutput.trim().split("\n").slice(-4).join(" ").slice(0, 400);
        this.errors.push(
          proc
            ? `${this.spec.name} exited (code ${proc.exitCode ?? "?"})${why ? `: ${why}` : ""}`
            : `${this.spec.name}'s run was cut off when the sandbox restarted`,
        );
      }
      return;
    }
  }

  private async saveRun(run: NonNullable<CliState["run"]>) {
    await this.ctx.db
      .update(agentWorkspaces)
      .set({
        body: sql`jsonb_set(${agentWorkspaces.body}, '{live,cli,run}', ${jsonText(await redactWorkspaceData(this.ctx.db, this.row, run))}::jsonb, true)`,
      })
      .where(eq(agentWorkspaces.id, this.workspaceId));
  }

  private async handle(event: CliEvent) {
    if (this.stopping && event.type !== "end" && event.type !== "usage" && event.type !== "unmetered") return;
    switch (event.type) {
      case "session":
        if (cliOf(this.row.body as WorkspaceBody).session === event.id) return;
        await update(this.ctx.db, this.row, (d) => {
          const live = liveOf(d.body);
          live.cli = { ...live.cli, session: event.id };
          d.body.live = live;
        }).then((d) => d && (this.row = { ...this.row, body: d.body }));
        return;
      case "delta":
        this.draft += event.text;
        if (Date.now() - this.draftSaved > 700) await this.saveDraft();
        return;
      case "message": {
        this.draft = "";
        const files = this.dirty ? await this.files() : null;
        const { notes, shots } = this.takeNotes();
        await update(this.ctx.db, this.row, (d) => {
          if (notes.length) d.event(notes.join(" · "), "system", { live: true, ...(shots.length ? { shots } : {}) });
          if (files) applyFiles(d, files);
          d.event(event.text.trim(), "agent");
          const live = liveOf(d.body);
          delete live.draft;
          d.body.live = live;
        });
        return;
      }
      case "tool": {
        if (isPlanTool(event.name)) {
          const parsed = planItems.safeParse(event.input.items);
          if (parsed.success) await this.handle({ type: "plan", items: parsed.data });
          return;
        }
        await this.executionTrace.tool(event.id, event.name, activeStepId(liveOf(this.row.body as WorkspaceBody).plan));
        const args = await redactWorkspaceData(this.ctx.db, this.row, event.input);
        await update(this.ctx.db, this.row, (d) => {
          const activity = toolStarted(event.id, event.name, args, this.workspace.root, Date.now(), {
            stepId: activeStepId(liveOf(d.body).plan),
            repos: d.body.repos,
            processes: liveOf(d.body).processes,
          });
          this.tools.set(event.id, activity);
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
      case "tool_end": {
        await this.executionTrace.toolEnd(event.id, event.failed);
        const tool = this.tools.get(event.id);
        this.tools.delete(event.id);
        if (!tool) return;
        if (this.spec.id === "muse" || changesFiles(tool.name)) this.dirty = true;
        await saveToolActivity(this.ctx.db, this.row, toolFinished(tool, {}, event.failed));
        if (event.failed)
          await update(this.ctx.db, this.row, (d) => pushLines(agentTerminal(d), [`  ! ${tool.description} failed`]));
        return;
      }
      case "plan":
        await this.executionTrace.plan(event.items);
        await update(this.ctx.db, this.row, (d) => {
          d.body.live = { ...liveOf(d.body), plan: event.items, planFor: this.consumedSeq };
        });
        this.row = {
          ...this.row,
          body: {
            ...(this.row.body as WorkspaceBody),
            live: { ...liveOf(this.row.body as WorkspaceBody), plan: event.items },
          },
        };
        return;
      case "usage":
        this.tokens.input += event.input;
        this.tokens.output += event.output;
        this.tokens.cacheRead += event.cacheRead;
        return;
      case "unmetered":
        this.unmetered = event.note;
        return;
      case "limits":
        await update(this.ctx.db, this.row, (d) => {
          const live = liveOf(d.body);
          const { type: _type, ...limits } = event;
          live.cli = { ...live.cli, limits: { ...limits, at: Date.now() } };
          d.body.live = live;
        });
        return;
      case "error":
        this.errors.push(event.message);
        return;
      case "end":
        this.ended = event;
        if (!event.ok && event.message) this.errors.push(event.message);
        return;
    }
  }

  /* What Veltic's MCP tools recorded: apps for the preview, screenshots, a question. */
  private async velticEvents(text: string) {
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let event: { type?: string; [key: string]: unknown };
      try {
        event = JSON.parse(line) as typeof event;
      } catch {
        continue;
      }
      if (event.type === "app") {
        const app = {
          name: String(event.name),
          displayName: typeof event.displayName === "string" ? event.displayName : undefined,
          repo: typeof event.repo === "string" ? event.repo : undefined,
          recommended: event.recommended === true,
          status: event.status === "stopped" ? ("stopped" as const) : ("running" as const),
          command: String(event.command),
          cwd: String(event.cwd ?? "."),
          port: Number(event.port),
          restartPolicy: event.restartPolicy === "on-failure-once" ? ("on-failure-once" as const) : ("never" as const),
          service: event.service === "api" ? ("api" as const) : ("web" as const),
        };
        await update(this.ctx.db, this.row, (d) => {
          const live = liveOf(d.body);
          registerApp(d, live, app);
          d.body.live = live;
        });
        /* Dogfood flow: acknowledge saved setup before advancing the durable event offset. */
      } else if (event.type === "recommend_preview") {
        await update(this.ctx.db, this.row, (d) => {
          for (const app of d.body.live?.processes ?? []) app.recommended = app.name === event.name;
          for (const terminal of d.body.terminals) terminal.recommended = terminal.id === `app-${event.name}`;
        });
      } else if (event.type === "plan" && Array.isArray(event.items)) {
        await this.handle({ type: "plan", items: event.items as import("@veltic/shared").PlanItem[] });
      } else if (event.type === "app_setup") {
        try {
          const saved = await saveAgentAppSetup(this.ctx.db, this.row, this.agentd, event.setup);
          await update(this.ctx.db, this.row, (d) => {
            d.event(`Veltic: ${saved}`, "system", { veltic: true });
          });
        } catch (error) {
          await update(this.ctx.db, this.row, (d) => {
            d.event(`Veltic: app setup wasn't saved. ${reason(error)}`, "system", { veltic: true });
          });
        }
      } else if (event.type === "shot") {
        const file = await this.agentd.readFile(String(event.path), { binary: true }).catch(() => null);
        if (!file?.base64) continue;
        this.shots.push(
          await saveShot(this.ctx.db, this.row, {
            path: String(event.url ?? ""),
            viewport: String(event.viewport ?? "desktop"),
            mimeType: String(event.mimeType ?? "image/jpeg"),
            data: file.base64,
          }),
        );
        await this.agentd.deleteFiles([String(event.path)]).catch(() => undefined);
      } else if (event.type === "request_secret") {
        const parsed = requestSecretInput.safeParse(event);
        if (parsed.success) await requestWorkspaceSecrets(this.ctx.db, this.row, [parsed.data]);
      } else if (event.type === "request_secrets") {
        const parsed = requestSecretsInput.safeParse(event);
        if (parsed.success)
          await requestWorkspaceSecrets(this.ctx.db, this.row, parsed.data.secrets, parsed.data.network);
      } else if (event.type === "ask") {
        this.asked = {
          question: String(event.question),
          options: Array.isArray(event.options) ? event.options.map(String).slice(0, 4) : [],
        };
      }
    }
  }

  private takeNotes() {
    const out = { notes: this.notes, shots: this.shots };
    this.notes = [];
    this.shots = [];
    return out;
  }
  private env() {
    return cliEnv(this.spec, this.workspace);
  }
  private async files() {
    this.dirty = false;
    this.synced = Date.now();
    const [transcript] = await this.ctx.db
      .select({ base: agentTranscripts.base })
      .from(agentTranscripts)
      .where(eq(agentTranscripts.workspaceId, this.workspaceId));
    return workingFiles(this.agentd, (transcript?.base ?? {}) as Base, (this.row.body as WorkspaceBody).repos);
  }
  private async syncFiles() {
    const files = await this.files();
    await update(this.ctx.db, this.row, (d) => applyFiles(d, files));
  }
  private async saveDraft() {
    this.draftSaved = Date.now();
    await this.ctx.db
      .update(agentWorkspaces)
      .set({
        body: sql`jsonb_set(${agentWorkspaces.body}, '{live,draft}', ${jsonText((await redactWorkspaceData(this.ctx.db, this.row, this.draft)).slice(-8000))}::jsonb, true)`,
      })
      .where(eq(agentWorkspaces.id, this.workspaceId));
  }

  /* ---------- After ---------- */
  /* Ends without a run: the waiting message stays unread until the owner sends another. */
  private async halt(text: string) {
    if (this.limitTimer) clearTimeout(this.limitTimer);
    await update(this.ctx.db, this.row, (d) => {
      d.event(text, "system", { veltic: true });
      d.body.live = { ...liveOf(d.body), turn: "idle" };
      if (d.status === "running") d.status = "done";
      d.body.progress = "Stopped · send a message to try again";
      const t = agentTerminal(d);
      if (t) t.status = d.status;
    });
  }

  private async finish() {
    if (this.tools.size) await interruptToolActivities(this.ctx.db, this.row);
    this.tools.clear();
    if (this.limitTimer) clearTimeout(this.limitTimer);
    const files = this.dirty || this.spec.id === "muse" ? await this.files() : null;
    const { notes, shots } = this.takeNotes();
    const stopped = this.stopping;
    let reportReady = false;
    const errors = await redactWorkspaceData(this.ctx.db, this.row, [...new Set(this.errors)].filter(Boolean));
    const tokens = this.tokens;
    const asked = this.asked;
    await update(this.ctx.db, this.row, async (d) => {
      const [waiting] = await this.ctx.db
        .select({ seq: agentEvents.seq })
        .from(agentEvents)
        .where(
          and(
            eq(agentEvents.workspaceId, this.workspaceId),
            gt(agentEvents.seq, this.consumedSeq),
            sql`(${agentEvents.kind} = 'user' or (${agentEvents.kind} = 'system' and ${agentEvents.data}->>'egress' = 'true' and ${agentEvents.data}->'knownHost'->>'safeToKeepBlocked' is distinct from 'true'))`,
          ),
        )
        .limit(1);

      if (notes.length) d.event(notes.join(" · "), "system", { live: true, ...(shots.length ? { shots } : {}) });
      if (files) applyFiles(d, files);
      if (errors.length && !stopped)
        d.event(`Veltic: ${errors.join("; ").slice(0, 600)}. Send a message to try again.`, "system", { veltic: true });
      const live = liveOf(d.body);
      if (errors.length && !stopped) live.error = "The agent run failed. Send a message to try again.";
      delete live.draft;
      const cli = { ...live.cli };
      delete cli.run;
      live.cli = cli;
      d.body.live = live;
      meterCliUsage(d, tokens, this.unmetered);
      if (live.plan?.length) d.event(planSummary(live.plan), "system", { plan: live.plan, veltic: true });
      live.turn = waiting && !asked && !stopped ? "pending" : "idle";
      d.body.live = live;
      if (asked) {
        d.event(asked.question, "question", { options: asked.options, live: true });
        d.body.question = asked.question;
        if (d.status === "running") d.status = "waiting";
        d.body.progress = "Waiting for your answer";
      } else if (d.status === "running" && live.turn === "idle" && !waitForKeys(d)) {
        d.status = "done";
        d.body.progress =
          stopped === "time" ? "Stopped by Veltic · send a message to continue" : "Ready for your next instruction";
      }
      reportReady = live.turn === "idle";
      const t = agentTerminal(d);
      if (t) t.status = d.status;
    });
    if (reportReady && !stopped && !asked) await appendRunningNow(this.ctx.db, this.row, this.agentd, this.consumedSeq);
  }
}

/* The sign-in page (and code) a CLI printed. Terminal escapes are dropped first; a link
   wrapped for terminals (OSC 8) shows up twice, and the first copy is the address. */
export function signinDetails(spec: Pick<CliSpec, "signinUrl">, output: string) {
  // oxlint-disable-next-line no-control-regex -- terminal escapes are control characters
  const clean = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  // oxlint-disable-next-line no-control-regex -- a link ends at a terminal escape
  const urls = clean.match(/https:\/\/[^\s\x07\x1b\]]+/g) ?? [];
  const url = urls.findLast((u) => spec.signinUrl.test(u));
  const code = [...clean.matchAll(/\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/g)].at(-1)?.[1];
  return { ...(url ? { url } : {}), ...(code ? { code } : {}) };
}

/* While a workspace waits for its owner to sign in: when the CLI's sign-in ends, the agent
   carries on (signed in) or says it didn't work. Gives up after 15 minutes. */
export async function pollSignIn(ctx: CliContext, row: Row, agentd: Agentd, cli: CodingCli) {
  const signin = cliOf(row.body as WorkspaceBody).signin;
  if (!signin) return;
  const spec = CLIS[cli];
  const proc = (await agentd.processes()).find((p) => p.name === SIGNIN_PROCESS);
  const expired = Date.now() - signin.startedAt > SIGNIN_MINUTES * 60_000;
  if (proc?.status === "running" && !expired) {
    /* A fresh Muse launcher may need one device approval for the download, then
       another for the binary's persisted sign-in. Keep the current code visible. */
    if (cli === "muse") {
      const logs = await agentd.logs(SIGNIN_PROCESS);
      const found = signinDetails(spec, logs.lines.map((line) => line.text).join("\n"));
      if (found.url && found.code && (found.url !== signin.url || found.code !== signin.code)) {
        await update(ctx.db, row, (d) => {
          const live = liveOf(d.body);
          live.cli = { ...live.cli, signin: { ...signin, ...found, startedAt: Date.now() } };
          d.body.live = live;
          d.event(`Sign in to ${spec.name}: open Meta's sign-in page and enter the new code ${found.code}.`, "system", {
            veltic: true,
            signin: { tool: cli, name: spec.name, ...found, paste: false },
          });
        });
      }
    }
    return;
  }
  if (proc?.status === "running") await agentd.stopProcess(SIGNIN_PROCESS).catch(() => undefined);
  const workspace = await agentd.workspaceHealth();
  const ok =
    !expired && (await agentd.exec(spec.status, { env: cliEnv(spec, workspace), timeoutMs: 30_000 })).code === 0;
  await update(ctx.db, row, (d) => {
    const live = liveOf(d.body);
    live.cli = { ...live.cli };
    delete live.cli.signin;
    d.event(
      ok
        ? `Veltic: signed in to ${spec.name}. It's starting on your message.`
        : expired
          ? `Veltic: the ${spec.name} sign-in expired. Send a message to start a new one.`
          : `Veltic: the ${spec.name} sign-in didn't finish. Send a message to try again.`,
      "system",
      { veltic: true },
    );
    live.turn = ok ? "pending" : "idle";
    d.body.live = live;
    if (d.status === "waiting") {
      d.status = ok ? "running" : "done";
      d.body.progress = ok ? "Reading your message" : "Sign-in needed · send a message to retry";
    }
    const t = agentTerminal(d);
    if (t) t.status = d.status;
  });
}

/* The code Anthropic's page gives, typed into Claude Code's waiting sign-in. It goes to the
   CLI's terminal and nowhere else: not stored, not logged. */
export async function typeSignInCode(agentd: Agentd, code: string) {
  const clean = code.trim().replace(/\s+/g, "");
  if (!clean) return false;
  return (await agentd.writeInput(SIGNIN_PROCESS, `${clean}\r`)).ok;
}
