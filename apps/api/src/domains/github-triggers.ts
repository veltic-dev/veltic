import { schedule, schema, type Executor, type JobHandler } from "@veltic/db";
import {
  GITHUB_APP_WEBHOOK_JOB,
  githubAppWebhookJobWithDelivery,
  noteGithubPush,
  type VerifiedGithubDelivery,
} from "@veltic/gitsvc";
import { and, eq, inArray, sql } from "drizzle-orm";
import { fireTrigger, type TriggerEvent } from "./automation-scheduler.ts";
import { traceTriggerDelivery } from "../telemetry.ts";
import { importGithubCheckFeedback, importGithubReviewFeedback } from "./github-review-feedback.ts";

export const githubObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const githubText = (value: unknown) => (typeof value === "string" ? value : "");
const number = (value: unknown) => (Number.isSafeInteger(value) && Number(value) > 0 ? String(value) : "");
const labelNames = (value: unknown) =>
  Array.isArray(value) ? value.map((label) => githubText(githubObject(label).name)).filter(Boolean) : [];
export interface GithubReviewLink {
  repositoryId: string;
  velticRepositoryId: string;
  pullRequestNumber: number;
  branch: string;
  snapshotId: string;
  commitSha: string;
}

/* Only persisted mirror mappings establish consent to receive review-branch events. */
export function mapGithubTrigger(
  event: string,
  raw: unknown,
  defaultBranch: string,
  linkedReviews: GithubReviewLink[] = [],
): Pick<TriggerEvent, "kind" | "variables" | "label" | "labels" | "github"> | null {
  const payload = githubObject(raw);
  const repo = githubObject(payload.repository);
  const pr = githubObject(payload.pull_request);
  const head = githubObject(pr.head);
  const issue = githubObject(payload.issue);
  const check = githubObject(event === "check_suite" ? payload.check_suite : payload.check_run);
  const suite = event === "check_suite" ? check : githubObject(check.check_suite);
  let kind = "",
    branch = "",
    sha = "";
  if (event === "push" && payload.deleted !== true) {
    branch = githubText(payload.ref).replace(/^refs\/heads\//, "");
    if (payload.ref !== `refs/heads/${defaultBranch}`) return null;
    kind = "github.push";
    sha = githubText(payload.after);
  } else if (
    event === "pull_request" &&
    ["opened", "synchronize", "ready_for_review"].includes(githubText(payload.action))
  ) {
    kind = "github.pull_request";
    branch = githubText(githubObject(pr.base).ref);
    sha = githubText(head.sha);
  } else if (
    ["check_run", "check_suite"].includes(event) &&
    payload.action === "completed" &&
    check.conclusion === "failure"
  ) {
    branch = githubText(suite.head_branch);
    sha = githubText(check.head_sha) || githubText(suite.head_sha);
    if (
      branch !== defaultBranch &&
      !linkedReviews.some(
        (link) => link.repositoryId === String(repo.id) && link.branch === branch && link.commitSha === sha,
      )
    )
      return null;
    kind = "github.check_failed";
  } else if (event === "issues" && ["opened", "labeled"].includes(githubText(payload.action))) {
    kind = "github.issue";
    branch = defaultBranch;
  } else return null;
  const labels = labelNames(event === "issues" ? issue.labels : pr.labels);
  const issueNumber = number(issue.number);
  const checkPr = githubObject((Array.isArray(check.pull_requests) ? check.pull_requests : []).at(0));
  const prNumber = number(pr.number) || (event === "pull_request" ? number(payload.number) : number(checkPr.number));
  const values = {
    repo: githubText(repo.full_name),
    branch,
    sha,
    pr_number: prNumber,
    pr_url:
      githubText(pr.html_url) || (prNumber ? `https://github.com/${githubText(repo.full_name)}/pull/${prNumber}` : ""),
    check_name: githubText(check.name) || githubText(githubObject(check.app).name),
    issue_title: githubText(issue.title),
    issue_url: githubText(issue.html_url),
    labels: labels.join(", "),
  };
  return {
    kind,
    ...(["github.issue", "github.pull_request"].includes(kind)
      ? {
          github: {
            authorAssociation: githubText((event === "issues" ? issue : pr).author_association),
            fork:
              event === "pull_request" &&
              githubText(githubObject(head.repo).full_name).toLowerCase() !== githubText(repo.full_name).toLowerCase(),
          },
        }
      : {}),
    labels,
    label: githubText(githubObject(payload.label).name),
    variables: {
      ...values,
      "repo.default_branch": defaultBranch,
      "commit.sha": sha,
      "issue.title": values.issue_title,
      "issue.url": values.issue_url,
      "issue.number": issueNumber,
      "issue.labels": values.labels,
      "check.name": values.check_name,
      "github.repo": values.repo,
      "github.branch": branch,
      "github.sha": sha,
      "github.pr.number": prNumber,
      "github.pr.url": values.pr_url,
      "github.check.name": values.check_name,
      "github.issue.title": values.issue_title,
      "github.issue.url": values.issue_url,
      "github.labels": values.labels,
    },
  };
}

type MirrorRow = typeof schema.githubReviewMirrors.$inferSelect;
export const GITHUB_REVIEW_FEEDBACK_JOB = "githubApp.reviewFeedback";

function reviewEventHead(delivery: VerifiedGithubDelivery) {
  const payload = githubObject(delivery.payload);
  const pr = githubObject(payload.pull_request);
  const head = githubObject(pr.head);
  const prNumber = number(pr.number) || number(payload.number);
  if (["check_run", "check_suite"].includes(delivery.event)) {
    const check = githubObject(payload[delivery.event]);
    const suite = delivery.event === "check_suite" ? check : githubObject(check.check_suite);
    const pullRequests = Array.isArray(check.pull_requests) ? check.pull_requests.map(githubObject) : [];
    return {
      sha: githubText(check.head_sha),
      branch: githubText(suite.head_branch),
      pullRequestNumbers: pullRequests.flatMap((item) => (number(item.number) ? [Number(item.number)] : [])),
    };
  }
  if (["pull_request", "pull_request_review", "pull_request_review_comment"].includes(delivery.event)) {
    const comment = githubObject(payload.comment);
    const review = githubObject(payload.review);
    return {
      sha: githubText(comment.original_commit_id || comment.commit_id || review.commit_id || head.sha),
      branch: githubText(head.ref),
      pullRequestNumbers: prNumber ? [Number(prNumber)] : [],
    };
  }
  return null;
}

async function hasPendingMirror(
  db: Executor,
  repo: typeof schema.repositories.$inferSelect,
  head: { sha: string; branch: string },
  mirrors: MirrorRow[],
) {
  if (!/^[a-f0-9]{40}$/.test(head.sha)) return false;
  if (
    mirrors.some(
      (mirror) =>
        mirror.prNumber === null &&
        !["closed", "merged"].includes(mirror.state) &&
        mirror.headSha === head.sha &&
        (!head.branch || mirror.branch === head.branch),
    )
  )
    return true;
  if (githubObject(repo.settings).reviewMirror !== true) return false;
  const snapshots = await db
    .select({ id: schema.sharedChanges.id, body: schema.sharedChanges.body })
    .from(schema.sharedChanges)
    .where(
      and(
        eq(schema.sharedChanges.accountId, repo.accountId),
        eq(schema.sharedChanges.projectId, repo.projectId),
        inArray(schema.sharedChanges.status, ["review", "superseded"]),
      ),
    );
  return snapshots.some((snapshot) => {
    const body = githubObject(snapshot.body);
    const mirror = mirrors.find((candidate) => candidate.shareId === snapshot.id && candidate.headSha === head.sha);
    if (mirror?.prNumber !== null && mirror?.prNumber !== undefined) return false;
    const branch = githubText(body.githubMirrorBranch) || mirror?.branch || "";
    if (!branch.startsWith("veltic/review/") || (head.branch && head.branch !== branch)) return false;
    return Object.values(githubObject(body.gitSnapshots)).some((value) => {
      const candidate = githubObject(value);
      return candidate.repoId === repo.id && candidate.sha === head.sha;
    });
  });
}

async function importPullRequestState(db: Executor, delivery: VerifiedGithubDelivery, mirrors: MirrorRow[]) {
  if (delivery.event !== "pull_request") return;
  const payload = githubObject(delivery.payload);
  const pr = githubObject(payload.pull_request);
  const head = githubObject(pr.head);
  const anchor = mirrors.find((mirror) => mirror.prNumber === pr.number && mirror.headSha === head.sha);
  if (!anchor) return;
  const action = githubText(payload.action);
  const state =
    pr.merged === true || githubText(pr.merged_at)
      ? "merged"
      : pr.state === "closed" || action === "closed"
        ? "closed"
        : pr.state === "open" ||
            ["opened", "reopened", "ready_for_review", "converted_to_draft", "synchronize"].includes(action)
          ? pr.draft === true
            ? "draft"
            : "open"
          : null;
  if (!state) return;
  const timestamp = githubText(pr.updated_at);
  const githubUpdatedAt = Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp).toISOString() : null;
  const linked = await db
    .select()
    .from(schema.githubReviewMirrors)
    .where(
      and(
        eq(schema.githubReviewMirrors.accountId, anchor.accountId),
        eq(schema.githubReviewMirrors.projectId, anchor.projectId),
        eq(schema.githubReviewMirrors.repositoryId, anchor.repositoryId),
        eq(schema.githubReviewMirrors.installationId, anchor.installationId),
        eq(schema.githubReviewMirrors.githubRepositoryId, anchor.githubRepositoryId),
        eq(schema.githubReviewMirrors.prNumber, anchor.prNumber!),
      ),
    )
    .for("update");
  for (const mirror of linked) {
    if (mirror.state === "merged") continue;
    if (
      mirror.githubUpdatedAt &&
      (!githubUpdatedAt || Date.parse(mirror.githubUpdatedAt) > Date.parse(githubUpdatedAt))
    )
      continue;
    if (mirror.state === "closed" && state !== "closed" && state !== "merged" && action !== "reopened") continue;
    if (mirror.state === state && mirror.githubUpdatedAt === githubUpdatedAt) continue;
    await db
      .update(schema.githubReviewMirrors)
      .set({ state, githubUpdatedAt, updatedAt: new Date() })
      .where(eq(schema.githubReviewMirrors.id, mirror.id));
  }
}

type DeliveryOptions = { feedbackReplay?: boolean; repositoryId?: string };
const RETRY_LIMIT = 8;
const RETRY_LIFETIME_MS = 24 * 60 * 60_000;
async function queueFeedbackRetry(
  db: Executor,
  repo: typeof schema.repositories.$inferSelect,
  sha: string,
  deliveryId: string,
) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`github-feedback:${repo.id}:${sha}`}, 0))`);
  const [previous] = await db
    .select()
    .from(schema.githubReviewFeedbackRetries)
    .where(
      and(
        eq(schema.githubReviewFeedbackRetries.accountId, repo.accountId),
        eq(schema.githubReviewFeedbackRetries.repositoryId, repo.id),
        eq(schema.githubReviewFeedbackRetries.headSha, sha),
      ),
    )
    .for("update");
  if (previous) {
    if (previous.status !== "pending" || previous.deliveryIds.includes(deliveryId)) return;
    await db
      .update(schema.githubReviewFeedbackRetries)
      .set({ deliveryIds: [...previous.deliveryIds, deliveryId] })
      .where(eq(schema.githubReviewFeedbackRetries.id, previous.id));
    return;
  }
  const [retry] = await db
    .insert(schema.githubReviewFeedbackRetries)
    .values({
      accountId: repo.accountId,
      projectId: repo.projectId,
      repositoryId: repo.id,
      headSha: sha,
      deliveryIds: [deliveryId],
    })
    .returning();
  await schedule(db, {
    accountId: repo.accountId,
    kind: GITHUB_REVIEW_FEEDBACK_JOB,
    payload: { retryId: retry!.id, attempt: 1, deliveryId },
    delayMs: 1000,
  });
}

export async function deliverGithubTriggers(
  db: Executor,
  delivery: VerifiedGithubDelivery,
  options: DeliveryOptions = {},
) {
  const payload = githubObject(delivery.payload);
  const incoming = githubObject(payload.repository);
  const repositoryId = number(incoming.id);
  if (!repositoryId) return false;
  const [installed] = await db
    .select({ repository: schema.githubInstallationRepositories })
    .from(schema.githubInstallationRepositories)
    .innerJoin(
      schema.githubInstallations,
      and(
        eq(schema.githubInstallations.id, schema.githubInstallationRepositories.installationId),
        eq(schema.githubInstallations.accountId, schema.githubInstallationRepositories.accountId),
      ),
    )
    .where(
      and(
        eq(schema.githubInstallations.accountId, delivery.accountId),
        eq(schema.githubInstallations.installationId, delivery.installationId),
        eq(schema.githubInstallations.status, "connected"),
        eq(schema.githubInstallationRepositories.githubRepositoryId, repositoryId),
        eq(schema.githubInstallationRepositories.available, true),
      ),
    );
  if (!installed) return false;
  if (githubText(incoming.full_name).toLowerCase() !== installed.repository.fullName.toLowerCase()) return false;
  const defaultBranch = githubText(incoming.default_branch) || installed.repository.defaultBranch;
  const repos = await db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.accountId, delivery.accountId));
  const head = reviewEventHead(delivery);
  let retryNeeded = false;
  for (const repo of repos) {
    if (options.repositoryId && repo.id !== options.repositoryId) continue;
    if (repo.github?.toLowerCase() !== installed.repository.fullName.toLowerCase()) continue;
    const binding = githubObject(githubObject(repo.settings).githubApp);
    if (
      binding.installationId &&
      (binding.installationId !== delivery.installationId || binding.repositoryId !== repositoryId)
    )
      continue;
    const mirrors =
      binding.installationId === delivery.installationId && binding.repositoryId === repositoryId
        ? (
            await db
              .select()
              .from(schema.githubReviewMirrors)
              .where(
                and(
                  eq(schema.githubReviewMirrors.accountId, delivery.accountId),
                  eq(schema.githubReviewMirrors.projectId, repo.projectId),
                  eq(schema.githubReviewMirrors.repositoryId, repo.id),
                  eq(schema.githubReviewMirrors.installationId, delivery.installationId),
                  eq(schema.githubReviewMirrors.githubRepositoryId, repositoryId),
                ),
              )
          ).filter((mirror) => mirror.remote.toLowerCase() === installed.repository.fullName.toLowerCase())
        : [];
    const links = mirrors.flatMap((mirror): GithubReviewLink[] =>
      mirror.prNumber === null
        ? []
        : [
            {
              repositoryId,
              velticRepositoryId: repo.id,
              pullRequestNumber: mirror.prNumber,
              branch: mirror.branch,
              snapshotId: mirror.shareId,
              commitSha: mirror.headSha,
            },
          ],
    );
    if (
      head &&
      !links.some(
        (link) =>
          link.commitSha === head.sha &&
          (!head.pullRequestNumbers.length || head.pullRequestNumbers.includes(link.pullRequestNumber)),
      ) &&
      (await hasPendingMirror(db, repo, head, mirrors))
    ) {
      retryNeeded = true;
      if (!options.feedbackReplay) await queueFeedbackRetry(db, repo, head.sha, delivery.deliveryId);
    }
    await importPullRequestState(db, delivery, mirrors);
    const input = { accountId: delivery.accountId, projectId: repo.projectId, event: delivery.event, payload, links };
    if (["check_run", "check_suite"].includes(delivery.event)) await importGithubCheckFeedback(db, input);
    if (["pull_request_review", "pull_request_review_comment"].includes(delivery.event))
      await importGithubReviewFeedback(db, input);
    if (options.feedbackReplay) continue;
    if (delivery.event === "push" && payload.deleted !== true && payload.ref === `refs/heads/${defaultBranch}`)
      await noteGithubPush(db, delivery.accountId, repo.id, githubText(payload.after));
    const mapped = mapGithubTrigger(delivery.event, payload, defaultBranch, links);
    if (!mapped) continue;
    await traceTriggerDelivery(
      { accountId: delivery.accountId, projectId: repo.projectId, provider: "github", kind: mapped.kind },
      async () => {
        await fireTrigger(db, {
          ...mapped,
          accountId: delivery.accountId,
          projectId: repo.projectId,
          repoId: repo.id,
          sourceEventId: `github:${delivery.deliveryId}:${repo.id}`,
        });
      },
    );
  }
  return retryNeeded;
}

/* Mirroring pushes before its transaction commits. Replay verified receipts after that
   commit without taking repository locks beneath the installation webhook lock. */
const retryGithubReviewFeedback: JobHandler = async (db, { accountId, payload }) => {
  const [retry] = await db
    .select()
    .from(schema.githubReviewFeedbackRetries)
    .where(
      and(
        eq(schema.githubReviewFeedbackRetries.id, String(payload.retryId)),
        eq(schema.githubReviewFeedbackRetries.accountId, accountId),
      ),
    )
    .for("update");
  if (!retry || retry.status !== "pending" || payload.attempt !== retry.attempts + 1) return;
  const expired = Date.now() - retry.firstReceivedAt.getTime() >= RETRY_LIFETIME_MS;
  if (expired || retry.attempts >= RETRY_LIMIT) {
    await db
      .update(schema.githubReviewFeedbackRetries)
      .set({ status: "exhausted" })
      .where(eq(schema.githubReviewFeedbackRetries.id, retry.id));
    return;
  }
  let pending = false;
  for (const deliveryId of retry.deliveryIds) {
    const [receipt] = await db
      .select({ delivery: schema.githubWebhookDeliveries, installation: schema.githubInstallations })
      .from(schema.githubWebhookDeliveries)
      .innerJoin(
        schema.githubInstallations,
        and(
          eq(schema.githubInstallations.id, schema.githubWebhookDeliveries.installationId),
          eq(schema.githubInstallations.accountId, schema.githubWebhookDeliveries.accountId),
        ),
      )
      .where(
        and(
          eq(schema.githubWebhookDeliveries.accountId, accountId),
          eq(schema.githubWebhookDeliveries.deliveryId, deliveryId),
          eq(schema.githubInstallations.status, "connected"),
        ),
      );
    if (!receipt) continue;
    pending =
      (await deliverGithubTriggers(
        db,
        {
          accountId,
          installationId: receipt.installation.installationId,
          deliveryId,
          event: receipt.delivery.event,
          payload: receipt.delivery.payload,
        },
        { feedbackReplay: true, repositoryId: retry.repositoryId },
      )) || pending;
  }
  const attempts = retry.attempts + 1;
  await db
    .update(schema.githubReviewFeedbackRetries)
    .set({ attempts, status: pending ? (attempts >= RETRY_LIMIT ? "exhausted" : "pending") : "complete" })
    .where(eq(schema.githubReviewFeedbackRetries.id, retry.id));
  if (pending && attempts < RETRY_LIMIT)
    await schedule(db, {
      accountId,
      kind: GITHUB_REVIEW_FEEDBACK_JOB,
      payload: { retryId: retry.id, attempt: attempts + 1, deliveryId: retry.deliveryIds[0] },
      delayMs: Math.min(900_000, 1000 * 2 ** attempts),
    });
};
export const githubTriggerJobs: Record<string, JobHandler> = {
  [GITHUB_APP_WEBHOOK_JOB]: githubAppWebhookJobWithDelivery(async (db, delivery) => {
    await deliverGithubTriggers(db, delivery);
  }),
  [GITHUB_REVIEW_FEEDBACK_JOB]: retryGithubReviewFeedback,
};
