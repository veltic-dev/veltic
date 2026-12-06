import { recordDeliveredSecrets, schema } from "@veltic/db";
import type { Agentd, ProcessInfo } from "@veltic/sandbox";
import type { Repository, SavedAppSetup, WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  appSetupInstructions,
  saveAgentAppSetup,
  startConfiguredApps,
} from "../../../packages/agents/src/live/app-setup.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

async function fixture() {
  const created = await trpc(ctx.app, pawel, "mutation", "repos.create", {
    projectId: ids.lumen,
    source: "new",
    name: `agent-setup-${randomUUID().slice(0, 8)}`,
    idempotencyKey: key(),
  });
  expect(created.code, created.message).toBeUndefined();
  const repo = created.data as Repository;
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId: (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repo.id)))[0]!
        .accountId,
      projectId: ids.lumen,
      ownerUserId: "user_pawel",
      name: "App setup regression",
      slug: `setup-${randomUUID()}`,
      body: { repos: [repo.slug], workMode: "build" },
    })
    .returning();
  const config: SavedAppSetup = {
    installCommand: "pnpm install --frozen-lockfile",
    processes: [
      { name: "web", command: "pnpm run dev:web", cwd: "apps/web", port: 12000, readinessPath: "/health" },
      { name: "api", command: "pnpm run dev:api", cwd: ".", port: 12001, readinessPath: "/ready" },
    ],
    envFile: ".env.local",
    checks: ["pnpm typecheck", "pnpm lint", "pnpm test"],
    installTimeoutSeconds: 900,
    checkTimeoutSeconds: 600,
  };
  const processes: ProcessInfo[] = config.processes.map((process) => ({
    name: `${repo.slug}-${process.name}`,
    command: process.command,
    cwd: `/workspace/${repo.slug}${process.cwd === "." ? "" : `/${process.cwd}`}`,
    port: process.port,
    status: "running",
    exitCode: null,
    startedAt: 1,
    lastSeq: 0,
  }));
  return { repo, workspace: workspace!, config, processes, input: { repository: repo.slug, ...config } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const fakeAgentd = (processes: ProcessInfo[], ready = true) => ({
  processes: vi.fn<Agentd["processes"]>().mockResolvedValue(processes),
  exec: vi.fn<Agentd["exec"]>().mockResolvedValue({ code: ready ? 0 : 22, stdout: "", stderr: "", timedOut: false }),
});
function fakeAppRunner(initial: ProcessInfo[], install: (command: string) => Promise<number> = async () => 0) {
  const processes = structuredClone(initial);
  return {
    ...fakeAgentd(processes),
    stopProcess: vi.fn<Agentd["stopProcess"]>(async (name) => {
      const process = processes.find((candidate) => candidate.name === name);
      if (process) process.status = "stopped";
      return { ok: true };
    }),
    startProcess: vi.fn<Agentd["startProcess"]>(async (app) => {
      const process: ProcessInfo = {
        ...app,
        cwd: app.cwd ?? ".",
        status: "running",
        exitCode: null,
        startedAt: Date.now(),
        lastSeq: 0,
      };
      const old = processes.findIndex((candidate) => candidate.name === app.name);
      if (old >= 0) processes.splice(old, 1);
      processes.push(process);
      if (app.name.startsWith("veltic-install-"))
        void install(app.command).then(
          (exitCode) => {
            if (process.status !== "running") return;
            process.status = "exited";
            process.exitCode = exitCode;
          },
          () => {
            process.status = "exited";
            process.exitCode = 1;
          },
        );
      return process;
    }),
  };
}
const privateSetups = (repoId: string) =>
  ctx.db.select().from(schema.appSetups).where(eq(schema.appSetups.repositoryId, repoId));
const storedRepository = async (repoId: string) =>
  (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repoId)))[0]!;
const save = (f: Fixture, agentd = fakeAgentd(f.processes), input: unknown = f.input) =>
  saveAgentAppSetup(ctx.db, f.workspace, agentd, input);

describe("agent save_app_setup", () => {
  it("rejects known and previously delivered secret values before probing app processes", async () => {
    const f = await fixture();
    const value = `app-setup-secret-${randomUUID()}`;
    const saved = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      scope: "personal",
      projectId: ids.lumen,
      name: "AGENT_APP_SETUP_KEY",
      value,
      mode: "app",
      hosts: [],
      idempotencyKey: key(),
    });
    expect(saved.status, saved.message).toBe(200);
    await ctx.db.insert(schema.agentTranscripts).values({
      workspaceId: f.workspace.id,
      accountId: f.workspace.accountId,
      ownerUserId: f.workspace.ownerUserId,
    });
    await recordDeliveredSecrets(ctx.db, f.workspace, [
      { id: saved.data.id, name: saved.data.name, revision: 0, value, mode: "app" },
    ]);
    const agentd = fakeAgentd(f.processes);
    for (const input of [
      { ...f.input, installCommand: `APP_KEY=${value} pnpm install` },
      { ...f.input, processes: [{ ...f.config.processes[0]!, command: `APP_KEY=${value} pnpm dev` }] },
      { ...f.input, checks: [`APP_KEY=${value} pnpm test`] },
    ])
      await expect(save(f, agentd, input)).rejects.toThrow("App setup cannot contain secret values");
    const removed = await trpc(ctx.app, pawel, "mutation", "secrets.delete", {
      id: saved.data.id,
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(removed.status, removed.message).toBe(200);
    await expect(save(f, agentd, { ...f.input, installCommand: `APP_KEY=${value} pnpm install` })).rejects.toThrow(
      "App setup cannot contain secret values",
    );
    expect(agentd.processes).not.toHaveBeenCalled();
    expect(agentd.exec).not.toHaveBeenCalled();
    expect(await privateSetups(f.repo.id)).toEqual([]);

    await ctx.db.insert(schema.appSetups).values({
      accountId: f.workspace.accountId,
      ownerUserId: f.workspace.ownerUserId,
      repositoryId: f.repo.id,
      stage: "configured",
      revision: 1,
      body: { ...f.config, installCommand: `APP_KEY=${value} pnpm install` },
    });
    const instructions = await appSetupInstructions(ctx.db, f.workspace);
    expect(instructions).not.toContain(value);
    expect(instructions).toContain("[secret:AGENT_APP_SETUP_KEY]");
    expect(instructions).toContain("pnpm run dev:web");
  });

  it("saves ready running processes privately and repeats the same config without another revision", async () => {
    const f = await fixture();
    const agentd = fakeAgentd(f.processes);
    const before = await storedRepository(f.repo.id);
    expect(await save(f, agentd)).toContain("Saved the working app setup privately");
    expect(agentd.exec.mock.calls).toEqual([
      ["curl --fail --silent --max-time 15 'http://127.0.0.1:12000/health' >/dev/null", { timeoutMs: 20_000 }],
      ["curl --fail --silent --max-time 15 'http://127.0.0.1:12001/ready' >/dev/null", { timeoutMs: 20_000 }],
    ]);
    const [stored] = await privateSetups(f.repo.id);
    expect(stored).toMatchObject({
      ownerUserId: "user_pawel",
      accountId: before.accountId,
      revision: 1,
      body: f.config,
    });
    expect(await save(f, agentd)).toContain("already saved privately");
    expect(await privateSetups(f.repo.id)).toEqual([stored]);
    expect(await storedRepository(f.repo.id)).toEqual(before);
    const teammate = await trpc(ctx.app, sarah, "query", "repos.appSetup", { repoId: f.repo.id });
    expect(teammate.code, teammate.message).toBeUndefined();
    expect(JSON.stringify(teammate.data)).not.toContain("pnpm run dev:web");
  });

  it("fills missing checks with the Node app's existing scripts", async () => {
    const f = await fixture();
    const agentd = fakeAgentd(f.processes);
    agentd.exec.mockResolvedValueOnce({
      code: 0,
      timedOut: false,
      stderr: "",
      stdout: JSON.stringify({
        "package.json": JSON.stringify({
          packageManager: "pnpm@10.29.3",
          scripts: { dev: "vite", test: "vitest run", build: "vite build" },
        }),
      }),
    });
    await save(f, agentd, { ...f.input, checks: [] });
    expect((await privateSetups(f.repo.id))[0]?.body).toMatchObject({ checks: ["pnpm run test", "pnpm run build"] });
    expect((await storedRepository(f.repo.id)).settings).not.toHaveProperty("requiredChecks");
  });

  it("saves a meaningful static entry check instead of no-op commands", async () => {
    const f = await fixture();
    const agentd = fakeAgentd(f.processes);
    agentd.exec.mockResolvedValueOnce({
      code: 0,
      timedOut: false,
      stderr: "",
      stdout: JSON.stringify({ "index.html": "<!doctype html><title>Hosted smoke site</title><h1>Ready</h1>" }),
    });
    await save(f, agentd, { ...f.input, installCommand: "", checks: ["true", "echo success"] });
    const [stored] = await privateSetups(f.repo.id);
    const checks = (stored!.body as SavedAppSetup).checks;
    expect(checks).toHaveLength(1);
    expect(checks[0]).toContain('fs.readFileSync("index.html"');
    expect(checks[0]).toContain("Hosted smoke site");
    expect(checks[0]).toContain("throw new Error");
  });

  it("refuses to save a setup without a meaningful check when detection finds none", async () => {
    const f = await fixture();
    const agentd = fakeAgentd(f.processes);
    agentd.exec.mockResolvedValueOnce({ code: 0, timedOut: false, stderr: "", stdout: "{}" });
    await expect(save(f, agentd, { ...f.input, checks: [] })).rejects.toThrow("at least one meaningful check");
    expect(agentd.processes).not.toHaveBeenCalled();
    expect(await privateSetups(f.repo.id)).toEqual([]);
  });

  it("requires an actually running process with the matching command, repository directory and port", async () => {
    const f = await fixture();
    const running = f.processes[0]!;
    for (const mismatch of [
      [],
      [{ ...running, status: "exited" as const }],
      [{ ...running, command: "pnpm run another-app" }],
      [{ ...running, cwd: "/workspace/unrelated/apps/web" }],
      [{ ...running, port: 13000 }],
    ]) {
      const agentd = fakeAgentd(mismatch);
      await expect(save(f, agentd)).rejects.toThrow("Start web with the declared command, directory and port");
      expect(agentd.exec).not.toHaveBeenCalled();
      expect(await privateSetups(f.repo.id)).toEqual([]);
    }
  });

  it("does not persist config if any process fails its declared readiness path", async () => {
    const f = await fixture();
    const agentd = fakeAgentd(f.processes);
    agentd.exec.mockResolvedValueOnce({ code: 0, stdout: "", stderr: "", timedOut: false });
    agentd.exec.mockResolvedValueOnce({ code: 22, stdout: "", stderr: "HTTP 503", timedOut: false });
    await expect(save(f, agentd)).rejects.toThrow("api is not ready at its declared readiness path");
    expect(await privateSetups(f.repo.id)).toEqual([]);
  });

  it("rejects a repository outside the workspace before probing or persisting processes", async () => {
    const f = await fixture();
    const other = await fixture();
    const agentd = fakeAgentd(f.processes);
    await expect(save(f, agentd, { ...f.input, repository: other.repo.slug })).rejects.toThrow(
      "Select a repository in this workspace",
    );
    expect(agentd.processes).not.toHaveBeenCalled();
    expect(await privateSetups(f.repo.id)).toEqual([]);
    expect(await privateSetups(other.repo.id)).toEqual([]);
  });

  it.each(["plan", "discuss"] as const)("rejects saving after the workspace switches to %s mode", async (workMode) => {
    const f = await fixture();
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({
        body: { ...(f.workspace.body as WorkspaceBody), workMode },
      })
      .where(eq(schema.agentWorkspaces.id, f.workspace.id));
    // The run's stale row still says Build; persisted mode must authorize the write.
    await expect(save(f)).rejects.toThrow("Switch to Build mode before saving app setup");
    expect(await privateSetups(f.repo.id)).toEqual([]);
  });

  it("preserves an owner's setup edited while readiness is being checked", async () => {
    const f = await fixture();
    const agentd = fakeAgentd(f.processes);
    agentd.exec.mockImplementationOnce(async () => {
      const repo = await storedRepository(f.repo.id);
      await ctx.db.insert(schema.appSetups).values({
        accountId: repo.accountId,
        ownerUserId: f.workspace.ownerUserId,
        repositoryId: repo.id,
        revision: 1,
        stage: "configured",
        body: { ...f.config, installCommand: "owner's newer command" },
      });
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    });
    await expect(save(f, agentd)).rejects.toThrow("changed");
    expect((await privateSetups(f.repo.id))[0]?.body).toMatchObject({ installCommand: "owner's newer command" });
  });

  it("starts saved processes on their configured ports and registers them for previews", async () => {
    const f = await fixture();
    await save(f);
    const agentd = fakeAppRunner([]);
    await startConfiguredApps(ctx.db, f.workspace, agentd);
    const install = agentd.startProcess.mock.calls[0]?.[0];
    expect(install).toMatchObject({ name: `veltic-install-${f.repo.id}`, cwd: f.repo.slug, restartPolicy: "never" });
    expect(install?.command).toContain(f.config.installCommand);
    expect(
      agentd.startProcess.mock.calls.filter(([app]) => app.port).map(([app]) => [app.command, app.cwd, app.port]),
    ).toEqual([
      ["pnpm run dev:web", `${f.repo.slug}/apps/web`, 12000],
      ["pnpm run dev:api", f.repo.slug, 12001],
    ]);
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, f.workspace.id));
    const body = workspace!.body as WorkspaceBody;
    expect(body.terminals.map((terminal) => terminal.port)).toEqual([12000, 12001]);
    expect(body.live?.processes?.map((process) => process.port)).toEqual([12000, 12001]);
  });

  it("restarts an old declared process when its saved command changes", async () => {
    const f = await fixture();
    await save(f);
    const agentd = fakeAppRunner(f.processes.map((p, i) => (i === 0 ? { ...p, command: "old command" } : p)));
    await startConfiguredApps(ctx.db, f.workspace, agentd);
    expect(agentd.stopProcess).toHaveBeenCalledWith(`${f.repo.slug}-web`);
    const appStarts = agentd.startProcess.mock.calls.filter(([app]) => app.port);
    expect(appStarts).toHaveLength(1);
    expect(appStarts[0]?.[0].command).toBe("pnpm run dev:web");
  });

  it("enforces the configured background install timeout without stopping an app", async () => {
    const f = await fixture();
    await save(f, fakeAgentd(f.processes), { ...f.input, installTimeoutSeconds: 1 });
    const pending = Promise.withResolvers<number>();
    const agentd = fakeAppRunner(f.processes, () => pending.promise);
    try {
      await expect(startConfiguredApps(ctx.db, f.workspace, agentd)).rejects.toThrow("dependency install timed out");
      expect(agentd.stopProcess.mock.calls).toEqual([[`veltic-install-${f.repo.id}`]]);
      expect(agentd.startProcess.mock.calls.every(([app]) => !app.port)).toBe(true);
      expect(
        (await agentd.processes()).filter((process) => process.port).every((process) => process.status === "running"),
      ).toBe(true);
    } finally {
      pending.resolve(0);
    }
  });

  it("caches installs and invalidates changed lockfiles without platform-specific hash commands", async () => {
    const f = await fixture();
    const installCommand = "printf 'installed\\n' >> install-runs";
    await save(f, fakeAgentd(f.processes), { ...f.input, installCommand });
    const directory = await mkdtemp(path.join(tmpdir(), "veltic-setup-cache-"));
    try {
      const bin = path.join(directory, "bin");
      const cwd = path.join(directory, f.repo.slug);
      await mkdir(bin);
      await mkdir(path.join(cwd, "node_modules"), { recursive: true });
      await symlink(process.execPath, path.join(bin, "node"));
      await symlink("/bin/cat", path.join(bin, "cat"));
      await symlink("/bin/mkdir", path.join(bin, "mkdir"));
      await writeFile(path.join(cwd, "package.json"), '{"name":"setup-cache"}');
      await writeFile(path.join(cwd, "pnpm-lock.yaml"), "lockfile-version: 1\n");
      const execute = promisify(execFile);
      const agentd = fakeAppRunner(f.processes, async (command) => {
        await execute("/bin/bash", ["-c", command], { cwd, env: { PATH: bin } });
        return 0;
      });
      await startConfiguredApps(ctx.db, f.workspace, agentd);
      await startConfiguredApps(ctx.db, f.workspace, agentd);
      expect(await readFile(path.join(cwd, "install-runs"), "utf8")).toBe("installed\n");
      await writeFile(path.join(cwd, "pnpm-lock.yaml"), "lockfile-version: 2\n");
      await startConfiguredApps(ctx.db, f.workspace, agentd);
      expect(await readFile(path.join(cwd, "install-runs"), "utf8")).toBe("installed\ninstalled\n");
      expect(await readFile(path.join(directory, ".veltic/app-setup", `${f.repo.id}.install`), "utf8")).toMatch(
        /^[a-f0-9]{64}$/,
      );
      expect(agentd.startProcess).toHaveBeenCalledTimes(3);
      expect(
        agentd.startProcess.mock.calls.every(([app]) => app.name === `veltic-install-${f.repo.id}` && !app.port),
      ).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("ignores injected project sharing and required-check policy fields even for an Admin's agent", async () => {
    const f = await fixture();
    const before = await storedRepository(f.repo.id);
    await save(f, fakeAgentd(f.processes), {
      ...f.input,
      shareWithProject: true,
      requiredChecks: [],
      expectedRepositoryRevision: before.revision,
      env: { SAMPLE_KEY: "must-not-store" },
    });
    expect(await storedRepository(f.repo.id)).toEqual(before);
    const saved = await privateSetups(f.repo.id);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.body).toMatchObject(f.config);
    expect(saved[0]!.body).not.toHaveProperty("requiredChecks", []);
    expect(JSON.stringify(saved)).not.toContain("must-not-store");
  });
});
