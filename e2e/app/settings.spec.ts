import { expect, test, type Page } from "@playwright/test";
import { projectId, signIn, workspaceId } from "./helpers.ts";

/* Settings: the scope-aware dialog, inheritance, owner-only organization settings, drafts,
   appearance, instructions, roles, simulated connections, compute and automations. */
const dialog = (page: Page) => page.getByRole("dialog");
const section = (page: Page, name: string | RegExp) =>
  page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name });
async function openSettings(page: Page, scope: string, part = "general", id?: string) {
  await page.goto(`/settings/${scope}/${part}${id ? `?id=${id}` : ""}`);
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
}
async function save(page: Page) {
  await dialog(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(dialog(page)).toContainText("Changes saved");
}

test("organization defaults flow into a project until it overrides them", async ({ page }) => {
  await signIn(page, "Pawel");
  await openSettings(page, "organization", "defaults");
  await page.getByLabel("Default model", { exact: true }).selectOption("DeepSeek V4.1 Flash");
  await page.getByLabel("Default spending limit", { exact: true }).selectOption("20");
  await expect(dialog(page)).toContainText("Unsaved changes");
  await save(page);
  await openSettings(page, "project", "defaults", await projectId(page, "lumen"));
  await expect(page.getByLabel("Default model", { exact: true })).toHaveValue("");
  await expect(dialog(page)).toContainText("Organization: DeepSeek V4.1 Flash");
  await page.getByLabel("Default model", { exact: true }).selectOption("Claude Sonnet 5.5");
  await save(page);
  await page.reload();
  await expect(page.getByLabel("Default model", { exact: true })).toHaveValue("Claude Sonnet 5.5");
  await dialog(page).getByRole("button", { name: "Use organization defaults for all" }).click();
  await expect(dialog(page)).toContainText("Save to inherit organization defaults");
  await save(page);
  await expect(page.getByLabel("Default model", { exact: true })).toHaveValue("");
  await openSettings(page, "organization", "defaults");
  await page.getByLabel("Default model", { exact: true }).selectOption("DeepSeek V4.1 Flash");
  await page.getByLabel("Default spending limit", { exact: true }).selectOption("10");
  await save(page);
});

test("members read organization settings; only the owner changes them", async ({ page }) => {
  await signIn(page, "Sarah");
  await openSettings(page, "organization");
  await expect(page.getByLabel("Organization name", { exact: true })).toBeDisabled();
  await expect(dialog(page).getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await section(page, "Billing").click();
  await expect(dialog(page)).toContainText("Billing is managed by the organization Owner and Billing role.");
  await section(page, "People").click();
  await expect(dialog(page).getByRole("button", { name: "Invite", exact: true })).toHaveCount(0);
});

test("an unsaved draft survives switching sections and sending an invitation", async ({ page }) => {
  await signIn(page, "Pawel");
  await openSettings(page, "organization");
  await page.getByLabel("Organization name", { exact: true }).fill("Larkspur Labs");
  await expect(dialog(page)).toContainText("Unsaved changes");
  await section(page, "People").click();
  await dialog(page).getByRole("button", { name: "Invite", exact: true }).click();
  await page.getByLabel("Emails", { exact: true }).fill("settings-ada@example.com");
  await dialog(page).getByRole("button", { name: "Send invitations", exact: true }).click();
  await expect(dialog(page)).toContainText("settings-ada@example.com");
  await dialog(page).getByRole("button", { name: "Revoke invitation for settings-ada@example.com" }).click();
  await expect(
    dialog(page).getByRole("button", { name: "Revoke invitation for settings-ada@example.com" }),
  ).toHaveCount(0);
  await section(page, "General").click();
  await expect(page.getByLabel("Organization name", { exact: true })).toHaveValue("Larkspur Labs");
  await expect(dialog(page)).toContainText("Unsaved changes");
  await save(page);
  await expect(page.getByRole("button", { name: /Larkspur Labs Organization/ })).toBeVisible();
  await page.getByLabel("Organization name", { exact: true }).fill("Larkspur");
  await save(page);
});

test("appearance applies to the whole app, survives a reload and can be undone", async ({ page }) => {
  await signIn(page, "Pawel");
  await openSettings(page, "personal", "appearance");
  await dialog(page).getByRole("group", { name: "Theme" }).getByText("Light", { exact: true }).click();
  await dialog(page).getByTitle("Teal").click();
  await page.getByRole("radiogroup", { name: "Code text size" }).getByText("16 px", { exact: true }).click();
  await save(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-accent", "teal");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await section(page, "Make it yours").click();
  const change = dialog(page).getByRole("listitem").filter({ hasText: "Changed Appearance" }).first();
  await expect(change).toContainText("Theme: Light");
  await change.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("notification")).toContainText("Undone");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("a setup applies many settings at once with an undo", async ({ page }) => {
  await signIn(page, "Pawel");
  await openSettings(page, "personal", "yours");
  await dialog(page).getByRole("button", { name: "Use the Terminal setup" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-font", "mono");
  await expect(page.getByTestId("notification")).toContainText("Terminal setup applied for you.");
  const change = dialog(page).getByRole("listitem").filter({ hasText: "Terminal setup" }).first();
  await expect(change).toContainText("Interface font: Mono");
  await change.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-font", "geist");
  await expect(change).toContainText("Undone");
});

test("instructions refuse credentials and keep every version", async ({ page }) => {
  await signIn(page, "Sarah");
  await openSettings(page, "project", "instructions", await projectId(page, "lumen"));
  await dialog(page).getByRole("button", { name: "Add a rule" }).click();
  const rule = dialog(page)
    .getByRole("textbox", { name: /^Rule \d+$/ })
    .last();
  await rule.fill("Deploy with token: sk-live-abcdefghijklmnopqrstuvwx");
  await expect(dialog(page)).toContainText("Looks like a credential.");
  await dialog(page).getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("notification")).toContainText("Remove the credential before saving.");
  const before = Number(
    (
      await dialog(page)
        .getByText(/^History · \d+ versions?$/)
        .textContent()
    )?.match(/\d+/)?.[0],
  );
  await rule.fill("Run the API tests before sharing changes.");
  await save(page);
  await expect(dialog(page)).toContainText(`History · ${before + 1} versions`);
  await dialog(page)
    .getByRole("button", { name: /^Remove rule \d+$/ })
    .last()
    .click();
  await save(page);
});

test("effective instructions show what an agent receives and what was overridden", async ({ page }) => {
  await signIn(page, "Pawel");
  await openSettings(page, "agent", "context", await workspaceId(page, "email-signin"));
  await dialog(page).getByRole("button", { name: "View instructions" }).click();
  await expect(dialog(page).getByRole("heading", { name: "Instructions for Email sign-in" })).toBeVisible();
  await expect(dialog(page)).toContainText("Overridden by Project");
  await expect(dialog(page)).toContainText("Ignored: conflicts with a Required organization rule");
  await dialog(page).getByRole("radio", { name: "Claude Code" }).click();
  await expect(dialog(page)).toContainText("Written to the workspace’s managed CLAUDE.md.");
});

test("roles: customize a starter, import a sample file and export for Codex", async ({ page }) => {
  await signIn(page, "Pawel");
  await openSettings(page, "personal", "roles");
  await dialog(page).getByRole("button", { name: "Customize Reviewer" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Strict reviewer");
  await dialog(page).getByRole("button", { name: "Create role" }).click();
  await expect(page.getByTestId("notification")).toContainText("Strict reviewer created.");
  await expect(dialog(page).getByRole("list", { name: "Your roles" })).toContainText("Strict reviewer");
  await expect(dialog(page).getByRole("list", { name: "Starter roles" })).not.toContainText("Reviewer");
  await dialog(page).getByRole("button", { name: "Import" }).click();
  await dialog(page).getByRole("button", { name: "Claude Code subagent" }).click();
  await expect(dialog(page)).toContainText("Claude Code agent file");
  await dialog(page).getByRole("button", { name: "Import role" }).click();
  await expect(page.getByTestId("notification")).toContainText("Imported Security reviewer");
  await dialog(page).getByRole("button", { name: "Export Builder" }).click();
  await dialog(page).getByRole("radio", { name: "Codex" }).click();
  await expect(dialog(page).getByLabel("Exported Codex file")).toContainText("## Role: Builder");
  await dialog(page).getByRole("button", { name: "Done" }).click();
  for (const name of ["Strict reviewer", "Security reviewer"]) {
    await dialog(page)
      .getByRole("button", { name: `Edit ${name}` })
      .click();
    await dialog(page).getByRole("button", { name: "Delete" }).click();
    await dialog(page).getByRole("button", { name: "Delete role" }).click();
    await expect(page.getByTestId("notification")).toContainText(`${name} deleted.`);
  }
  await expect(dialog(page).getByRole("list", { name: "Starter roles" })).toContainText("Reviewer");
});

test("subscriptions connect in place and API keys save write-only values", async ({ page }) => {
  await signIn(page, "Pawel");
  await openSettings(page, "personal", "subscriptions");
  await dialog(page).getByRole("button", { name: "Connect Codex" }).click();
  await expect(dialog(page)).toContainText("Signing in…");
  await expect(dialog(page)).toContainText("Pawel’s ChatGPT");
  await section(page, "API keys").click();
  await dialog(page).getByRole("button", { name: "Add OpenAI API key" }).click();
  await page.getByLabel("API key", { exact: true }).fill("sk-proj-a-real-looking-key-123456");
  await dialog(page).getByRole("button", { name: "Save key" }).click();
  await expect(dialog(page).getByRole("list", { name: "API keys", exact: true })).toContainText("•••• 3456");
  await dialog(page).getByRole("button", { name: "Manage OpenAI API key" }).click();
  await expect(dialog(page)).toContainText("Saved · ends 3456");
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Remove OpenAI key" }).click();
  await expect(dialog(page).getByRole("button", { name: "Keep key", exact: true })).toBeFocused();
  await dialog(page).getByRole("button", { name: "Remove key", exact: true }).click();
  await expect(page.getByTestId("notification")).toContainText("OpenAI key removed.");
  await section(page, "Subscriptions").click();
  await dialog(page).getByRole("button", { name: "Manage Codex" }).click();
  await dialog(page).getByRole("button", { name: "Disconnect" }).click();
  await expect(dialog(page).getByRole("button", { name: "Connect Codex" })).toBeVisible();
});

test("compute: connecting Fly.io checks a sample token step by step", async ({ page }) => {
  await signIn(page, "Pawel");
  await openSettings(page, "organization", "compute");
  await dialog(page).getByRole("button", { name: "Connect compute" }).click();
  await dialog(page)
    .getByRole("button", { name: /^Fly\.io/ })
    .click();
  await dialog(page).getByRole("button", { name: "Check token" }).click();
  await expect(page.getByTestId("notification")).toContainText("Paste the token, or use the sample token.");
  await dialog(page).getByRole("button", { name: "Use sample token" }).click();
  await dialog(page).getByRole("button", { name: "Check token" }).click();
  await expect(dialog(page).getByRole("list", { name: "Connection checks" })).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Fly.io · veltic-work", { timeout: 15_000 });
  await dialog(page).getByRole("button", { name: "Add target" }).click();
  await expect(page.getByTestId("notification")).toContainText(
    "Fly.io · veltic-work concept added. No provider was connected.",
  );
  await expect(dialog(page)).toContainText("Fly.io · veltic-work");
  await expect(dialog(page)).toContainText("Online");
});

test("an automation runs on demand and records the result", async ({ page }) => {
  await signIn(page, "Pawel");
  const agentId = await workspaceId(page, "auth-api");
  await page.goto(`/settings/agent/automation?id=${agentId}`);
  await expect(dialog(page).getByRole("heading", { name: "Schedule and triggers" })).toBeVisible();
  await expect(dialog(page)).toContainText("Every weekday at 9:00");
  await dialog(page).getByRole("button", { name: "Run now" }).click();
  await expect(page.getByTestId("notification")).toContainText(/Run \d+ started\./);
  await expect(dialog(page).getByRole("listitem").filter({ hasText: "Run now by you" }).first()).toContainText(
    "Needs your answer",
    {
      timeout: 15_000,
    },
  );
  await dialog(page).getByRole("button", { name: "Pause automation" }).click();
  await expect(dialog(page)).toContainText("Paused by you");
  expect(await page.evaluate(async (id) => (await (await fetch(`/v1/workspaces/${id}`)).json()).status, agentId)).toBe(
    "waiting",
  );
  await expect(dialog(page).getByRole("button", { name: "Run now" })).toBeDisabled();
  await dialog(page).getByRole("button", { name: "Resume automation" }).click();
  await expect(dialog(page)).toContainText("Active");
});

test("on a phone settings opens a list and sections use Back to return", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "Pawel");
  await openSettings(page, "project", "defaults", await projectId(page, "lumen"));
  await expect(page.getByLabel("Search settings")).toBeVisible();
  await expect.poll(async () => (await dialog(page).boundingBox())!.height).toBe(844);
  await expect.poll(async () => (await dialog(page).boundingBox())!.y).toBe(0);
  await expect(page.getByRole("region", { name: "Settings content" })).toBeHidden();
  await section(page, "Agent defaults").click();
  await expect(dialog(page).getByRole("heading", { name: "Agent defaults", exact: true })).toBeFocused();
  await expect(dialog(page).getByRole("button", { name: "Save changes" })).toBeInViewport();
  await dialog(page).getByRole("button", { name: "Project", exact: true }).click();
  await expect(page.getByLabel("Search settings")).toBeVisible();
  await section(page, "Pawel Personal").click();
  await section(page, "Profile").click();
  await expect(dialog(page).getByRole("heading", { name: "Personal preferences" })).toBeVisible();
  expect(await page.locator("dialog[open]").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
});

test("an agent started from a shared role keeps its copy, shown from the role chip", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/projects/${await projectId(page, "lumen")}/agents`);
  await page.getByRole("button", { name: "Start agent" }).first().click();
  const start = page.getByRole("dialog", { name: "Start an agent" });
  await start.getByRole("radio", { name: "Release captain, shared with Lumen members" }).check();
  await expect(start).toContainText("Release captain role");
  await start.getByLabel("Name", { exact: true }).fill("Release notes");
  await start.getByLabel("What should it work on?").fill("Draft the release notes for this week.");
  if (await start.getByRole("button", { name: "Use Veltic AI", exact: true }).isVisible())
    await start.getByRole("button", { name: "Use Veltic AI", exact: true }).click();
  await start.getByRole("button", { name: "Start agent" }).click();
  await expect(page.getByRole("heading", { name: "Release notes", level: 1 })).toBeVisible();
  const id = new URL(page.url()).pathname.split("/").pop()!;
  try {
    await page.getByRole("button", { name: "Release captain role" }).click();
    const role = page.getByRole("dialog", { name: "Release captain role" });
    await expect(role).toContainText("Shared with Lumen members · as Release notes started");
    await expect(role).toContainText("This agent keeps the role as it was when it started.");
    await role.getByRole("button", { name: "View instructions" }).click();
    await expect(page.getByRole("dialog", { name: "Instructions for Release notes" })).toContainText("Release captain");
  } finally {
    /* Delete the agent so other specs see the seeded world. */
    await page.evaluate(async (workspaceId) => {
      const res = await fetch(`/v1/workspaces/${workspaceId}`);
      if (!res.ok) return;
      const { revision } = await res.json();
      await fetch(`/v1/workspaces/${workspaceId}/delete`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
          "if-match": String(revision),
        },
        body: "{}",
      });
    }, id);
  }
});
