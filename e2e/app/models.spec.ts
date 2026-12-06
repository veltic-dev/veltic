import { expect, test } from "@playwright/test";
import { projectId, signIn } from "./helpers.ts";

test("live choices identify the actual model and offer Codex's workspace sign-in", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.route(
    (url) => url.pathname.startsWith("/trpc/") && url.pathname.includes("account.me"),
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const entry of Array.isArray(body) ? body : [body]) {
        const me = entry.result?.data;
        if (me?.userId && me?.prefs)
          me.runtime = {
            mode: "live",
            codingTools: ["claude", "codex", "grok", "muse"],
            model: "DeepSeek V4.1 Flash",
            inputPrice: 0.3,
            outputPrice: 1.2,
            // The operator's Fireworks key serves Veltic AI; without it live mode offers other models.
            managedModels: true,
          };
      }
      await route.fulfill({ response, json: body });
    },
  );
  await page.reload();
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const project = page.getByRole("dialog", { name: "New project" });
  await expect(project).toContainText("DeepSeek V4.1 Flash · Veltic AI");
  await project.getByText("Bring a repository", { exact: true }).click();
  await expect(project.getByRole("radio", { name: /Bring a repository/ })).toBeChecked();
  await expect(project).toContainText("Veltic imports their files and Git history.");
  await expect(project).not.toContainText("Simulated: nothing is fetched");
  await project.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.goto(`/projects/${await projectId(page, "kava")}/agents`);
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const start = page.getByRole("dialog", { name: "Start an agent" });
  await expect(start.getByRole("button", { name: /^Model / })).toContainText("DeepSeek V4.1 Flash");
  await expect(start).toContainText("Veltic AI");
  await start.getByRole("button", { name: /^Model / }).click();
  const picker = page.getByRole("dialog", { name: "Choose a model" });
  await picker.getByRole("combobox", { name: "Search models" }).fill("Codex");
  await expect(picker.getByRole("button", { name: "Connect Codex" })).toHaveCount(0);
  await picker.getByRole("option").first().click();
  await expect(start).toContainText("Sign in on first run. Codex opens its official sign-in in this workspace.");
  await page.goto("/settings/personal/subscriptions");
  await expect(page.getByRole("dialog").getByRole("button", { name: "Connect Codex" })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText(
    "Supported coding tools sign in through their provider inside each workspace.",
  );
  await page.unrouteAll({ behavior: "wait" });
});

test("Muse Code connects in settings and is selectable by Meta in Start agent", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto("/settings/personal/subscriptions");
  const settings = page.getByRole("dialog");
  const muse = settings.getByRole("listitem").filter({ hasText: "Runs in Muse Code" });
  await expect(muse).toContainText("muse-wonder-full-1.0");
  await expect(muse).toContainText("Your compute only");
  try {
    await muse.getByRole("button", { name: "Connect Muse Code" }).click();
    await expect(muse).toContainText("Pawel’s Muse Code");
    await page.goto(`/projects/${await projectId(page, "kava")}/agents`);
    await page.getByRole("button", { name: "Start agent" }).first().click();
    const start = page.getByRole("dialog", { name: "Start an agent" });
    await start.getByLabel("Name", { exact: true }).fill("Muse README");
    await start.getByLabel("What should it work on?").fill("Add a README.");
    await start.getByRole("button", { name: /^Model / }).click();
    const picker = page.getByRole("dialog", { name: "Choose a model" });
    await picker.getByRole("combobox", { name: "Search models" }).fill("Meta");
    const model = picker.getByRole("option", { name: /muse-wonder-full-1.0/ });
    await expect(model).toContainText("Muse Code");
    await expect(model).toContainText("your compute only");
    await picker.getByRole("button", { name: "Veltic AI", exact: true }).click();
    await expect(model).toHaveCount(0);
    await picker.getByRole("button", { name: "Subscriptions", exact: true }).click();
    await model.click();
    await expect(start.getByRole("button", { name: /^Model / })).toContainText("Muse Code");
    await expect(start).toContainText("until Meta confirms hosted use");
    await expect(start).toContainText("Not with Muse Code");
    await start.getByRole("button", { name: "Start agent", exact: true }).click();
    await expect(page.getByTestId("notification")).toContainText("Muse Code can’t run on Veltic Cloud yet.");
    await expect(start).toBeVisible();
  } finally {
    await page.goto("/settings/personal/subscriptions");
    await settings.getByRole("button", { name: "Manage Muse Code" }).click();
    await settings.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(settings.getByRole("button", { name: "Connect Muse Code" })).toBeVisible();
  }
});
