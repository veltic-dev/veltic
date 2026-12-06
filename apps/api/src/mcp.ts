import { hostHeaderValidation, originValidation } from "@modelcontextprotocol/fastify";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Db } from "@veltic/db";
import {
  isVelticError,
  mcpToolSchemas,
  notFound,
  VelticError,
  type AgentEvent,
  type OperationContract,
  type WorkspaceBody,
  type Workspace,
} from "@veltic/shared";
import type { FastifyInstance } from "fastify";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { requireTokenScope, resolveAccessToken, type TokenCaller } from "./access-tokens.ts";
import { agentOps } from "./domains/agents.ts";
import { boardOps } from "./domains/board.ts";
import { deskOps } from "./domains/desks.ts";
import { projectOps } from "./domains/projects.ts";
import type { ApiConfig } from "./env.ts";
import { runMutation } from "./ledger.ts";
import type { Op } from "./op.ts";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}
function agentSummary(workspace: Workspace) {
  const body = workspace.body as unknown as WorkspaceBody;
  return {
    id: workspace.id,
    projectId: workspace.projectId,
    taskId: workspace.taskId,
    name: workspace.name,
    status: workspace.status,
    model: workspace.model,
    revision: workspace.revision,
    updatedAt: workspace.updatedAt,
    limitUsd: body.usage?.limit,
    progress: body.progress ?? null,
  };
}
type AnyOp = { contract: OperationContract; run: (ctx: never, input: never) => Promise<unknown> };

function serverFor(db: Db, caller: TokenCaller, sessionId: string | null) {
  const server = new McpServer({ name: "veltic", version: "1.0.0" });
  const ctx = { ...caller, db };
  async function invoke<O extends AnyOp>(
    operation: O,
    input: object,
    key?: string,
  ): Promise<z.infer<O["contract"]["output"]>> {
    const op = operation as unknown as Op;
    const parsed = op.contract.input.parse({ ...input, ...(key ? { idempotencyKey: key } : {}) });
    const result =
      op.contract.kind === "mutation"
        ? await runMutation(db, caller, op, parsed as Parameters<typeof runMutation>[3])
        : await op.run(ctx, parsed);
    return operation.contract.output.parse(result) as z.infer<O["contract"]["output"]>;
  }
  function tool<I extends z.ZodObject>(
    name: string,
    description: string,
    operation: string,
    inputSchema: I,
    run: (input: z.infer<I>, key: string) => Promise<unknown>,
    summary: string,
  ) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: inputSchema as z.ZodObject,
        annotations: { readOnlyHint: !operation.match(/create|move|comment|answer|start/), openWorldHint: false },
      },
      async (input, context) => {
        try {
          requireTokenScope(caller, operation);
          if (!sessionId) throw new VelticError("UNAUTHORIZED", "Initialize an MCP session before calling tools.");
          const explicit = (input as Record<string, unknown>).idempotencyKey;
          const key = `mcp-${createHash("sha256")
            .update(
              JSON.stringify(
                canonical({
                  tokenId: caller.accessTokenId,
                  sessionId,
                  name,
                  ...(typeof explicit === "string" ? { explicit } : { requestId: context.mcpReq.id, input }),
                }),
              ),
            )
            .digest("hex")}`;
          const data = await run(input as z.infer<I>, key);
          const structuredContent = JSON.parse(JSON.stringify({ data })) as Record<string, unknown>;
          return {
            content: [{ type: "text" as const, text: `${summary}\n${JSON.stringify(canonical(data))}` }],
            structuredContent,
          };
        } catch (error) {
          const code = isVelticError(error) ? error.code : error instanceof z.ZodError ? "BAD_REQUEST" : "INTERNAL";
          const message = isVelticError(error)
            ? error.message
            : error instanceof z.ZodError
              ? "Invalid tool arguments."
              : "Something went wrong.";
          let currentRevision: number | undefined;
          if (code === "STALE_REVISION") {
            const target = input as Record<string, unknown>;
            if (typeof target.taskId === "string") {
              const current = await invoke(boardOps.getTask, { taskId: target.taskId });
              currentRevision = current.task.revision;
            } else if (typeof target.agentId === "string") {
              const current = await invoke(agentOps.getWorkspace, { workspaceId: target.agentId });
              currentRevision = current.revision;
            }
          }
          const result = { error: { code, message, ...(currentRevision === undefined ? {} : { currentRevision }) } };
          return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          };
        }
      },
    );
  }
  const schemas = mcpToolSchemas;
  const projects = () => invoke(projectOps.listProjects, {});
  tool(
    "list_projects",
    "List projects you belong to.",
    "projects.list",
    schemas.list_projects,
    projects,
    "Your projects.",
  );
  tool(
    "list_tasks",
    "List shared tasks. Optionally filter by project, status or title and description text.",
    "board.listTasks",
    schemas.list_tasks,
    async (input) => {
      const ids = input.projectId ? [input.projectId] : (await projects()).map((project) => project.id);
      const tasks = (await Promise.all(ids.map((projectId) => invoke(boardOps.listTasks, { projectId })))).flat();
      const query = input.query?.toLocaleLowerCase();
      return tasks.filter(
        (task) =>
          (!input.status || task.status === input.status) &&
          (!query || `${task.key} ${task.title} ${task.description}`.toLocaleLowerCase().includes(query)),
      );
    },
    "Shared board tasks.",
  );
  tool(
    "get_task",
    "Read a task by taskId or taskKey, including description, rubric criteria, comments and linked reviews with their latest rubric check verdicts.",
    "board.getTask",
    schemas.get_task,
    async (input) => {
      if (input.taskId) return invoke(boardOps.getTask, { taskId: input.taskId });
      for (const project of await projects()) {
        const tasks = await invoke(boardOps.listTasks, { projectId: project.id });
        const task = tasks.find((item) => item.key.toUpperCase() === input.taskKey!.toUpperCase());
        if (task) return invoke(boardOps.getTask, { taskId: task.id });
      }
      throw notFound("Task");
    },
    "Task context and discussion.",
  );
  tool(
    "create_task",
    "Create a shared task assigned to you.",
    "board.createTask",
    schemas.create_task,
    (input, key) => invoke(boardOps.createTask, { ...input, repos: [] }, key),
    "Task created.",
  );
  tool(
    "move_task",
    "Move a task using its current expectedRevision. Read it again if the revision is stale.",
    "board.moveTask",
    schemas.move_task,
    ({ status, ...input }, key) => invoke(boardOps.moveTask, { ...input, to: status }, key),
    "Task moved.",
  );
  tool(
    "comment_on_task",
    "Add a shared comment to a task.",
    "board.commentOnTask",
    schemas.comment_on_task,
    (input, key) => invoke(boardOps.commentOnTask, input, key),
    "Comment added.",
  );
  tool(
    "list_my_agents",
    "List only your own private agents, optionally in one project.",
    "agents.listMine",
    schemas.list_my_agents,
    async (input) => (await invoke(agentOps.listWorkspaces, input)).map(agentSummary),
    "Your private agents.",
  );
  tool(
    "get_agent",
    "Read your agent's status, revision, plan, recent messages and open question.",
    "agents.get",
    schemas.get_agent,
    async ({ agentId }) => {
      const workspace = await invoke(agentOps.getWorkspace, { workspaceId: agentId });
      const body = workspace.body as unknown as WorkspaceBody;
      let after = 0;
      let recent: AgentEvent[] = [];
      let question: AgentEvent | undefined;
      for (;;) {
        const events = await invoke(agentOps.listEvents, { workspaceId: agentId, after });
        for (const event of events) {
          if (event.kind === "question" && !Object.hasOwn(body.answered ?? {}, String(event.seq))) question = event;
        }
        recent = [...recent, ...events.filter((event) => ["user", "agent", "question"].includes(event.kind))].slice(
          -20,
        );
        if (events.length < 500) break;
        after = events.at(-1)!.seq;
      }
      return {
        id: workspace.id,
        projectId: workspace.projectId,
        taskId: workspace.taskId,
        name: workspace.name,
        status: workspace.status,
        revision: workspace.revision,
        model: workspace.model,
        updatedAt: workspace.updatedAt,
        plan: body.live?.plan ?? body.product?.steps ?? [],
        messages: recent.map(({ seq, kind, text, createdAt }) => ({ seq, kind, text, createdAt })),
        openQuestion: question
          ? { seq: question.seq, text: question.text, options: question.data.options ?? [] }
          : null,
      };
    },
    "Your agent's current context.",
  );
  tool(
    "answer_agent_question",
    "Answer your agent's question using its seq and current expectedRevision.",
    "agents.answer",
    schemas.answer_agent_question,
    async ({ agentId, ...input }, key) =>
      agentSummary(await invoke(agentOps.answerQuestion, { ...input, workspaceId: agentId }, key)),
    "Question answered.",
  );
  tool(
    "start_agent",
    "Start your own agent with your saved default model, project defaults and normal budget checks.",
    "agents.startDefault",
    schemas.start_agent,
    async (input, key) => agentSummary(await invoke(agentOps.startDefaultAgent, input, key)),
    "Agent started.",
  );
  tool(
    "get_morning_brief",
    "Read your morning brief from Desks you can access.",
    "desks.morning",
    schemas.get_morning_brief,
    () => invoke(deskOps.morning, {}),
    "Your morning brief.",
  );
  return server;
}

export function registerMcp(app: FastifyInstance, db: Db, config: ApiConfig) {
  const sign = (value: string) =>
    createHmac("sha256", config.authSecret).update(`mcp-session:${value}`).digest("base64url");
  const issueSession = (tokenId: string) => {
    const value = Buffer.from(
      JSON.stringify({ tokenId, nonce: randomUUID(), expires: Date.now() + 86400_000 }),
    ).toString("base64url");
    return `${value}.${sign(value)}`;
  };
  const validSession = (value: string, tokenId: string) => {
    const [body, signature, extra] = value.split(".");
    if (!body || !signature || extra || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return false;
    const expected = sign(body);
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;
    try {
      const decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
      return decoded.tokenId === tokenId && typeof decoded.expires === "number" && decoded.expires > Date.now();
    } catch {
      return false;
    }
  };
  const hosts = [
    ...new Set([
      new URL(config.apiOrigin).hostname,
      new URL(config.webOrigin).hostname,
      ...(!config.production ? ["localhost", "127.0.0.1", "[::1]"] : []),
    ]),
  ];
  app.route({
    method: ["POST", "GET", "DELETE"],
    url: "/mcp",
    schema: { hide: true },
    bodyLimit: 65536,
    onRequest: [hostHeaderValidation(hosts), originValidation(hosts)],
    handler: async (request, reply) => {
      reply.header("cache-control", "no-store");
      const caller = await resolveAccessToken(db, request.headers.authorization);
      if (!caller)
        return reply
          .code(401)
          .header("www-authenticate", "Bearer")
          .send({ error: "A valid personal access token is required." });
      const body = request.body as { method?: string } | undefined;
      const header = request.headers["mcp-session-id"];
      if (header !== undefined && (typeof header !== "string" || !validSession(header, caller.accessTokenId)))
        return reply.code(400).send({ error: "Invalid or expired MCP session. Initialize a new session." });
      const sessionId =
        body?.method === "initialize" ? issueSession(caller.accessTokenId) : typeof header === "string" ? header : null;
      const handler = createMcpHandler(() => serverFor(db, caller, sessionId));
      reply.hijack();
      reply.raw.setHeader("cache-control", "no-store");
      if (sessionId) reply.raw.setHeader("Mcp-Session-Id", sessionId);
      try {
        await toNodeHandler(handler)(request.raw, reply.raw, request.body);
      } finally {
        await handler.close();
      }
    },
  });
}
