import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE, DATABASE_URL } from "./env.ts";
import { signIn, workspaceId } from "./helpers.ts";

/* The self-hosted test, 2026-11-14: a $0.02 agent that had spent $0.0025 was refused its next
   model call because $0.0193 had to be set aside with $0.0175 left. Its header said
   "$0.00 / $0.02" and "Limit reached" around a note that correctly said the limit was not spent. */
const created: string[] = [];
const note =
  "Stopped at limit. This agent's spending limit has $0.0175 left, but the next model call needs $0.0193 set aside before it is sent. Veltic sets aside the most a call could cost and charges only what it uses. Raise the limit to continue.";

async function database<T>(run: (client: pg.Client) => Promise<T>) {
  if (!DATABASE.startsWith("veltic_e2e_")) throw new Error("Limit tests require the isolated browser database");
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function shortOfLimit(page: Page) {
  const seedId = await workspaceId(page, "email-signin");
  const id = randomUUID();
  created.push(id);
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,'Small limit','paused','DeepSeek V4.1 Flash',$6)",
      [
        id,
        seed.account_id,
        seed.project_id,
        seed.owner_user_id,
        `limit-shortfall-${id}`,
        {
          ...seed.body,
          product: undefined,
          question: undefined,
          hostName: undefined,
          hostId: undefined,
          computeTarget: { kind: "managed", id: "managed" },
          collaborators: [],
          answered: {},
          seen: { [seed.owner_user_id]: 100 },
          usage: { model: 0.0025, compute: 0, limit: 0.02 },
          pauseReason: "limit",
          limitShortfall: { leftUsd: 0.0175, neededUsd: 0.0193 },
          progress: "Paused · not enough left for the next model call; raise the limit to continue",
          live: { turn: "idle", steps: 1 },
        },
      ],
    );
    for (const [index, event] of [
      { kind: "user", text: "Add a reading streak counter." },
      { kind: "system", text: note },
    ].entries())
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,$4,$5,$6,'{}')",
        [seed.account_id, id, seed.owner_user_id, index + 1, event.kind, event.text],
      );
  });
  return id;
}

test.afterEach(async () => {
  for (const id of created.splice(0))
    await database((client) => client.query("delete from agent_workspaces where id=$1", [id]));
});

test("an agent short of its next call's reservation says so, not that its limit was reached", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await shortOfLimit(page);
  await page.goto(`/agents/${id}`);
  const header = page.locator(".workspace-title");
  await expect(header.getByText("Not enough left", { exact: true })).toBeVisible();
  await expect(header.getByText("Limit reached", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Usage $0.0025 of $0.02 limit" })).toContainText("$0.0025");
  const status = page.getByRole("status", { name: "Current work" });
  await expect(status).toContainText("not enough left for the next model call; raise the limit to continue");
  await expect(status).not.toContainText("spending limit reached");
  await expect(page.getByRole("button", { name: "Raise limit" })).toBeVisible();

  await page.getByRole("button", { name: /^Usage \$/ }).click();
  const usage = page.getByRole("dialog", { name: "Usage and spending limit" });
  await expect(usage.getByText("Not enough left", { exact: true })).toBeVisible();
  await expect(usage).toContainText("$0.0025");
});
