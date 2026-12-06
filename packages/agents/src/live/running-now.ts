import { resolveSecrets, schema, type Db } from "@veltic/db";
import type { Agentd, ProcessInfo } from "@veltic/sandbox";
import { runningNow, secretRequestsOf, type RunningNow, type WorkspaceBody } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { forEngine, type Row } from "../store.ts";
import { redactWorkspaceData } from "../redaction.ts";
import { firstRunNextSteps } from "./task-proposals.ts";

export function runningNowReport(
  body: WorkspaceBody,
  processes: ProcessInfo[] | null,
  workspaceId: string,
  missingKeys: RunningNow["missingKeys"] = [],
  now = new Date(),
): RunningNow {
  const declared = body.live?.processes ?? [];
  const repoOf = (process: ProcessInfo) =>
    process.repo ??
    body.repos.find(
      (repo) =>
        process.cwd === repo ||
        process.cwd.startsWith(`${repo}/`) ||
        process.cwd.includes(`/${repo}/`) ||
        process.cwd.endsWith(`/${repo}`),
    ) ??
    declared.find((app) => app.name === process.name)?.repo;
  const services: RunningNow["services"] = body.repos.flatMap<RunningNow["services"][number]>((repo) => {
    const actual = processes?.filter((process) => process.port && repoOf(process) === repo) ?? [];
    if (!actual.length)
      return [
        {
          repo,
          name: null,
          port: null,
          status: processes ? ("nothing running" as const) : ("unknown" as const),
          previewUrl: null,
          recommended: false,
        },
      ];
    return actual.map((process) => ({
      repo,
      name: process.name,
      port: process.port!,
      status: process.status === "running" ? ("running" as const) : ("stopped" as const),
      previewUrl:
        process.status === "running"
          ? `/preview-app/w/${encodeURIComponent(workspaceId)}?service=${encodeURIComponent(`app-${process.name}`)}`
          : null,
      recommended: declared.find((app) => app.name === process.name)?.recommended ?? process.recommended ?? false,
    }));
  });
  return runningNow.parse({ checkedAt: now.toISOString(), services, missingKeys });
}
const cell = (text: string) => text.replace(/[|\r\n]/g, " ");
export function runningNowText(report: RunningNow) {
  return [
    "**Running now**",
    "",
    "| Repository | Service | Port | Status | Preview |",
    "| --- | --- | --- | --- | --- |",
    ...report.services.map(
      (service) =>
        `| ${cell(service.repo)} | ${cell(service.name ?? "")} | ${service.port ?? ""} | ${service.status} | ${service.previewUrl ? `[Open preview](${service.previewUrl})` : ""} |`,
    ),
    report.missingKeys.length
      ? `\nMissing keys: ${report.missingKeys.map((key) => `${key.name}${key.path ? ` (${key.repo ? `${key.repo}/` : ""}${key.path})` : ""}`).join(", ")}.`
      : "",
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

/* Process observations happen outside the transaction; only the final owned message is changed. */
export async function appendRunningNow(db: Db, row: Row, agentd: Pick<Agentd, "processes">, afterSeq = 0) {
  const processes = await agentd.processes().catch(() => null);
  await db.transaction(async (tx) => {
    const draft = await forEngine(tx, row.accountId, row.id);
    if (!draft || draft.ownerUserId !== row.ownerUserId) return;
    const final = draft.stored.findLast((event) => event.kind === "agent" && event.seq > afterSeq);
    if (!final) return;
    const configured = new Set(
      (await resolveSecrets(tx, { ...row, workspaceId: row.id })).map((secret) => secret.name),
    );
    const missingKeys = draft.stored
      .filter((event) => event.kind === "question" && event.data.kind === "secret")
      .flatMap((event) => {
        return secretRequestsOf(event.data)
          .filter((request) => !configured.has(request.name))
          .map((request) => ({
            name: request.name,
            repo: request.delivery?.repo,
            path: request.delivery?.path,
          }));
      });
    const uniqueMissing = [...new Map(missingKeys.map((key) => [key.name, key])).values()];
    const report = await redactWorkspaceData(tx, row, runningNowReport(draft.body, processes, row.id, uniqueMissing));
    for (const app of draft.body.live?.processes ?? []) {
      const actual = processes?.find((process) => process.name === app.name);
      app.status = processes ? (actual?.status === "running" ? "running" : "stopped") : "unknown";
      const terminal = draft.body.terminals.find((item) => item.id === `app-${app.name}`);
      if (terminal) terminal.status = app.status;
    }
    const base = typeof final.data.reportBaseText === "string" ? final.data.reportBaseText : final.text;
    await tx
      .update(schema.agentEvents)
      .set({
        text: `${base}\n\n${runningNowText(report)}`,
        data: { ...final.data, reportBaseText: base, runningNow: report },
      })
      .where(
        and(
          eq(schema.agentEvents.workspaceId, row.id),
          eq(schema.agentEvents.accountId, row.accountId),
          eq(schema.agentEvents.ownerUserId, row.ownerUserId),
          eq(schema.agentEvents.seq, final.seq),
        ),
      );
    firstRunNextSteps(draft);
    await draft.commit(tx, { bump: false });
  });
}
