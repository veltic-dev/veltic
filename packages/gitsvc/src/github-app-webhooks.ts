import { schedule, schema, type Executor, type JobHandler } from "@veltic/db";
import { VelticError } from "@veltic/shared";
import { and, eq, inArray } from "drizzle-orm";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  clearGithubInstallationTokens,
  githubAppJwt,
  githubRequest,
  loadGithubAppConfiguration,
  type GithubInstallationResponse,
  type GithubRepositoryResponse,
} from "./github-app-client.ts";
import { markGithubRepositoriesUnavailable } from "./github-app.ts";

export const GITHUB_APP_WEBHOOK_JOB = "githubApp.webhook";
const { githubInstallations, githubInstallationRepositories, githubWebhookDeliveries } = schema;
export function verifyGithubWebhookSignature(body: Buffer, signature: string | undefined, secret: string) {
  if (!signature || !/^sha256=[a-f\d]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const supplied = Buffer.from(signature.slice(7), "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export function githubWebhookDedupeKey(event: string, payload: unknown) {
  const body = object(payload);
  const entity = object(
    body.comment ?? body.review ?? body.check_run ?? body.check_suite ?? body.pull_request ?? body.issue,
  );
  const identity = [
    event,
    object(body.installation).id,
    object(body.repository).id,
    body.action,
    entity.id,
    entity.updated_at ?? entity.head_sha ?? object(entity.head).sha ?? body.after,
    body.ref,
    // Providers occasionally omit IDs/timestamps; the signed body still gives stable identity.
    !entity.id || !(entity.updated_at ?? entity.head_sha ?? object(entity.head).sha ?? body.after) ? payload : null,
  ];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}
interface GithubWebhookPayload {
  action?: string;
  repository_selection?: "all" | "selected";
  installation?: { id?: number; repository_selection?: "all" | "selected"; account?: { login: string; type: string } };
  repositories_added?: GithubRepositoryResponse[];
  repositories_removed?: Array<{ id: number; full_name: string }>;
}
export async function receiveGithubAppWebhook(
  db: Executor,
  input: { body: Buffer; signature?: string; deliveryId: string; event: string },
) {
  const config = await loadGithubAppConfiguration(db);
  if (!config || !verifyGithubWebhookSignature(input.body, input.signature, config.webhookSecret))
    throw new VelticError("UNAUTHORIZED", "Invalid GitHub webhook signature.");
  if (!/^[\w-]{1,200}$/.test(input.deliveryId))
    throw new VelticError("BAD_REQUEST", "A GitHub delivery ID is required.");
  let payload: GithubWebhookPayload;
  try {
    payload = JSON.parse(input.body.toString("utf8")) as GithubWebhookPayload;
  } catch {
    throw new VelticError("BAD_REQUEST", "Invalid GitHub webhook payload.");
  }
  if (!payload || typeof payload !== "object") throw new VelticError("BAD_REQUEST", "Invalid GitHub webhook payload.");
  if (
    ![
      "installation",
      "installation_repositories",
      "push",
      "pull_request",
      "check_suite",
      "check_run",
      "issues",
      "pull_request_review",
      "pull_request_review_comment",
    ].includes(input.event)
  )
    return { accepted: true, duplicate: false };
  const installationId = payload.installation?.id;
  if (!Number.isSafeInteger(installationId) || !installationId)
    throw new VelticError("BAD_REQUEST", "The GitHub installation is missing.");
  return db.transaction(async (tx) => {
    const [installation] = await tx
      .select()
      .from(githubInstallations)
      .where(eq(githubInstallations.installationId, String(installationId)));
    /* An app can be installed before it is linked to a Veltic organization. The
       authenticated user callback, rather than a webhook, establishes that grant. */
    if (!installation || installation.status === "disconnected") return { accepted: true, duplicate: false };
    const [delivery] = await tx
      .insert(githubWebhookDeliveries)
      .values({
        accountId: installation.accountId,
        installationId: installation.id,
        deliveryId: input.deliveryId,
        dedupeKey: githubWebhookDedupeKey(input.event, payload),
        event: input.event,
        payload,
      })
      .onConflictDoNothing()
      .returning({ id: githubWebhookDeliveries.id });
    if (!delivery) return { accepted: true, duplicate: true };
    await schedule(tx, {
      accountId: installation.accountId,
      kind: GITHUB_APP_WEBHOOK_JOB,
      payload: { deliveryId: delivery.id },
    });
    return { accepted: true, duplicate: false };
  });
}

export interface VerifiedGithubDelivery {
  accountId: string;
  installationId: string;
  deliveryId: string;
  event: string;
  payload: unknown;
}
export function githubAppWebhookJobWithDelivery(
  deliver: (db: Executor, delivery: VerifiedGithubDelivery) => Promise<void>,
): JobHandler {
  return (executor, { accountId, payload: job }) =>
    executor.transaction(async (db) => {
      const [delivery] = await db
        .select()
        .from(githubWebhookDeliveries)
        .where(
          and(eq(githubWebhookDeliveries.id, String(job.deliveryId)), eq(githubWebhookDeliveries.accountId, accountId)),
        )
        .for("update");
      if (!delivery || delivery.processedAt) return;
      const [installation] = await db
        .select()
        .from(githubInstallations)
        .where(and(eq(githubInstallations.id, delivery.installationId), eq(githubInstallations.accountId, accountId)))
        .for("update");
      if (!installation || installation.status === "disconnected") return;
      const payload = delivery.payload as GithubWebhookPayload;
      if (
        installation.status !== "deleted" &&
        delivery.event === "installation" &&
        ["deleted", "suspend", "unsuspend"].includes(payload.action ?? "")
      ) {
        let status: "deleted" | "suspended" | "connected" = "deleted";
        if (payload.action !== "deleted") {
          const config = await loadGithubAppConfiguration(db);
          if (!config)
            throw new VelticError(
              "BAD_REQUEST",
              "The GitHub App is unavailable. Ask the instance operator to check setup.",
            );
          const current = await githubRequest<GithubInstallationResponse>(
            `/app/installations/${encodeURIComponent(installation.installationId)}`,
            { token: githubAppJwt(config) },
          );
          if (
            String(current.id) !== installation.installationId ||
            !(current.suspended_at === null || typeof current.suspended_at === "string")
          )
            throw new VelticError("BAD_REQUEST", "GitHub returned an invalid installation status.");
          status = current.suspended_at ? "suspended" : "connected";
        }
        await db
          .update(githubInstallations)
          .set({ status, revision: installation.revision + 1, updatedAt: new Date() })
          .where(eq(githubInstallations.id, installation.id));
        if (status !== "connected") {
          await db
            .update(githubInstallationRepositories)
            .set({ available: false, updatedAt: new Date() })
            .where(
              and(
                eq(githubInstallationRepositories.accountId, accountId),
                eq(githubInstallationRepositories.installationId, installation.id),
              ),
            );
          await markGithubRepositoriesUnavailable(db, installation);
        }
        clearGithubInstallationTokens(installation.installationId);
      }
      if (installation.status !== "deleted" && delivery.event === "installation_repositories") {
        const removed = payload.repositories_removed ?? [];
        if (removed.length) {
          await db
            .update(githubInstallationRepositories)
            .set({ available: false, updatedAt: new Date() })
            .where(
              and(
                eq(githubInstallationRepositories.accountId, accountId),
                eq(githubInstallationRepositories.installationId, installation.id),
                inArray(
                  githubInstallationRepositories.githubRepositoryId,
                  removed.map((repo) => String(repo.id)),
                ),
              ),
            );
          await markGithubRepositoriesUnavailable(
            db,
            installation,
            removed.map((repo) => repo.full_name),
            undefined,
            removed.map((repo) => String(repo.id)),
          );
        }
        for (const repo of payload.repositories_added ?? []) {
          const owner = repo.owner?.login ?? repo.full_name.split("/")[0] ?? "";
          const values = {
            accountId,
            installationId: installation.id,
            githubRepositoryId: String(repo.id),
            fullName: repo.full_name,
            name: repo.name ?? repo.full_name.split("/").at(-1) ?? "",
            owner,
            private: repo.private ?? false,
            defaultBranch: repo.default_branch ?? "main",
            available: true,
            updatedAt: new Date(),
          };
          await db
            .insert(githubInstallationRepositories)
            .values(values)
            .onConflictDoUpdate({
              target: [
                githubInstallationRepositories.installationId,
                githubInstallationRepositories.githubRepositoryId,
              ],
              set: values,
            });
        }
        const selection = payload.repository_selection ?? payload.installation?.repository_selection;
        await db
          .update(githubInstallations)
          .set({
            ...(selection ? { repositorySelection: selection } : {}),
            revision: installation.revision + 1,
            updatedAt: new Date(),
          })
          .where(eq(githubInstallations.id, installation.id));
        clearGithubInstallationTokens(installation.installationId);
      }
      if (installation.status === "connected")
        await deliver(db, {
          accountId,
          installationId: installation.installationId,
          deliveryId: delivery.deliveryId,
          event: delivery.event,
          payload: delivery.payload,
        });
      await db
        .update(githubWebhookDeliveries)
        .set({ processedAt: new Date() })
        .where(eq(githubWebhookDeliveries.id, delivery.id));
    });
}
export const githubAppWebhookJob = githubAppWebhookJobWithDelivery(async () => {});
export const githubAppJobs: Record<string, JobHandler> = { [GITHUB_APP_WEBHOOK_JOB]: githubAppWebhookJob };
