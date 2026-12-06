import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runDueJobs, schema } from "@veltic/db";
import { privatePath, publishedPath, runLiveReviewChecks } from "@veltic/gitsvc";
import { localBackupStore, registerSandboxDriver, type Agentd, type SandboxDriver } from "@veltic/sandbox";
import type { ReviewCheckDependencies } from "../../../packages/gitsvc/src/review-checks.ts";
import {
  productFinding,
  type DeskBrief,
  type DeskInput,
  type Project,
  type ProjectDeletion,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let lumen: Project, ferryman: Project;
let backupDir: string;
let previousBackupDir: string | undefined;
let unregister: (() => void) | undefined;
const driver: SandboxDriver = {
  name: "project-deletion-test",
  create: vi.fn<SandboxDriver["create"]>(),
  start: vi.fn<SandboxDriver["start"]>(),
  stop: vi.fn<SandboxDriver["stop"]>(async () => undefined),
  destroy: vi.fn<SandboxDriver["destroy"]>(async () => undefined),
  status: vi.fn<SandboxDriver["status"]>(async () => "running"),
};

beforeEach(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const projects = (await trpc(ctx.app, pawel, "query", "projects.list", {})).data as Project[];
  lumen = projects.find((project) => project.slug === "lumen")!;
  ferryman = projects.find((project) => project.slug === "ferryman")!;
  previousBackupDir = process.env.VELTIC_BACKUP_DIR;
  backupDir = await mkdtemp(path.join(tmpdir(), "veltic-delete-project-backups-"));
  process.env.VELTIC_BACKUP_DIR = backupDir;
  vi.mocked(driver.stop).mockReset().mockResolvedValue(undefined);
  vi.mocked(driver.create).mockReset();
  vi.mocked(driver.destroy).mockReset().mockResolvedValue(undefined);
  vi.mocked(driver.status).mockReset().mockResolvedValue("running");
  unregister = registerSandboxDriver(driver);
});
afterEach(async () => {
  unregister?.();
  if (previousBackupDir === undefined) delete process.env.VELTIC_BACKUP_DIR;
  else process.env.VELTIC_BACKUP_DIR = previousBackupDir;
  await ctx?.stop();
  await rm(backupDir, { recursive: true, force: true });
});

const request = (project: Project, who = pawel, extra: object = {}) =>
  trpc(ctx.app, who, "mutation", "projects.delete", {
    projectId: project.id,
    confirmation: project.name,
    expectedRevision: project.revision,
    idempotencyKey: key(),
    ...extra,
  });
const status = (deletion: ProjectDeletion, who = pawel) =>
  trpc(ctx.app, who, "query", "projects.deletion", { projectId: deletion.projectId, jobId: deletion.jobId });
const runJob = (advance = 0) => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + advance), 1);
const workspaces = (projectId: string) =>
  ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.projectId, projectId));
async function boxes(projectId: string) {
  const rows = await workspaces(projectId);
  for (const row of rows)
    await ctx.db.insert(schema.sandboxes).values({
      accountId: row.accountId,
      ownerUserId: row.ownerUserId,
      workspaceId: row.id,
      driver: driver.name,
      externalId: `machine-${row.id}`,
      volumeId: `volume-${row.id}`,
      url: "http://sandbox.invalid",
      headers: {},
    });
  return rows;
}

async function deskRun(
  options: {
    scope?: "project" | "organization" | "personal";
    projectIds?: string[];
    status?: "running" | "uncertain";
    completed?: boolean;
    inputs?: DeskInput[];
  } = {},
) {
  const [source] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.projectId, lumen.id));
  const [template] = await ctx.db.select().from(schema.deskVersions).where(eq(schema.deskVersions.deskId, source!.id));
  const serviceUserId = randomUUID();
  await ctx.db
    .insert(schema.user)
    .values({ id: serviceUserId, name: "Test desk", email: `${serviceUserId}@service.invalid` });
  const scope = options.scope ?? "organization";
  const coverage = {
    allProjects: false,
    projectIds: options.projectIds ?? [],
    externalProducts: [
      { name: "External product", url: "https://external.example.test", notes: "Independent research" },
    ],
  };
  const [desk] = await ctx.db
    .insert(schema.productAgents)
    .values({
      accountId: source!.accountId,
      projectId: scope === "project" ? lumen.id : null,
      scope,
      ownerUserId: scope === "personal" ? "user_sarah" : null,
      serviceUserId,
      kind: source!.kind,
      name: "Test desk",
      settings: source!.settings,
      coverage,
    })
    .returning();
  const [version] = await ctx.db
    .insert(schema.deskVersions)
    .values({
      accountId: source!.accountId,
      deskId: desk!.id,
      number: 1,
      definition: { ...template!.definition, coverage },
      authorUserId: "user_pawel",
    })
    .returning();
  await ctx.db
    .update(schema.productAgents)
    .set({ activeVersionId: version!.id })
    .where(eq(schema.productAgents.id, desk!.id));
  const [run] = await ctx.db
    .insert(schema.productAgentRuns)
    .values({
      accountId: source!.accountId,
      projectId: desk!.projectId,
      agentId: desk!.id,
      versionId: version!.id,
      scheduledFor: new Date(),
      status: options.status ?? "uncertain",
      completedAt: options.completed === false ? null : new Date(),
      leaseExpiresAt: new Date(Date.now() + 3600_000),
      settings: source!.settings,
      reservedUsd: 3.5,
      costUsd: 0.4,
      inputs: options.inputs ?? [],
    })
    .returning();
  return { desk: desk!, run: run!, version: version! };
}

async function waitForDatabaseLock() {
  await vi.waitFor(async () => {
    const waiting = await ctx.db.execute<{ blocked: boolean }>(
      sql`select exists(select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()) as blocked`,
    );
    expect(waiting.rows[0]!.blocked).toBe(true);
  });
}

describe("durable project deletion", () => {
  it("does not wait for unrelated active desks or completed uncertain reservations", async () => {
    const shared = await deskRun();
    const personal = await deskRun({ scope: "personal" });
    const activeExternal = await deskRun({ status: "running", completed: false });
    const relatedTerminal = await deskRun({ scope: "project" });
    const [spend] = await ctx.db
      .insert(schema.memberSpend)
      .values({
        accountId: relatedTerminal.desk.accountId,
        ownerUserId: relatedTerminal.desk.serviceUserId,
        projectId: lumen.id,
        productRunId: relatedTerminal.run.id,
        amount: 0.75,
      })
      .returning();
    const deletion = (await request(lumen)).data as ProjectDeletion;
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
    for (const retained of [shared, personal, activeExternal])
      expect(
        (await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.id, retained.run.id)))[0],
      ).toEqual(retained.run);
    expect(
      await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.id, relatedTerminal.run.id)),
    ).toEqual([]);
    expect(
      (await ctx.db.select().from(schema.memberSpend).where(eq(schema.memberSpend.id, spend!.id)))[0],
    ).toMatchObject({ amount: 0.75, projectId: null, productRunId: null });
  });

  it.each(["project", "organization", "personal"] as const)(
    "waits for active related %s desk execution before deleting",
    async (scope) => {
      const active = await deskRun({ scope, projectIds: [lumen.id], status: "running", completed: false });
      const deletion = (await request(lumen)).data as ProjectDeletion;
      await runJob();
      expect((await status(deletion)).data).toMatchObject({ status: "pending" });
      await ctx.db
        .update(schema.productAgentRuns)
        .set({ status: "uncertain", completedAt: new Date() })
        .where(eq(schema.productAgentRuns.id, active.run.id));
      await runJob(2000);
      expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
      const retained = await ctx.db
        .select()
        .from(schema.productAgentRuns)
        .where(eq(schema.productAgentRuns.id, active.run.id));
      expect(retained.map((run) => ({ status: run.status, reservedUsd: run.reservedUsd }))).toEqual(
        scope === "project" ? [] : [{ status: "uncertain", reservedUsd: 3.5 }],
      );
    },
  );

  it("preserves concurrent unrelated coverage activation while removing the deleted project", async () => {
    const shared = await deskRun({ projectIds: [lumen.id] });
    const updated = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const externalProducts = [
      { name: "New external product", url: "https://new.example.test", notes: "Keep this addition" },
    ];
    const activation = ctx.db.transaction(async (tx) => {
      await tx
        .update(schema.productAgents)
        .set({
          coverage: { allProjects: false, projectIds: [lumen.id, ferryman.id], externalProducts },
          revision: sql`${schema.productAgents.revision} + 1`,
        })
        .where(eq(schema.productAgents.id, shared.desk.id));
      updated.resolve();
      await release.promise;
    });
    await updated.promise;
    const deletion = (await request(lumen)).data as ProjectDeletion;
    const deleting = runJob();
    try {
      await waitForDatabaseLock();
    } finally {
      release.resolve();
    }
    await Promise.all([activation, deleting]);
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
    const [retained] = await ctx.db
      .select()
      .from(schema.productAgents)
      .where(eq(schema.productAgents.id, shared.desk.id));
    expect(retained!.coverage).toEqual({ allProjects: false, projectIds: [ferryman.id], externalProducts });
    expect(retained!.revision).toBe(shared.desk.revision + 2);
  });

  it("preserves concurrent unrelated run inputs while scrubbing deleted project content", async () => {
    const original: DeskInput = { kind: "page", key: "deleted", projectId: lumen.id, data: "Deleted project content" };
    const added: DeskInput = { kind: "page", key: "retained", projectId: ferryman.id, data: "Keep concurrent content" };
    const shared = await deskRun({ inputs: [original] });
    const updated = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const capturing = ctx.db.transaction(async (tx) => {
      await tx
        .update(schema.productAgentRuns)
        .set({ inputs: [original, added] })
        .where(eq(schema.productAgentRuns.id, shared.run.id));
      updated.resolve();
      await release.promise;
    });
    await updated.promise;
    const deletion = (await request(lumen)).data as ProjectDeletion;
    const deleting = runJob();
    try {
      await waitForDatabaseLock();
    } finally {
      release.resolve();
    }
    await Promise.all([capturing, deleting]);
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
    expect(
      (await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.id, shared.run.id)))[0]!
        .inputs,
    ).toEqual([added]);
  });

  it("removes retained sandboxes, dumps and Git belonging to previously deleted agents", async () => {
    const rows = await boxes(lumen.id);
    const old = rows[0]!;
    const [repo] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, lumen.id));
    const [otherRepo] = await ctx.db
      .select()
      .from(schema.repositories)
      .where(eq(schema.repositories.projectId, ferryman.id));
    const [backup] = await ctx.db
      .insert(schema.sandboxBackups)
      .values({ accountId: old.accountId, ownerUserId: old.ownerUserId, workspaceId: old.id, status: "succeeded" })
      .returning();
    await localBackupStore().put(
      { accountId: old.accountId, workspaceId: old.id, backupId: backup!.id },
      "database",
      Buffer.from("Retained private dump"),
    );
    const archive = randomUUID();
    for (const [repoId, workspaceId] of [
      [repo!.id, old.id],
      [repo!.id, archive],
      [otherRepo!.id, archive],
    ]) {
      await mkdir(privatePath(repoId!, workspaceId!), { recursive: true });
      await writeFile(path.join(privatePath(repoId!, workspaceId!), "retained-test"), "Archived Git data");
    }
    expect(
      (
        await trpc(ctx.app, pawel, "mutation", "agents.delete", {
          workspaceId: old.id,
          expectedRevision: old.revision,
          idempotencyKey: key(),
        })
      ).data,
    ).toMatchObject({ id: old.id, projectId: lumen.id });
    expect(await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, old.id))).toEqual([]);
    await ctx.db
      .update(schema.jobs)
      .set({ status: "failed", error: "Earlier cleanup interrupted" })
      .where(
        and(eq(schema.jobs.kind, "sandbox.deleteBackups"), sql`${schema.jobs.payload}->>'workspaceId' = ${old.id}`),
      );
    await ctx.db.update(schema.sandboxes).set({ state: "failed" }).where(eq(schema.sandboxes.workspaceId, old.id));
    expect(existsSync(path.join(backupDir, old.accountId, old.id))).toBe(true);
    const deletion = (await request(lumen)).data as ProjectDeletion;
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
    expect(driver.destroy).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: old.id }));
    expect(await ctx.db.select().from(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, old.id))).toEqual([]);
    expect(existsSync(path.join(backupDir, old.accountId, old.id))).toBe(false);
    expect(existsSync(privatePath(repo!.id, old.id))).toBe(false);
    expect(existsSync(privatePath(repo!.id, archive))).toBe(false);
    expect(existsSync(privatePath(otherRepo!.id, archive))).toBe(true);
  });
  it("refuses ordinary members, other accounts, stale revisions and an inexact name", async () => {
    expect((await request(lumen, sarah)).code).toBe("NOT_FOUND");
    expect((await request(lumen, olga)).code).toBe("NOT_FOUND");
    for (const who of ["viewer", "guest"] as const)
      expect((await request(lumen, await signIn(ctx.app, who))).code).toBe("NOT_FOUND");
    expect((await request(lumen, pawel, { confirmation: "lumen" })).code).toBe("BAD_REQUEST");
    expect((await request(lumen, pawel, { expectedRevision: lumen.revision + 1 })).code).toBe("PRECONDITION_FAILED");
    expect(await ctx.db.select().from(schema.projectDeletions)).toEqual([]);
    expect(driver.destroy).not.toHaveBeenCalled();
  });

  it("deletes a renamed project whose name uses the settings limit of 60 characters", async () => {
    const name = "Renamed project ".padEnd(60, "a");
    await ctx.db.update(schema.projects).set({ name }).where(eq(schema.projects.id, ferryman.id));
    const deletion = (await request({ ...ferryman, name })).data as ProjectDeletion;
    expect(deletion).toMatchObject({ status: "pending" });
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
  });

  it.each(["owner", "admin"] as const)(
    "allows an organization %s to delete without project membership",
    async (role) => {
      const [project] = await ctx.db.select().from(schema.projects).where(eq(schema.projects.id, ferryman.id));
      await ctx.db
        .update(schema.accountMembers)
        .set({ role })
        .where(
          and(eq(schema.accountMembers.accountId, project!.accountId), eq(schema.accountMembers.userId, "user_sarah")),
        );
      expect((await trpc(ctx.app, sarah, "query", "agents.listMine", { projectId: ferryman.id })).code).toBe(
        "NOT_FOUND",
      );
      const deletion = await request(ferryman, sarah);
      expect(deletion.data).toMatchObject({ projectId: ferryman.id, status: "pending" });
      await runJob();
      expect((await status(deletion.data as ProjectDeletion, sarah)).data).toMatchObject({ status: "succeeded" });
    },
  );

  it("allows a project admin and replays deletion after the project is gone", async () => {
    await ctx.db
      .update(schema.projectMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.projectMembers.projectId, lumen.id), eq(schema.projectMembers.userId, "user_sarah")));
    const idempotencyKey = key();
    const first = await request(lumen, sarah, { idempotencyKey });
    expect(first.data).toMatchObject({ status: "pending" });
    expect((await request(lumen, sarah, { idempotencyKey })).data).toEqual(first.data);
    await runJob();
    expect((await status(first.data as ProjectDeletion, sarah)).data).toMatchObject({ status: "succeeded" });
    expect((await request(lumen, sarah, { idempotencyKey })).data).toEqual(first.data);
    expect(await ctx.db.select().from(schema.projectDeletions)).toHaveLength(1);
  });

  it("stops and destroys all owners' workspaces, revokes access, removes scoped data and retains billing and other projects", async () => {
    const rows = await boxes(lumen.id);
    const others = await boxes(ferryman.id);
    expect(new Set(rows.map((row) => row.ownerUserId))).toEqual(new Set(["user_pawel", "user_sarah"]));
    const accountId = rows[0]!.accountId;
    const [repo] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, lumen.id));
    const [otherRepo] = await ctx.db
      .select()
      .from(schema.repositories)
      .where(eq(schema.repositories.projectId, ferryman.id));
    const otherProjects = await ctx.db
      .select()
      .from(schema.projects)
      .where(sql`${schema.projects.id} <> ${lumen.id}`);
    const otherWorkspaces = await workspaces(ferryman.id);
    const [backup] = await ctx.db
      .insert(schema.sandboxBackups)
      .values({ accountId, ownerUserId: rows[0]!.ownerUserId, workspaceId: rows[0]!.id, status: "succeeded" })
      .returning();
    const store = localBackupStore();
    await store.put(
      { accountId, workspaceId: rows[0]!.id, backupId: backup!.id },
      "app-database",
      Buffer.from("private app data"),
    );
    await store.put(
      { accountId, workspaceId: rows[0]!.id, backupId: randomUUID() },
      "orphan",
      Buffer.from("orphaned app data"),
    );
    const scope = { accountId, ownerUserId: rows[0]!.ownerUserId, workspaceId: rows[0]!.id };
    const [grant] = await ctx.db
      .insert(schema.previewGrants)
      .values({
        ...scope,
        projectId: lumen.id,
        tokenHash: key(),
        audience: "public",
        mode: "live",
        service: "web",
        services: ["web"],
        expiresAt: new Date(Date.now() + 3600_000),
      })
      .returning();
    const [token] = await ctx.db
      .insert(schema.gitTokens)
      .values({ ...scope, repositoryId: repo!.id, tokenHash: key(), expiresAt: new Date(Date.now() + 3600_000) })
      .returning();
    const [mcp] = await ctx.db
      .insert(schema.integrationMcpTokens)
      .values({ ...scope, tokenHash: key(), expiresAt: new Date(Date.now() + 3600_000) })
      .returning();
    const [spend] = await ctx.db
      .insert(schema.memberSpend)
      .values({ ...scope, projectId: lumen.id, amount: 1.23 })
      .returning();
    await mkdir(privatePath(repo!.id, rows[0]!.id), { recursive: true });
    await writeFile(path.join(privatePath(repo!.id, rows[0]!.id), "private-file"), "private code");
    const gitRoot = process.env.VELTIC_GIT_DIR!;
    const cache = (repoId: string) =>
      path.join(
        gitRoot,
        "check-dependencies",
        createHash("sha256").update(`${accountId}/${rows[0]!.ownerUserId}/${repoId}`).digest("hex"),
      );
    await mkdir(cache(repo!.id), { recursive: true });
    await writeFile(path.join(cache(repo!.id), "archive"), "private dependency data");
    await mkdir(cache(otherRepo!.id), { recursive: true });
    const pause = await trpc(ctx.app, pawel, "mutation", "agents.setLimit", {
      workspaceId: rows[0]!.id,
      expectedRevision: rows[0]!.revision,
      limit: 20,
      idempotencyKey: key(),
    });
    expect(pause.status).toBe(200);
    await ctx.db.insert(schema.jobs).values({
      accountId,
      kind: "agents.advance",
      runAt: new Date(Date.now() + 60_000),
      payload: { workspaceId: rows[0]!.id },
    });
    const deleted = await request(lumen);
    const deletion = deleted.data as ProjectDeletion;
    expect(deletion).toMatchObject({ projectId: lumen.id, status: "pending" });
    expect(
      (await ctx.db.select().from(schema.previewGrants).where(eq(schema.previewGrants.id, grant!.id)))[0]!.revokedAt,
    ).not.toBeNull();
    expect(
      (await ctx.db.select().from(schema.gitTokens).where(eq(schema.gitTokens.id, token!.id)))[0]!.revokedAt,
    ).not.toBeNull();
    expect(
      (await ctx.db.select().from(schema.integrationMcpTokens).where(eq(schema.integrationMcpTokens.id, mcp!.id)))[0]!
        .revokedAt,
    ).not.toBeNull();
    expect(
      (
        await trpc(ctx.app, pawel, "mutation", "agents.setLimit", {
          workspaceId: rows[0]!.id,
          expectedRevision: rows[0]!.revision + 2,
          limit: 21,
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("CONFLICT");
    vi.mocked(driver.destroy).mockImplementation(async (ref) => {
      expect((await workspaces(lumen.id)).length).toBe(rows.length);
      expect(ref).toMatchObject({ workspaceId: expect.any(String) });
    });
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
    expect((await status(deletion, sarah)).code).toBe("NOT_FOUND");
    expect((await status(deletion, olga)).code).toBe("NOT_FOUND");
    expect(driver.stop).toHaveBeenCalledTimes(rows.length);
    expect(driver.destroy).toHaveBeenCalledTimes(rows.length);
    const removedIds = rows.map((row) => row.id);
    for (const table of [
      schema.repositories,
      schema.tasks,
      schema.agentWorkspaces,
      schema.agentNotes,
      schema.roles,
      schema.instructionLayers,
      schema.productAgents,
      schema.productSuggestions,
      schema.previewGrants,
      schema.projectMembers,
    ])
      expect(await ctx.db.select().from(table).where(eq(table.projectId, lumen.id))).toEqual([]);
    for (const table of [
      schema.agentEvents,
      schema.agentTranscripts,
      schema.agentShots,
      schema.agentUploads,
      schema.sandboxBackups,
      schema.sandboxRestores,
      schema.gitTokens,
      schema.integrationMcpTokens,
      schema.sandboxes,
    ])
      expect(await ctx.db.select().from(table).where(inArray(table.workspaceId, removedIds))).toEqual([]);
    expect(existsSync(publishedPath(repo!.id))).toBe(false);
    expect(existsSync(privatePath(repo!.id, rows[0]!.id))).toBe(false);
    expect(existsSync(path.join(backupDir, accountId, rows[0]!.id))).toBe(false);
    expect(existsSync(cache(repo!.id))).toBe(false);
    expect(existsSync(cache(otherRepo!.id))).toBe(true);
    expect(existsSync(publishedPath(otherRepo!.id))).toBe(true);
    expect(
      await ctx.db
        .select()
        .from(schema.projects)
        .where(sql`${schema.projects.id} <> ${lumen.id}`),
    ).toEqual(otherProjects);
    expect(await workspaces(ferryman.id)).toEqual(otherWorkspaces);
    expect(
      await ctx.db
        .select()
        .from(schema.sandboxes)
        .where(
          inArray(
            schema.sandboxes.workspaceId,
            others.map((row) => row.id),
          ),
        ),
    ).toHaveLength(others.length);
    expect(
      (await ctx.db.select().from(schema.memberSpend).where(eq(schema.memberSpend.id, spend!.id)))[0],
    ).toMatchObject({ amount: 1.23, projectId: null, workspaceId: null });
    const retained = await ctx.db
      .select()
      .from(schema.operations)
      .where(and(eq(schema.operations.projectId, lumen.id), sql`${schema.operations.name} <> 'projects.delete'`));
    expect(retained.length).toBeGreaterThan(0);
    expect(retained.every((row) => JSON.stringify(row.result) === '{"projectDeleted":true}')).toBe(true);
    expect(
      await ctx.db
        .select()
        .from(schema.jobs)
        .where(
          and(
            eq(schema.jobs.accountId, accountId),
            sql`${schema.jobs.payload}->>'workspaceId' in (${sql.join(
              removedIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          ),
        ),
    ).toEqual([]);
  });

  it("records failures and safely retries a partially destroyed project", async () => {
    const rows = await boxes(lumen.id);
    const destroyed = new Set<string>();
    let fail = true;
    vi.mocked(driver.status).mockImplementation(async (ref) => (destroyed.has(ref.externalId) ? "missing" : "running"));
    vi.mocked(driver.destroy).mockImplementation(async (ref) => {
      if (destroyed.size && fail) throw new Error("provider unavailable with secret credentials");
      destroyed.add(ref.externalId);
    });
    const deletion = (await request(lumen)).data as ProjectDeletion;
    await runJob();
    expect((await status(deletion)).data).toMatchObject({
      status: "failed",
      error: "Project deletion failed. Retry to finish removing its data.",
    });
    expect(destroyed.size).toBe(1);
    expect(await workspaces(lumen.id)).toHaveLength(rows.length);
    fail = false;
    expect((await request({ ...lumen, revision: lumen.revision + 1 })).data).toMatchObject({
      jobId: deletion.jobId,
      status: "pending",
    });
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
    expect(destroyed.size).toBe(rows.length);
    expect(await ctx.db.select().from(schema.projectDeletions)).toHaveLength(1);
  });

  it("removes project items from surviving desks while preserving other projects and immutable versions", async () => {
    const [source] = await ctx.db
      .select()
      .from(schema.productAgents)
      .where(eq(schema.productAgents.projectId, lumen.id));
    const serviceUserId = randomUUID();
    await ctx.db
      .insert(schema.user)
      .values({ id: serviceUserId, name: "Organization desk", email: `${serviceUserId}@service.invalid` });
    const [desk] = await ctx.db
      .insert(schema.productAgents)
      .values({
        accountId: source!.accountId,
        projectId: null,
        scope: "organization",
        serviceUserId,
        kind: source!.kind,
        name: "Organization desk",
        settings: source!.settings,
        coverage: { allProjects: false, projectIds: [lumen.id, ferryman.id], externalProducts: [] },
      })
      .returning();
    const [sourceVersion] = await ctx.db
      .select()
      .from(schema.deskVersions)
      .where(eq(schema.deskVersions.deskId, source!.id));
    const [version] = await ctx.db
      .insert(schema.deskVersions)
      .values({
        accountId: source!.accountId,
        deskId: desk!.id,
        number: 1,
        definition: { ...sourceVersion!.definition, coverage: desk!.coverage },
        authorUserId: "user_pawel",
      })
      .returning();
    await ctx.db
      .update(schema.productAgents)
      .set({ activeVersionId: version!.id })
      .where(eq(schema.productAgents.id, desk!.id));
    const finding = productFinding.parse({
      fingerprint: "test",
      title: "Saved finding",
      problem: "A product problem",
      evidence: [{ kind: "metric", note: "Sample evidence" }],
      severity: "p2",
      confidence: 0.8,
      proposedChange: "Fix the issue",
      predictedMetric: "Fewer errors",
    });
    const inputs: DeskInput[] = [lumen, ferryman].map((project) => ({
      kind: "fetched_page",
      key: project.id,
      projectId: project.id,
      product: project.name,
      data: { url: `https://${project.slug}.example.test`, content: `${project.name} content` },
    }));
    inputs.push({
      kind: "private_activity",
      key: "digest",
      product: "Your agents",
      data: {
        activities: [lumen, ferryman].map((project) => ({
          id: project.id,
          projectId: project.id,
          name: `${project.name} private activity`,
        })),
      },
    });
    const [run] = await ctx.db
      .insert(schema.productAgentRuns)
      .values({
        accountId: source!.accountId,
        projectId: null,
        agentId: desk!.id,
        versionId: version!.id,
        scheduledFor: new Date(),
        status: "succeeded",
        settings: source!.settings,
        inputs,
      })
      .returning();
    const brief: DeskBrief = {
      runId: run!.id,
      deskId: desk!.id,
      deskName: desk!.name,
      versionId: version!.id,
      draft: false,
      label: "Weekly brief",
      headline: "Lumen and Ferryman",
      items: [lumen, ferryman].map((project) => ({
        id: randomUUID(),
        finding,
        product: { projectId: project.id, name: project.name },
        destination: "brief",
        change: "new",
      })),
      checked: [lumen, ferryman].map((project) => ({
        projectId: project.id,
        product: project.name,
        summary: `${project.name} checked`,
        sourcesCount: 1,
      })),
      sources: [lumen, ferryman].map((project) => ({
        url: `https://${project.slug}.example.test`,
        fetchedAt: new Date().toISOString(),
      })),
      sourcesCount: 2,
      omitted: 0,
      costUsd: 0.4,
      createdAt: new Date().toISOString(),
    };
    await ctx.db.update(schema.productAgentRuns).set({ brief }).where(eq(schema.productAgentRuns.id, run!.id));
    await ctx.db.insert(schema.productAgentMemory).values(
      [lumen, ferryman].map((project) => ({
        accountId: source!.accountId,
        projectId: null,
        agentId: desk!.id,
        key: `product:${project.id}:finding:test`,
        value: { text: `${project.name} memory` },
      })),
    );
    const deletion = (await request(lumen)).data as ProjectDeletion;
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
    const [remaining] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, run!.id));
    expect(remaining!.brief!.items).toHaveLength(1);
    expect(remaining!.brief!.items[0]!.product.projectId).toBe(ferryman.id);
    expect(remaining!.brief!.sources).toEqual([brief.sources![1]]);
    expect(JSON.stringify(remaining)).not.toContain("Lumen");
    expect(JSON.stringify(remaining)).toContain("Ferryman private activity");
    expect(
      (await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, desk!.id)))[0]!.coverage
        .projectIds,
    ).toEqual([ferryman.id]);
    expect(
      (await ctx.db.select().from(schema.deskVersions).where(eq(schema.deskVersions.id, version!.id)))[0]!.definition,
    ).toEqual(version!.definition);
    expect(
      (
        await ctx.db.select().from(schema.productAgentMemory).where(eq(schema.productAgentMemory.agentId, desk!.id))
      ).map((memory) => memory.key),
    ).toEqual([`product:${ferryman.id}:finding:test`]);
  });

  it("keeps deletion pending while a model allocation settles", async () => {
    const rows = await boxes(lumen.id);
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: { ...(rows[0]!.body as WorkspaceBody), modelReservation: 0.25 } })
      .where(eq(schema.agentWorkspaces.id, rows[0]!.id));
    const deletion = (await request(lumen)).data as ProjectDeletion;
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "pending" });
    expect(driver.destroy).not.toHaveBeenCalled();
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: sql`${schema.agentWorkspaces.body} - 'modelReservation'` })
      .where(eq(schema.agentWorkspaces.id, rows[0]!.id));
    await runJob(2000);
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
  });

  it("retains failed review-sandbox cleanup durably, destroys it on deletion and refuses late check creation", async () => {
    const [workspace] = await workspaces(lumen.id);
    const [repo] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, lumen.id));
    vi.mocked(driver.create).mockResolvedValue({
      driver: driver.name,
      externalId: "review-machine",
      volumeId: "review-data",
      url: "http://unused.invalid",
      headers: {},
    });
    vi.mocked(driver.destroy).mockRejectedValueOnce(new Error("Provider cleanup unavailable"));
    const dependencies: ReviewCheckDependencies = {
      driver,
      client: () => ({
        ready: async () => {
          throw new Error("agentd unavailable");
        },
        exec: vi.fn<Agentd["exec"]>(),
        readFile: vi.fn<Agentd["readFile"]>(),
        writeFiles: vi.fn<Agentd["writeFiles"]>(),
      }),
      bundle: async () => Buffer.from("unused"),
      commands: async () => ["test -s index.html"],
      now: Date.now,
    };
    const input = {
      accountId: workspace!.accountId,
      projectId: lumen.id,
      ownerUserId: workspace!.ownerUserId,
      candidate: "a".repeat(40),
      snapshots: {
        repo: {
          repoId: repo!.id,
          workspaceId: workspace!.id,
          sha: "a".repeat(40),
          base: "b".repeat(40),
          ref: "refs/reviews/test",
        },
      },
    };
    await runLiveReviewChecks(ctx.db, input, dependencies, ctx.db);
    expect(await ctx.db.select().from(schema.reviewSandboxes)).toHaveLength(1);
    const deletion = (await request(lumen)).data as ProjectDeletion;
    vi.mocked(driver.create).mockClear();
    await runLiveReviewChecks(ctx.db, input, dependencies, ctx.db);
    expect(driver.create).not.toHaveBeenCalled();
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
    expect(await ctx.db.select().from(schema.reviewSandboxes)).toEqual([]);
    expect(driver.destroy).toHaveBeenLastCalledWith(
      expect.objectContaining({ externalId: "review-machine", volumeId: "review-data" }),
    );
  });

  it("refuses check provisioning immediately when deletion holds the project lock", async () => {
    const [workspace] = await workspaces(lumen.id);
    const [repo] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, lumen.id));
    const dependencies: ReviewCheckDependencies = {
      driver,
      client: () => ({
        ready: vi.fn<Agentd["ready"]>(),
        exec: vi.fn<Agentd["exec"]>(),
        readFile: vi.fn<Agentd["readFile"]>(),
        writeFiles: vi.fn<Agentd["writeFiles"]>(),
      }),
      bundle: async () => Buffer.from("unused"),
      commands: async () => ["test -s index.html"],
      now: Date.now,
    };
    const input = {
      accountId: workspace!.accountId,
      projectId: lumen.id,
      ownerUserId: workspace!.ownerUserId,
      candidate: "a".repeat(40),
      snapshots: {
        repo: {
          repoId: repo!.id,
          workspaceId: workspace!.id,
          sha: "a".repeat(40),
          base: "b".repeat(40),
          ref: "refs/reviews/test",
        },
      },
    };
    await ctx.db.transaction(async (deleting) => {
      await deleting.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${lumen.id}::text || ':project-deletion', 0))`,
      );
      const started = performance.now();
      const attempted = await ctx.db.transaction(async (provisioning) => {
        await provisioning.execute(sql`set local lock_timeout = '2s'`);
        return runLiveReviewChecks(ctx.db, input, dependencies, provisioning);
      });
      expect(performance.now() - started).toBeLessThan(1500);
      expect(attempted).toContainEqual(expect.objectContaining({ name: "Review runner", result: "failed" }));
      expect(driver.create).not.toHaveBeenCalled();
    });
    expect(await ctx.db.select().from(schema.reviewSandboxes)).toEqual([]);
  });

  it("retains a failed result on SQL cleanup errors and retries after storage was removed", async () => {
    const [repo] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, lumen.id));
    await ctx.db.execute(
      sql`create function reject_project_delete() returns trigger language plpgsql as $$ begin raise exception 'cleanup unavailable'; end $$`,
    );
    await ctx.db.execute(
      sql`create trigger reject_project_delete before delete on projects for each row execute function reject_project_delete()`,
    );
    const deletion = (await request(lumen)).data as ProjectDeletion;
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "failed" });
    expect(existsSync(publishedPath(repo!.id))).toBe(false);
    expect(await ctx.db.select().from(schema.projects).where(eq(schema.projects.id, lumen.id))).toHaveLength(1);
    await ctx.db.execute(sql`drop trigger reject_project_delete on projects`);
    await request({ ...lumen, revision: lumen.revision + 1 });
    await runJob();
    expect((await status(deletion)).data).toMatchObject({ status: "succeeded" });
  });
});
