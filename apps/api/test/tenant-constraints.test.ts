import { schema } from "@veltic/db";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  ctx = await startApp();
});
afterAll(() => ctx?.stop());

describe("webhook table tenant constraints", () => {
  it("rejects mirror and Sentry rows whose project belongs to another account", async () => {
    const projects = await ctx.db.select().from(schema.projects);
    const project = projects[0]!,
      foreign = projects.find((row) => row.accountId !== project.accountId)!;
    const [repo] = await ctx.db.select().from(schema.repositories);
    const [share] = await ctx.db.select().from(schema.sharedChanges);
    await expect(
      ctx.db
        .insert(schema.sentryConnections)
        .values({ accountId: foreign.accountId, projectId: project.id, tokenHash: randomUUID() }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    await expect(
      ctx.db
        .insert(schema.githubReviewMirrors)
        .values({
          accountId: foreign.accountId,
          projectId: project.id,
          repositoryId: repo!.id,
          shareId: share!.id,
          branch: "veltic/review/tenant",
          headSha: "a".repeat(40),
          installationId: "fixture",
          githubRepositoryId: "fixture",
          remote: "fixture/repo",
        }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
  });

  it("requires Sentry receipts to use their connection's account and project", async () => {
    const projects = await ctx.db.select().from(schema.projects);
    const project = projects[0]!,
      other = projects.find((row) => row.accountId === project.accountId && row.id !== project.id)!;
    const [connection] = await ctx.db
      .insert(schema.sentryConnections)
      .values({ accountId: project.accountId, projectId: project.id, tokenHash: randomUUID() })
      .returning();
    await expect(
      ctx.db
        .insert(schema.sentryDeliveries)
        .values({
          accountId: project.accountId,
          projectId: other.id,
          connectionId: connection!.id,
          deliveryId: randomUUID(),
          kind: "sentry.issue",
        }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
  });
});
