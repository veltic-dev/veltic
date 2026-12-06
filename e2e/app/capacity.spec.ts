import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { database } from "./keys-fixture.ts";
import { signIn, workspaceId } from "./helpers.ts";

/* A start the server had no memory for: the workspace reads as stopped with the reason, never
   Done; no stale "starting" row remains; a dialog lists the owner's own running workspace with
   what stopping it would interrupt, and one click stops it and starts this agent. */
test("a start refused for memory opens the capacity dialog and stops only what the owner picks", async ({ page }) => {
  await signIn(page, "Pawel");
  const seedId = await workspaceId(page, "email-signin");
  const blocked = randomUUID();
  const holder = randomUUID();
  const projectId = randomUUID();
  const refusedAt = new Date().toISOString();
  /* Longer than the action column, as real agent names often are. */
  const blockedName = "Build monthly budgeting app with shared household categories";
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    await client.query(
      "insert into projects (id,account_id,slug,key,name,mark,color) values ($1,$2,$3,$4,'Ledgerly','L','amber')",
      [projectId, seed.account_id, `ledgerly-${projectId}`, `C${projectId.slice(0, 6)}`],
    );
    await client.query("insert into project_members (account_id,project_id,user_id,role) values ($1,$2,$3,'admin')", [
      seed.account_id,
      projectId,
      seed.owner_user_id,
    ]);
    const base = { ...seed.body, product: undefined, question: undefined, answered: {}, hostName: undefined };
    const terminals = [{ id: "agent", name: "Agent", kind: "agent", status: "stopped", lines: [] }];
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,'First mockups','done',$6,$7)",
      [
        holder,
        seed.account_id,
        projectId,
        seed.owner_user_id,
        `mockups-${holder}`,
        seed.model,
        {
          ...base,
          idle: "60",
          progress: "Ready for your next instruction",
          live: {
            turn: "idle",
            steps: 0,
            processes: [{ name: "web", displayName: "Mockups", status: "running", command: "npx serve", cwd: "site" }],
          },
        },
      ],
    );
    await client.query(
      "insert into sandboxes (workspace_id,account_id,owner_user_id,driver,external_id,url,state,active_at) values ($1,$2,$3,'runner',$4,'http://runner.invalid','running',now() - interval '40 minutes')",
      [holder, seed.account_id, seed.owner_user_id, `runner/${holder}`],
    );
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,$8,'stopped',$6,$7)",
      [
        blocked,
        seed.account_id,
        projectId,
        seed.owner_user_id,
        `budget-${blocked}`,
        seed.model,
        {
          ...base,
          terminals,
          progress: "Not enough memory on this server to start",
          live: { turn: "pending", steps: 0, capacity: { at: refusedAt, reason: "memory", needMb: 640, shortMb: 126 } },
        },
        blockedName,
      ],
    );
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,1,'system',$4,$5)",
      [
        seed.account_id,
        blocked,
        seed.owner_user_id,
        "Couldn't start: this server doesn't have enough free memory for another workspace. Nothing was lost, and your request is kept. See what's using memory to choose what to stop.",
        { capacity: true },
      ],
    );
  });

  await page.goto(`/agents/${blocked}`);
  const dialog = page.getByRole("dialog", { name: "Not enough memory to start" });
  await expect(dialog).toBeVisible();
  const row = dialog.getByRole("group", { name: "First mockups" });
  await expect(row).toContainText("App running: Mockups");
  await expect(row).toContainText("No active share links");
  await expect(row).toContainText("Stops on its own");
  /* Pawel set up this instance, so he also sees the operator's way forward. */
  await expect(dialog).toContainText("You operate this server.");

  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  const status = page.getByRole("status", { name: "Current work" });
  await expect(status).toContainText("Couldn't start · not enough memory on this server");
  await expect(status.locator(".dot")).not.toHaveClass(/\bdone\b/);
  await expect(page.getByRole("status", { name: "Starting your sandbox" })).toHaveCount(0);
  await expect(page.getByText("capacity..")).toHaveCount(0);

  await status.getByRole("button", { name: "See what's using memory" }).click();
  await expect(dialog).toBeVisible();
  const start = dialog.getByRole("button", { name: `Stop it and start ${blockedName}` });
  /* The agent's name never wraps mid-name and the button stays inside its column and the
     dialog, at desktop or phone width. */
  const nameLines = () =>
    start.evaluate((button, name) => {
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.trim() !== name) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      }
      return -1;
    }, blockedName);
  const fits = () =>
    start.evaluate((button) => {
      const body = button.closest(".dialog-body")!;
      const column = button.parentElement!.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return {
        insideColumn: box.left >= column.left - 0.5 && box.right <= column.right + 0.5,
        bodyScrollsSideways: body.scrollWidth > body.clientWidth,
      };
    });
  expect(await nameLines()).toBe(1);
  expect(await fits()).toEqual({ insideColumn: true, bodyScrollsSideways: false });
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(start).toBeVisible();
  expect(await nameLines()).toBe(1);
  expect(await fits()).toEqual({ insideColumn: true, bodyScrollsSideways: false });
  /* A phone shows it as a bottom sheet across the whole screen. */
  const sheet = await dialog.boundingBox();
  expect(sheet && [Math.round(sheet.x), Math.round(sheet.width)]).toEqual([0, 390]);
  if (desktop) await page.setViewportSize(desktop);
  await start.click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () =>
      database(async (client) => {
        const { rows } = await client.query("select id,status from agent_workspaces where id = any($1)", [
          [holder, blocked],
        ]);
        return Object.fromEntries(rows.map((r: { id: string; status: string }) => [r.id, r.status]));
      }),
    )
    .toMatchObject({ [holder]: "stopped" });
  const after = await database(async (client) => {
    const { rows } = await client.query("select status from agent_workspaces where id=$1", [blocked]);
    return rows[0].status as string;
  });
  expect(["starting", "running", "done", "waiting"]).toContain(after);
  await database(async (client) => {
    await client.query("delete from agent_workspaces where project_id=$1", [projectId]);
    await client.query("delete from projects where id=$1", [projectId]);
  });
});
