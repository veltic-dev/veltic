import { expect, test, type Page } from "@playwright/test";
import { projectId, signIn } from "./helpers.ts";

/* The server remains in mock mode. Only the browser's execution-mode response changes,
   and a launch stops at the transport boundary before it could start a real model. */
async function livePicker(page: Page) {
  const writes: string[] = [];
  const launches: Array<{ source: string; model: string }> = [];
  await page.route("**/trpc/**", async (route) => {
    const request = route.request();
    const names = new URL(request.url()).pathname.split("/trpc/")[1]!.split(",");
    if (request.method() === "POST") {
      const input = request.postDataJSON();
      for (const [index, name] of names.entries()) {
        const args = input[String(index)] ?? input;
        if (name !== "account.updatePrefs" || Object.hasOwn(args.patch ?? {}, "aiConnections")) writes.push(name);
      }
      if (names.includes("agents.start")) {
        launches.push(input["0"] ?? input);
        return route.fulfill({
          status: 400,
          json: [
            {
              error: {
                message: "Live CLI launch reached the test runner.",
                code: -32600,
                data: { code: "BAD_REQUEST", httpStatus: 400, path: "agents.start" },
              },
            },
          ],
        });
      }
    }
    const response = await route.fetch();
    const body = await response.json();
    const values = Array.isArray(body) ? body : [body];
    for (const [index, name] of names.entries()) {
      const me = values[index]?.result?.data;
      if (name !== "account.me" || !me) continue;
      me.runtime = { ...me.runtime, mode: "live", codingTools: ["claude", "codex", "grok", "muse"] };
      me.prefs.aiConnections = {};
      me.prefs.aiDefault = null;
    }
    await route.fulfill({ response, json: Array.isArray(body) ? values : values[0] });
  });
  return { writes, launches };
}

test("live subscription choices explain first-run sign-in without recording a connection", async ({ page }) => {
  await signIn(page, "Pawel");
  const { writes } = await livePicker(page);
  await page.goto("/settings/personal/subscriptions");
  const settings = page.getByRole("dialog");
  const codex = settings.getByRole("listitem").filter({ hasText: "Runs in Codex" });
  await expect(codex).toContainText("Sign in on first run");
  await codex.getByRole("button", { name: "Sign-in details for Codex" }).click();
  await expect(page.getByRole("dialog")).toContainText("follow the instructions in the conversation");
  await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();
  await settings.getByRole("button", { name: /^Default model for new agents / }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker.getByRole("combobox", { name: "Search models" }).fill("Codex");
  const option = picker.getByRole("option", { name: /Codex/ }).first();
  await expect(option).toContainText("Sign in on first run");
  await option.click();
  await expect(settings.getByRole("button", { name: /^Default model for new agents / })).toContainText(
    "sign in on first run",
  );

  await page.goto("/");
  await page.getByRole("button", { name: "New project" }).click();
  const project = page.getByRole("dialog", { name: "New project" });
  await project.getByRole("button", { name: "Change", exact: true }).click();
  await project.getByRole("button", { name: /^Model / }).click();
  await picker.getByRole("combobox", { name: "Search models" }).fill("Codex");
  await expect(picker.getByRole("option", { name: /Codex/ }).first()).toContainText("Sign in on first run");
  await picker.getByRole("option", { name: /Codex/ }).first().click();
  await expect(project).toContainText("Sign in on first run.");
  expect(writes).toEqual([]);
});

test("Start agent sends an unconnected live CLI launch and never simulates sign-in", async ({ page }) => {
  await signIn(page, "Pawel");
  const id = await projectId(page, "lumen");
  const { writes, launches } = await livePicker(page);
  await page.goto(`/projects/${id}/agents`);
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const start = page.getByRole("dialog", { name: "Start an agent" });
  await start.getByLabel("Name", { exact: true }).fill("Live CLI sign-in");
  await start.getByLabel("What should it work on?").fill("Explain the repository layout.");
  await start.getByRole("button", { name: /^Model / }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker.getByRole("combobox", { name: "Search models" }).fill("Copilot");
  await picker.getByRole("button", { name: /Connect .*Copilot/ }).click();
  await expect(page.getByTestId("notification")).toContainText("sign-in is not available in this installation yet");
  await picker.getByRole("combobox", { name: "Search models" }).fill("Codex");
  const option = picker.getByRole("option", { name: /Codex/ }).first();
  await expect(option).toContainText("Sign in on first run");
  await page.screenshot({ path: test.info().outputPath("live-cli-picker-1440.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(option).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("live-cli-picker-390.png") });
  await page.setViewportSize({ width: 1440, height: 900 });
  await option.click();
  await expect(start).toContainText("Sign in on first run.");
  await start.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("Live CLI launch reached the test runner.");
  expect(launches).toHaveLength(1);
  expect(launches[0]?.source).toBe("codex");
  expect(writes).toEqual(["agents.start"]);
});
