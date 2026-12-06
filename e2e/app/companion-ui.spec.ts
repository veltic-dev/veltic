import { expect, test } from "@playwright/test";
import { signIn, workspaceId } from "./helpers.ts";

test("custom spending limits validate and persist decimal values", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await workspaceId(page, "mobile-reader");
  await page.goto(`/agents/${id}`);
  await page.getByRole("button", { name: /^Usage \$/ }).click();
  const usage = page.getByRole("dialog", { name: "Usage and spending limit" });
  await usage.getByRole("combobox", { name: "Spending limit", exact: true }).selectOption("custom");
  const amount = usage.getByRole("spinbutton", { name: "Custom spending limit" });
  await amount.fill("0");
  expect(await amount.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(false);
  await amount.fill("1001");
  expect(await amount.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(false);
  await amount.fill("");
  await amount.pressSequentially("12.34");
  await expect(amount).toHaveValue("12.34");
  expect(await amount.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(true);
  await page.screenshot({ path: "/tmp/companion-custom-limit-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await amount.scrollIntoViewIfNeeded();
  await expect(amount).toBeInViewport();
  await page.screenshot({ path: "/tmp/companion-custom-limit-phone.png", animations: "disabled" });
  await usage.getByRole("button", { name: "Update limit" }).click();
  await expect(page.getByTestId("notification")).toContainText("$12.34");
  const saved = await page.evaluate(
    async (workspace) => (await (await fetch(`/v1/workspaces/${workspace}`)).json()).body.usage.limit,
    id,
  );
  expect(saved).toBe(12.34);
});

test("Done hides Pause and model failures keep raw JSON in their disclosure", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await workspaceId(page, "mobile-reader");
  const raw = 'Veltic: the model call failed (403 {"type":"error","error":{"message":"This model is unavailable"}}).';
  await page.route("**/trpc/**", async (route) => {
    const response = await route.fetch();
    const result = await response.json();
    const url = new URL(route.request().url());
    const inputs = JSON.parse(url.searchParams.get("input") ?? "{}");
    const names = url.pathname.split("/trpc/")[1]!.split(",");
    for (const [index, name] of names.entries()) {
      if (name === "agents.get" && result[index]?.result?.data?.id === id) result[index].result.data.status = "done";
      if (name === "agents.events" && (inputs[index]?.after ?? 0) < 100_000) {
        result[index].result.data.push({
          seq: 100_000,
          workspaceId: id,
          kind: "system",
          text: raw,
          data: {},
          createdAt: new Date().toISOString(),
        });
      }
    }
    await route.fulfill({ response, body: JSON.stringify(result) });
  });
  await page.goto(`/agents/${id}`);
  await expect(page.getByRole("button", { name: "Pause agent", exact: true })).toHaveCount(0);
  const sentence = page.getByText("The model provider refused the request: This model is unavailable.", {
    exact: true,
  });
  await expect(sentence).toBeVisible();
  const detail = page.getByText(raw, { exact: true });
  await expect(detail).toBeHidden();
  await sentence.click();
  await expect(detail).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});
