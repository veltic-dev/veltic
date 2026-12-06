import type { Db } from "@veltic/db";
import type { Agentd } from "@veltic/sandbox";
import { parseSecretEnv, type WorkspaceBody } from "@veltic/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "../store.ts";
import {
  deliverWorkspaceSecrets,
  managedSecretEnv,
  secretGitExclude,
  secretInstructions,
  secretPlaceholder,
  secretPrefix,
  syncWorkspaceSecrets,
  type DeliverySecret,
} from "./secrets.ts";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn<(...args: unknown[]) => Promise<unknown[]>>(),
  history: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  update:
    vi.fn<
      (
        db: unknown,
        row: unknown,
        change: (draft: { body: WorkspaceBody; event: (...args: unknown[]) => void }) => void,
      ) => Promise<void>
    >(),
}));
vi.mock("@veltic/db", async (original) => ({
  ...(await original<typeof import("@veltic/db")>()),
  resolveSecrets: mocks.resolve,
  recordDeliveredSecrets: mocks.history,
}));
vi.mock("./common.ts", async (original) => ({
  ...(await original<typeof import("./common.ts")>()),
  update: mocks.update,
}));

const broker: DeliverySecret = {
  id: "broker",
  name: "OPENROUTER_API_KEY",
  value: "sk-or-v1-abcdefghijklmnopqrstuv",
  mode: "brokered",
  hosts: ["openrouter.ai"],
  revision: 2,
};
const app: DeliverySecret = {
  id: "app",
  name: "DATABASE_URL",
  value: "postgres://app:password@localhost/app",
  mode: "app",
  hosts: [],
  revision: 1,
};
const agent = (initial: Record<string, string> = {}) => {
  const files = { ...initial };
  return {
    files,
    egressSecrets: vi.fn<Agentd["egressSecrets"]>(async () => ({ ok: true, intercepting: true, rejected: [] })),
    readFile: vi.fn<Agentd["readFile"]>(async (file) =>
      file in files ? { content: files[file]! } : { content: null, missing: true },
    ),
    writeFiles: vi.fn<Agentd["writeFiles"]>(async (written) => {
      Object.assign(files, written);
      return { ok: true };
    }),
    deleteFiles: vi.fn<Agentd["deleteFiles"]>(async (paths) => {
      for (const path of paths) delete files[path];
      return { ok: true };
    }),
    workspaceHealth: vi.fn<Agentd["workspaceHealth"]>(async () => ({
      ok: true,
      root: "/workspace",
      agentdDir: "/opt/veltic",
      host: false,
      os: "linux",
      arch: "x64",
      apple: null,
      android: null,
    })),
  };
};
const delivery = (agentd = agent(), secrets = [broker, app]) => ({
  agentd,
  secrets,
  workspaceId: "workspace",
  repos: ["repo", "other"],
  liveSecret: "test-signing-secret",
  onHost: false,
});

beforeEach(() => vi.clearAllMocks());

describe("workspace secret placeholders", () => {
  it("is stable for the workspace, secret and revision, and isolates workspaces and revisions", () => {
    const value = secretPlaceholder("signing-key", "workspace", broker);
    expect(value).toMatch(/^sk-or-v1-vsec_[A-Z2-7]{32}$/);
    expect(secretPlaceholder("signing-key", "workspace", broker)).toBe(value);
    expect(secretPlaceholder("signing-key", "other", broker)).not.toBe(value);
    expect(secretPlaceholder("signing-key", "workspace", { ...broker, revision: 3 })).not.toBe(value);
    expect(secretPlaceholder("other-key", "workspace", broker)).not.toBe(value);
    expect(secretPlaceholder("signing-key", "workspace", { ...broker, id: "other" })).not.toBe(value);
    expect(value).not.toContain(broker.value);
  });

  it.each([
    ["sk-abcdefghijklmno", "sk-"],
    ["sk-or-v1-abcdefghijklmno", "sk-or-v1-"],
    ["xoxb-123456789012345", "xoxb-"],
    ["ghp_abcdefghijklmnop", "ghp_"],
    ["re_abcdefghijklmnop", "re_"],
    ["sk_test_abcdefghijklmnop", "sk_test_"],
    ["github_pat_abcdefghijklmnop", "github_pat_"],
    ["abcdefghijklmnop-credential", ""],
    ["sk-actual-credential", "sk-"],
    ["unknown-secret-value", ""],
    ["1234567890", ""],
    ["https://credentials", ""],
  ])("preserves only complete short prefix segments: %s", (value, prefix) => {
    expect(secretPrefix(value)).toBe(prefix);
    expect(prefix.length).toBeLessThanOrEqual(12);
  });
});

describe("managed secret files", () => {
  it("preserves unrelated lines while replacing and removing the managed block", () => {
    const source =
      "# user config\nUSER_VALUE=keep\n# >>> Veltic secrets (managed, do not edit)\nOLD=remove\n# <<< Veltic secrets\nAFTER=also_keep\n";
    const updated = managedSecretEnv(source, [{ name: "KEY", value: 'spaces and "quotes"\nnew line\\literal' }]);
    expect(updated.startsWith("# user config\nUSER_VALUE=keep\n")).toBe(true);
    expect(updated.endsWith("\nAFTER=also_keep\n")).toBe(true);
    expect(updated).not.toContain("OLD=");
    expect(parseSecretEnv(updated).find((entry) => entry.name === "KEY")?.value).toBe(
      'spaces and "quotes"\nnew line\\literal',
    );
    expect(managedSecretEnv(updated, [])).toBe("# user config\nUSER_VALUE=keep\n\nAFTER=also_keep\n");
  });

  it("does not duplicate blocks or exclude entries and rejects incomplete blocks", () => {
    const content = managedSecretEnv("USER=kept", [{ name: "KEY", value: "value" }]);
    expect(managedSecretEnv(content, [{ name: "KEY", value: "value" }])).toBe(content);
    expect(secretGitExclude("# previous\nnode_modules\n")).toBe("# previous\nnode_modules\n/.env.local\n");
    expect(secretGitExclude("/.env.local\n")).toBe("/.env.local\n");
    expect(() => managedSecretEnv("# >>> Veltic secrets (managed, do not edit)\nKEY=old", [])).toThrow(
      "closing marker",
    );
  });

  it("sends real brokered credentials only to the broker and materializes every repository", async () => {
    const fake = agent({ "repo/.env.local": "USER=keep\n", "repo/.git/info/exclude": "node_modules\n" });
    await deliverWorkspaceSecrets(delivery(fake));
    expect(fake.egressSecrets).toHaveBeenCalledWith([
      {
        id: broker.id,
        name: broker.name,
        value: broker.value,
        hosts: broker.hosts,
        placeholder: secretPlaceholder("test-signing-secret", "workspace", broker),
      },
    ]);
    for (const repo of ["repo", "other"]) {
      expect(fake.files[`${repo}/.env.local`]).not.toContain(broker.value);
      expect(fake.files[`${repo}/.env.local`]).toContain(secretPlaceholder("test-signing-secret", "workspace", broker));
      expect(fake.files[`${repo}/.env.local`]).toContain(app.value);
      expect(fake.files[`${repo}/.git/info/exclude`]).toContain("/.env.local\n");
    }
    expect(fake.files["repo/.env.local"]).toContain("USER=keep\n");
    expect(fake.files["repo/.git/info/exclude"]).toContain("node_modules\n");
    await deliverWorkspaceSecrets(delivery(fake));
    expect(fake.writeFiles).toHaveBeenCalledTimes(1);
  });

  it("writes linked worktree exclusions in Git's common directory", async () => {
    const fake = agent({
      "repo/.git": "gitdir: ../private.git/worktrees/repo\n",
      "private.git/worktrees/repo/commondir": "../..\n",
      "private.git/info/exclude": "node_modules\n",
    });
    await deliverWorkspaceSecrets(delivery(fake));
    expect(fake.files["private.git/info/exclude"]).toBe("node_modules\n/.env.local\n");
    expect(fake.files["private.git/worktrees/repo/info/exclude"]).toBeUndefined();
  });

  it("keeps delivering app secrets when the sandbox broker returns 404", async () => {
    const fake = agent();
    fake.egressSecrets.mockRejectedValue(new Error("agentd /egress/secrets failed (404): Not found"));
    const result = await deliverWorkspaceSecrets(delivery(fake));
    expect(result.brokerUnavailable).toBe(true);
    expect(fake.files["repo/.env.local"]).toContain(app.value);
    fake.egressSecrets.mockRejectedValue(new Error("agentd /egress/secrets failed (500): broker failed"));
    await expect(deliverWorkspaceSecrets(delivery(fake))).rejects.toThrow("500");
  });

  it("delivers only app values to Host and removes old brokered placeholders", async () => {
    const fake = agent({
      "repo/.env.local": managedSecretEnv("USER=keep\n", [{ name: broker.name, value: "old-placeholder" }]),
    });
    const result = await deliverWorkspaceSecrets({ ...delivery(fake), onHost: true });
    expect(fake.egressSecrets).not.toHaveBeenCalled();
    expect(result.brokerUnavailable).toBe(true);
    expect(fake.files["repo/.env.local"]).toContain(app.value);
    expect(fake.files["repo/.env.local"]).not.toContain(broker.name);
    expect(fake.files["repo/.env.local"]).not.toContain("old-placeholder");
  });

  it("follows an in-workspace worktree Git directory for exclusions", async () => {
    const fake = agent({ "repo/.git": "gitdir: ../.veltic/git/repo\n" });
    await deliverWorkspaceSecrets({ ...delivery(fake), repos: ["repo"] });
    expect(fake.files[".veltic/git/repo/info/exclude"]).toBe("/.env.local\n");
    fake.files["repo/.git"] = "gitdir: /elsewhere/repo";
    await expect(deliverWorkspaceSecrets({ ...delivery(fake), repos: ["repo"] })).rejects.toThrow(
      "outside the workspace",
    );
  });
});

describe("live secret synchronization", () => {
  it("compares the workspace version and records a missing broker once", async () => {
    const fake = agent();
    fake.egressSecrets.mockRejectedValue(new Error("agentd /egress/secrets failed (404): Not found"));
    const body = { repos: ["repo"], live: { turn: "idle", steps: 0 } } as WorkspaceBody;
    const row = {
      id: "workspace",
      accountId: "account",
      projectId: "project",
      ownerUserId: "owner",
      secretsVersion: 3,
      body,
    } as Row;
    const event = vi.fn<(...args: unknown[]) => void>();
    mocks.resolve.mockResolvedValue([broker, app]);
    mocks.update.mockImplementation(async (_db, _row, change) => change({ body, event }));
    await syncWorkspaceSecrets({} as Db, row, fake as unknown as Agentd, "signing-key");
    await syncWorkspaceSecrets({} as Db, row, fake as unknown as Agentd, "signing-key", true);
    expect(event).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(event.mock.calls)).not.toContain(broker.value);
    expect(JSON.stringify(event.mock.calls)).not.toContain(app.value);
    expect(mocks.resolve).toHaveBeenCalledWith({}, { ...row, workspaceId: row.id });
    expect(body.live?.secretsSyncedVersion).toBe(3);
    await syncWorkspaceSecrets({} as Db, row, fake as unknown as Agentd, "signing-key");
    expect(fake.egressSecrets).toHaveBeenCalledTimes(2);
    expect(mocks.history).toHaveBeenCalledWith({}, row, [broker, app]);
    expect(mocks.history.mock.invocationCallOrder[0]).toBeLessThan(fake.egressSecrets.mock.invocationCallOrder[0]!);
    expect(mocks.history.mock.invocationCallOrder[0]).toBeLessThan(fake.writeFiles.mock.invocationCallOrder[0]!);
  });

  it("describes names, modes and hosts without values", () => {
    const notes = secretInstructions([broker, app]);
    expect(notes).toContain(broker.name);
    expect(notes).toContain("openrouter.ai");
    expect(notes).toContain("placeholder");
    expect(notes).toContain("visible to the agent and the app");
    expect(notes).toContain("request_secret");
    expect(notes).not.toContain(broker.value);
    expect(notes).not.toContain(app.value);
    expect(secretInstructions([broker], true)).toContain("Unavailable");
  });
});

it("writes raw file credentials at 0600 only in their repository and excludes them from Git", async () => {
  const fake = agent({ "repo/.git/info/exclude": "node_modules\n" });
  const fileApp = { ...app, delivery: { repo: "repo", path: "mockups/service-key.txt" } };
  const fileBroker = { ...broker, delivery: { repo: "repo", path: "mockups/openrouter-key.txt" } };
  await deliverWorkspaceSecrets(delivery(fake, [fileApp, fileBroker]));
  expect(fake.files["repo/mockups/service-key.txt"]).toBe(app.value);
  expect(fake.files["repo/mockups/openrouter-key.txt"]).toBe(
    secretPlaceholder("test-signing-secret", "workspace", fileBroker),
  );
  expect(fake.files["other/mockups/service-key.txt"]).toBeUndefined();
  expect(fake.files["repo/.git/info/exclude"]).toContain("/mockups/service-key.txt\n/mockups/openrouter-key.txt\n");
  expect(fake.files[".veltic/secret-files.json"]).not.toContain(app.value);
  expect(fake.writeFiles).toHaveBeenCalledWith(expect.objectContaining({ "repo/mockups/service-key.txt": app.value }), {
    mode: 0o600,
  });
  await deliverWorkspaceSecrets(delivery(fake, [app]));
  expect(fake.deleteFiles).toHaveBeenCalledWith(["repo/mockups/service-key.txt", "repo/mockups/openrouter-key.txt"]);
  expect(fake.files["repo/mockups/service-key.txt"]).toBeUndefined();
  expect(fake.files["repo/mockups/openrouter-key.txt"]).toBeUndefined();
});

it("does not write brokered credential files to a connected device", async () => {
  const fake = agent();
  await deliverWorkspaceSecrets({
    ...delivery(fake, [{ ...broker, delivery: { repo: "repo", path: "openrouter-key.txt" } }]),
    onHost: true,
  });
  expect(fake.files["repo/openrouter-key.txt"]).toBeUndefined();
  expect(fake.egressSecrets).not.toHaveBeenCalled();
});

it("excludes a file credential in the linked worktree's common Git directory", async () => {
  const fake = agent({
    "repo/.git": "gitdir: ../private.git/worktrees/repo\n",
    "private.git/worktrees/repo/commondir": "../..\n",
  });
  await deliverWorkspaceSecrets(
    delivery(fake, [{ ...app, delivery: { repo: "repo", path: "mockups/service-key.txt" } }]),
  );
  expect(fake.files["private.git/info/exclude"]).toBe("/.env.local\n/mockups/service-key.txt\n");
  expect(fake.files["private.git/worktrees/repo/info/exclude"]).toBeUndefined();
});

it("rejects unsafe file destinations before writing any credential files", async () => {
  for (const path of ["../outside.key", ".git/config", "/absolute.key", "nested\\outside.key"]) {
    const fake = agent();
    await expect(
      deliverWorkspaceSecrets(delivery(fake, [{ ...app, delivery: { repo: "repo", path } }])),
    ).rejects.toThrow(/repository-relative/);
    expect(fake.writeFiles).not.toHaveBeenCalled();
  }
});

it("places secret Git exclusions after preexisting negation rules", () => {
  const source = "/.env.local\n!/mockups/service-key.txt\n!/.env.local\n";
  const excluded = secretGitExclude(source, [".env.local", "mockups/service-key.txt"]);
  expect(excluded.endsWith("/.env.local\n/mockups/service-key.txt\n")).toBe(true);
  expect(secretGitExclude(excluded, [".env.local", "mockups/service-key.txt"])).toBe(excluded);
});
