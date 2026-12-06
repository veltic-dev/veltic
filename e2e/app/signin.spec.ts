import { expect, test } from "@playwright/test";
import pg from "pg";
import { DATABASE_URL, WEB } from "./env.ts";

test("a new email creates its own organization and opens New project", async ({ page }) => {
  const address = `signup-${crypto.randomUUID()}@example.com`;
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Email me a link or code" }).click();
  await page.getByRole("textbox", { name: "Email", exact: true }).fill(address);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Digit 1", exact: true })).toBeVisible();
  const database = new pg.Client({ connectionString: DATABASE_URL });
  await database.connect();
  let code: string;
  try {
    const messages = await database.query<{ text: string }>(
      'select text from email_outbox where "to" = $1 and invitation_id is null order by created_at desc limit 1',
      [address],
    );
    code = messages.rows[0]!.text.match(/enter code (\d{6})/)![1]!;
  } finally {
    await database.end();
  }
  await page.getByRole("textbox", { name: "Digit 1", exact: true }).pressSequentially(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "New project", exact: true })).toBeVisible();
  const me = await page.request.get("/v1/me");
  expect(await me.json()).toMatchObject({ email: address, role: "owner" });
  expect(await (await page.request.get("/v1/projects")).json()).toEqual([]);
});

test("signs in with a six-digit code from the private development outbox", async ({ page, request }) => {
  const signed = await request.post("/api/auth/sign-in/email", {
    headers: { origin: WEB },
    data: { email: "pawel@example.com", password: "veltic-dev-password" },
  });
  expect(signed.ok()).toBe(true);
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Email me a link or code" }).click();
  await page.getByRole("textbox", { name: "Email", exact: true }).fill("pawel@example.com");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Digit 1", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email", exact: true })).toHaveCount(0);
  await expect(page.getByRole("main")).toContainText("Sent to pawel@example.com");
  await expect(page.getByRole("button", { name: /^Resend in / })).toBeDisabled();
  const outbox = await request.get("/api/dev/outbox");
  expect(outbox.ok()).toBe(true);
  const messages: Array<{ subject: string; text: string }> = await outbox.json();
  const email = messages.find((m) => m.subject === "Sign in to Veltic")!;
  expect(email).toBeDefined();
  const code = email.text.match(/enter code (\d{6})/)![1]!;
  await page.getByRole("textbox", { name: "Digit 1", exact: true }).pressSequentially(code);
  await expect(page.getByRole("textbox", { name: "Digit 6", exact: true })).toBeFocused();
  for (const [index, digit] of [...code].entries())
    await expect(page.getByRole("textbox", { name: `Digit ${index + 1}`, exact: true })).toHaveValue(digit);
  const pastedCode = code === "123456" ? "654321" : "123456";
  const paste = async (value: string) =>
    page.getByRole("textbox", { name: "Digit 1", exact: true }).evaluate((element, pastedValue) => {
      const clipboard = new DataTransfer();
      clipboard.setData("text", pastedValue);
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
    }, value);
  await paste(pastedCode);
  await expect(page.getByRole("alert")).toContainText("invalid or expired");
  for (const [index, digit] of [...pastedCode].entries())
    await expect(page.getByRole("textbox", { name: `Digit ${index + 1}`, exact: true })).toHaveValue(digit);
  await paste(code);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  const me = await page.request.get("/v1/me");
  expect((await me.json()).email).toBe("pawel@example.com");
});

test("opens an email link and confirms sign-in on the existing screen", async ({ page, request }) => {
  const signed = await request.post("/api/auth/sign-in/email", {
    headers: { origin: WEB },
    data: { email: "sarah@example.com", password: "veltic-dev-password" },
  });
  expect(signed.ok()).toBe(true);
  expect(
    (
      await request.post("/v1/auth/passwordless/request", {
        headers: { origin: WEB },
        data: { email: "sarah@example.com", idempotencyKey: crypto.randomUUID() },
      })
    ).ok(),
  ).toBe(true);
  const messages: Array<{ subject: string; text: string }> = await (await request.get("/api/dev/outbox")).json();
  const email = messages.find((m) => m.subject === "Sign in to Veltic")!;
  await page.goto("/sign-in");
  // A link arriving in an already open tab must replace the current sign-in state.
  await page.getByRole("button", { name: "Email me a link or code" }).click();
  await page.getByRole("textbox", { name: "Email", exact: true }).fill(`waiting-${crypto.randomUUID()}@example.com`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Digit 1", exact: true })).toBeVisible();
  await page.goto(email.text.split("\n")[1]!);
  await expect(page).toHaveURL(`${WEB}/sign-in`);
  await expect(page.getByRole("main")).toContainText("Continue to sign in with your email link.");
  await expect(page.getByRole("textbox", { name: "Digit 1", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("main")).toContainText("Continue to sign in with your email link.");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect((await (await page.request.get("/v1/me")).json()).email).toBe("sarah@example.com");
  expect(await page.evaluate(() => sessionStorage.getItem("veltic.signin-token"))).toBeNull();
  await page.goto(`${WEB}/sign-in#token=${"invalid-token-".repeat(4)}`);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("invalid or expired");
  expect(await page.evaluate(() => sessionStorage.getItem("veltic.signin-token"))).toBeNull();
  await page.getByRole("button", { name: "Request a new email" }).click();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Email", exact: true })).toBeVisible();
});

test("the sent address is read-only copy and Change returns to the email step", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Email me a link or code" }).click();
  await page.getByRole("textbox", { name: "Email", exact: true }).fill("change-address@example.com");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("main")).toContainText("Sent to change-address@example.com");
  await expect(page.getByRole("textbox", { name: "Email", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Email", exact: true })).toHaveValue("change-address@example.com");
  await expect(page.getByRole("textbox", { name: "Digit 1", exact: true })).toHaveCount(0);
});

test("a failed email link is cleared before reloading the sign-in screen", async ({ page }) => {
  await page.goto(`/sign-in#token=${"invalid-token-".repeat(4)}`);
  await expect(page.getByRole("main")).toContainText("Continue to sign in with your email link.");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("invalid or expired");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Email", exact: true })).toBeVisible();
});
