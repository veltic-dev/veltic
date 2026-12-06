import { shots as captureShots } from "./helpers.ts";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { revealSettingsDetail, signIn } from "./helpers.ts";

const directory = "/tmp/veltic-ui/polish-pass/push-channels";
async function openNotifications(page: Page) {
  await page.goto("/settings/personal/notifications");
  await revealSettingsDetail(page);
  await expect(page.getByTestId("browser-push-channel")).toBeVisible();
}
async function scrollSettingsTo(page: Page, target: Locator) {
  await page.getByRole("dialog").evaluate((element) => {
    element.scrollTop = 0;
  });
  const content = page.getByRole("region", { name: "Settings content", exact: true });
  const targetBox = (await target.boundingBox())!;
  const contentBox = (await content.boundingBox())!;
  await content.evaluate(
    (element, delta) => {
      element.scrollTop += delta;
    },
    targetBox.y - contentBox.y - 40,
  );
}
async function shots(page: Page, name: string) {
  await captureShots(page, directory, name, { currentViewport: true });
}
for (const width of [1440, 390]) {
  test(`push and chat channel controls at ${width}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await context.grantPermissions(["notifications"]);
    await page.addInitScript(() => {
      const subscription = {
        endpoint: "https://fcm.googleapis.com/browser-test",
        keys: {
          p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
          auth: "BTBZMqHH6r4Tts7J_aSIgg",
        },
      };
      Object.defineProperty(PushManager.prototype, "getSubscription", { value: async () => null });
      Object.defineProperty(PushManager.prototype, "subscribe", {
        value: async () => ({ toJSON: () => subscription }),
      });
    });
    await signIn(page, "Pawel");
    const existing = await (await page.request.get("/v1/desk-notifications/channels")).json();
    for (const row of existing.filter((row: { kind: string }) =>
      ["web_push", "discord", "telegram", "slack_dm"].includes(row.kind),
    ))
      await page.request.post(`/v1/desk-notifications/channels/${row.id}/delete`, {
        headers: { "idempotency-key": randomUUID(), "if-match": String(row.revision) },
        data: {},
      });
    await openNotifications(page);
    await scrollSettingsTo(page, page.getByTestId("browser-push-channel"));
    await shots(page, "channels-top");
    const browser = page.getByTestId("browser-push-channel");
    await browser.getByRole("button", { name: "Turn on", exact: true }).click();
    await expect(browser.getByText("Notifications are on for this device.")).toBeVisible();
    await expect.poll(() => page.evaluate(() => Notification.permission)).toBe("granted");
    await browser.getByRole("button", { name: /^Send a test/ }).click();
    await expect(browser.getByText("Delivered")).toBeVisible();
    for (const [kind, label, credential] of [
      ["telegram", "Telegram", "12345:abcdefghijklmnopqrstuvwxyz123456"],
      ["discord", "Discord", "https://discord.com/api/webhooks/123/testSecretToken"],
      ["slack_dm", "Slack", "https://hooks.slack.com/services/T/B/testSecretToken"],
    ]) {
      const channel = page.getByTestId(`chat-channel-${kind}`);
      await channel.getByRole("button", { name: `Connect ${label}`, exact: true }).click();
      await channel
        .getByLabel(`${label} ${kind === "telegram" ? "bot token" : "webhook URL"}`, { exact: true })
        .fill(credential!);
      if (kind === "telegram") await channel.getByLabel("Chat ID (optional)").fill("123456");
      if (kind === "discord") {
        await channel
          .getByLabel("Discord scope", { exact: true })
          .selectOption({ label: "Lumen · Shared content only" });
        await channel.getByRole("checkbox", { name: "Include project, desk and title" }).check();
      }
      await scrollSettingsTo(
        page,
        channel.getByLabel(`${label} ${kind === "telegram" ? "bot token" : "webhook URL"}`, { exact: true }),
      );
      await shots(page, `connect-${kind}`);
      await channel.getByRole("button", { name: `Save ${label}`, exact: true }).click();
      await expect(channel.getByText(`${label} saved. Choose what to send below.`)).toBeVisible();
      await expect(channel.locator('input[type="password"]')).toHaveCount(0);
      await channel.getByRole("button", { name: `Send a test ${label}`, exact: true }).click();
      await expect(channel.getByText("Delivered")).toBeVisible();
      await scrollSettingsTo(page, channel);
      await shots(page, `saved-${kind}`);
      await expect(channel.getByRole("button", { name: `Add another ${label}`, exact: true })).toBeVisible();
      if (kind === "telegram") {
        await channel.getByRole("button", { name: "Replace Telegram bot token", exact: true }).click();
        await channel
          .getByLabel("Telegram bot token", { exact: true })
          .fill("12345:replacementabcdefghijklmnopqrstuvwxyz");
        await channel.getByRole("button", { name: "Cancel", exact: true }).last().click();
        await expect(channel.getByLabel("Telegram bot token", { exact: true })).toHaveCount(0);
        await channel.getByRole("button", { name: "Remove Telegram", exact: true }).click();
        await expect(channel.getByRole("button", { name: "Keep chat", exact: true })).toBeFocused();
        await shots(page, "remove-telegram");
        await channel.getByRole("button", { name: "Keep chat", exact: true }).click();
      }
    }
    const details = page.getByRole("switch", { name: "Hide details on the lock screen", exact: false });
    await expect(details).toBeChecked();
    await scrollSettingsTo(page, page.getByRole("group", { name: "Lock screen", exact: true }));
    await shots(page, "lock-screen");
    await scrollSettingsTo(page, page.getByRole("group", { name: "Quiet hours", exact: true }));
    await shots(page, "quiet-hours");
    const discordAnswer = page.getByRole("checkbox", { name: "Discord: An agent needs an answer", exact: true });
    await discordAnswer.check();
    await scrollSettingsTo(page, page.getByRole("group", { name: "Notify me when", exact: true }));
    await shots(page, "preferences-grid");
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.getByText("Changes saved", { exact: true })).toBeVisible();
    const preferences = await (await page.request.get("/v1/desk-notifications/preferences")).json();
    expect(preferences.kinds.answers.discord).toBe(true);
    expect(preferences.privatePreview).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const channels = await (await page.request.get("/v1/desk-notifications/channels")).json();
    expect(JSON.stringify(channels)).not.toContain("testSecretToken");
    expect(channels.find((channel: { kind: string }) => channel.kind === "discord")).toMatchObject({
      details: true,
      projectId: expect.any(String),
    });
    const me = await (await page.request.get("/v1/me")).json();
    const client = new pg.Client({ connectionString: DATABASE_URL });
    await client.connect();
    try {
      await client.query(
        "insert into deliveries (id, account_id, owner_user_id, channel_id, item_id, payload, status, attempts, last_error, completed_at) values ($1,$2,$3,$4,$5,$6,'failed',5,'Delivery failed after 24 hours.',now())",
        [
          randomUUID(),
          me.accountId,
          me.userId,
          channels.find((channel: { kind: string }) => channel.kind === "discord").id,
          randomUUID(),
          JSON.stringify({ deskName: "", product: "", title: "Retry test", severity: "p1", link: "/" }),
        ],
      );
    } finally {
      await client.end();
    }
    await page.reload();
    await revealSettingsDetail(page);
    const discord = page.getByTestId("chat-channel-discord");
    await expect(discord.getByText("Last delivery failed", { exact: false })).toBeVisible();
    await scrollSettingsTo(page, discord);
    await shots(page, "delivery-failed");
    await discord.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(discord.getByText("Last delivery failed", { exact: false })).toHaveCount(0);
    await browser.getByRole("button", { name: /^Remove Browser/ }).click();
    await expect(browser.getByRole("button", { name: "Keep browser", exact: true })).toBeFocused();
    await browser.getByRole("button", { name: "Keep browser", exact: true }).click();
    await expect(browser.getByRole("strong").filter({ hasText: "Browser · Chrome" })).toBeVisible();
    await browser.getByRole("button", { name: /^Remove Browser/ }).click();
    await browser.getByRole("button", { name: "Remove browser", exact: true }).click();
    await expect(browser.getByRole("strong").filter({ hasText: "Browser · Chrome" })).toHaveCount(0);
    // Another member never sees this person's browser subscriptions or bot configuration.
    await signIn(page, "Sarah");
    await openNotifications(page);
    await expect(page.getByTestId("chat-channel-telegram").getByText("Saved", { exact: false })).toHaveCount(0);
  });
}

test("iPhone Safari explains Home Screen installation", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
  });
  const page = await context.newPage();
  await signIn(page, "Pawel");
  await openNotifications(page);
  await expect(
    page.getByText(
      "On iPhone, add Veltic to your Home Screen first (Share → Add to Home Screen), then turn on notifications there.",
    ),
  ).toBeVisible();
  await expect(
    page.getByTestId("browser-push-channel").getByRole("button", { name: "Turn on", exact: true }),
  ).toBeDisabled();
  await scrollSettingsTo(page, page.getByTestId("browser-push-channel"));
  await shots(page, "iphone-home-screen");
  await context.close();
});
