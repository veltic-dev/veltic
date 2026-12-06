import { schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import { resolveGithubRepositoryCredential } from "@veltic/gitsvc";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cloneDatabase } from "./database.ts";

let database: Awaited<ReturnType<typeof cloneDatabase>>;
let accountId: string, foreignAccount: string, ownerUserId: string;
beforeAll(async () => {
  database = await cloneDatabase();
  const rows = await database.db.select().from(schema.accounts);
  const users = await database.db.select().from(schema.user);
  ownerUserId = users.find((u) => u.email === SEED_USERS.pawel.email)!.id;
  accountId = rows.find((a) => a.ownerUserId === ownerUserId)!.id;
  foreignAccount = rows.find((a) => a.id !== accountId)!.id;
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => database?.drop());

describe("operator GitHub fallback isolation (C1)", () => {
  it("denies importing and syncing the operator's private repository from another organization", async () => {
    vi.stubEnv("GH_TOKEN", "test-operator-secret");
    vi.stubEnv("VELTIC_OPERATOR_EMAILS", SEED_USERS.pawel.email);
    for (const access of ["read", "write"] as const)
      await expect(
        resolveGithubRepositoryCredential(database.db, foreignAccount, "operator/private", access),
      ).rejects.toThrow("Link your organization's GitHub App");
    expect(await resolveGithubRepositoryCredential(database.db, accountId, "operator/private")).toMatchObject({
      token: "test-operator-secret",
      operatorFallback: true,
    });
  });

  it("does not trust local mode or the presence of GH_TOKEN without an operator-owned organization", async () => {
    vi.stubEnv("VELTIC_OPERATOR_EMAILS", "");
    vi.stubEnv("GH_TOKEN", "test-operator-secret");
    await expect(resolveGithubRepositoryCredential(database.db, accountId, "operator/private")).rejects.toThrow(
      "Link your organization's GitHub App",
    );
  });

  it("allows the self-host setup owner's organization only", async () => {
    vi.stubEnv("VELTIC_OPERATOR_EMAILS", "");
    vi.stubEnv("GH_TOKEN", "test-operator-secret");
    await database.db
      .insert(schema.instanceSettings)
      .values({ id: "instance", ownerUserId, accountId })
      .onConflictDoUpdate({ target: schema.instanceSettings.id, set: { ownerUserId, accountId } });
    expect(await resolveGithubRepositoryCredential(database.db, accountId, "operator/private", "write")).toMatchObject({
      operatorFallback: true,
    });
    await expect(resolveGithubRepositoryCredential(database.db, foreignAccount, "operator/private")).rejects.toThrow(
      "Link your organization's GitHub App",
    );
  });

  it("never falls back after a linked installation disconnects or for review mirrors", async () => {
    vi.stubEnv("GH_TOKEN", "test-operator-secret");
    vi.stubEnv("VELTIC_OPERATOR_EMAILS", SEED_USERS.pawel.email);
    await expect(
      resolveGithubRepositoryCredential(database.db, accountId, "operator/private", "write", undefined, true),
    ).rejects.toThrow(/GitHub/);
    await database.db.insert(schema.githubInstallations).values({
      accountId,
      installationId: "999",
      githubAccount: "operator",
      accountType: "User",
      status: "disconnected",
      repositorySelection: "selected",
      installedByUserId: ownerUserId,
    });
    await expect(resolveGithubRepositoryCredential(database.db, accountId, "operator/private")).rejects.toThrow(
      /GitHub/,
    );
    await database.db.delete(schema.githubInstallations).where(eq(schema.githubInstallations.installationId, "999"));
  });
});
