import { schema, type Executor } from "@veltic/db";
import type { ReviewComment } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import type { GithubReviewLink } from "./github-triggers.ts";
import { configuredReviewBots, DEFAULT_REVIEW_BOTS } from "./review-bots.ts";

const githubObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const githubText = (value: unknown) => (typeof value === "string" ? value : "");
type GithubFeedbackInput = {
  accountId: string;
  projectId: string;
  event: string;
  payload: unknown;
  links: GithubReviewLink[];
};

interface GithubCheck {
  name: string;
  checkId: string;
  status: "passed" | "failed" | "neutral" | "pending" | "running";
  output: string;
  required: false;
  repoId: string;
  detailsUrl?: string;
  github: { updatedAt: string; completed: boolean };
}

function detailsUrl(value: unknown) {
  try {
    const url = new URL(githubText(value));
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function mapGithubCheckFeedback(event: string, raw: unknown, links: GithubReviewLink[]) {
  if (!["check_run", "check_suite"].includes(event)) return [];
  const payload = githubObject(raw);
  const check = githubObject(payload[event]);
  const repository = githubObject(payload.repository);
  const sha = githubText(check.head_sha);
  const id = Number.isSafeInteger(check.id) && Number(check.id) > 0 ? String(check.id) : "";
  const name = githubText(check.name) || githubText(githubObject(check.app).name);
  if (!id || !name || !/^[a-f0-9]{40}$/.test(sha)) return [];
  const pullRequests = Array.isArray(check.pull_requests) ? check.pull_requests.map(githubObject) : [];
  const completed = check.status === "completed" || (payload.action === "completed" && Boolean(check.conclusion));
  const status = completed
    ? check.conclusion === "success"
      ? "passed"
      : ["neutral", "skipped"].includes(githubText(check.conclusion))
        ? "neutral"
        : "failed"
    : check.status === "in_progress"
      ? "running"
      : "pending";
  const output = githubObject(check.output);
  const updatedAt = [check.updated_at, check.completed_at, check.started_at, check.created_at]
    .map(githubText)
    .find((value) => Number.isFinite(Date.parse(value)));
  const remote = githubText(repository.full_name);
  const fallback = /^[\w.-]+\/[\w.-]+$/.test(remote) ? `https://github.com/${remote}/commit/${sha}/checks` : undefined;
  const url = detailsUrl(check.details_url) ?? detailsUrl(check.html_url) ?? fallback;
  return links
    .filter(
      (link) =>
        link.repositoryId === String(repository.id) &&
        link.commitSha === sha &&
        pullRequests.some((pr) => pr.number === link.pullRequestNumber),
    )
    .map((link) => ({
      link,
      check: {
        name: `GitHub · ${name}`,
        checkId: `github:${event}:${id}`,
        status,
        output:
          [githubText(output.title), githubText(output.summary), githubText(output.text)]
            .filter(Boolean)
            .join("\n\n") ||
          (completed ? `GitHub reported ${githubText(check.conclusion)}.` : "Waiting for GitHub to finish this check."),
        required: false,
        repoId: link.velticRepositoryId,
        ...(url ? { detailsUrl: url } : {}),
        github: { updatedAt: updatedAt ? new Date(updatedAt).toISOString() : "", completed },
      } satisfies GithubCheck,
    }));
}

/* A webhook may update only a previously published, explicitly mirrored commit. */
export async function importGithubCheckFeedback(db: Executor, input: GithubFeedbackInput) {
  for (const mapped of mapGithubCheckFeedback(input.event, input.payload, input.links)) {
    const [snapshot] = await db
      .select()
      .from(schema.sharedChanges)
      .where(
        and(
          eq(schema.sharedChanges.id, mapped.link.snapshotId),
          eq(schema.sharedChanges.accountId, input.accountId),
          eq(schema.sharedChanges.projectId, input.projectId),
        ),
      )
      .for("update");
    if (!snapshot) continue;
    const body = githubObject(snapshot.body);
    const snapshots = Object.entries(githubObject(body.gitSnapshots)).map(
      ([slug, value]) => [slug, githubObject(value)] as const,
    );
    if (
      !snapshots.some(
        ([, value]) => value.repoId === mapped.link.velticRepositoryId && value.sha === mapped.link.commitSha,
      )
    )
      continue;
    const candidate = githubText(body.candidate);
    if (!candidate) continue;
    const checkRuns = Array.isArray(body.checkRuns) ? body.checkRuns.map(githubObject) : [];
    const existing = checkRuns.find(
      (check) => check.checkId === mapped.check.checkId && check.repoId === mapped.check.repoId,
    );
    const previous = githubObject(existing?.github);
    if (previous.completed === true && !mapped.check.github.completed) continue;
    if (
      previous.updatedAt &&
      mapped.check.github.updatedAt &&
      Date.parse(githubText(previous.updatedAt)) > Date.parse(mapped.check.github.updatedAt)
    )
      continue;
    const check = {
      ...mapped.check,
      candidate,
      result: mapped.check.status === "failed" ? "failed" : "passed",
      mode: "live",
      snapshotShas: Object.fromEntries(snapshots.map(([slug, value]) => [slug, githubText(value.sha)])),
    };
    if (existing && isDeepStrictEqual(existing, check)) continue;
    await db
      .update(schema.sharedChanges)
      .set({
        body: {
          ...body,
          checkRuns: [
            ...checkRuns.filter((run) => !(run.checkId === check.checkId && run.repoId === check.repoId)),
            check,
          ],
        },
        revision: snapshot.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(schema.sharedChanges.id, snapshot.id));
  }
}

export function mapGithubReviewFeedback(
  event: string,
  raw: unknown,
  links: GithubReviewLink[],
  bots = DEFAULT_REVIEW_BOTS,
):
  | { state: "not_linked" | "ignored" | "unknown_snapshot" }
  | { state: "mapped"; snapshotId: string; comment: ReviewComment } {
  if (!links.length) return { state: "not_linked" };
  const payload = githubObject(raw);
  const inline = event === "pull_request_review_comment";
  if (!(inline ? ["created", "edited"] : ["submitted", "edited"]).includes(githubText(payload.action)))
    return { state: "ignored" };
  if (!["pull_request_review", "pull_request_review_comment"].includes(event)) return { state: "ignored" };
  const feedback = githubObject(inline ? payload.comment : payload.review);
  const author = githubObject(feedback.user);
  const login = githubText(author.login);
  if (author.type !== "Bot" || !bots.some((bot) => bot.toLowerCase() === login.toLowerCase()))
    return { state: "ignored" };
  const pr = githubObject(payload.pull_request);
  const repository = githubObject(payload.repository);
  const sha = githubText(inline ? feedback.original_commit_id || feedback.commit_id : feedback.commit_id);
  const link = links.find(
    (candidate) =>
      candidate.pullRequestNumber === pr.number &&
      candidate.repositoryId === String(repository.id) &&
      candidate.commitSha === sha,
  );
  if (!link) return { state: "unknown_snapshot" };
  const text = githubText(feedback.body);
  const url = githubText(feedback.html_url);
  if (!text || !Number.isSafeInteger(feedback.id) || !/^https:\/\/github\.com\//.test(url)) return { state: "ignored" };
  return {
    state: "mapped",
    snapshotId: link.snapshotId,
    comment: {
      id: `github:${event}:${String(feedback.id)}`,
      authorUserId: `github:${login}`,
      text,
      file: inline ? githubText(feedback.path) : "",
      request: false,
      resolved: false,
      addressed: false,
      response: null,
      external: { provider: "github", authorLogin: login, bot: true, commitSha: sha, url },
    },
  };
}

/* Only trusted PR sync may supply links. Webhook payloads never establish the binding. */
export async function importGithubReviewFeedback(db: Executor, input: GithubFeedbackInput) {
  const [project] = await db
    .select({ settings: schema.projects.settings })
    .from(schema.projects)
    .where(and(eq(schema.projects.id, input.projectId), eq(schema.projects.accountId, input.accountId)))
    .for("share");
  if (!project) return { state: "unknown_snapshot" as const };
  const mapped = mapGithubReviewFeedback(
    input.event,
    input.payload,
    input.links,
    configuredReviewBots(project.settings),
  );
  if (mapped.state !== "mapped") return mapped;
  const [snapshot] = await db
    .select()
    .from(schema.sharedChanges)
    .where(
      and(
        eq(schema.sharedChanges.id, mapped.snapshotId),
        eq(schema.sharedChanges.accountId, input.accountId),
        eq(schema.sharedChanges.projectId, input.projectId),
      ),
    )
    .for("update");
  if (!snapshot) return { state: "unknown_snapshot" as const };
  const body = githubObject(snapshot.body);
  const snapshots = Object.values(githubObject(body.gitSnapshots)).map(githubObject);
  const link = input.links.find(
    (candidate) =>
      candidate.snapshotId === mapped.snapshotId && candidate.commitSha === mapped.comment.external?.commitSha,
  );
  if (
    !snapshots.some(
      (candidate) =>
        candidate.repoId === link?.velticRepositoryId && candidate.sha === mapped.comment.external?.commitSha,
    )
  )
    return { state: "unknown_snapshot" as const };
  const comments = Array.isArray(body.comments) ? (body.comments as ReviewComment[]) : [];
  const existing = comments.find((comment) => comment.id === mapped.comment.id);
  if (existing) return { state: "duplicate" as const, snapshotId: snapshot.id };
  await db
    .update(schema.sharedChanges)
    .set({
      body: { ...body, comments: [...comments, mapped.comment] },
      revision: snapshot.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(schema.sharedChanges.id, snapshot.id));
  return mapped;
}
