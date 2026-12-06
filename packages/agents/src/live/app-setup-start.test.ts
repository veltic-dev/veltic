import type { Db } from "@veltic/db";
import type { Agentd, ProcessInfo } from "@veltic/sandbox";
import { savedAppSetup, type AppSetup, type WorkspaceBody } from "@veltic/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Draft, type Row } from "../store.ts";
import { startConfiguredApps } from "./app-setup.ts";

const mocks = vi.hoisted(() => ({
  setup: vi.fn<typeof import("@veltic/gitsvc").effectiveAppSetup>(),
  update: vi.fn<typeof import("./common.ts").update>(),
}));
vi.mock("@veltic/gitsvc", async (original) => ({
  ...(await original<typeof import("@veltic/gitsvc")>()),
  effectiveAppSetup: mocks.setup,
}));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: mocks.update,
}));

function fixture(failFirst = false) {
  const repos = [
    { id: "site", slug: "site" },
    { id: "api", slug: "api" },
  ];
  let row = {
    id: "workspace",
    body: { repos: ["site", "api"], files: {}, terminals: [], live: { turn: "idle", steps: 0 } },
  } as Row;
  const processes: ProcessInfo[] = [];
  const starts: Array<{ name: string; at: number }> = [];
  const db = { select: () => ({ from: () => ({ where: async () => repos }) }) } as unknown as Db;
  mocks.setup.mockImplementation(
    async (_db, _ctx, repoId) =>
      ({
        ...savedAppSetup.parse({
          installCommand: "npm ci",
          processes: [{ name: "site", command: "npm run dev", port: repoId === "site" ? 4000 : 5000 }],
        }),
        source: "private",
      }) as AppSetup,
  );
  mocks.update.mockImplementation(async (_db, _row, change) => {
    const draft = new Draft(row);
    await change(draft);
    row = { ...row, status: draft.status, body: draft.body };
    return draft;
  });
  const startProcess = vi.fn<Agentd["startProcess"]>(async (input) => {
    starts.push({ name: input.name, at: Date.now() });
    const process: ProcessInfo = {
      ...input,
      cwd: input.cwd ?? ".",
      status: "running",
      exitCode: null,
      startedAt: Date.now(),
      lastSeq: 0,
    };
    processes.push(process);
    if (input.name.startsWith("veltic-install-")) {
      const site = input.name.endsWith("site");
      setTimeout(
        () => {
          process.status = "exited";
          process.exitCode = site && failFirst ? 1 : 0;
        },
        site ? 1_000 : 2_000,
      );
    }
    return process;
  });
  const agentd = {
    startProcess,
    stopProcess: vi.fn<Agentd["stopProcess"]>(async () => ({ ok: true })),
    processes: async () => processes,
    exec: vi.fn<Agentd["exec"]>(async () => ({ code: 0, stdout: "", stderr: "", timedOut: false })),
  };
  return { db, row, starts, agentd, body: () => row.body as WorkspaceBody };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("saved app setup across repositories", () => {
  it("starts dependency installs together and opens each app as soon as its own install finishes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const f = fixture();
    const starting = startConfiguredApps(f.db, f.row, f.agentd);
    await vi.advanceTimersByTimeAsync(500);
    expect(f.starts).toEqual([
      { name: "veltic-install-site", at: 1_000_000 },
      { name: "veltic-install-api", at: 1_000_000 },
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.starts).toContainEqual({ name: "site-site", at: 1_001_000 });
    expect(f.starts.some((process) => process.name === "api-site")).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await starting).toEqual(["site-site:4000", "api-site:5000"]);
    expect(f.starts).toContainEqual({ name: "api-site", at: 1_002_000 });
    expect(f.body().live?.processes?.map((process) => process.repo)).toEqual(["site", "api"]);
    expect(f.body().live?.processes).toMatchObject([
      { name: "site-site", displayName: "site", repo: "site", port: 4000 },
      { name: "api-site", displayName: "site", repo: "api", port: 5000 },
    ]);
    expect(f.body().terminals).toMatchObject([
      { id: "app-site-site", name: "site", repo: "site", port: 4000 },
      { id: "app-api-site", name: "site", repo: "api", port: 5000 },
    ]);
  });

  it("keeps an independent repository's preview starting when a sibling install fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const f = fixture(true);
    const outcome = startConfiguredApps(f.db, f.row, f.agentd).catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await outcome).toContain("site: configured dependency install failed");
    expect(f.body().live?.processes).toMatchObject([{ name: "api-site", repo: "api", port: 5000 }]);
    expect(f.starts.some((process) => process.name === "site-site")).toBe(false);
    expect(f.agentd.exec).toHaveBeenCalledWith(expect.stringContaining("http://localhost:5000/"), {
      timeoutMs: 90_000,
    });
  });
});
