import { z } from "zod";
import { agentContracts } from "./agents.ts";
import { boardContracts } from "./board.ts";
import { projectContracts } from "./projects.ts";
import { deskContracts } from "./desks.ts";
import { idempotencyKey } from "./helpers.ts";

const explicitKey = { idempotencyKey: idempotencyKey.optional() };

export const mcpToolSchemas = {
  list_projects: projectContracts.listProjects.input,
  list_tasks: boardContracts.listTasks.input.partial().extend({
    status: boardContracts.moveTask.input.shape.to.optional(),
    query: z.string().trim().max(500).optional(),
  }),
  get_task: boardContracts.getBoardTask.input
    .partial()
    .extend({ taskKey: z.string().trim().min(1).max(100).optional() })
    .refine((input) => Boolean(input.taskId) !== Boolean(input.taskKey), "Supply taskId or taskKey."),
  create_task: boardContracts.createTask.input.omit({ idempotencyKey: true, repos: true }).extend(explicitKey),
  move_task: boardContracts.moveTask.input
    .omit({ idempotencyKey: true, to: true })
    .extend({ status: boardContracts.moveTask.input.shape.to, ...explicitKey }),
  comment_on_task: boardContracts.commentOnTask.input
    .omit({ idempotencyKey: true, attachment: true })
    .extend(explicitKey),
  list_my_agents: agentContracts.listWorkspaces.input,
  get_agent: z.object({ agentId: agentContracts.getWorkspace.input.shape.workspaceId }),
  answer_agent_question: agentContracts.answerQuestion.input.omit({ idempotencyKey: true, workspaceId: true }).extend({
    agentId: agentContracts.getWorkspace.input.shape.workspaceId,
    expectedRevision: boardContracts.moveTask.input.shape.expectedRevision,
    ...explicitKey,
  }),
  start_agent: agentContracts.startDefaultAgent.input.omit({ idempotencyKey: true }).extend(explicitKey),
  get_morning_brief: deskContracts.morningBrief.input,
};
