import { requireProjectModel, schema, type Db } from "@veltic/db";
import {
  agentModel,
  COMPANIES,
  modelAllowed,
  modelBackup,
  VelticError,
  type ModelPolicy,
  type WorkspaceBody,
} from "@veltic/shared";
import { eq } from "drizzle-orm";
import { liveOf, update } from "./common.ts";

export interface ModelProgress {
  type: "started" | "retry" | "fallback" | "waiting" | "finished" | "response";
  model: string;
  deployment: string;
  startedAt: number;
  attempt: 0 | 1;
  reason?: "deployment" | "backup";
  retryAfterMs?: number;
  boundUsd?: number;
}

export async function workspaceBackupModel(
  db: Db,
  workspace: { accountId: string; ownerUserId: string; projectId: string; body: unknown },
) {
  const body = workspace.body as WorkspaceBody;
  if ((body.aiAccess?.source ?? "veltic") !== "veltic") return undefined;
  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, workspace.accountId));
  const settings = account?.settings as { modelBackup?: unknown; models?: ModelPolicy } | undefined;
  const backup = modelBackup.safeParse(settings?.modelBackup);
  if (!backup.success || !backup.data.enabled || !modelAllowed("veltic", backup.data.model, settings?.models))
    return undefined;
  try {
    await requireProjectModel(
      db,
      { accountId: workspace.accountId, userId: workspace.ownerUserId },
      workspace.projectId,
      "veltic",
      backup.data.model,
    );
  } catch (error) {
    if (error instanceof VelticError && error.code === "BAD_REQUEST") return undefined;
    throw error;
  }
  return backup.data.model;
}

export async function modelProgress(db: Db, workspaceId: string, event: ModelProgress) {
  if (event.type === "finished") return;
  const [row] = await db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspaceId));
  if (!row) return;
  await update(db, row, (draft) => {
    const live = liveOf(draft.body);
    const id = String(event.startedAt);
    if (draft.status === "running") {
      live.modelCall = {
        id,
        startedAt: event.startedAt,
        model: event.model,
        provider: (() => {
          const provider = agentModel(draft.body.aiAccess?.source ?? "veltic", event.model)?.provider;
          return provider && provider !== "fireworks" ? (COMPANIES[provider]?.name ?? provider) : "Fireworks";
        })(),
        deployment: event.deployment,
        phase:
          event.type === "waiting"
            ? "unavailable"
            : event.type === "retry" || (event.type === "started" && event.attempt === 1)
              ? "retrying"
              : "waiting",
        attempt: event.attempt,
        boundUsd: event.boundUsd ?? live.modelCall?.boundUsd,
        responseStarted: event.type === "response",
        ...(event.type === "waiting" ? { retryAt: Date.now() + (event.retryAfterMs ?? 60_000) } : {}),
      };
    }
    if (event.type === "fallback") {
      const key = `${event.reason}:${event.model}:${event.deployment}`;
      if (!live.modelNotices?.includes(key)) {
        const text =
          event.reason === "backup"
            ? `DeepSeek's main endpoint is slow; continuing on ${event.model}, as your organization allows.`
            : "DeepSeek's main endpoint is slow; continuing on a pinned deployment of the same model.";
        draft.event(text, "system", { veltic: true, modelFallback: true });
        live.modelNotices = [...(live.modelNotices ?? []), key].slice(-20);
      }
    }
    draft.body.live = live;
  });
}
