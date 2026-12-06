import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { WEB } from "./env.ts";
import { signIn, workspaceId } from "./helpers.ts";

test("device approval requires a fresh trusted gesture and refuses to run in a frame", async ({ page }) => {
  await signIn(page, "Pawel");
  const response = await page.request.post("/api/auth/device/code", {
    data: { client_id: "veltic-ios" },
    headers: { origin: WEB },
  });
  expect(response.ok()).toBe(true);
  const { user_code } = await response.json();
  await page.goto(`/device?user_code=${user_code}`);
  await page.getByRole("checkbox", { name: "My iPhone shows this code." }).check();
  let approvals = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/device/approve") approvals++;
  });
  await page
    .locator("form")
    .evaluate((form) => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await expect(page.getByRole("alert")).toHaveText("Press Approve yourself to confirm this sign-in.");
  expect(approvals).toBe(0);
  await page.route("**/device?*framed-security=1", async (route) => {
    const fetched = await route.fetch();
    const headers = { ...fetched.headers() };
    delete headers["x-frame-options"];
    delete headers["content-security-policy"];
    await route.fulfill({ response: fetched, headers });
  });
  await page.evaluate((code) => {
    const iframe = document.createElement("iframe");
    iframe.title = "Framed approval";
    iframe.src = `/device?user_code=${code}&framed-security=1`;
    document.body.append(iframe);
  }, user_code);
  const frame = page.frameLocator('iframe[title="Framed approval"]');
  await expect(frame.getByRole("alert")).toHaveText("Open this page directly in Veltic to approve a sign-in.");
  await frame.getByRole("checkbox", { name: "My iPhone shows this code." }).check();
  await frame.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(frame.getByRole("alert")).toHaveText("Open this page directly in Veltic to approve a sign-in.");
  expect(approvals).toBe(0);
  await page.locator('iframe[title="Framed approval"]').evaluate((element) => element.remove());
  await mkdir("/tmp/veltic-ui/launch-security", { recursive: true });
  await page.screenshot({ path: "/tmp/veltic-ui/launch-security/device-gesture.png" });
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your iPhone is signed in" })).toBeVisible();
  expect(approvals).toBe(1);
});

test("the desktop preview permits app features while blocking top navigation", async ({ page }) => {
  await signIn(page, "Pawel");
  const workspace = await workspaceId(page, "email-signin");
  await page.goto(`/agents/${workspace}`);
  const preview = page.locator("iframe[title$='live preview']");
  await expect(preview).toBeVisible();
  const capabilities = (await preview.getAttribute("sandbox"))!.split(" ");
  expect(capabilities.sort()).toEqual(["allow-forms", "allow-popups", "allow-same-origin", "allow-scripts"]);
  const frame = await (await preview.elementHandle())!.contentFrame();
  expect(frame).not.toBeNull();
  const blocked = await frame!.evaluate(() => {
    try {
      window.top!.location.href = "https://attacker.invalid/";
      return false;
    } catch {
      return true;
    }
  });
  expect(blocked).toBe(true);
  expect(page.url()).toContain(`/agents/${workspace}`);
});
