import { redactSecrets, resolveRedactionSecrets, schema, type Executor } from "@veltic/db";
import { eq } from "drizzle-orm";
import { embed, ROUTES, type GatewayProgress, type MeteredUsage, type SpendScope } from "@veltic/gateway";
import { telemetrySpan, traceModelCall, withTelemetryScope } from "../../telemetry.ts";
import type { DeskRow } from "./access.ts";
import type { RunRow } from "./briefs.ts";

export async function traceDeskEmbedding(texts: readonly string[], scope: SpendScope) {
  let usage: MeteredUsage | undefined;
  const modelInput = {
    operation: "embeddings" as const,
    messages: texts.map((content) => ({ role: "user", content })),
    maxCostUsd: 0,
    onProgress: undefined as ((event: GatewayProgress) => void | Promise<void>) | undefined,
    recordedUsage: () => usage,
  };
  const result = await traceModelCall(modelInput, async (request) => {
    const data = await embed(
      texts,
      {
        label: scope.label,
        reserve: async () => {
          const reservation = await scope.reserve();
          if (reservation.ok) modelInput.maxCostUsd = reservation.maxCostUsd ?? 0;
          return reservation;
        },
        record: async (value) => {
          usage = value;
          await scope.record(value);
        },
      },
      { onProgress: request.onProgress },
    );
    return {
      data,
      message: { role: "assistant" as const, content: null },
      usage: { prompt: usage?.input ?? 0, completion: 0, cacheRead: usage?.cacheRead ?? 0 },
      costUsd: usage?.costUsd ?? 0,
      served: usage?.served ?? ROUTES.fireworks_embedding!.catalogModel,
      deployment: usage?.deployment ?? "",
      finishReason: "stop",
    };
  });
  return result.data;
}

export async function traceDeskRun<T>(db: Executor, agent: DeskRow, run: RunRow, work: () => Promise<T>) {
  const [version] = run.versionId
    ? await db.select().from(schema.deskVersions).where(eq(schema.deskVersions.id, run.versionId))
    : [];
  let redact: (text: string) => string;
  try {
    const projects = agent.projectId
      ? [{ id: agent.projectId }]
      : await db
          .select({ id: schema.projects.id })
          .from(schema.projects)
          .where(eq(schema.projects.accountId, agent.accountId));
    const secrets = (
      await Promise.all(
        ["00000000-0000-0000-0000-000000000000", ...projects.map((project) => project.id)].map((projectId) =>
          resolveRedactionSecrets(db, {
            accountId: agent.accountId,
            projectId,
            ownerUserId: agent.ownerUserId ?? agent.serviceUserId,
            projectAgent: agent.scope !== "personal",
          }),
        ),
      )
    ).flat();
    redact = (text) => redactSecrets(text, secrets);
  } catch {
    redact = () => "[redaction unavailable]";
  }
  const reasonInput = run.inputs.find((entry) => entry.kind === "desk_run_reason");
  const reason = reasonInput?.data as { trigger?: string } | undefined;
  const trigger =
    reason?.trigger && ["main_merge", "lockfile_change", "release_tag"].includes(reason.trigger)
      ? reason.trigger
      : run.draft || reasonInput?.key === "manual"
        ? "manual"
        : "schedule";
  return withTelemetryScope(
    {
      accountId: agent.accountId,
      projectId: agent.projectId ?? undefined,
      deskId: agent.id,
      runId: run.id,
      deskScope: agent.scope,
      redact,
    },
    () =>
      telemetrySpan(
        "veltic.desk.run",
        {
          "gen_ai.operation.name": "invoke_agent",
          "veltic.desk.scope": agent.scope,
          "veltic.desk.version": version?.number ?? 0,
          "veltic.desk.engine": version?.definition.engine ?? agent.kind,
          "veltic.desk.trigger": trigger,
        },
        async (span) => {
          const result = await work();
          const [saved] = await db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.id, run.id));
          if (saved) {
            if (saved.status === "failed" || saved.status === "uncertain")
              span.setAttribute("error.type", "DeskRunError");
            const items = saved.brief?.items ?? [];
            const commits = saved.inputs.flatMap((entry) => {
              if (entry.kind !== "published_revision" || !entry.data || typeof entry.data !== "object") return [];
              const sha = (entry.data as { sha?: unknown }).sha;
              return typeof sha === "string" && /^[0-9a-f]{40,64}$/i.test(sha) ? [sha] : [];
            });
            span.setAttributes({
              "veltic.desk.outcome": saved.status,
              "veltic.findings.count": items.length + (saved.brief?.omitted ?? 0),
              "veltic.routing.suggestions": items.filter((item) => item.destination === "suggestions").length,
              "veltic.routing.tasks": items.filter((item) => item.destination === "tasks").length,
              ...(commits.length ? { "veltic.commit.sha": [...new Set(commits)] } : {}),
            });
          }
          return result;
        },
        { root: true },
      ),
  );
}
