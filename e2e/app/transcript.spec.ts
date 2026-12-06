import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { toolFinished, toolStarted, toolUpdated } from "../../packages/agents/src/live/tool-activity.ts";
import { DATABASE, DATABASE_URL } from "./env.ts";
import { signIn, workspaceId } from "./helpers.ts";

const screenshots = "/tmp/veltic-ui/transcript";
const commands = [
  "cat package.json",
  "pnpm install --frozen-lockfile",
  "pnpm test -- --runInBand --reporter=verbose --coverage --filter imported-app",
];
const result = (text: string, code?: number) => ({
  content: [{ type: "text", text }],
  structuredContent: { exit_code: code },
});
let created: string | undefined;

async function database<T>(run: (client: pg.Client) => Promise<T>) {
  if (!DATABASE.startsWith("veltic_e2e_")) throw new Error("Transcript tests require the isolated browser database");
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function fixture(page: Page) {
  const seedId = await workspaceId(page, "email-signin");
  const id = randomUUID();
  created = id;
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,'Get it running','done',$6,$7)",
      [
        id,
        seed.account_id,
        seed.project_id,
        seed.owner_user_id,
        `transcript-${id}`,
        seed.model,
        {
          ...seed.body,
          product: undefined,
          question: undefined,
          answered: {},
          collaborators: [],
          seen: { [seed.owner_user_id]: 100 },
          live: { turn: "idle", steps: 0 },
          progress: "Ready for your next instruction",
        },
      ],
    );
    const events = [
      { kind: "user", text: "Get the imported app running and check its tests.", data: {} },
      { kind: "agent", text: "I'll check the package scripts, install dependencies and run the tests.", data: {} },
      ...commands.map((command, index) => {
        const started = toolStarted(`command-${index}`, "bash", { command });
        const tool =
          index === 2
            ? started
            : toolFinished(
                started,
                result(
                  index
                    ? "Resolved 148 packages. Dependencies are up to date."
                    : '{"scripts":{"dev":"vite","test":"vitest"}}',
                  0,
                ),
                false,
                index ? 2400 : 64,
              );
        return { kind: "tool", text: tool.label, data: { tool, live: true } };
      }),
      ...["read", "edit"].map((name) => {
        const started = toolStarted(name, name, { path: "/workspace/lumen-web/vite.config.ts" });
        const tool = toolFinished(
          started,
          result(
            name === "read"
              ? "export default defineConfig({ server: { host: '0.0.0.0' } });"
              : "Updated server.host for the preview.",
          ),
          false,
          25,
        );
        return { kind: "tool", text: tool.label, data: { tool, live: true } };
      }),
    ];
    for (const [index, event] of events.entries())
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,$4,$5,$6,$7)",
        [seed.account_id, id, seed.owner_user_id, index + 1, event.kind, event.text, event.data],
      );
  });
  return id;
}

async function shots(page: Page, phase: string) {
  await mkdir(screenshots, { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [size, width, height] of [
      ["desktop", 1440, 900],
      ["phone", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole("log", { name: "Get it running conversation" }).evaluate((element, phase) => {
        const first = element.querySelector('[data-testid="tool-activity"]');
        element.scrollTop =
          phase === "states" && first
            ? element.scrollTop + first.getBoundingClientRect().top - element.getBoundingClientRect().top - 8
            : element.scrollHeight;
      }, phase);
      await page.screenshot({ animations: "disabled", path: `${screenshots}/${phase}-${size}-${theme}.png` });
    }
}

test.afterEach(async () => {
  if (created) await database((client) => client.query("delete from agent_workspaces where id=$1", [created]));
  created = undefined;
});

test("scripted tools appear once and update in place", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await fixture(page);
  await page.goto(`/agents/${id}`);
  await expect(page.getByRole("heading", { name: "Get it running", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Full-width chat" }).click();
  const rows = page.getByTestId("tool-activity");
  await expect(rows).toHaveCount(5);
  const command = page.locator('[data-tool-id="command-2"]');
  await expect(command).toHaveAttribute("data-status", "running");
  await command.getByText(commands[2]!, { exact: true }).first().click();
  await expect(command.getByLabel("Tool output")).toContainText("Waiting for output");
  await database(async (client) => {
    const {
      rows: [event],
    } = await client.query("select * from agent_events where workspace_id=$1 and data->'tool'->>'id'='command-2'", [
      id,
    ]);
    const tool = toolUpdated(event.data.tool, result("Running 12 tests…\n[secret:SESSION_SECRET]"));
    await client.query("update agent_events set data=$2 where id=$1", [event.id, { ...event.data, tool }]);
  });
  await expect(command.getByLabel("Tool output")).toContainText("Running 12 tests");
  await expect(command).toHaveAttribute("open", "");
  await expect(command.getByTitle("Value hidden")).toHaveText("SESSION_SECRET");
  await database(async (client) => {
    const {
      rows: [event],
    } = await client.query("select * from agent_events where workspace_id=$1 and data->'tool'->>'id'='command-2'", [
      id,
    ]);
    const tool = toolFinished(event.data.tool, result("12 tests passed.\n[secret:SESSION_SECRET]", 0), false, 1850);
    await client.query("update agent_events set data=$2 where id=$1", [event.id, { ...event.data, tool }]);
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,8,'agent','Dependencies are installed. The tests pass and the app is ready to preview.','{}')",
      [event.account_id, id, event.owner_user_id],
    );
  });
  await expect(command).toContainText("Exit 0 · 1.9 s");
  await expect(command.getByLabel("Tool output")).toContainText("12 tests passed");
  await expect(rows).toHaveCount(5);
  const feed = page.getByRole("log", { name: "Get it running conversation" });
  await expect(feed).not.toContainText("Started a shell command.");
  await expect(page.getByRole("article", { name: "Message from Get it running", exact: true })).toHaveCount(2);
  for (const text of commands) await expect(rows.getByText(text, { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(rows).toHaveCount(5);
  await expect(command).toHaveAttribute("data-status", "completed");
  await command.locator("summary").click();
  await expect(command.getByLabel("Tool output")).toContainText("12 tests passed");
  await page.screenshot({ animations: "disabled", path: `${screenshots}/after-expanded-desktop.png` });
  await command.locator("summary").click();
  await shots(page, "after");
  await page.setViewportSize({ width: 390, height: 844 });
  await command.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(command.getByLabel("Tool output")).toBeVisible();
  await expect(command.getByLabel("Tool output")).toContainText("12 tests passed");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await command.evaluate((element) => {
    const feed = element.closest('[role="log"]');
    if (feed) feed.scrollTop += element.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
  });
  await page.screenshot({ animations: "disabled", path: `${screenshots}/after-expanded-phone.png` });
  for (const width of [320, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test("tool failures, interruption and older commands stay readable without housekeeping notices", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await fixture(page);
  await database(async (client) => {
    const { rows: events } = await client.query("select * from agent_events where workspace_id=$1 order by seq", [id]);
    const failed = events.find((event) => event.data.tool?.id === "command-0");
    const interrupted = events.find((event) => event.data.tool?.id === "command-1");
    await client.query("update agent_events set data=$2 where id=$1", [
      failed.id,
      {
        tool: { ...failed.data.tool, status: "failed", exitCode: 2, output: "Missing package.json in this directory." },
      },
    ]);
    await client.query("update agent_events set data=$2 where id=$1", [
      interrupted.id,
      {
        tool: {
          ...interrupted.data.tool,
          status: "interrupted",
          exitCode: undefined,
          output: "Resolving dependencies…",
        },
      },
    ]);
    const extra = [
      { kind: "command", text: "Started a shell command.", data: { command: "pwd", live: true } },
      {
        kind: "system",
        text: "Blocked direct IPV6-ICMP to ff02::2 · 3 times",
        data: { destination: { protocol: "IPV6-ICMP", address: "ff02::2" } },
      },
      {
        kind: "system",
        text: "Blocked direct UDP 5353 to 224.0.0.251",
        data: { destination: { protocol: "UDP", port: 5353, address: "224.0.0.251" } },
      },
      {
        kind: "system",
        text: "Blocked direct TCP 443 to 203.0.113.1",
        data: { destination: { protocol: "TCP", port: 443, address: "203.0.113.1" } },
      },
      { kind: "system", text: "Network error: sandbox firewall unavailable", data: { networkError: true } },
    ];
    for (const [index, event] of extra.entries())
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,$4,$5,$6,$7)",
        [events[0].account_id, id, events[0].owner_user_id, 8 + index, event.kind, event.text, event.data],
      );
  });
  await page.goto(`/agents/${id}`);
  const feed = page.getByRole("log", { name: "Get it running conversation" });
  await expect(page.getByTestId("tool-activity")).toHaveCount(6);
  await expect(feed).toContainText("Exit 2");
  await expect(feed).toContainText("Interrupted");
  await expect(feed).toContainText("Recorded");
  await expect(feed).toContainText("Running");
  await expect(feed).not.toContainText("Started a shell command.");
  await expect(feed).not.toContainText("ff02::2");
  await expect(feed).not.toContainText("224.0.0.251");
  await expect(feed).toContainText("Blocked direct TCP 443");
  await expect(feed).toContainText("Network error");
  const legacy = page.getByTestId("tool-activity").filter({ hasText: "pwd" });
  await legacy.locator("summary").click();
  await expect(legacy.getByLabel("Tool output")).toContainText("Output was not recorded");
  await legacy.locator("summary").click();
  await shots(page, "states");
});
