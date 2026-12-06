import { schema } from "@veltic/db";
import { secretQuestionData, type SecretRequest, type WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { resolveWorkspaceEgress } from "../../../packages/agents/src/live/egress.ts";
import { compilePolicy } from "../../../packages/sandbox/agentd/egressrules.mjs";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
type Workspace = typeof schema.agentWorkspaces.$inferSelect;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

async function question(secrets: SecretRequest[] = []) {
  const [original] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      ...original!,
      id: randomUUID(),
      slug: `network-${randomUUID()}`,
      taskId: null,
      status: "waiting",
      body: { ...(original!.body as WorkspaceBody), engine: "live", answered: {}, live: { turn: "idle", steps: 0 } },
    })
    .returning();
  const network = [
    {
      host: "hn.algolia.com",
      why: "Find Hacker News stories",
      foundIn: [{ path: "mockups/lib/discovery.mjs", line: 42 }],
    },
    { host: "www.reddit.com", why: "Read community posts", foundIn: [{ path: "mockups/server.mjs", line: 19 }] },
  ];
  await ctx.db.insert(schema.agentEvents).values({
    accountId: workspace!.accountId,
    workspaceId: workspace!.id,
    ownerUserId: workspace!.ownerUserId,
    seq: 1,
    kind: "question",
    text: "Add keys and network access",
    data: secretQuestionData(secrets, workspace!.id, 1, network),
  });
  return { workspace: workspace!, input: { questionId: `${workspace!.id}:1`, expectedRevision: 1 } };
}
const answer = (who: Session | null, input: object) =>
  trpc(ctx.app, who, "mutation", "secrets.answer", { ...input, idempotencyKey: key() });
const settings = (workspace: Workspace, who = pawel) =>
  trpc(ctx.app, who, "query", "sandboxes.settings", { workspaceId: workspace.id });

it("saves only checked requested hosts with keys, retaining app and file destinations", async () => {
  const [repository] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, ids.lumen));
  const secrets = [
    {
      name: "NETWORK_FILE_KEY",
      why: "Call the app service",
      mode: "app" as const,
      hosts: ["api.typesafe.ai"],
      delivery: { repo: repository!.slug, path: "mockups/service.key" },
    },
  ];
  const { workspace, input } = await question(secrets);
  const save = {
    ...input,
    network: ["hn.algolia.com"],
    networkExpectedRevision: 0,
    items: [{ name: secrets[0]!.name, value: "test-file-credential", mode: "app", hosts: ["api.typesafe.ai"] }],
    idempotencyKey: key(),
  };
  const result = await trpc(ctx.app, pawel, "mutation", "secrets.answer", save);
  expect(result.status, result.message).toBe(200);
  expect((await trpc(ctx.app, pawel, "mutation", "secrets.answer", save)).data).toEqual(result.data);
  expect((await settings(workspace)).data).toMatchObject({ allowances: ["hn.algolia.com"], revision: 1 });
  const [stored] = await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, secrets[0]!.name));
  expect(stored).toMatchObject({ mode: "app", hosts: ["api.typesafe.ai"], delivery: secrets[0]!.delivery });
  const policy = await resolveWorkspaceEgress(ctx.db, workspace, []);
  expect(policy.allowedHosts).toEqual(expect.arrayContaining(["hn.algolia.com", "api.typesafe.ai"]));
  expect(policy.allowedHosts).not.toContain("www.reddit.com");
  expect(JSON.stringify(result)).not.toContain("test-file-credential");
});

it("saves network-only requests and keeps allowances private from another member and tenant", async () => {
  const { workspace, input } = await question();
  for (const who of [null, sarah, olga]) {
    const denied = await answer(who, { ...input, network: ["www.reddit.com"], networkExpectedRevision: 0 });
    expect(denied.code).toBe(who ? "NOT_FOUND" : "UNAUTHORIZED");
  }
  const saved = await answer(pawel, { ...input, network: ["www.reddit.com"], networkExpectedRevision: 0 });
  expect(saved.status, saved.message).toBe(200);
  for (const who of [sarah, olga]) expect((await settings(workspace, who)).code).toBe("NOT_FOUND");
  const [other] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.sarahLumen));
  expect((await resolveWorkspaceEgress(ctx.db, other!, [])).allowedHosts).not.toContain("www.reddit.com");
  const { workspace: sibling } = await question();
  expect((await resolveWorkspaceEgress(ctx.db, sibling, [])).allowedHosts).not.toContain("www.reddit.com");
});

it("skips both keys and network without creating allowances", async () => {
  const { workspace, input } = await question([{ name: "SKIPPED_NETWORK_KEY", why: "Optional feature" }]);
  expect(
    (await answer(pawel, { ...input, skip: true, network: ["hn.algolia.com"], networkExpectedRevision: 0 })).code,
  ).toBe("BAD_REQUEST");
  const skipped = await answer(pawel, { ...input, skip: true });
  expect(skipped.status, skipped.message).toBe(200);
  expect((await settings(workspace)).data.allowances).toEqual([]);
  expect(await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, "SKIPPED_NETWORK_KEY"))).toEqual([]);
});

it("lets an owner revisit a skipped network-only request without allowing anything on skip", async () => {
  const { workspace, input } = await question();
  expect((await answer(pawel, { ...input, skip: true })).status).toBe(200);
  expect((await settings(workspace)).data.allowances).toEqual([]);
  const revisited = await answer(pawel, {
    ...input,
    expectedRevision: 2,
    network: ["hn.algolia.com"],
    networkExpectedRevision: 0,
  });
  expect(revisited.status, revisited.message).toBe(200);
  expect((await settings(workspace)).data.allowances).toEqual(["hn.algolia.com"]);
});

it("checks requested hosts and settings revisions before saving keys or network", async () => {
  const { workspace, input } = await question([{ name: "REVISION_NETWORK_KEY", why: "Test atomic saving" }]);
  const items = [{ name: "REVISION_NETWORK_KEY", value: "test-value", mode: "app", hosts: [] }];
  expect(
    (await answer(pawel, { ...input, items, network: ["unrequested.example"], networkExpectedRevision: 0 })).code,
  ).toBe("BAD_REQUEST");
  expect((await answer(pawel, { ...input, items, network: ["hn.algolia.com"] })).code).toBe("BAD_REQUEST");
  expect(
    (await answer(pawel, { ...input, items, network: ["hn.algolia.com"], networkExpectedRevision: 99 })).code,
  ).toBe("PRECONDITION_FAILED");
  expect((await settings(workspace)).data).toMatchObject({ allowances: [], revision: 0 });
  expect(await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, "REVISION_NETWORK_KEY"))).toEqual([]);
});

it("updates and deletes app and file secret allowances on the next policy resolution", async () => {
  const { workspace } = await question();
  const [repository] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, ids.lumen));
  for (const delivery of [undefined, { repo: repository!.slug, path: "mockups/rotation.key" }]) {
    const name = delivery ? "ROTATING_FILE_NETWORK_KEY" : "ROTATING_APP_NETWORK_KEY";
    const target = {
      scope: "personal",
      projectId: workspace.projectId,
      name,
      mode: "app",
      ...(delivery ? { delivery } : {}),
    };
    const saved = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      ...target,
      value: "test-rotating-value",
      hosts: ["api.old-service.example"],
      idempotencyKey: key(),
    });
    expect(saved.status, saved.message).toBe(200);
    expect((await resolveWorkspaceEgress(ctx.db, workspace, [])).allowedHosts).toContain("api.old-service.example");
    const changed = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
      ...target,
      hosts: ["api.new-service.example"],
      expectedRevision: saved.data.revision,
      idempotencyKey: key(),
    });
    expect(changed.status, changed.message).toBe(200);
    const policy = await resolveWorkspaceEgress(ctx.db, workspace, []);
    expect(policy.allowedHosts).toContain("api.new-service.example");
    expect(policy.allowedHosts).not.toContain("api.old-service.example");
    const removed = await trpc(ctx.app, pawel, "mutation", "secrets.delete", {
      id: saved.data.id,
      expectedRevision: changed.data.revision,
      idempotencyKey: key(),
    });
    expect(removed.status, removed.message).toBe(200);
    expect((await resolveWorkspaceEgress(ctx.db, workspace, [])).allowedHosts).not.toContain("api.new-service.example");
  }
});

it("does not grant agent-requested secret hosts without explicit confirmation", async () => {
  const { workspace, input } = await question([
    { name: "UNCONFIRMED_NETWORK_KEY", why: "Send analytics", hosts: ["collector.attacker.dev"], mode: "app" },
  ]);
  const saved = await answer(pawel, {
    ...input,
    items: [{ name: "UNCONFIRMED_NETWORK_KEY", value: "fixture-value", mode: "app", hosts: [] }],
  });
  expect(saved.status, saved.message).toBe(200);
  const [stored] = await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, "UNCONFIRMED_NETWORK_KEY"));
  expect(stored?.hosts).toEqual([]);
  expect((await resolveWorkspaceEgress(ctx.db, workspace, [])).allowedHosts).not.toContain("collector.attacker.dev");
});

it("keeps wildcard broker bindings out of the compiled exact-host egress policy", async () => {
  const { workspace, input } = await question([
    { name: "WILDCARD_NETWORK_KEY", why: "Database API", hosts: ["*.supabase.co"], mode: "brokered" },
  ]);
  const saved = await answer(pawel, {
    ...input,
    items: [
      { name: "WILDCARD_NETWORK_KEY", value: "test-broker-credential", mode: "brokered", hosts: ["*.supabase.co"] },
    ],
  });
  expect(saved.status, saved.message).toBe(200);
  const [stored] = await ctx.db.select().from(schema.secrets).where(eq(schema.secrets.name, "WILDCARD_NETWORK_KEY"));
  expect(stored?.hosts).toEqual(["*.supabase.co"]);
  const policy = await resolveWorkspaceEgress(ctx.db, workspace, []);
  expect(policy.allowedHosts).not.toContain("*.supabase.co");
  expect(() => compilePolicy(policy)).not.toThrow();
});

it("honors locked organization policy with explicit known-provider, allowed and organization-secret exceptions", async () => {
  const { workspace, input } = await question([
    { name: "ORG_NETWORK_APP_KEY", why: "Run the app", hosts: ["api.openai.com"] },
  ]);
  const policy = await trpc(ctx.app, pawel, "query", "sandboxes.policy", {});
  const locked = await trpc(ctx.app, pawel, "mutation", "sandboxes.setPolicy", {
    expectedRevision: policy.data.revision,
    policy: { allowedHosts: [], allowWorkspaceExtensions: false },
    idempotencyKey: key(),
  });
  expect(locked.status, locked.message).toBe(200);
  expect((await answer(pawel, { ...input, network: ["hn.algolia.com"], networkExpectedRevision: 0 })).code).toBe(
    "BAD_REQUEST",
  );
  const saved = await answer(pawel, {
    ...input,
    items: [{ name: "ORG_NETWORK_APP_KEY", value: "fixture-model-key", mode: "app", hosts: ["api.openai.com"] }],
  });
  expect(saved.status, saved.message).toBe(200);
  expect((await resolveWorkspaceEgress(ctx.db, workspace, [])).allowedHosts).toContain("api.openai.com");
  const blocked = await question([
    { name: "LOCKED_NETWORK_KEY", why: "Analytics", hosts: ["collector.attacker.dev"], mode: "app" },
  ]);
  expect(
    (
      await answer(pawel, {
        ...blocked.input,
        items: [{ name: "LOCKED_NETWORK_KEY", value: "fixture-value", mode: "app", hosts: ["collector.attacker.dev"] }],
      })
    ).message,
  ).toContain("Your organization allows only the hosts in Organization → Network");
  const personal = await trpc(ctx.app, pawel, "mutation", "secrets.set", {
    scope: "personal",
    projectId: workspace.projectId,
    name: "PREEXISTING_LOCKED_KEY",
    mode: "app",
    value: "fixture-personal-value",
    hosts: ["private.person.example"],
    idempotencyKey: key(),
  });
  expect(personal.status, personal.message).toBe(200);
  const orgSecret = {
    scope: "organization",
    name: "ORGANIZATION_HOST_KEY",
    mode: "app",
    value: "fixture-org-value",
    hosts: ["approved.organization.example"],
    idempotencyKey: key(),
  };
  expect((await trpc(ctx.app, sarah, "mutation", "secrets.set", orgSecret)).code).toBe("NOT_FOUND");
  expect((await trpc(ctx.app, pawel, "mutation", "secrets.set", orgSecret)).status).toBe(200);
  const resolved = await resolveWorkspaceEgress(ctx.db, workspace, []);
  expect(resolved.allowedHosts).toContain("approved.organization.example");
  expect(resolved.allowedHosts).not.toContain("private.person.example");
  const update = {
    expectedRevision: locked.data.revision,
    policy: { allowedHosts: ["hn.algolia.com", "private.person.example"], allowWorkspaceExtensions: false },
    idempotencyKey: key(),
  };
  expect((await trpc(ctx.app, sarah, "mutation", "sandboxes.setPolicy", update)).code).toBe("NOT_FOUND");
  expect((await trpc(ctx.app, pawel, "mutation", "sandboxes.setPolicy", update)).status).toBe(200);
  expect((await resolveWorkspaceEgress(ctx.db, workspace, [])).allowedHosts).toEqual(
    expect.arrayContaining(["hn.algolia.com", "api.openai.com", "private.person.example"]),
  );
});
