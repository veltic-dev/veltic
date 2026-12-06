import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { LiveState } from "@veltic/shared";
import pg from "pg";
import { DATABASE, DATABASE_URL } from "./env.ts";
import { revealSettingsDetail, signIn, workspaceId } from "./helpers.ts";

const screenshots = "/tmp/veltic-ui/model-resilience";
const setting = "When Veltic AI is degraded, continue on a backup model";
const deploymentNotice = "DeepSeek's main endpoint is slow; continuing on a pinned deployment of the same model.";
const backupNotice = "DeepSeek's main endpoint is slow; continuing on GLM-5.3 Flash, as your organization allows.";
const created: string[] = [];

async function database<T>(run: (client: pg.Client) => Promise<T>) {
  if (!DATABASE.startsWith("veltic_e2e_"))
    throw new Error("Model resilience tests require the isolated browser database");
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function fixture(page: Page, startedAt: number) {
  const seedId = await workspaceId(page, "email-signin");
  const id = randomUUID();
  created.push(id);
  await database(async (client) => {
    const {
      rows: [seed],
    } = await client.query("select * from agent_workspaces where id=$1", [seedId]);
    await client.query(
      "insert into agent_workspaces (id,account_id,project_id,owner_user_id,slug,name,status,model,body) values ($1,$2,$3,$4,$5,'Set up the app','running','DeepSeek V4.1 Flash',$6)",
      [
        id,
        seed.account_id,
        seed.project_id,
        seed.owner_user_id,
        `model-resilience-${id}`,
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
          progress: "Read siftly/AGENTS.md",
          live: {
            turn: "pending",
            steps: 1,
            modelCall: {
              id: "model-call-1",
              startedAt,
              model: "DeepSeek V4.1 Flash",
              provider: "Fireworks",
              phase: "waiting",
            },
          },
        },
      ],
    );
    for (const [index, event] of [
      { kind: "user", text: "Read the repository and get the app running." },
      { kind: "agent", text: "I've read the repository instructions. I'll check its setup and start the app." },
    ].entries())
      await client.query(
        "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) values ($1,$2,$3,$4,$5,$6,'{}')",
        [seed.account_id, id, seed.owner_user_id, index + 1, event.kind, event.text],
      );
  });
  return id;
}

async function setCall(id: string, patch: Partial<NonNullable<LiveState["modelCall"]>>) {
  await database((client) =>
    client.query(
      "update agent_workspaces set body=jsonb_set(body,'{live,modelCall}',body->'live'->'modelCall' || $2::jsonb),updated_at=now() where id=$1",
      [id, JSON.stringify(patch)],
    ),
  );
}

async function notice(id: string, text: string, seq: number) {
  await database((client) =>
    client.query(
      "insert into agent_events (account_id,workspace_id,owner_user_id,seq,kind,text,data) select account_id,id,owner_user_id,$2,'system',$3,'{\"modelFallback\":true,\"veltic\":true}' from agent_workspaces where id=$1",
      [id, seq, text],
    ),
  );
}

async function shots(page: Page, name: string, settings = false) {
  await mkdir(screenshots, { recursive: true });
  for (const theme of ["light", "dark"])
    for (const [size, width, height] of [
      ["desktop", 1440, 900],
      ["phone", 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      if (!settings) {
        await page.clock.runFor(100);
        await expect(page.getByRole("textbox", { name: "Message Set up the app" })).toBeInViewport();
      }
      if (settings) {
        await revealSettingsDetail(page);
        await page.getByRole("switch", { name: setting, exact: true }).scrollIntoViewIfNeeded();
      }
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ animations: "disabled", path: `${screenshots}/${name}-${size}-${theme}.png` });
    }
}

test.afterEach(async () => {
  for (const id of created.splice(0))
    await database((client) => client.query("delete from agent_workspaces where id=$1", [id]));
});

test("only an owner opts into the chosen backup model and its displayed price", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto("/settings/organization/models");
  const dialog = page.getByRole("dialog").first();
  const enabled = dialog.getByRole("switch", { name: setting, exact: true });
  const picker = dialog.getByRole("button", { name: /^Backup model / });
  await expect(enabled).not.toBeChecked();
  await expect(picker).toBeDisabled();
  await enabled.check();
  try {
    await picker.click();
    const choices = page.getByRole("dialog", { name: "Choose a model" });
    await expect(choices.getByRole("option")).toHaveCount(3);
    await expect(choices.getByRole("option", { name: /GLM-5.3 Flash/ })).toContainText("$0.15 · $0.50");
    await choices.getByRole("combobox", { name: "Search models" }).fill("Qwen");
    await choices.getByRole("option", { name: /Qwen3.8 Max/ }).click();
    await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(dialog).toContainText("Changes saved");
    await page.reload();
    await expect(enabled).toBeChecked();
    await expect(picker).toContainText("Qwen3.8 Max");
    await shots(page, "backup-settings", true);
  } finally {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/settings/organization/models");
    await picker.click();
    await page
      .getByRole("dialog", { name: "Choose a model" })
      .getByRole("option", { name: /GLM-5.3 Flash/ })
      .click();
    await enabled.uncheck();
    await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(dialog).toContainText("Changes saved");
  }
});

test("members inspect backup policy read-only on a phone", async ({ page }) => {
  await signIn(page, "Sarah");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings/organization/models");
  await revealSettingsDetail(page);
  await expect(page.getByRole("switch", { name: setting, exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: /^Backup model / })).toBeDisabled();
  await expect(page.getByRole("dialog")).toContainText("Only the organization owner can change the backup model.");
  await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
  await shots(page, "backup-settings-readonly", true);
});

test("the live waiting counter replaces stale tool work, names slow calls and exposes retries", async ({ page }) => {
  await signIn(page, "Pawel");
  const now = Date.now();
  const id = await fixture(page, now - 32_000);
  await page.clock.install({ time: now });
  await page.clock.setFixedTime(now);
  await page.goto(`/agents/${id}`);
  const status = page.getByRole("status", { name: "Current work" });
  await expect(status).toContainText("Waiting for DeepSeek V4.1 Flash · 32 s");
  await expect(status).not.toContainText("Read siftly/AGENTS.md");
  await expect(page.getByText("Waiting for model", { exact: true })).toBeVisible();
  await page.clock.setFixedTime(now + 1000);
  await page.clock.runFor(1000);
  await expect(status).toContainText("Waiting for DeepSeek V4.1 Flash · 33 s");
  await page.clock.setFixedTime(now + 13_000);
  await page.clock.runFor(12_000);
  await expect(status).toContainText("45 s · slow response from Fireworks");
  await page.clock.setSystemTime(now + 13_000);
  await shots(page, "waiting-status");
  await setCall(id, { phase: "retrying", attempt: 1 });
  await expect(status).toContainText("Retrying the model call (1 of 1)");
  await setCall(id, { phase: "unavailable" });
  await expect(status).toContainText("Waiting for DeepSeek V4.1 Flash · Fireworks is unavailable");
  await setCall(id, {
    phase: "waiting",
    deployment: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
    startedAt: now,
  });
  await notice(id, deploymentNotice, 3);
  const conversation = page.getByRole("log", { name: "Set up the app conversation" });
  await expect(conversation.getByText(deploymentNotice, { exact: true })).toHaveCount(1);
  await shots(page, "deployment-fallback-notice");
  await setCall(id, { model: "GLM-5.3 Flash", deployment: "accounts/fireworks/models/glm-5p3-flash" });
  await notice(id, backupNotice, 4);
  await expect(status).toContainText("Waiting for GLM-5.3 Flash");
  await expect(conversation.getByText(backupNotice, { exact: true })).toHaveCount(1);
  await shots(page, "backup-model-notice");
  await page.reload();
  await expect(conversation.getByText(deploymentNotice, { exact: true })).toHaveCount(1);
  await expect(conversation.getByText(backupNotice, { exact: true })).toHaveCount(1);
  await writeFile(
    `${screenshots}/index.md`,
    [
      "# Model resilience",
      "",
      "Seeded mock-mode app screenshots. No provider calls.",
      "",
      "Desktop: 1440x900. Phone: 390x844.",
      "",
      "| Surface | Desktop light | Desktop dark | Phone light | Phone dark |",
      "| --- | --- | --- | --- | --- |",
      ...[
        ["backup-settings", "Owner's backup setting and catalog prices"],
        ["backup-settings-readonly", "Member's read-only backup setting"],
        ["waiting-status", "Model wait counter and slow provider text"],
        ["deployment-fallback-notice", "Same-model deployment fallback notice"],
        ["backup-model-notice", "Organization-authorized backup-model notice"],
      ].map(
        ([name, label]) =>
          `| ${label} | ${["desktop-light", "desktop-dark", "phone-light", "phone-dark"]
            .map((variant) => `[Open](${name}-${variant}.png)`)
            .join(" | ")} |`,
      ),
      "",
    ].join("\n"),
  );
});
