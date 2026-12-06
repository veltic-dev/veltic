import { decryptSecret, schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import { eq } from "drizzle-orm";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { loadEmailConfig } from "../src/instance-email.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let owner: Session, member: Session, other: Session;
let ownerId: string, accountId: string;
beforeAll(async () => {
  ctx = await startApp();
  [owner, member, other] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const [organization] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = organization!.id;
  ownerId = organization!.ownerUserId;
  await ctx.db.insert(schema.instanceSettings).values({ id: "instance", ownerUserId: ownerId, accountId });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await ctx?.stop();
});

it("shows instance access only to its operator and hides status across users and accounts", async () => {
  expect((await trpc(ctx.app, owner, "query", "instance.access", {})).data).toEqual({ operator: true });
  for (const session of [member, other]) {
    expect((await trpc(ctx.app, session, "query", "instance.access", {})).data).toEqual({ operator: false });
    expect((await trpc(ctx.app, session, "query", "instance.get", {})).code).toBe("NOT_FOUND");
    expect(
      (
        await trpc(ctx.app, session, "mutation", "instance.update", {
          expectedRevision: 0,
          passwordSignin: true,
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("NOT_FOUND");
  }
  const result = await trpc(ctx.app, owner, "query", "instance.get", {});
  expect(result.data).toMatchObject({
    database: { status: "ready", migrations: "current" },
    runner: { status: "not_configured" },
    backup: { lastAt: null },
    settings: { revision: 0, email: { configured: false } },
  });
  expect(
    result.data.configuration.every((entry: { name: string; source: string }) => Object.keys(entry).length === 2),
  ).toBe(true);
});

it("shows the time of the last instance backup that veltic backup recorded", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "veltic-instance-backup-"));
  try {
    vi.stubEnv("VELTIC_INSTANCE_DIR", directory);
    expect((await trpc(ctx.app, owner, "query", "instance.get", {})).data.backup).toEqual({
      lastAt: null,
      scope: "instance",
    });
    await writeFile(path.join(directory, "last-backup.json"), '{"version":1,"lastAt":"2026-11-13T21:04:05Z"}\n');
    expect((await trpc(ctx.app, owner, "query", "instance.get", {})).data.backup).toEqual({
      lastAt: "2026-11-13T21:04:05.000Z",
      scope: "instance",
    });
    await writeFile(path.join(directory, "last-backup.json"), "not json");
    expect((await trpc(ctx.app, owner, "query", "instance.get", {})).data.backup.lastAt).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});

it("encrypts SMTP credentials, keeps them out of reads and ledger, and checks revisions", async () => {
  const secret = "smtps://mailer:example-password@smtp.example.com:465";
  const input = {
    expectedRevision: 0,
    email: { provider: "smtp", from: "Veltic <hello@example.com>", secret },
    idempotencyKey: key(),
  };
  const first = await trpc(ctx.app, owner, "mutation", "instance.update", input);
  expect(first.data).toMatchObject({
    revision: 1,
    email: { provider: "smtp", from: input.email.from, configured: true, source: "instance" },
  });
  expect((await trpc(ctx.app, owner, "mutation", "instance.update", input)).data).toEqual(first.data);
  expect((await trpc(ctx.app, owner, "mutation", "instance.update", { ...input, idempotencyKey: key() })).code).toBe(
    "PRECONDITION_FAILED",
  );
  const [stored] = await ctx.db
    .select()
    .from(schema.instanceSettings)
    .where(eq(schema.instanceSettings.id, "instance"));
  expect(stored?.emailSecretCiphertext).not.toContain(secret);
  const encrypted = JSON.parse(stored!.emailSecretCiphertext!);
  expect(decryptSecret({ ...encrypted, id: "instance-email", accountId: "veltic-instance-email" })).toBe(secret);
  expect(JSON.stringify((await trpc(ctx.app, owner, "query", "instance.get", {})).data)).not.toContain(
    "example-password",
  );
  const ledger = await ctx.db.select().from(schema.operations).where(eq(schema.operations.name, "instance.update"));
  expect(JSON.stringify(ledger)).not.toContain("example-password");
  expect(await loadEmailConfig(ctx.db, {})).toMatchObject({ provider: "smtp", url: secret });
  expect(
    await loadEmailConfig(ctx.db, { SMTP_URL: "smtps://override.example.com", EMAIL_FROM: "override@example.com" }),
  ).toMatchObject({ provider: "smtp", url: "smtps://override.example.com", from: "override@example.com" });
});

it("requires credentials for a new provider and prevents disabling the only sign-in method", async () => {
  const missing = await trpc(ctx.app, owner, "mutation", "instance.update", {
    expectedRevision: 1,
    email: { provider: "resend", from: "hello@example.com" },
    idempotencyKey: key(),
  });
  expect(missing.code).toBe("BAD_REQUEST");
  const disable = await trpc(ctx.app, owner, "mutation", "instance.update", {
    expectedRevision: 1,
    email: { provider: "none" },
    passwordSignin: false,
    idempotencyKey: key(),
  });
  expect(disable.code).toBe("BAD_REQUEST");
  const invalid = await trpc(ctx.app, owner, "mutation", "instance.update", {
    expectedRevision: 1,
    email: { provider: "smtp", from: "hello@example.com", secret: "https://secret@example.com" },
    idempotencyKey: key(),
  });
  expect(invalid.code).toBe("BAD_REQUEST");
  const input = {
    expectedRevision: 1,
    passwordSignin: false,
    idempotencyKey: key(),
  };
  const saved = await trpc(ctx.app, owner, "mutation", "instance.update", input);
  expect(saved.data).toMatchObject({ revision: 2, passwordSignin: false });
  const removeEmail = await trpc(ctx.app, owner, "mutation", "instance.update", {
    expectedRevision: 2,
    email: { provider: "none" },
    idempotencyKey: key(),
  });
  expect(removeEmail.code).toBe("BAD_REQUEST");
  expect((await trpc(ctx.app, owner, "query", "instance.get", {})).data.settings).toMatchObject({
    revision: 2,
    passwordSignin: false,
    email: { provider: "smtp", configured: true },
  });
  await ctx.db
    .update(schema.instanceSettings)
    .set({ ownerUserId: SEED_USERS.olga.id })
    .where(eq(schema.instanceSettings.id, "instance"));
  expect((await trpc(ctx.app, owner, "mutation", "instance.update", input)).code).toBe("NOT_FOUND");
});
