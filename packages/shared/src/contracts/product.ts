import { z } from "zod";
import { id, revision, timestamp } from "../domain/common.ts";
import {
  productAgent,
  productAgentKind,
  productAgentSettings,
  productMemory,
  productImpact,
  productRun,
  productScorecard,
  productShot,
  productSuggestion,
} from "../domain/product.ts";
import { startAgentInput, workspace } from "../domain/agents.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

const projectInput = { projectId: id };
const agentInput = { agentId: id };
const agentMutation = { ...agentInput, expectedRevision: revision, idempotencyKey };
const suggestionMutation = { suggestionId: id, expectedRevision: revision, idempotencyKey };
export const productContracts = {
  listProductImpacts: query({
    name: "product.impacts",
    path: "/projects/:projectId/suggestion-impacts",
    summary: "Public checks after suggestion fixes merge",
    scope: "project",
    input: z.object({ ...projectInput, taskId: id.optional() }),
    output: z.array(productImpact),
  }),
  listProductAgents: query({
    name: "product.agents",
    path: "/projects/:projectId/product-agents",
    summary: "Project-owned agent definitions",
    scope: "project",
    input: z.object(projectInput),
    output: z.array(productAgent),
  }),
  createProductAgent: mutation({
    name: "product.create",
    path: "/projects/:projectId/product-agents",
    summary: "Create a project agent as an Admin",
    scope: "project",
    input: z.object({
      ...projectInput,
      name: z.string().trim().min(1).max(100),
      kind: productAgentKind,
      settings: productAgentSettings,
      idempotencyKey,
    }),
    output: productAgent,
  }),
  updateProductAgent: mutation({
    name: "product.update",
    path: "/product-agents/:agentId/update",
    summary: "Edit or pause a project agent as an Admin",
    scope: "project",
    input: z.object({
      ...agentMutation,
      name: z.string().trim().min(1).max(100),
      settings: productAgentSettings,
      status: z.enum(["active", "paused"]),
      reason: z.string().max(500).default(""),
    }),
    output: productAgent,
  }),
  deleteProductAgent: mutation({
    name: "product.delete",
    path: "/product-agents/:agentId/delete",
    summary: "Delete a project agent as an Admin",
    scope: "project",
    input: z.object(agentMutation),
    output: z.object({ deleted: z.boolean() }),
  }),
  runProductAgent: mutation({
    name: "product.run",
    path: "/product-agents/:agentId/run",
    summary: "Reserve a bounded project-agent run",
    scope: "project",
    input: z.object(agentMutation),
    output: productRun,
  }),
  proposeProductJourneys: mutation({
    name: "product.proposeJourneys",
    path: "/product-journeys/propose",
    summary: "Propose editable journeys from published source as an Admin",
    scope: "project",
    input: z
      .object({
        agentId: id.optional(),
        projectId: id.optional(),
        expectedRevision: revision,
        idempotencyKey,
      })
      .refine((input) => Boolean(input.agentId) !== Boolean(input.projectId), "Choose one project or agent."),
    output: z.object({ journeys: productAgentSettings.shape.journeys }),
  }),
  listProductRuns: query({
    name: "product.runs",
    path: "/product-agents/:agentId/runs",
    summary: "Last 20 project-agent runs",
    scope: "project",
    input: z.object(agentInput),
    output: z.array(productRun),
  }),
  listProductMemory: query({
    name: "product.memory",
    path: "/product-agents/:agentId/memory",
    summary: "Shared project-agent memory",
    scope: "project",
    input: z.object(agentInput),
    output: z.array(productMemory),
  }),
  forgetProductMemory: mutation({
    name: "product.forget",
    path: "/product-agents/:agentId/forget-memory",
    summary: "Forget a rejected idea as an Admin",
    scope: "project",
    input: z.object({ ...agentMutation, memoryId: id }),
    output: productAgent,
  }),
  productScorecard: query({
    name: "product.scorecard",
    path: "/product-agents/:agentId/scorecard",
    summary: "Suggestion outcomes, spend and cadence",
    scope: "project",
    input: z.object(agentInput),
    output: productScorecard,
  }),
  listProductSuggestions: query({
    name: "product.suggestions",
    path: "/projects/:projectId/suggestions",
    summary: "Evidence-backed project suggestions",
    scope: "project",
    input: z.object(projectInput),
    output: z.array(productSuggestion),
  }),
  acceptProductSuggestion: mutation({
    name: "product.accept",
    path: "/suggestions/:suggestionId/accept",
    summary: "Accept a suggestion into a task",
    scope: "project",
    input: z.object(suggestionMutation),
    output: productSuggestion,
  }),
  rejectProductSuggestion: mutation({
    name: "product.reject",
    path: "/suggestions/:suggestionId/reject",
    summary: "Reject and remember a suggestion",
    scope: "project",
    input: z.object({
      ...suggestionMutation,
      reason: z.string().trim().min(1).max(2000),
      revisitCondition: z.string().max(1000).optional(),
    }),
    output: productSuggestion,
  }),
  snoozeProductSuggestion: mutation({
    name: "product.snooze",
    path: "/suggestions/:suggestionId/snooze",
    summary: "Snooze until a future date",
    scope: "project",
    input: z.object({ ...suggestionMutation, until: timestamp.nullable() }),
    output: productSuggestion,
  }),
  prototypeProductSuggestion: mutation({
    name: "product.prototype",
    path: "/suggestions/:suggestionId/prototype",
    summary: "Build a suggestion with your own private agent",
    scope: "project",
    input: z.object({
      ...suggestionMutation,
      ...startAgentInput.pick({ name: true, prompt: true }).partial().shape,
      ...startAgentInput
        .pick({
          source: true,
          model: true,
          target: true,
          targetId: true,
          hostId: true,
          roleId: true,
          workMode: true,
          repoIds: true,
          collaboratorId: true,
          workflow: true,
        })
        .partial().shape,
      limit: z.number().positive().max(100).default(10),
    }),
    output: z.object({ suggestion: productSuggestion, workspace }),
  }),
  productShot: query({
    name: "product.shot",
    path: "/product-shots/:shotId",
    summary: "Read a project-agent screenshot",
    scope: "project",
    input: z.object({ shotId: z.string().min(1).max(200) }),
    output: productShot,
  }),
};
