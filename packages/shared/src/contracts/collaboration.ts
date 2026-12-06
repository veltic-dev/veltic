import { z } from "zod";
import { startAgentInput, workspace } from "../domain/agents.ts";
import { fileRef } from "../domain/board.ts";
import { approvedRunSummary, runSummaryContent, runSummaryDraft, teammateHandoff } from "../domain/collaboration.ts";
import { id, revision, timestamp } from "../domain/common.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const collaborationContracts = {
  draftRunSummary: mutation({
    name: "collaboration.draftSummary",
    path: "/workspaces/:workspaceId/run-summary",
    summary: "Draft a private run summary from structured facts, without prompts",
    scope: "owner",
    input: z.object({ workspaceId: id, expectedRevision: revision, idempotencyKey }),
    output: runSummaryDraft,
  }),
  approveRunSummary: mutation({
    name: "collaboration.approveSummary",
    path: "/run-summaries/:summaryId/approve",
    summary: "Edit and approve a run summary for your published review candidate",
    scope: "owner",
    input: z.object({
      summaryId: id,
      shareId: id,
      content: runSummaryContent,
      expectedRevision: revision,
      idempotencyKey,
    }),
    output: approvedRunSummary,
  }),
  approvedRunSummary: query({
    name: "collaboration.approvedSummary",
    path: "/shared-changes/:shareId/run-summary",
    summary: "Read only the author-approved summary of a published candidate",
    scope: "project",
    input: z.object({ shareId: id }),
    output: approvedRunSummary.nullable(),
  }),
  createTeammateHandoff: mutation({
    name: "collaboration.createHandoff",
    path: "/projects/:projectId/teammate-handoffs",
    summary: "Hand a published candidate and approved summary to a project teammate",
    scope: "project",
    input: z.object({
      projectId: id,
      recipientUserId: z.string().min(1),
      shareId: id.optional(),
      workspaceId: id.optional(),
      taskId: id.optional(),
      files: z.array(fileRef).min(1).max(200).optional(),
      summary: runSummaryContent.optional(),
      /* integrations area: staged file selection. */
      expectedUpdatedAt: timestamp.optional(),
      expectedRevision: revision,
      idempotencyKey,
    }),
    output: teammateHandoff,
  }),
  listTeammateHandoffs: query({
    name: "collaboration.handoffs",
    path: "/projects/:projectId/teammate-handoffs",
    summary: "Your sent and received published teammate handoffs",
    scope: "project",
    input: z.object({ projectId: id }),
    output: z.array(teammateHandoff),
  }),
  startTeammateHandoff: mutation({
    name: "collaboration.startHandoff",
    path: "/teammate-handoffs/:handoffId/start",
    summary: "Start your own private agent from the received published snapshot",
    scope: "owner",
    input: z.object({
      handoffId: id,
      expectedRevision: revision,
      agent: startAgentInput.omit({ projectId: true, taskId: true, repoIds: true, collaboratorId: true }),
      idempotencyKey,
    }),
    output: workspace,
  }),
  cancelTeammateHandoff: mutation({
    name: "collaboration.cancelHandoff",
    path: "/teammate-handoffs/:handoffId/cancel",
    summary: "Cancel a pending handoff you sent or received",
    scope: "project",
    input: z.object({ handoffId: id, expectedRevision: revision, idempotencyKey }),
    output: teammateHandoff,
  }),
};
