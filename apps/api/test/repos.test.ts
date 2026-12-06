import { runDueJobs } from "@veltic/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

/* Repositories, simulated GitHub sync, and the private environment around them. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let lumenWeb: Repo, lumenApi: Repo;

interface Repo {
  id: string;
  slug: string;
  name: string;
  sha: string;
  github: string | null;
  sync: string;
  ahead: number;
  remoteSha: string | null;
  canRestoreGithub: boolean;
  revision: number;
}
interface Setup {
  stage: string;
  enabled: boolean;
  secret: boolean;
  database: boolean;
  buildFixed: boolean;
  web: string;
  api: string;
  error: string | null;
  revision: number;
}

const q = async <T>(s: Session, name: string, input: object) => {
  const res = await trpc(ctx.app, s, "query", name, input);
  expect(res.code, `${name} ${JSON.stringify(input)}`).toBeUndefined();
  return res.data as T;
};
const m = (s: Session, name: string, input: object) =>
  trpc(ctx.app, s, "mutation", name, { ...input, idempotencyKey: key() });
const ok = async <T>(s: Session, name: string, input: object) => {
  const res = await m(s, name, input);
  expect(res.code, `${name} ${JSON.stringify(input)}`).toBeUndefined();
  return res.data as T;
};
/* The worker runs due jobs every 500 ms; tests run them with a clock a few seconds ahead. */
const settle = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 5_000));
const repo = (s: Session, repoId: string) => q<Repo & { files: Record<string, string> }>(s, "repos.get", { repoId });

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
  const lumen = await q<Repo[]>(pawel, "repos.list", { projectId: ids.lumen });
  [lumenWeb, lumenApi] = [lumen.find((r) => r.slug === "lumen-web")!, lumen.find((r) => r.slug === "lumen-api")!];
});
afterAll(() => ctx?.stop());

describe("repositories", () => {
  it("lists a project's repositories with their sync state and Git tree order", async () => {
    expect(lumenWeb).toMatchObject({ github: "Larkspur/lumen-web", sync: "ahead", ahead: 2 });
    expect(lumenWeb.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(lumenApi).toMatchObject({ github: null, sync: "none" });
    const files = Object.keys((await repo(pawel, lumenApi.id)).files);
    expect(files).toEqual([...files].sort());
    expect(files).toContain("src/server.ts");
    expect(files).toContain("AGENTS.md");
  });

  it("creates a repository a teammate sees, and refuses a duplicate name", async () => {
    const created = await ok<Repo>(pawel, "repos.create", {
      projectId: ids.lumen,
      source: "new",
      name: "lumen-docs",
      stack: "Other",
    });
    expect(created).toMatchObject({ name: "lumen-docs", github: null, sync: "none" });
    const seen = await q<Repo[]>(sarah, "repos.list", { projectId: ids.lumen });
    expect(seen.map((r) => r.name)).toContain("lumen-docs");
    const again = await m(sarah, "repos.create", { projectId: ids.lumen, source: "new", name: "lumen-docs" });
    expect(again.code).toBe("BAD_REQUEST");
  });

  it("imports from GitHub with simulated progress", async () => {
    const imported = await ok<Repo>(pawel, "repos.create", {
      projectId: ids.lumen,
      source: "github",
      remote: "acme/storefront",
      stack: "React · TypeScript",
    });
    expect(imported).toMatchObject({ name: "storefront", github: "acme/storefront", sync: "syncing" });
    expect((await repo(pawel, imported.id)).files["README.md"]).toContain("Imported from acme/storefront");
    await settle();
    expect(await repo(pawel, imported.id)).toMatchObject({ sync: "synced", ahead: 0 });
  });

  it("adds starter files and your app setup when created with a sample source", async () => {
    const starter = await ok<Repo>(pawel, "repos.create", {
      projectId: ids.lumen,
      source: "starter",
      name: "my-starter",
      template: "static",
    });
    expect(Object.keys((await repo(pawel, starter.id)).files)).toEqual(["README.md", "package.json", "src/app.tsx"]);
    expect(await q<Setup>(pawel, "repos.appSetup", { repoId: starter.id })).toMatchObject({
      stage: "configured",
      enabled: true,
      api: "",
    });
    expect(await q<Setup>(sarah, "repos.appSetup", { repoId: starter.id })).toMatchObject({
      stage: "detected",
      enabled: false,
      revision: 0,
    });
  });

  it("exports the published revision as a tar archive", async () => {
    const exported = await q<{ fileName: string; sha: string; archive: string; fileCount: number }>(
      pawel,
      "repos.exportCode",
      { repoId: lumenWeb.id },
    );
    expect(exported).toMatchObject({ fileName: `lumen-web-${lumenWeb.sha}.tar`, fileCount: 7 });
    const archive = Buffer.from(exported.archive, "base64");
    expect(archive.subarray(257, 262).toString()).toBe("ustar");
    expect(archive.toString("latin1")).toContain("lumen-web/VELTIC_EXPORT.md");
    expect(archive.toString("latin1")).toContain(`Revision: ${lumenWeb.sha}`);
  });
});

describe("GitHub sync", () => {
  it("connects and syncs the published branch, as any project member", async () => {
    const syncing = await ok<Repo>(sarah, "repos.syncGithub", {
      repoId: lumenApi.id,
      remote: "Larkspur/lumen-api",
      expectedRevision: lumenApi.revision,
    });
    expect(syncing).toMatchObject({ github: "Larkspur/lumen-api", sync: "syncing" });
    const stale = await m(pawel, "repos.syncGithub", {
      repoId: lumenApi.id,
      remote: "Larkspur/lumen-api",
      expectedRevision: lumenApi.revision,
    });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    await settle();
    const synced = await repo(pawel, lumenApi.id);
    expect(synced).toMatchObject({ sync: "synced", ahead: 0 });
    lumenApi = synced;
    expect(await repo(pawel, lumenWeb.id)).toMatchObject({
      sync: "ahead",
      ahead: 2,
      revision: lumenWeb.revision,
    });
  });

  it("disconnects with an undo that restores the same connection", async () => {
    const before = await repo(pawel, lumenWeb.id);
    const off = await ok<Repo>(pawel, "repos.disconnectGithub", {
      repoId: before.id,
      expectedRevision: before.revision,
    });
    expect(off).toMatchObject({ github: null, sync: "none", canRestoreGithub: true });
    const back = await ok<Repo>(pawel, "repos.restoreGithub", { repoId: off.id, expectedRevision: off.revision });
    expect(back).toMatchObject({ github: "Larkspur/lumen-web", sync: "ahead", ahead: 2, canRestoreGithub: false });
    const twice = await m(pawel, "repos.restoreGithub", { repoId: back.id, expectedRevision: back.revision });
    expect(twice.code).toBe("BAD_REQUEST");
  });

  it("refuses to sync over a diverged remote, and a stale job never lands", async () => {
    const current = await repo(pawel, lumenApi.id);
    const diverged = await ok<Repo>(pawel, "repos.simulateGithubPush", {
      repoId: current.id,
      expectedRevision: current.revision,
    });
    expect(diverged.sync).toBe("conflict");
    expect(diverged.remoteSha).toMatch(/^[0-9a-f]{7}$/);
    const refused = await m(pawel, "repos.syncGithub", {
      repoId: diverged.id,
      remote: "Larkspur/lumen-api",
      expectedRevision: diverged.revision,
    });
    expect(refused.code).toBe("BAD_REQUEST");

    const off = await ok<Repo>(pawel, "repos.disconnectGithub", {
      repoId: diverged.id,
      expectedRevision: diverged.revision,
    });
    const elsewhere = await ok<Repo>(pawel, "repos.syncGithub", {
      repoId: off.id,
      remote: "Larkspur/lumen-api-mirror",
      expectedRevision: off.revision,
    });
    const offAgain = await ok<Repo>(pawel, "repos.disconnectGithub", {
      repoId: elsewhere.id,
      expectedRevision: elsewhere.revision,
    });
    await settle();
    expect(await repo(pawel, offAgain.id)).toMatchObject({ github: null, sync: "none" });
  });
});

describe("your app setup", () => {
  const setupOf = (s: Session, repoId: string) => q<Setup>(s, "repos.appSetup", { repoId });

  it("walks the existing-app example from missing configuration to ready, privately", async () => {
    const detected = await setupOf(pawel, lumenWeb.id);
    expect(detected).toMatchObject({ stage: "detected", enabled: false, revision: 0 });
    let setup = await ok<Setup>(pawel, "repos.chooseSetupExample", {
      repoId: lumenWeb.id,
      profile: "imported",
      expectedRevision: 0,
    });
    expect(setup).toMatchObject({ stage: "configured", enabled: true, secret: false, database: false });

    setup = await ok<Setup>(pawel, "repos.runSetupChecks", { repoId: lumenWeb.id, expectedRevision: setup.revision });
    expect(setup.stage).toBe("configured");
    setup = await ok<Setup>(pawel, "repos.resolveSetupStep", {
      repoId: lumenWeb.id,
      step: "secret",
      expectedRevision: setup.revision,
    });
    setup = await ok<Setup>(pawel, "repos.resolveSetupStep", {
      repoId: lumenWeb.id,
      step: "database",
      expectedRevision: setup.revision,
    });
    setup = await ok<Setup>(pawel, "repos.runSetupChecks", { repoId: lumenWeb.id, expectedRevision: setup.revision });
    expect(setup.stage).toBe("checking");
    await settle();
    setup = await setupOf(pawel, lumenWeb.id);
    expect(setup).toMatchObject({ stage: "failed", error: null });

    setup = await ok<Setup>(pawel, "repos.resolveSetupStep", {
      repoId: lumenWeb.id,
      step: "build",
      expectedRevision: setup.revision,
    });
    setup = await ok<Setup>(pawel, "repos.runSetupChecks", { repoId: lumenWeb.id, expectedRevision: setup.revision });
    await settle();
    expect(await setupOf(pawel, lumenWeb.id)).toMatchObject({ stage: "ready", buildFixed: true });
    expect(await setupOf(sarah, lumenWeb.id)).toMatchObject({ stage: "detected", revision: 0 });
  });

  it("fails checks on startup commands this demo doesn't recognize, and repair restores them", async () => {
    let setup = await ok<Setup>(sarah, "repos.chooseSetupExample", {
      repoId: lumenApi.id,
      profile: "static",
      expectedRevision: 0,
    });
    setup = await ok<Setup>(sarah, "repos.saveStartupCommands", {
      repoId: lumenApi.id,
      web: "npm start",
      api: "",
      expectedRevision: setup.revision,
    });
    const stale = await m(sarah, "repos.runSetupChecks", { repoId: lumenApi.id, expectedRevision: 0 });
    expect(stale.code).toBe("PRECONDITION_FAILED");
    await ok(sarah, "repos.runSetupChecks", { repoId: lumenApi.id, expectedRevision: setup.revision });
    await settle();
    setup = await setupOf(sarah, lumenApi.id);
    expect(setup).toMatchObject({ stage: "failed" });
    expect(setup.error).toContain("Command not recognized");
    setup = await ok<Setup>(sarah, "repos.resolveSetupStep", {
      repoId: lumenApi.id,
      step: "build",
      expectedRevision: setup.revision,
    });
    expect(setup).toMatchObject({ web: "pnpm dev", error: null, stage: "configured" });
  });
});

describe("your connections", () => {
  it("imports the sample issue once as a shared task and sends the guide to your own agent", async () => {
    const empty = await q<{ status: string; repoId: string; revision: number }>(pawel, "repos.connection", {
      projectId: ids.lumen,
    });
    expect(empty).toMatchObject({ status: "disconnected", revision: 0 });
    expect([lumenWeb.id, lumenApi.id]).toContain(empty.repoId);
    expect((await m(pawel, "repos.importIssue", { projectId: ids.lumen })).code).toBe("BAD_REQUEST");

    const connected = await ok<{ status: string; revision: number }>(pawel, "repos.connect", {
      projectId: ids.lumen,
      repoId: lumenWeb.id,
      scope: "issues",
      expectedRevision: 0,
    });
    expect(connected.status).toBe("connected");
    const first = await ok<{ taskId: string; taskKey: string; created: boolean }>(pawel, "repos.importIssue", {
      projectId: ids.lumen,
    });
    expect(first).toMatchObject({ taskKey: "LUM-26", created: true });
    const second = await ok<{ taskId: string; created: boolean }>(pawel, "repos.importIssue", { projectId: ids.lumen });
    expect(second).toEqual({ taskId: first.taskId, taskKey: first.taskKey, created: false });
    const board = await q<Array<{ id: string; title: string; repos: string[] }>>(sarah, "board.listTasks", {
      projectId: ids.lumen,
    });
    expect(board.find((t) => t.id === first.taskId)).toMatchObject({
      title: "Preserve the selected date range",
      repos: ["lumen-web"],
    });
    expect(await q<{ status: string }>(sarah, "repos.connection", { projectId: ids.lumen })).toMatchObject({
      status: "disconnected",
    });

    const guide = { projectId: ids.lumen, workspaceId: ids.pawelLumen };
    expect((await m(pawel, "repos.sendGuide", guide)).code).toBe("BAD_REQUEST");
    await ok(pawel, "repos.connect", {
      projectId: ids.lumen,
      repoId: lumenWeb.id,
      scope: "issues-docs",
      expectedRevision: 1,
    });
    await ok(pawel, "repos.sendGuide", guide);
    const events = await q<Array<{ kind: string; text: string }>>(pawel, "agents.events", {
      workspaceId: ids.pawelLumen,
      after: 0,
    });
    expect(events.at(-1)).toMatchObject({ kind: "user", text: expect.stringContaining("docs-18") });
    expect((await m(sarah, "repos.sendGuide", guide)).code).toBe("NOT_FOUND");

    const expired = await ok<{ status: string }>(pawel, "repos.setConnectionStatus", {
      projectId: ids.lumen,
      status: "expired",
      expectedRevision: 2,
    });
    expect(expired.status).toBe("expired");
    expect((await m(pawel, "repos.importIssue", { projectId: ids.lumen })).code).toBe("BAD_REQUEST");
  });
});

describe("your usage and idle policy", () => {
  interface Estimate {
    workspaceId: string;
    name: string;
    status: string;
    hourly: number;
    policy: string;
    idleResult: string;
    policyRevision: number;
  }
  interface Usage {
    projectCount: number;
    total: number;
    hourly: number;
    storage: number;
    workspaces: Estimate[];
  }

  it("covers only your own workspaces", async () => {
    const mine = await q<Usage>(pawel, "repos.usage", {});
    expect(mine.projectCount).toBe(5);
    expect(mine.workspaces.map((w) => w.name)).not.toContain("Webhook signatures");
    expect(mine.total).toBeCloseTo(8.71, 2);
    expect(mine.hourly).toBeCloseTo(0.32, 2);
    expect(mine.storage).toBeCloseTo(1.08, 2);
    const hers = await q<Usage>(sarah, "repos.usage", {});
    expect(hers.workspaces.map((w) => w.name)).toEqual(["Webhook signatures"]);
    const res = await v1(ctx.app, sarah, "GET", "/v1/me/usage");
    expect(res.status).toBe(200);
    expect(res.body.workspaces).toHaveLength(1);
  });

  it("takes a custom idle time from 5 minutes to 24 hours", async () => {
    const current = await q<Estimate>(pawel, "repos.idlePolicy", { workspaceId: ids.pawelLumen });
    const custom = await ok<Estimate>(pawel, "repos.setIdlePolicy", {
      workspaceId: ids.pawelLumen,
      policy: "45",
      expectedRevision: current.policyRevision,
    });
    expect(custom.policy).toBe("45");
    for (const policy of ["3", "1500", "soon"]) {
      const refused = await trpc(ctx.app, pawel, "mutation", "repos.setIdlePolicy", {
        workspaceId: ids.pawelLumen,
        policy,
        expectedRevision: custom.policyRevision,
        idempotencyKey: key(),
      });
      expect(refused.code, policy).toBe("BAD_REQUEST");
    }
    await ok<Estimate>(pawel, "repos.setIdlePolicy", {
      workspaceId: ids.pawelLumen,
      policy: "keep",
      expectedRevision: custom.policyRevision,
    });
  });

  it("skips active agents and stops an idle workspace under its saved policy", async () => {
    const active = await ok<Estimate>(pawel, "repos.simulateIdle", { workspaceId: ids.pawelLumen });
    expect(active.idleResult).toContain("Agent is active");

    const waiting = await q<Estimate>(pawel, "repos.idlePolicy", { workspaceId: ids.pawelFerryman });
    expect(waiting).toMatchObject({ policy: "keep", policyRevision: 0 });
    const kept = await ok<Estimate>(pawel, "repos.simulateIdle", { workspaceId: ids.pawelFerryman });
    expect(kept.idleResult).toContain("Always-on policy applied");
    const saved = await ok<Estimate>(pawel, "repos.setIdlePolicy", {
      workspaceId: ids.pawelFerryman,
      policy: "30",
      expectedRevision: kept.policyRevision,
    });
    expect(saved.policy).toBe("30");
    const stopped = await ok<Estimate>(pawel, "repos.simulateIdle", { workspaceId: ids.pawelFerryman });
    expect(stopped).toMatchObject({ status: "stopped", hourly: 0 });
    expect(stopped.idleResult).toContain("Simulated 30 minutes idle");
    const workspace = await q<{ status: string }>(pawel, "agents.get", { workspaceId: ids.pawelFerryman });
    expect(workspace.status).toBe("stopped");
    const stale = await m(pawel, "repos.setIdlePolicy", {
      workspaceId: ids.pawelFerryman,
      policy: "120",
      expectedRevision: saved.policyRevision - 1,
    });
    expect(stale.code).toBe("PRECONDITION_FAILED");
  });
});
