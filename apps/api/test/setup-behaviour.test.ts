import { hydrateRepository } from "@veltic/gitsvc";
import { resolveSecrets, schema } from "@veltic/db";
import type { Agentd, ProcessInfo } from "@veltic/sandbox";
import { toolActivity, secretRequestsOf, type WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PiRun } from "../../../packages/agents/src/live/pi-run.ts";
import { appendRunningNow } from "../../../packages/agents/src/live/running-now.ts";
import { mapRepositories } from "../../../packages/agents/src/live/repository-map.ts";
import { deliverWorkspaceSecrets } from "../../../packages/agents/src/live/secrets.ts";
import type { VelticToolHost } from "../../../packages/agents/src/live/pi-tools.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(async () => ctx?.stop());

it("scripts a mapped two-repository setup, file-key answer, previews and an observed final report", async () => {
  const [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  const ids = await loadIds(ctx.app, pawel, sarah);
  const [original] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelFerryman));
  const design = { "mockups/index.html": "<title>Demo</title>" };
  const service = {
    ".gitignore": "*-key.txt\n",
    "package.json": JSON.stringify({ scripts: { dev: "node server.mjs" } }),
    "server.mjs":
      'const key = process.env.SERVICE_KEY || readFileSync("service-key.txt", "utf8");\nserver.listen(4317);',
  };
  for (const [slug, files] of [
    ["setup-design", design],
    ["setup-service", service],
  ] as const) {
    const [created] = await ctx.db
      .insert(schema.repositories)
      .values({ accountId: original!.accountId, projectId: original!.projectId, slug, name: slug, files })
      .returning();
    await hydrateRepository(ctx.db, created!);
  }
  const body: WorkspaceBody = {
    branch: "private",
    collaborators: [],
    progress: "",
    usage: { model: 0, compute: 0, limit: 10 },
    repos: ["setup-design", "setup-service"],
    files: { "setup-design": design, "setup-service": service },
    terminals: [],
    live: { turn: "pending", steps: 0 },
    engine: "live",
    workMode: "build",
  };
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body, status: "running" })
    .where(eq(schema.agentWorkspaces.id, original!.id));
  const row = { ...original!, body, status: "running" };
  const files: Record<string, string> = {};
  const processes: ProcessInfo[] = [];
  const fake = {
    exec: vi.fn<Agentd["exec"]>(async (command) => ({
      code: 0,
      stdout: command.includes("collectRepoConfiguration") ? JSON.stringify(service) : "",
      stderr: "",
      timedOut: false,
    })),
    workspaceHealth: async () => ({
      root: "/workspace",
      agentdDir: "/opt/veltic",
      host: false,
      os: "linux",
      apple: null,
      android: null,
    }),
    processes: async () => processes,
    serveStatic: async (input: { repo: string; dir: string; name: string; recommended?: boolean }) => {
      const process = {
        name: input.name,
        repo: input.repo,
        command: "managed-static",
        cwd: `${input.repo}/${input.dir}`,
        port: 4316,
        status: "running",
        recommended: input.recommended,
        exitCode: null,
        startedAt: Date.now(),
        lastSeq: 0,
      } as ProcessInfo;
      processes.push(process);
      return process;
    },
    startProcess: async (input: { name: string; cwd?: string; command: string; port?: number; repo?: string }) => {
      expect(files["setup-service/service-key.txt"]).toBe("test-file-credential");
      const process = {
        ...input,
        cwd: input.cwd!,
        status: "running",
        exitCode: null,
        startedAt: Date.now(),
        lastSeq: 0,
      } as ProcessInfo;
      processes.push(process);
      return process;
    },
    stopProcess: async () => ({ ok: true }),
    freePort: async () => ({ ok: true }),
    logs: async () => ({ status: "running", lines: [] }),
    egressSecrets: async () => ({ intercepting: true, rejected: [] }),
    readFile: async (path: string) => ({ content: files[path] ?? null, missing: !(path in files) }),
    writeFiles: vi.fn<Agentd["writeFiles"]>(async (written) => {
      Object.assign(files, written);
      return { ok: true };
    }),
    deleteFiles: async () => ({ ok: true }),
  } as unknown as Agentd;
  const run = new PiRun({ db: ctx.db, secret: "test", gatewayUrl: "http://unused", log: () => {} }, row, fake);
  const script = run as unknown as {
    host(): VelticToolHost;
    handle(event: unknown, context?: { stepId: string | null; startedAt: number }): Promise<void>;
  };
  const host = script.host();
  const plan = [
    { id: "map", text: "Map both repositories and how they relate", status: "in_progress" as const },
    { id: "install", text: "Install independent dependencies concurrently", status: "pending" as const },
    { id: "preview", text: "Start and check both previews", status: "pending" as const },
  ];
  const message = (text: string) =>
    script.handle({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } });
  const call = async (id: string, name: string, args: unknown, action: () => Promise<unknown>) => {
    await script.handle({ type: "tool_execution_start", toolCallId: id, toolName: name, args });
    const result = await action();
    await script.handle({
      type: "tool_execution_end",
      toolCallId: id,
      toolName: name,
      result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      isError: false,
      durationMs: 15,
    });
  };
  await call("plan-call", "plan", { items: plan }, () => host.plan(plan));
  await message("Mapping both repositories.");
  const map = mapRepositories([
    { slug: "setup-design", files: design },
    { slug: "setup-service", files: service },
  ]);
  expect(map.map((item) => item.repo)).toEqual(body.repos);
  expect(map[0]!.staticDirectories).toEqual([{ dir: "mockups", entry: "mockups/index.html" }]);
  await message("Mapped the mockups and the server, which needs a file key.");
  await host.plan(
    plan.map((item) => ({
      ...item,
      status: item.id === "map" ? "done" : item.id === "install" ? "in_progress" : "pending",
    })),
  );
  await message("Installing dependencies while the key request waits.");
  const config = (await host.detectConfiguration!("setup-service")) as {
    secrets: Array<{ name: string; delivery: { repo: string; path: string }; why: string }>;
  };
  expect(config.secrets[0]).toMatchObject({
    name: "SERVICE_KEY",
    delivery: { repo: "setup-service", path: "service-key.txt" },
  });
  await host.requestSecrets!(config.secrets);
  const question = (
    await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, row.id))
  ).findLast((event) => event.kind === "question" && (event.data as { kind?: string }).kind === "secret")!;
  expect(secretRequestsOf(question.data)[0]!.delivery?.path).toBe("service-key.txt");
  const answered = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
    questionId: `${row.id}:${question.seq}`,
    expectedRevision: Number((question.data as { requestRevision: number }).requestRevision),
    idempotencyKey: key(),
    items: [{ name: "SERVICE_KEY", value: "test-file-credential", mode: "app", hosts: [] }],
  });
  expect(answered.status, answered.message).toBe(200);
  const secrets = await resolveSecrets(ctx.db, { ...row, workspaceId: row.id });
  await deliverWorkspaceSecrets({
    agentd: fake,
    repos: body.repos,
    workspaceId: row.id,
    liveSecret: "test",
    secrets,
    onHost: false,
  });
  expect(fake.writeFiles).toHaveBeenCalledWith(
    expect.objectContaining({ "setup-service/service-key.txt": "test-file-credential" }),
    { mode: 0o600 },
  );
  expect(files["setup-service/.git/info/exclude"]).toContain("/service-key.txt");
  await call(
    "install-call",
    "bash",
    {
      command: "npm install > /tmp/install.log 2>&1 & install_pid=$!; wait $install_pid",
      description: "Install the server dependencies",
      cwd: "setup-service",
    },
    () => fake.exec("npm install", { cwd: "setup-service" }),
  );
  await message("Installed the dependencies; the file key is available.");
  await host.plan(plan.map((item) => ({ ...item, status: item.id === "preview" ? "in_progress" : "done" })));
  const capturedAt = Date.now() - 20;
  await script.handle(
    {
      type: "tool_execution_start",
      toolCallId: "queued-read",
      toolName: "read",
      args: { path: "setup-service/server.mjs" },
    },
    { stepId: "install", startedAt: capturedAt },
  );
  await script.handle({
    type: "tool_execution_end",
    toolCallId: "queued-read",
    result: { content: [] },
    isError: false,
    durationMs: 20,
  });
  await message("Starting a preview for each repository.");
  await call(
    "static-call",
    "serve_static",
    {
      repo: "setup-design",
      dir: "mockups",
      name: "mockups",
      description: "Start the mockups preview",
      recommended: true,
    },
    () =>
      host.serveStatic!({
        repo: "setup-design",
        dir: "mockups",
        name: "mockups",
        description: "Start the mockups preview",
        recommended: true,
      }),
  );
  await call(
    "server-call",
    "start_app",
    { cwd: "setup-service", name: "site", port: 4317, description: "Start the keyed server" },
    () =>
      host.startApp({
        cwd: "setup-service",
        name: "site",
        port: 4317,
        command: "node server.mjs",
        service: "web",
        description: "Start the keyed server",
      }),
  );
  await message("Started both previews and checked their process state.");
  await host.plan(plan.map((item) => ({ ...item, status: "done" })));
  await message("Setup is complete.");
  await appendRunningNow(ctx.db, row, fake);
  const events = await ctx.db
    .select()
    .from(schema.agentEvents)
    .where(eq(schema.agentEvents.workspaceId, row.id))
    .orderBy(schema.agentEvents.seq);
  const tools = events
    .filter((event) =>
      ["install-call", "static-call", "server-call"].includes(
        String((event.data as { tool?: { id: string } }).tool?.id),
      ),
    )
    .map((event) => toolActivity.parse((event.data as { tool: unknown }).tool));
  expect(tools.map((tool) => tool.stepId)).toEqual(["install", "preview", "preview"]);
  const queuedRead = events.find((event) => (event.data as { tool?: { id: string } }).tool?.id === "queued-read")!;
  expect(toolActivity.parse((queuedRead.data as { tool: unknown }).tool)).toMatchObject({
    stepId: "install",
    startedAt: new Date(capturedAt).toISOString(),
  });
  expect(tools.map((tool) => tool.repo)).toEqual(["setup-service", "setup-design", "setup-service"]);
  expect(tools.every((tool) => tool.status === "completed" && tool.description && tool.durationMs === 15)).toBe(true);
  expect(events.some((event) => (event.data as { tool?: { name: string } }).tool?.name === "plan")).toBe(false);
  const final = events.findLast((event) => event.kind === "agent")!;
  expect(final.text).toContain("**Running now**");
  expect(final.data).toMatchObject({
    stepId: null,
    runningNow: {
      services: [
        { repo: "setup-design", status: "running", recommended: true },
        { repo: "setup-service", status: "running" },
      ],
      missingKeys: [],
    },
  });
  expect(JSON.stringify(events)).not.toContain("test-file-credential");
  expect((await trpc(ctx.app, sarah, "query", "agents.get", { workspaceId: row.id })).code).toBe("NOT_FOUND");
});
