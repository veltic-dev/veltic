import { setThemeInstant } from "./helpers.ts";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import type { PlanItem, Terminal } from "@veltic/shared";
import { classifyKnownHost } from "../../packages/shared/src/known-hosts.ts";
import { DATABASE, DATABASE_URL, WEB } from "./env.ts";
import { signIn, workspaceId } from "./helpers.ts";

const directory = "/tmp/veltic-ui/polish-pass/steps-previews-merged";
const created: string[] = [];
const plan: PlanItem[] = [
  { id: "read", text: "Understand both repositories", status: "done" },
  { id: "start", text: "Install and start the apps", status: "in_progress" },
  { id: "check", text: "Check the previews", status: "pending" },
];
const at = new Date(Date.now() - 10_000).toISOString();
const terminal = (
  id: string,
  repo: string,
  name: string,
  port: number,
  status = "running",
  recommended = false,
): Terminal => ({ id, repo, name, port, service: "web", status, command: "pnpm dev", lines: [], recommended });
const terminals = [
  terminal("app-site", "siftly-web", "site", 4005),
  terminal("app-waitlist", "siftly-web", "with waitlist", 4006, "running", true),
  terminal("app-mockups", "siftly", "mockups", 4180),
  terminal("app-api", "siftly-api", "api", 4000, "stopped"),
];
async function database<T>(run: (client: pg.Client) => Promise<T>) {
  if (!DATABASE.startsWith("veltic_e2e_")) throw new Error("Use the isolated browser database");
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
function tool(id: string, stepId: string, description: string, command: string, durationMs = 1200, extra = {}) {
  return {
    kind: "tool",
    text: command,
    data: {
      tool: {
        id,
        name: "bash",
        kind: "command",
        label: command,
        input: command,
        output: "Done. [secret:SESSION_SECRET]",
        startedAt: at,
        status: "completed",
        durationMs,
        stepId,
        description,
        ...extra,
      },
    },
  };
}
async function fixture(
  page: Page,
  options: { startup?: boolean; flat?: boolean; finished?: boolean; overflow?: boolean } = {},
) {
  const seedId = await workspaceId(page, "email-signin");
  const id = randomUUID();
  created.push(id);
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    const services = options.overflow
      ? [
          ...terminals,
          terminal("app-docs", "siftly", "docs", 4007),
          terminal("app-storybook", "siftly", "storybook", 4008),
        ]
      : terminals;
    const b = {
      ...seed.body,
      engine: "live",
      computeTarget: { kind: "managed", id: "managed" },
      hostName: undefined,
      product: undefined,
      question: undefined,
      work: undefined,
      workflow: undefined,
      answered: {},
      collaborators: [],
      repos: ["siftly-web", "siftly", "siftly-api"],
      files: {},
      progress: "Starting both apps and checking their previews",
      seen: { [seed.owner_user_id]: 100 },
      terminals: services,
      live: {
        turn: "idle",
        steps: 0,
        planFor: 1,
        plan:
          options.flat || options.startup
            ? undefined
            : plan.map((step) => (options.finished ? { ...step, status: "done" } : step)),
        processes: services.map((service) => ({
          name: service.id.slice(4),
          displayName: service.name,
          repo: service.repo,
          recommended: service.recommended,
          status: service.status,
          command: service.command,
          cwd: `/workspace/${service.repo}`,
          port: service.port,
        })),
      },
    };
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,'Set up Siftly',$6,$7,$8)",
      [
        id,
        seed.account_id,
        seed.project_id,
        seed.owner_user_id,
        `steps-${id}`,
        options.startup ? "starting" : options.finished ? "done" : "running",
        seed.model,
        b,
      ],
    );
    const events = options.startup
      ? [
          { kind: "user", text: "Set up siftly-web and siftly, then check both previews.", data: {} },
          ...[
            { stage: "machine_created", at, status: "completed" },
            { stage: "volume_attached", at, status: "completed" },
            { stage: "repositories_cloned", at: new Date(Date.parse(at) + 2400).toISOString(), status: "completed" },
          ].map((startup) => ({ kind: "system", text: startup.stage, data: { startup } })),
        ]
      : [
          { kind: "user", text: "Set up siftly-web and siftly, then check both previews.", data: {} },
          {
            kind: "agent",
            text: "I'll read both repositories, start their apps and check that each preview works.",
            data: {},
          },
          {
            kind: "agent",
            text: "The site uses Vite; the other repository has static mockups. I found the startup commands for both.",
            data: { stepId: "read" },
          },
          tool(
            "read-scripts",
            "read",
            "Read the site package scripts",
            "cat /workspace/siftly-web/package.json",
            1600,
            { kind: "read", name: "read", repo: "siftly-web" },
          ),
          tool("read-docs", "read", "Read the mockup setup guide", "cat /workspace/siftly/README.md", 900, {
            kind: "read",
            name: "read",
            repo: "siftly",
          }),
          {
            kind: "agent",
            text: "Dependencies are installed. I'm starting the site and its waitlist variant, then checking the mockups.",
            data: { stepId: "start" },
          },
          tool(
            "install",
            "start",
            "Install the site dependencies",
            "pnpm --dir /workspace/siftly-web install --frozen-lockfile",
            42000,
          ),
          tool("site", "start", "Start the site on port 4005", "pnpm dev --host 0.0.0.0 --port 4005", 2100, {
            kind: "start",
          }),
          tool(
            "waitlist",
            "start",
            "Start the waitlist variant",
            "WAITLIST=1 pnpm dev --host 0.0.0.0 --port 4006",
            2000,
            { kind: "start" },
          ),
          tool(
            "mockups",
            "start",
            "Start the static mockups",
            "python3 -m http.server 4180 --directory mockups",
            1000,
            { kind: "start" },
          ),
          {
            kind: "tool",
            text: "internal plan text must stay hidden",
            data: {
              tool: {
                id: "plan",
                name: "plan",
                label: "Update plan",
                input: "internal plan update",
                output: "ok",
                status: "completed",
                startedAt: at,
              },
            },
          },
          {
            kind: "system",
            text: "blocked: sparrow.cloudflare.com",
            data: {
              egress: true,
              knownHost: classifyKnownHost("sparrow.cloudflare.com"),
              count: 3,
              reason: "Telemetry is optional.",
            },
          },
          ...(options.finished
            ? [
                tool("browse", "check", "Check both app previews", "http://localhost:4006/", 3100, {
                  kind: "browse",
                  name: "browser",
                  shots: ["preview-shot"],
                }),
                {
                  kind: "agent",
                  text: "Both repositories are ready. The site and waitlist variant work, and the static mockups are available. Optional Wrangler telemetry stays blocked.\n\n**Running now**\n\n| Repository | Service | Port | Status | Preview |\n| --- | --- | --- | --- | --- |\n| siftly-web | site | 4005 | running | |\n| siftly-web | waitlist | 4006 | running | |\n| siftly | mockups | 4180 | running | |\n| siftly-api | | | nothing running | |\n\nMissing keys: MAIL_API_KEY.\n\nYou can switch between the previews above.",
                  data: {
                    stepId: "check",
                    final: true,
                    runningNow: {
                      checkedAt: at,
                      services: [
                        ...services
                          .filter((service) => service.status === "running")
                          .map((service) => ({
                            repo: service.repo,
                            name: service.id.slice(4),
                            port: service.port,
                            status: "running",
                            previewUrl: `/preview-app/w/${id}?service=${service.id}`,
                            recommended: Boolean(service.recommended),
                          })),
                        {
                          repo: "siftly-api",
                          name: null,
                          port: null,
                          status: "nothing running",
                          previewUrl: null,
                          recommended: false,
                        },
                      ],
                      missingKeys: [{ name: "MAIL_API_KEY" }],
                    },
                  },
                },
              ]
            : []),
        ];
    for (const [index, event] of events.entries()) {
      if (options.flat) {
        delete (event.data as { stepId?: string }).stepId;
        if ("tool" in event.data) delete (event.data.tool as { stepId?: string }).stepId;
      }
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,$4,$5,$6,$7)",
        [seed.account_id, id, seed.owner_user_id, index + 1, event.kind, event.text, event.data],
      );
    }
  });
  await page.route("**/steps-preview**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<html><body style="margin:0;background:#f7f8fa;color:#20232b;font:16px sans-serif"><nav style="padding:24px;border-bottom:1px solid #ddd">Siftly</nav><main style="padding:64px 32px"><h1>Your next good idea starts here.</h1><p>A clear place to collect ideas and share what is coming.</p><button style="padding:12px 20px">Join the waitlist</button></main></body></html>',
    }),
  );
  await page.route("**/trpc/**", async (route) => {
    const names = new URL(route.request().url()).pathname.split("/trpc/")[1]!.split(",");
    if (!names.some((name) => ["agents.livePreview", "agents.liveShot"].includes(name))) return route.continue();
    const original = await route.fetch();
    const result = await original.json();
    for (const [index, name] of names.entries()) {
      if (name === "agents.livePreview")
        result[index] = { result: { data: { url: `${WEB}/steps-preview`, message: "" } } };
      if (name === "agents.liveShot")
        result[index] = {
          result: {
            data: {
              src:
                "data:image/svg+xml;base64," +
                Buffer.from(
                  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="250"><rect width="400" height="250" fill="#eef1f6"/><text x="28" y="80" font-size="25">Siftly preview</text></svg>',
                ).toString("base64"),
              path: "/",
              viewport: "1440x900",
            },
          },
        };
    }
    await route.fulfill({ response: original, json: result });
  });
  await page.goto(`/agents/${id}`);
  await expect(page.getByRole("heading", { name: "Set up Siftly", level: 1 })).toBeVisible();
  return id;
}
async function capture(page: Page, state: string, panel: "chat" | "preview" = "chat") {
  await mkdir(directory, { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [device, width, height] of [
      ["desktop", 1440, 900],
      ["phone", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.reload();
      await expect(page.getByRole("heading", { name: "Set up Siftly", level: 1 })).toBeVisible();
      await setThemeInstant(page, theme);
      if (device === "phone")
        await page
          .getByRole("tab", { name: panel === "preview" ? "Preview" : "Chat", exact: true })
          .first()
          .click();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (state === "telemetry" || state === "allowed-host")
        await expect(page.getByRole("group", { name: "Blocked request to sparrow.cloudflare.com" })).toBeVisible();
      if (state === "finished") await expect(page.getByRole("table")).toBeVisible();
      if (state === "startup") await expect(page.getByRole("status", { name: "Starting your sandbox" })).toBeVisible();
      if (state === "in-progress") await expect(page.getByTestId("conversation-step")).toHaveCount(3);
      if (panel === "chat")
        await page.getByRole("log", { name: "Set up Siftly conversation" }).evaluate((element, state) => {
          element.scrollTop = state === "in-progress" ? 0 : element.scrollHeight;
          element.dispatchEvent(new Event("scroll", { bubbles: true }));
        }, state);
      if (state === "in-progress") {
        const firstStep = page.getByRole("heading", { name: "Understand both repositories" });
        await expect(async () => {
          await firstStep.scrollIntoViewIfNeeded();
          await expect(firstStep).toBeInViewport({ timeout: 1000 });
        }).toPass({ timeout: 10_000 });
      }
      if (state === "telemetry" || state === "allowed-host")
        await page.getByRole("group", { name: "Blocked request to sparrow.cloudflare.com" }).scrollIntoViewIfNeeded();
      if (panel === "preview")
        await expect(
          page
            .getByTitle("siftly-web live preview")
            .contentFrame()
            .getByRole("heading", { name: "Your next good idea starts here." }),
        ).toBeVisible();
      await page.screenshot({ path: `${directory}/${state}-${device}-${theme}.png`, animations: "disabled" });
      if (panel === "preview" && device === "phone") {
        await page.getByRole("button", { name: "Open a service", exact: true }).click();
        await expect(page.getByRole("menuitem", { name: "Start siftly-api · api" })).toBeVisible();
        await page.screenshot({
          path: `${directory}/preview-services-scrolled-phone-${theme}.png`,
          animations: "disabled",
        });
        await page.keyboard.press("Escape");
      }
    }
}
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
  await database(async (client) => {
    for (const id of created.splice(0)) await client.query("delete from agent_workspaces where id=$1", [id]);
  });
});

test("steps describe activity, fold actions and retain telemetry context", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await fixture(page);
  const steps = page.getByTestId("conversation-step");
  await expect(steps).toHaveCount(3);
  const read = steps.filter({ has: page.getByRole("heading", { name: "Understand both repositories" }) });
  const start = steps.filter({ has: page.getByRole("heading", { name: "Install and start the apps" }) });
  await expect(
    read.getByText(
      "The site uses Vite; the other repository has static mockups. I found the startup commands for both.",
      { exact: true },
    ),
  ).toHaveCount(1);
  await expect(read.getByRole("article")).toHaveCount(0);
  await expect(read.getByTestId("tool-activity").first()).not.toBeVisible();
  await read.getByText("2 actions", { exact: true }).click();
  await expect(read.getByText("Read the site package scripts", { exact: true })).toBeVisible();
  await read.getByTestId("tool-activity").first().getByText("Read the site package scripts", { exact: true }).click();
  await expect(read.getByLabel("Tool output").first()).toBeVisible();
  await expect(read.getByTitle("Value hidden").first()).toHaveText("SESSION_SECRET");
  await read.getByText("2 actions", { exact: true }).click();
  await expect(start.getByText("Install the site dependencies", { exact: true })).toBeVisible();
  const feed = page.getByRole("log", { name: "Set up Siftly conversation" });
  await expect(feed).not.toContainText("internal plan");
  const telemetry = page.getByRole("group", { name: "Blocked request to sparrow.cloudflare.com" });
  await expect(telemetry).toContainText(
    "Blocked Wrangler telemetry (sparrow.cloudflare.com) · 3 times · safe to keep blocked",
  );
  await expect(telemetry.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Full-width chat" }).click();
  await capture(page, "in-progress");
  await capture(page, "telemetry");
  await page.setViewportSize({ width: 1440, height: 900 });
  await database((client) =>
    client.query("update agent_workspaces set body=jsonb_set(body,'{live,plan}',$2::jsonb),status='done' where id=$1", [
      id,
      JSON.stringify(plan.map((step) => ({ ...step, status: "done" }))),
    ]),
  );
  await expect(start).toHaveAttribute("data-status", "done");
  await expect(start.getByText("Install the site dependencies", { exact: true })).not.toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("tool-activity").first()).not.toBeVisible();
  await start.getByText("4 actions", { exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(start.getByText("Install the site dependencies", { exact: true })).toBeVisible();
});

test("long step messages appear once as a body without a derived summary", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await fixture(page);
  const message =
    "The site uses Vite and has two variants. The other repository contains static mockups. I found startup commands for both and will check their previews after installing dependencies.";
  await database((client) =>
    client.query("update agent_events set text=$2 where workspace_id=$1 and seq=3", [id, message]),
  );
  await page.reload();
  const step = page
    .getByTestId("conversation-step")
    .filter({ has: page.getByRole("heading", { name: "Understand both repositories" }) });
  await expect(step.getByText(message, { exact: true })).toHaveCount(1);
  await expect(step.getByRole("article")).toHaveCount(1);
});

test("Undo removes an agent host allowance using the current revision and retains other hosts", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await fixture(page);
  const notice = page.getByRole("group", { name: "Blocked request to sparrow.cloudflare.com" });
  await notice.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(notice.getByRole("button", { name: "Allowed for this agent", exact: true })).toBeVisible();
  await expect(notice.getByRole("button", { name: "Undo", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Full-width chat" }).click();
  await capture(page, "allowed-host");
  await database((client) =>
    client.query(
      "update sandbox_workspace_settings set revision=revision+1, allowances=array_append(allowances,'example.com') where workspace_id=$1",
      [id],
    ),
  );
  await notice.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByTestId("notification")).toHaveText(
    "Removed sparrow.cloudflare.com from this agent's allowed hosts",
  );
  await expect(notice.getByRole("button", { name: "Allow", exact: true })).toBeEnabled();
  await expect(notice.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  const allowances = await database(
    async (client) =>
      (await client.query("select allowances from sandbox_workspace_settings where workspace_id=$1", [id])).rows[0]
        .allowances,
  );
  expect(allowances).toEqual(["example.com"]);
  await page.reload();
  await expect(notice.getByRole("button", { name: "Allow", exact: true })).toBeEnabled();
});

test("visible preview services select the recommended app and start a stopped service", async ({ page }) => {
  await signIn(page, "Pawel");
  await fixture(page);
  const chips = page.getByRole("radiogroup", { name: "Preview services" });
  const recommended = chips.getByRole("radio", { name: /siftly-web · with waitlist, running, recommended/ });
  await expect(recommended).toHaveAttribute("aria-checked", "true");
  const site = chips.getByRole("radio", { name: /siftly-web · site, running/ });
  await site.click();
  await expect(site).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("siftly-web · site · :4005", { exact: true })).toBeVisible();
  await site.focus();
  await page.keyboard.press("ArrowRight");
  await expect(recommended).toBeFocused();
  await expect(recommended).toHaveAttribute("aria-checked", "true");
  await expect(chips.getByRole("radio", { name: /siftly-api · not running/ })).toBeVisible();
  await page.getByRole("button", { name: "Open a service", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Start siftly-api · api" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await capture(page, "preview-services", "preview");
  for (const width of [320, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Open a service", exact: true }).click();
  await page.getByRole("menuitem", { name: "Start siftly-api · api" }).click();
  await expect(page.getByRole("menuitem", { name: "Start siftly-api · api" })).toHaveText("Starting…");
  await expect(page.getByRole("menuitem", { name: "Start siftly-api · api" })).toBeDisabled();
});

test("overflow services are reachable by menu and keyboard", async ({ page }) => {
  await signIn(page, "Pawel");
  await fixture(page, { overflow: true });
  const chips = page.getByRole("radiogroup", { name: "Preview services" });
  await expect.poll(async () => (await chips.getByRole("radio").count()) > 0 && (await chips.getByRole("radio").count()) < 6).toBe(true);
  await expect.poll(() => chips.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const more = page.getByRole("button", { name: "Open a service" });
  await more.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Open a service" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitemradio").first().focus();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitemradio").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).not.toBeVisible();
  await more.click();
  await menu.getByRole("menuitemradio", { name: /storybook/ }).click();
  await expect(menu).not.toBeVisible();
  await expect(page.getByRole("radio", { name: /storybook/ })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("siftly · storybook · :4008", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Preview", exact: true }).first().click();
  await expect.poll(() => chips.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "Open a service", exact: true }).click();
  await expect(menu.getByRole("menuitemradio")).not.toHaveCount(0);
  for (const radio of await chips.getByRole("radio").all()) {
    const box = await radio.boundingBox();
    const row = await chips.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(row!.x + row!.width);
  }

});

test("finished conversation keeps its answer and Running now table prominent", async ({ page }) => {
  await signIn(page, "Pawel");
  await fixture(page, { finished: true });
  await page.getByRole("button", { name: "Full-width chat" }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(5);
  await expect(page.getByRole("row", { name: /siftly-api/ })).toContainText("Nothing running");
  await expect(page.getByRole("log")).toContainText("Missing keys: MAIL_API_KEY");
  await expect(page.getByRole("log")).toContainText("Both repositories are ready");
  await capture(page, "finished");
  await page.setViewportSize({ width: 1440, height: 900 });
  const check = page
    .getByTestId("conversation-step")
    .filter({ has: page.getByRole("heading", { name: "Check the previews" }) });
  await check.getByText("1 action", { exact: true }).click();
  await expect(check.getByRole("button", { name: /Open What the agent saw/ })).toBeVisible();
  await check.getByText("Check both app previews", { exact: true }).click();
  await page.getByRole("button", { name: "Open preview for siftly-web · site" }).click();
  await expect(page.getByRole("radio", { name: /siftly-web · site, running/ })).toHaveAttribute("aria-checked", "true");
});

test("startup shows measured progress and flat history keeps descriptions", async ({ page }) => {
  await signIn(page, "Pawel");
  await fixture(page, { startup: true });
  const startup = page.getByRole("status", { name: "Starting your sandbox" });
  await expect(startup).toContainText("Machine created");
  await expect(startup).toContainText("2 s");
  await capture(page, "startup");
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page, { flat: true });
  await expect(page.getByTestId("conversation-step")).toHaveCount(0);
  await expect(page.getByText("Install the site dependencies", { exact: true })).toBeVisible();
  await writeFile(
    `${directory}/index.md`,
    `# Steps and previews, merged\n\nDeterministic mock browser fixtures using the authoritative agent-behaviour contract, two running repositories plus a stopped API repository.\n\nEach state has desktop (1440x900) and phone (390x844), in light and dark:\n\n${["in-progress", "finished", "preview-services", "telemetry", "allowed-host", "startup"].map((state) => `- ${state}: ` + ["desktop-light", "desktop-dark", "phone-light", "phone-dark"].map((suffix) => `[${suffix}](${state}-${suffix}.png)`).join(" · ")).join("\n")}\n\nAdditional phone views show the end of the chip row: [light](preview-services-scrolled-phone-light.png) · [dark](preview-services-scrolled-phone-dark.png).\n\nShort step messages appear once as wrapping summaries; longer messages retain their body without a derived subline. Startup labels and timings use stage/at/status receipts. Preview chips use registered display names, repositories, recommendations and live lifecycle status. Running now reads the structured services object, including empty repositories and missing keys. Network notices read knownHost labels and safety fields. The allowed-host captures show the revision-checked Undo action.\n`,
  );
});

test("stopped sibling services stay visible and unconfigured repositories do not trap arrow keys", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await fixture(page);
  await database(async (client) => {
    const {
      rows: [workspace],
    } = await client.query("select body from agent_workspaces where id=$1", [id]);
    workspace.body.terminals.find((service: Terminal) => service.id === "app-waitlist").status = "stopped";
    workspace.body.repos.push("unconfigured");
    await client.query("update agent_workspaces set body=$2 where id=$1", [id, workspace.body]);
  });
  await page.reload();
  const chips = page.getByRole("radiogroup", { name: "Preview services" });
  await expect(chips.getByRole("radio", { name: /with waitlist · not running/ })).toBeVisible();
  await page.getByRole("button", { name: "Open a service", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Start siftly-web · with waitlist" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await chips.getByRole("radio").last().focus();
  await page.keyboard.press("ArrowRight");
  await expect(chips.getByRole("radio", { name: /siftly-web · site, running/ })).toBeFocused();
  await page.getByRole("button", { name: "Open a service" }).click();
  await expect(page.getByRole("menuitemradio", { name: /unconfigured · not running/ })).toBeDisabled();
});

test("startup survives a restart and a failure remains readable", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await fixture(page, { startup: true });
  await database(async (client) => {
    const {
      rows: [workspace],
    } = await client.query("select * from agent_workspaces where id=$1", [id]);
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,6,'tool','Previous run command',$4)",
      [
        workspace.account_id,
        id,
        workspace.owner_user_id,
        tool("old-run", "read", "Read the earlier setup", "pwd").data,
      ],
    );
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,7,'system','Machine created',$4)",
      [
        workspace.account_id,
        id,
        workspace.owner_user_id,
        { startup: { stage: "machine_created", at, status: "completed" } },
      ],
    );
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,8,'system','Workspace could not reconnect',$4)",
      [
        workspace.account_id,
        id,
        workspace.owner_user_id,
        {
          startup: {
            stage: "agent_ready",
            at: new Date(Date.parse(at) + 6000).toISOString(),
            status: "failed",
          },
        },
      ],
    );
    await client.query(
      "update agent_workspaces set status='failed', body=jsonb_set(body,'{progress}',to_jsonb('Workspace could not reconnect. Start the workspace to try again.'::text)) where id=$1",
      [id],
    );
  });
  await page.reload();
  const startup = page.getByRole("status", { name: "Starting your sandbox" });
  await expect(startup).toContainText("Workspace could not reconnect. Start the workspace to try again.");
  await expect(startup).toContainText("6 s");
});
