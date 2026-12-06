import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import pg from "pg";
import { DATABASE, DATABASE_URL } from "./env.ts";
import { signIn, workspaceId, revealSettingsDetail } from "./helpers.ts";

const screenshots = "/tmp/veltic-ui/ui-secrets";
const ids: string[] = [];
const savedSecrets: string[] = [];

async function database<T>(run: (client: pg.Client) => Promise<T>) {
  if (!DATABASE.startsWith("veltic_e2e_")) throw new Error("Secrets UI tests require the isolated browser database");
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function secret(page: Page, projectId: string, name: string, mode: "app" | "brokered", hosts: string[] = []) {
  const response = await page.request.post("/v1/secrets/set", {
    data: { scope: "personal", projectId, name, value: "ui-agent-value-example-0123456789", mode, hosts },
    headers: { "idempotency-key": randomUUID() },
  });
  expect(response.ok()).toBe(true);
  const metadata = await response.json();
  savedSecrets.push(metadata.id);
  return metadata;
}

async function fixture(page: Page, requestedName = "UI_RESEND_API_KEY") {
  const seedId = await workspaceId(page, "email-signin");
  const id = randomUUID();
  ids.push(id);
  const row = await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    const body = {
      ...seed.body,
      product: undefined,
      answered: {},
      question: `Add ${requestedName}`,
      progress: "Waiting for your answer",
      live: { turn: "idle", steps: 0, secretsBrokerUnavailable: true },
    };
    body.files = { ...body.files };
    body.files[body.repos[0]] = {
      ...body.files[body.repos[0]],
      "src/secret-example.ts": "const hidden = '[secret:SESSION_SECRET]';",
    };
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,task_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,$6,'Secure email setup','waiting',$7,$8)",
      [id, seed.account_id, seed.project_id, seed.owner_user_id, seed.task_id, `ui-secret-${id}`, seed.model, body],
    );
    const events = [
      { seq: 1, kind: "agent", text: "The saved SESSION_SECRET is [secret:SESSION_SECRET].", data: {} },
      {
        seq: 2,
        kind: "system",
        text: "Tool output: [secret:SESSION_SECRET]",
        data: { title: "Checked secret configuration" },
      },
      {
        seq: 3,
        kind: "question",
        text: `Add ${requestedName}: I need a Resend key to send the sign-in email.`,
        data: {
          kind: "secret",
          secret: {
            name: requestedName,
            why: "I need a Resend key to send the sign-in email.",
            hosts: ["api.resend.com"],
          },
          questionId: `${id}:3`,
          options: [],
        },
      },
    ];
    for (const event of events)
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,$4,$5,$6,$7)",
        [seed.account_id, id, seed.owner_user_id, event.seq, event.kind, event.text, event.data],
      );
    return seed;
  });
  return { id, projectId: row.project_id as string };
}

async function shots(page: Page, name: string, target?: Locator) {
  await mkdir(screenshots, { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [size, width, height] of [
      ["desktop", 1440, 900],
      ["phone", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      if (width < 760 && await page.getByRole("navigation", { name: "Settings sections" }).isVisible())
        await revealSettingsDetail(page);
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      if (target && (await page.getByRole("button", { name: "Close keys", exact: true }).isVisible())) {
        await page.getByRole("button", { name: "Close keys", exact: true }).click();
        await page.getByRole("tab", { name: "Chat", exact: true }).click();
      }
      if (target)
        await target.evaluate((element) => {
          let parent = element.parentElement;
          while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
          if (parent) parent.scrollTop += element.getBoundingClientRect().top - parent.getBoundingClientRect().top - 16;
        });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ animations: "disabled", path: `${screenshots}/${name}-${size}-${theme}.png` });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.afterEach(async () => {
  await database(async (client) => {
    for (const id of ids.splice(0)) await client.query("delete from agent_workspaces where id=$1", [id]);
    for (const id of savedSecrets.splice(0)) await client.query("delete from secrets where id=$1", [id]);
  });
});

test("secure secret questions, Needs you, hidden values and composer handoff", async ({ page }) => {
  await signIn(page, "Pawel");
  const fixtureData = await fixture(page);
  await page.goto("/");
  const row = page
    .getByRole("region", { name: "Needs your attention" })
    .getByText("Lumen needs 1 key", { exact: true });
  await expect(row).toBeVisible();
  await shots(page, "secret-needs-you", page.getByRole("region", { name: "Needs your attention" }));
  await page
    .getByRole("region", { name: "Needs your attention" })
    .getByRole("link", { name: /^Open keys.*Lumen/ })
    .click();
  const value = page.getByLabel("Value for UI_RESEND_API_KEY");
  await expect(value).toBeVisible();
  await expect(value).toHaveAttribute("type", "password");
  await expect(page.getByPlaceholder("Message Secure email setup…")).toBeVisible();
  await expect(
    page.getByText("Use the Keys panel for this key."),
  ).toBeVisible();
  await expect(page.getByTitle("Value hidden").first()).toBeVisible();
  await shots(page, "secret-question");
  const syntheticKey = ["sk", "live", "uiSecretGuardExample12345"].join("_");
  const composer = page.getByRole("textbox", { name: "Message Secure email setup" });
  await composer.fill(syntheticKey);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.getByText("This looks like a key. Messages are kept in the transcript.")).toBeVisible();
  await shots(page, "secret-composer-guard");
  await page.getByRole("button", { name: "Add as a secret", exact: true }).click();
  await expect(composer).toHaveValue("");
  await expect(page.getByRole("dialog").getByLabel("Value", { exact: true })).toHaveValue(
    syntheticKey,
  );
  await expect(page).not.toHaveURL(/sk_live/);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await value.fill("re_ui_secret_question_example_0123456789");
  await page.getByRole("checkbox", { name: "Allow api.resend.com for UI_RESEND_API_KEY", exact: true }).check();
  await page.getByRole("button", { name: "Save keys", exact: true }).click();
  await expect(page.getByLabel("Keys request from Secure email setup")).toContainText("Added 1 key");
  await expect(page.getByLabel("Secure email setup conversation")).not.toContainText(
    "re_ui_secret_question_example_0123456789",
  );
  await expect(value).toHaveCount(0);
  const list = await page.request.get(`/v1/secrets?projectId=${fixtureData.projectId}`);
  const created = (await list.json()).find((item: { name: string }) => item.name === "UI_RESEND_API_KEY");
  savedSecrets.push(created.id);
});

test("Not now keeps values out of the transcript and closes the secure question", async ({ page }) => {
  await signIn(page, "Pawel");
  const { id } = await fixture(page, "UI_OPTIONAL_KEY");
  await page.goto(`/agents/${id}`);
  await page.getByLabel("Value for UI_OPTIONAL_KEY").fill("unused-private-example-value");
  await page.getByRole("button", { name: "Skip for now", exact: true }).click();
  await expect(page.getByLabel("Keys request from Secure email setup")).toContainText("1 key skipped");
  await expect(page.getByLabel("Secure email setup conversation")).not.toContainText("unused-private-example-value");
});

test("Runtime shows precedence, secret hosts and a restore notice, with blocked-request repair", async ({ page }) => {
  await signIn(page, "Pawel");
  const { id, projectId } = await fixture(page, "UI_RUNTIME_REQUEST");
  const metadata = await secret(page, projectId, "UI_AGENT_STRIPE_KEY", "brokered", ["api.stripe.com"]);
  await database(async (client) => {
    const {
      rows: [row],
    } = await client.query("select * from agent_workspaces where id=$1", [id]);
    await client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,4,'system','Blocked request',$4)",
      [
        row.account_id,
        id,
        row.owner_user_id,
        {
          secretBlocked: { secretId: metadata.id, name: metadata.name, hosts: metadata.hosts, host: "api.example.com" },
        },
      ],
    );
  });
  await page.goto(`/settings/agent/runtime?id=${id}`);
  const runtime = page.getByRole("region", { name: "Secrets", exact: true });
  await expect(runtime).toContainText("What Secure email setup gets after precedence. Values never show here.");
  await expect(runtime).toContainText("Restore the workspace into a new sandbox");
  await expect(runtime).toContainText("UI_AGENT_STRIPE_KEY");
  await expect(page.getByText("for UI_AGENT_STRIPE_KEY", { exact: true })).toBeVisible();
  await shots(page, "secret-agent-runtime", runtime);
  await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();
  await page.goto(`/agents/${id}`);
  const blocked = page.getByRole("group", { name: "Blocked stand-in for UI_AGENT_STRIPE_KEY" });
  await expect(blocked).toContainText("It's sent only to api.stripe.com.");
  await shots(page, "secret-blocked-request", blocked);
  await blocked.getByRole("button", { name: "Send it to api.example.com too" }).click();
  await expect(page.getByRole("dialog")).toContainText("api.example.com");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await page.goto(`/agents/${id}`);
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "src/secret-example.ts contains the value of SESSION_SECRET. Remove it, then share again.",
  );
  await expect(page.getByRole("dialog").getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
  await shots(page, "secret-share-refusal");
  await page.getByRole("dialog").getByRole("button", { name: "Open file", exact: true }).click();
  await expect(page.getByRole("region", { name: "Change diff" }).getByTitle("Value hidden")).toBeVisible();
});
