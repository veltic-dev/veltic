import { expect, test } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { signIn } from "./helpers.ts";

/* The live first run's cards, without a model: a new project's agent is turned into a live
   first agent (body.liveFirstRun, no scripted setup) and given a suggest_tasks proposal, the
   event the real tool writes. Sarah creates the project so seeded projects stay as they are. */
const SETUP = { timeout: 20_000 };

test("a live agent's suggested tasks reach the board only when added, beside a real checklist", async ({ page }) => {
  await signIn(page, "Sarah");
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("What do you want to build?").fill("A tea shop page with opening hours");
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("region", { name: "Next steps" })).toBeVisible(SETUP);
  const workspaceId = new URL(page.url()).pathname.split("/").pop()!;

  const database = new pg.Client({ connectionString: DATABASE_URL });
  await database.connect();
  try {
    await database.query(
      `update agent_workspaces set body = (body - 'setup') || jsonb_build_object('liveFirstRun', jsonb_build_object('t0', now()::text)) where id = $1`,
      [workspaceId],
    );
    await database.query(
      `insert into agent_events (account_id, workspace_id, owner_user_id, seq, kind, text, data)
       select account_id, id, owner_user_id, (select max(seq) + 1 from agent_events where workspace_id = $1),
         'suggestions', 'Suggested 2 tasks', $2::jsonb
       from agent_workspaces where id = $1`,
      [
        workspaceId,
        JSON.stringify({
          proposal: true,
          tasks: [
            { title: "Show today's opening hours", detail: "Highlight today in the weekly list." },
            { title: "Add a map link", detail: "" },
          ],
        }),
      ],
    );
  } finally {
    await database.end();
  }
  await page.reload();

  const suggested = page.getByRole("region", { name: "Suggested tasks" });
  await expect(suggested).toContainText("suggested these");
  await suggested.getByRole("checkbox", { name: /Add a map link/ }).uncheck();
  await suggested.getByRole("button", { name: "Add 1 to board" }).click();
  const added = page.getByRole("region", { name: "Tasks added" });
  await expect(added).toContainText(/[A-Z]+-\d+/);

  const checklist = page.getByRole("region", { name: "Next steps" }).getByRole("list", { name: "Getting started" });
  await expect(checklist.getByRole("listitem")).toHaveCount(4);
  await expect(checklist.locator('[data-getting-started="repository"]')).toHaveClass(/done/);
  await expect(checklist.locator('[data-getting-started="agent"]')).toHaveClass(/done/);
  await expect(checklist.locator('[data-getting-started="merged"]')).toContainText(
    "Share a change for review, then merge it",
  );

  await added.getByRole("link", { name: "Open board" }).click();
  await expect(page.getByText("Show today's opening hours")).toBeVisible();
  await expect(page.getByText("Add a map link")).toHaveCount(0);
});
