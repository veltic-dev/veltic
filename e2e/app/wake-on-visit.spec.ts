import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { database } from "./keys-fixture.ts";
import { signIn, workspaceId } from "./helpers.ts";

/* A live app link's two owner settings in Share app, and the visitor's starting page when the
   link wakes a workspace the idle policy stopped. The workspace is a live one whose compute is
   a database row: no sandbox runs, so the wake stays starting and the page keeps refreshing. */
test("a link set to wake starts an idle-stopped workspace and shows the visitor a starting page", async ({
  page,
  browser,
}) => {
  await signIn(page, "Pawel");
  const seedId = await workspaceId(page, "email-signin");
  const id = randomUUID();
  const terminals = (status: string) => [
    { id: "agent", name: "Agent", repo: "lumen-web", status: status === "running" ? "done" : "stopped", lines: [] },
    {
      id: "app-site",
      name: "site",
      repo: "lumen-web",
      command: "pnpm dev",
      status,
      port: 5173,
      service: "web",
      lines: [],
    },
  ];
  const processes = [
    { name: "site", repo: "lumen-web", command: "pnpm dev", cwd: "lumen-web", port: 5173, service: "web" },
  ];
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    const body = {
      ...seed.body,
      product: undefined,
      question: undefined,
      answered: {},
      engine: "live",
      idle: "15",
      terminals: terminals("running"),
      progress: "Ready for your next instruction",
      live: { turn: "idle", steps: 0, processes },
    };
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,'Reading list','done',$6,$7)",
      [id, seed.account_id, seed.project_id, seed.owner_user_id, `reading-${id}`, seed.model, body],
    );
    await client.query(
      "insert into sandboxes (workspace_id,account_id,owner_user_id,driver,external_id,url,state) values ($1,$2,$3,'docker',$4,'http://127.0.0.1:9','running')",
      [id, seed.account_id, seed.owner_user_id, `wake-${id}`],
    );
  });
  try {
    await page.goto(`/agents/${id}`);
    await page.getByRole("button", { name: "Share app" }).click();
    const share = page.getByRole("dialog", { name: "Share app" });
    await share.getByLabel("Who can open it?").selectOption("public");
    await share.getByRole("button", { name: "Create app link" }).click();
    const keep = share.getByRole("checkbox", { name: /Visits keep this app running/ });
    const wake = share.getByRole("checkbox", { name: /Wake when someone opens the link/ });
    await expect(keep).toBeChecked();
    /* A public link doesn't start compute for anonymous visitors until the owner says so. */
    await expect(wake).not.toBeChecked();
    await expect(share).toContainText("Anyone with the link can start it.");
    await expect(share).toContainText("Not opened yet");
    await wake.check();
    await expect(wake).toBeChecked();
    await expect
      .poll(() =>
        database(async (client) => {
          const { rows } = await client.query("select wake_on_visit from preview_grants where workspace_id=$1", [id]);
          return rows[0]?.wake_on_visit;
        }),
      )
      .toBe(true);
    const link = await share.getByLabel("App link").inputValue();

    await database(async (client) => {
      const {
        rows: [row],
      } = await client.query("select body from agent_workspaces where id=$1", [id]);
      await client.query("update agent_workspaces set status='stopped', body=$2 where id=$1", [
        id,
        {
          ...row.body,
          terminals: terminals("stopped"),
          live: { ...row.body.live, idleStopped: new Date().toISOString() },
        },
      ]);
      await client.query("update sandboxes set state='stopped' where workspace_id=$1", [id]);
    });

    const visitor = await browser.newPage();
    await visitor.goto(link);
    expect(new URL(visitor.url()).hostname).toBe(`${id}.preview.localhost`);
    await expect(visitor.getByRole("heading", { name: "Starting this app" })).toBeVisible();
    await expect(visitor.getByText("this page refreshes on its own")).toBeVisible();
    await expect(visitor.getByText(/Reading list|5173|sandbox|agent/)).toHaveCount(0);
    await visitor.close();

    await expect
      .poll(() =>
        database(async (client) => {
          const { rows } = await client.query("select status from agent_workspaces where id=$1", [id]);
          return rows[0].status;
        }),
      )
      .toBe("starting");
    await page.keyboard.press("Escape");
    /* The transcript says why it started (the status line repeats it). */
    await expect(page.getByText("Someone with your public app link opened your app").first()).toBeVisible();
  } finally {
    await database(async (client) => {
      await client.query("delete from agent_workspaces where id=$1", [id]);
    });
  }
});
