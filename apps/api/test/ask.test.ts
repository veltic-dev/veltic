import type { AskReply } from "@veltic/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* Ask Veltic in mock mode: scripted, deterministic answers from what the asker may see, and
   plans or handoffs instead of actions. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

const ask = async (question: string, who = pawel, projectId: string | null = null, agentId?: string) => {
  const res = await trpc(ctx.app, who, "mutation", "ask.ask", {
    question,
    projectId,
    history: [],
    ...(agentId ? { agentId } : {}),
    idempotencyKey: key(),
  });
  if (res.code) throw new Error(`ask: ${res.code}`);
  return res.data as AskReply;
};
const linked = (reply: AskReply, kind: string) => Object.values(reply.refs).filter((r) => r.kind === kind);

describe("Ask Veltic", () => {
  it("says what needs you, linking only your own agents", async () => {
    const reply = await ask("What needs me?");
    expect(reply.text).toMatch(/need/);
    expect(reply.live).toBe(false);
    const agents = linked(reply, "agent");
    expect(agents.length).toBeGreaterThan(0);
    expect(agents.map((a) => a.id)).not.toContain(ids.sarahLumen);
    for (const token of Object.keys(reply.refs)) expect(reply.text).toContain(token);
  });

  it("never shows a teammate's private agents, only their shared tasks", async () => {
    const reply = await ask("What is Pawel working on?", sarah);
    expect(reply.text).toMatch(/private/);
    expect(linked(reply, "agent")).toEqual([]);
    expect(Object.values(reply.refs).map((r) => r.id)).not.toContain(ids.pawelLumen);
  });

  it("prepares a start plan for a task instead of starting anything", async () => {
    const count = async () => ((await trpc(ctx.app, pawel, "query", "agents.listMine", {})).data as unknown[]).length;
    const before = await count();
    const reply = await ask("Start an agent on LUM-24");
    expect(reply.plan).toMatchObject({ kind: "start", projectId: ids.lumen, taskId: ids.lum24, source: "veltic" });
    expect(reply.plan?.kind === "start" && reply.plan.repoIds.length).toBeGreaterThan(0);
    expect(await count()).toBe(before);
  });

  it("prepares a move with the revision it was made against", async () => {
    const reply = await ask("Move LUM-24 to done");
    expect(reply.plan).toMatchObject({ kind: "move", taskId: ids.lum24, to: "done", revision: expect.any(Number) });
  });

  it("asks which agent when a request names none, and uses the one picked", async () => {
    const first = await ask("Tell my agent to add a loading state");
    expect(first.plan).toBeNull();
    const chip = first.followups.find((f) => f.agentId === ids.pawelLumen);
    expect(chip).toBeTruthy();
    const second = await ask(chip!.q, pawel, null, chip!.agentId);
    expect(second.plan).toMatchObject({
      kind: "instruct",
      workspaceId: ids.pawelLumen,
      text: "Add a loading state",
      revision: expect.any(Number),
    });
  });

  it("hands decisions it never makes to their dialogs", async () => {
    const reply = await ask("Discard the email sign-in changes");
    expect(reply.plan).toBeNull();
    expect(reply.handoff?.link).toEqual({ kind: "workspace", workspaceId: ids.pawelLumen, do: "discard" });
  });

  it("navigates to a project board", async () => {
    const reply = await ask("Open Ferryman");
    expect(reply.navigate).toEqual({ kind: "project", projectId: ids.ferryman, view: "board" });
  });

  it("refuses a project scope the asker isn't a member of", async () => {
    const res = await trpc(ctx.app, sarah, "mutation", "ask.ask", {
      question: "What needs me?",
      projectId: ids.ferryman,
      history: [],
      idempotencyKey: key(),
    });
    expect(res.code).toBe("NOT_FOUND");
  });
});
