import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { WEB } from "./env.ts";
import { revealSettingsDetail, projectId, signIn } from "./helpers.ts";

const dialog = (page: Page) => page.getByRole("dialog");
const settings = async (page: Page, scope: string, section: string, id?: string) => {
  await page.goto(`/settings/${scope}/${section}${id ? `?id=${id}` : ""}`);
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
  await revealSettingsDetail(page);
  await expect(page.getByRole("region", { name: "Settings content", exact: true })).toBeVisible();
};

async function mutate(request: APIRequestContext, path: string, revision: number, data: object) {
  const response = await request.post(`/v1${path}`, {
    headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(revision) },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function cleanupInvitations(page: Page, emails: string[]) {
  const response = await page.request.get("/v1/organization/join-invitations");
  if (!response.ok()) return;
  const invitations: Array<{ id: string; email: string; status: string; revision: number }> = await response.json();
  for (const invitation of invitations.filter((row) => emails.includes(row.email) && row.status === "pending"))
    await mutate(page.request, `/organization/join-invitations/${invitation.id}/revoke`, invitation.revision, {});
}

async function createInvitation(
  request: APIRequestContext,
  email: string,
  projects: Array<{ projectId: string; role: string }> = [],
) {
  const organization = await (await request.get("/v1/organization/settings")).json();
  const row = await mutate(request, "/organization/join-invitations", organization.revision, {
    email,
    role: "member",
    projects,
  });
  const messages: Array<{ invitationId: string | null; text: string }> = await (
    await request.get("/api/dev/outbox")
  ).json();
  const message = messages.find((candidate) => candidate.invitationId === row.id)!;
  expect(message).toBeDefined();
  return {
    ...row,
    token: message.text.match(/token=([^\s]+)/)![1]!,
    code: message.text.match(/code (\d{6})/)![1]!,
  };
}

test("an invitation link previews the organization and joins from a signed-out browser", async ({ page, browser }) => {
  const email = "ui-people-link@example.com";
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  const row = await createInvitation(page.request, email, [{ projectId: lumen, role: "member" }]);
  const context = await browser.newContext({ baseURL: WEB });
  try {
    const invitedPage = await context.newPage();
    await invitedPage.goto(`/join#token=${row.token}`);
    await expect(invitedPage.getByRole("main")).toContainText("Pawel invited you to Larkspur as Member");
    await expect(invitedPage.getByRole("main")).toContainText("Lumen");
    await invitedPage.getByRole("button", { name: "Join", exact: true }).click();
    await expect(invitedPage.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    expect((await (await invitedPage.request.get("/v1/me")).json()).email).toBe(email);
  } finally {
    await context.close();
    await cleanupInvitations(page, [email]);
    const members: Array<{ userId: string; email: string; revision: number }> = await (
      await page.request.get("/v1/organization/members")
    ).json();
    const member = members.find((candidate) => candidate.email === email);
    if (member) await mutate(page.request, `/organization/members/${member.userId}/remove`, member.revision, {});
  }
});

test("Home shows invitations for the signed-in email and lets that person decline", async ({ page, request }) => {
  const signed = await request.post("/api/auth/sign-in/email", {
    headers: { origin: WEB },
    data: { email: "olga@example.com", password: "veltic-dev-password" },
  });
  expect(signed.ok()).toBe(true);
  await signIn(page, "Pawel");
  const row = await createInvitation(request, "pawel@example.com");
  try {
    await expect(page.getByRole("main")).toContainText("Orbit Co invited you");
    await page.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(page.getByRole("main")).not.toContainText("Orbit Co invited you");
    await page.reload();
    await expect(page.getByRole("main")).not.toContainText("Orbit Co invited you");
    expect((await (await page.request.get("/v1/me")).json()).accountName).toBe("Larkspur");
  } finally {
    const invitations: Array<{ id: string; status: string; revision: number }> = await (
      await request.get("/v1/organization/join-invitations")
    ).json();
    const pending = invitations.find((invitation) => invitation.id === row.id && invitation.status === "pending");
    if (pending) await mutate(request, `/organization/join-invitations/${pending.id}/revoke`, pending.revision, {});
  }
});

test("Home joins an invited organization and selects its isolated account context", async ({ page, request }) => {
  const signed = await request.post("/api/auth/sign-in/email", {
    headers: { origin: WEB },
    data: { email: "olga@example.com", password: "veltic-dev-password" },
  });
  expect(signed.ok()).toBe(true);
  const row = await createInvitation(request, "pawel@example.com");
  try {
    await signIn(page, "Pawel");
    const invitations = page.getByRole("region", { name: "Organization invitations", exact: true });
    await expect(invitations).toContainText("Orbit Co invited you");
    await invitations.getByRole("button", { name: "Join", exact: true }).click();
    await expect(invitations).toHaveCount(0);
    await expect(async () => {
      expect((await (await page.request.get("/v1/me")).json()).accountName).toBe("Orbit Co");
    }).toPass();
    expect(await (await page.request.get("/v1/workspaces")).json()).toEqual([]);
  } finally {
    const members: Array<{ userId: string; revision: number }> = await (
      await request.get("/v1/organization/members")
    ).json();
    const member = members.find((candidate) => candidate.userId === "user_pawel");
    if (member) await mutate(request, `/organization/members/${member.userId}/remove`, member.revision, {});
    const invitations: Array<{ id: string; status: string; revision: number }> = await (
      await request.get("/v1/organization/join-invitations")
    ).json();
    const pending = invitations.find((candidate) => candidate.id === row.id && candidate.status === "pending");
    if (pending) await mutate(request, `/organization/join-invitations/${pending.id}/revoke`, pending.revision, {});
  }
});

test("a failed account-selection response keeps the accepted invitation available to retry", async ({
  page,
  request,
}) => {
  const signed = await request.post("/api/auth/sign-in/email", {
    headers: { origin: WEB },
    data: { email: "olga@example.com", password: "veltic-dev-password" },
  });
  expect(signed.ok()).toBe(true);
  await signIn(page, "Pawel");
  const row = await createInvitation(request, "pawel@example.com");
  try {
    const invitations = page.getByRole("region", { name: "Organization invitations", exact: true });
    await expect(invitations).toContainText("Orbit Co invited you");
    await page.route("**/api/invitations/select-account", (route) => route.abort(), { times: 1 });
    await invitations.getByRole("button", { name: "Join", exact: true }).click();
    await expect(invitations.getByRole("alert")).toBeVisible();
    await expect(invitations).toContainText("Orbit Co invited you");
    await expect(invitations.getByRole("button", { name: "Join", exact: true })).toBeEnabled();
    await invitations.getByRole("button", { name: "Join", exact: true }).click();
    await expect(invitations).toHaveCount(0);
    expect((await (await page.request.get("/v1/me")).json()).accountName).toBe("Orbit Co");
  } finally {
    const members: Array<{ userId: string; revision: number }> = await (
      await request.get("/v1/organization/members")
    ).json();
    const member = members.find((candidate) => candidate.userId === "user_pawel");
    if (member) await mutate(request, `/organization/members/${member.userId}/remove`, member.revision, {});
    const invitations: Array<{ id: string; status: string; revision: number }> = await (
      await request.get("/v1/organization/join-invitations")
    ).json();
    const pending = invitations.find((candidate) => candidate.id === row.id && candidate.status === "pending");
    if (pending) await mutate(request, `/organization/join-invitations/${pending.id}/revoke`, pending.revision, {});
  }
});

test("the sign-in invitation code path previews before accepting", async ({ page, browser }) => {
  const email = "ui-people-code@example.com";
  await signIn(page, "Pawel");
  const row = await createInvitation(page.request, email);
  const context = await browser.newContext({ baseURL: WEB });
  try {
    const invitedPage = await context.newPage();
    await invitedPage.goto("/sign-in");
    await invitedPage.getByRole("link", { name: "Use an invitation code", exact: true }).click();
    await invitedPage.getByLabel("Invitation ID", { exact: true }).fill(row.id);
    await invitedPage.getByLabel("Email", { exact: true }).fill(email);
    await invitedPage.getByLabel("Invitation code", { exact: true }).fill(row.code);
    await invitedPage.getByRole("button", { name: "Review invitation", exact: true }).click();
    await expect(invitedPage.getByRole("main")).toContainText("Pawel invited you to Larkspur as Member");
    await invitedPage.getByRole("button", { name: "Join", exact: true }).click();
    await expect(invitedPage.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    expect((await (await invitedPage.request.get("/v1/me")).json()).email).toBe(email);
  } finally {
    await context.close();
    await cleanupInvitations(page, [email]);
    const members: Array<{ userId: string; email: string; revision: number }> = await (
      await page.request.get("/v1/organization/members")
    ).json();
    const member = members.find((candidate) => candidate.email === email);
    if (member) await mutate(page.request, `/organization/members/${member.userId}/remove`, member.revision, {});
  }
});

test("organization people sends invitations with roles and revokes them", async ({ page }) => {
  const emails = ["ui-people-ada@example.com", "ui-people-grace@example.com"];
  await signIn(page, "Pawel");
  try {
    await settings(page, "organization", "people");
    await expect(page.getByLabel("Role for Sarah", { exact: true })).toHaveValue("member");
    await expect(page.getByLabel("Role for Pawel", { exact: true })).toHaveCount(0);
    await dialog(page).getByRole("button", { name: "Invite", exact: true }).click();
    await page.getByLabel("Emails", { exact: true }).fill(emails.join(", "));
    await page.getByLabel("Role", { exact: true }).selectOption("viewer");
    await page.getByRole("button", { name: "Lumen", exact: true }).click();
    await dialog(page).getByRole("button", { name: "Send invitations", exact: true }).click();
    for (const email of emails) {
      await expect(dialog(page)).toContainText(email);
      await dialog(page)
        .getByRole("button", { name: `Revoke invitation for ${email}`, exact: true })
        .click();
      await expect(
        dialog(page).getByRole("button", { name: `Revoke invitation for ${email}`, exact: true }),
      ).toHaveCount(0);
    }
  } finally {
    await cleanupInvitations(page, emails);
  }
});

test("an owner changes a member role, and member permissions stay read-only", async ({ page, browser }) => {
  await signIn(page, "Pawel");
  try {
    await settings(page, "organization", "people");
    await page.getByLabel("Role for Sarah", { exact: true }).selectOption("admin");
    await expect(page.getByLabel("Role for Sarah", { exact: true })).toHaveValue("admin");
    await expect(page.getByLabel("Role for Sarah", { exact: true })).toBeEnabled();
    await page.reload();
    await expect(page.getByLabel("Role for Sarah", { exact: true })).toHaveValue("admin");
    await page.getByLabel("Role for Sarah", { exact: true }).selectOption("member");
    await expect(page.getByLabel("Role for Sarah", { exact: true })).toHaveValue("member");
    await expect(page.getByLabel("Role for Sarah", { exact: true })).toBeEnabled();
    const context = await browser.newContext({ baseURL: WEB });
    const memberPage = await context.newPage();
    try {
      await signIn(memberPage, "Sarah");
      await settings(memberPage, "organization", "people");
      await expect(dialog(memberPage).getByRole("button", { name: "Invite", exact: true })).toHaveCount(0);
      await expect(dialog(memberPage).getByRole("button", { name: "Create a team", exact: true })).toHaveCount(0);
      await expect(dialog(memberPage).getByRole("combobox", { name: /^Role for / })).toHaveCount(0);
    } finally {
      await context.close();
    }
  } finally {
    const response = await page.request.get("/v1/organization/members");
    const members: Array<{ userId: string; revision: number }> = await response.json();
    const sarah = members.find((member) => member.userId === "user_sarah")!;
    await mutate(page.request, "/organization/members/user_sarah/update", sarah.revision, { role: "member" });
  }
});

test("a team grants project access without exposing private agents", async ({ page, browser }) => {
  const name = "UI delivery";
  await signIn(page, "Pawel");
  const ferryman = await projectId(page, "ferryman");
  const privateWorkspaces: Array<{ id: string; projectId: string }> = await (
    await page.request.get("/v1/workspaces")
  ).json();
  const privateWorkspace = privateWorkspaces.find((workspace) => workspace.projectId === ferryman)!;
  expect(privateWorkspace).toBeDefined();
  try {
    await settings(page, "organization", "people");
    await dialog(page).getByRole("button", { name: "Create a team", exact: true }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("Monthly budget", { exact: true }).fill("120");
    await dialog(page).getByRole("button", { name: "Create team", exact: true }).click();
    await expect(page.getByLabel("Team role for Ferryman", { exact: true })).toHaveAttribute("aria-disabled", "true");
    await page.getByLabel("Monthly budget", { exact: true }).fill("150");
    await page.getByLabel("Monthly budget", { exact: true }).blur();
    await expect(page.getByRole("region", { name: `${name} team settings` }).getByRole("status")).toContainText(
      "Changes saved.",
    );
    await expect(page.getByLabel("Monthly budget", { exact: true })).toBeEnabled();
    await page.getByLabel("Team member Sarah", { exact: true }).click();
    await expect(page.getByLabel("Team member Sarah", { exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Team project Ferryman", { exact: true })).toBeEnabled();
    await page.getByLabel("Team project Ferryman", { exact: true }).click();
    await expect(page.getByLabel("Team project Ferryman", { exact: true })).toBeChecked();
    await expect(page.getByLabel("Team role for Ferryman", { exact: true })).toBeEnabled();
    await page.getByLabel("Team role for Ferryman", { exact: true }).selectOption("viewer");
    await expect(page.getByLabel("Team role for Ferryman", { exact: true })).toBeEnabled();
    await settings(page, "project", "people", ferryman);
    await expect(dialog(page)).toContainText(`via ${name} team`);
    await expect(page.getByLabel("Role for Sarah", { exact: true })).toBeDisabled();
    const context = await browser.newContext({ baseURL: WEB });
    const memberPage = await context.newPage();
    try {
      await signIn(memberPage, "Sarah");
      await memberPage.goto(`/projects/${ferryman}`);
      await expect(memberPage.getByRole("heading", { name: "Project unavailable" })).toHaveCount(0);
      await expect(memberPage.getByRole("button", { name: "Switch project, Ferryman" })).toBeVisible();
      await memberPage.goto(`/projects/${ferryman}/agents`);
      await expect(memberPage.getByRole("heading", { name: "Auth API", exact: true })).toHaveCount(0);
      const own: Array<{ id: string }> = await (await memberPage.request.get("/v1/workspaces")).json();
      expect(own.some((workspace) => workspace.id === privateWorkspace.id)).toBe(false);
      expect((await memberPage.request.get(`/v1/workspaces/${privateWorkspace.id}`)).status()).toBe(404);
    } finally {
      await context.close();
    }
  } finally {
    const teams: Array<{ id: string; name: string; revision: number }> = await (
      await page.request.get("/v1/teams")
    ).json();
    for (const team of teams.filter((row) => row.name === name))
      await mutate(page.request, `/teams/${team.id}/delete`, team.revision, {});
  }
});

test("billing shows aggregate spend and the owner controls member visibility", async ({ page }) => {
  const label = "Billing admins can see each member's total spend";
  await signIn(page, "Pawel");
  try {
    await settings(page, "organization", "billing");
    await expect(dialog(page).getByRole("heading", { name: "This month", exact: true })).toBeVisible();
    for (const name of ["Members", "Projects", "Teams"]) {
      await dialog(page)
        .getByRole("radiogroup", { name: "Spend by", exact: true })
        .getByText(name, { exact: true })
        .click();
      await expect(dialog(page).getByRole("radio", { name, exact: true })).toBeChecked();
    }
    await expect(dialog(page)).not.toContainText("Email sign-in");
    await expect(dialog(page)).not.toContainText("CSV validation");
    await page.getByLabel(label, { exact: true }).click();
    await expect(page.getByLabel(label, { exact: true })).not.toBeChecked();
    await expect(page.getByLabel(label, { exact: true })).toBeEnabled();
    await page.reload();
    await expect(page.getByLabel(label, { exact: true })).not.toBeChecked();
  } finally {
    const visibility = await (await page.request.get("/v1/organization/spend-visibility")).json();
    await mutate(page.request, "/organization/spend-visibility", visibility.revision, { showMemberSpend: true });
  }
  await settings(page, "personal", "general");
  await expect(dialog(page)).toContainText(
    "Your organization's billing admins can see your monthly total, not what it was spent on.",
  );
});

test("network policy adds exact hosts and audit filters show shared actions", async ({ page }) => {
  const hostname = "ui-people.example.com";
  await signIn(page, "Pawel");
  const original = await (await page.request.get("/v1/sandbox/policy")).json();
  try {
    await settings(page, "organization", "network");
    await expect(dialog(page).getByRole("heading", { name: "Always allowed", exact: true })).toBeVisible();
    await expect(dialog(page).getByRole("heading", { name: "Also allowed", exact: true })).toBeVisible();
    await dialog(page).getByRole("button", { name: "Add host", exact: true }).click();
    await page.getByLabel("Hostname", { exact: true }).fill(hostname);
    await dialog(page).getByRole("button", { name: "Allow host", exact: true }).click();
    await expect(dialog(page)).toContainText(hostname);
    await page.reload();
    await expect(dialog(page)).toContainText(hostname);
    await dialog(page)
      .getByRole("button", { name: `Remove ${hostname}`, exact: true })
      .click();
    await expect(dialog(page)).not.toContainText(hostname);
  } finally {
    const policy = await (await page.request.get("/v1/sandbox/policy")).json();
    await mutate(page.request, "/sandbox/policy", policy.revision, {
      policy: { allowedHosts: original.allowedHosts, allowWorkspaceExtensions: original.allowWorkspaceExtensions },
    });
  }
  await settings(page, "organization", "audit");
  for (const name of ["Person", "Project", "Kind", "Dates"])
    await expect(page.getByLabel(name, { exact: true })).toBeVisible();
  await expect(page.getByLabel("From", { exact: true })).toHaveCount(0);
  await page.getByLabel("Dates", { exact: true }).selectOption("custom");
  await expect(page.getByLabel("From", { exact: true })).toBeVisible();
  await expect(page.getByLabel("To", { exact: true })).toBeVisible();
  await page.getByLabel("Person", { exact: true }).selectOption("user_pawel");
  await expect(dialog(page)).not.toContainText("Email sign-in");
  await expect(dialog(page)).not.toContainText("CSV validation");
});

test("people, billing, network and audit fit phone and desktop widths", async ({ page }) => {
  await signIn(page, "Pawel");
  for (const width of [320, 390, 768, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const section of ["people", "billing", "network", "audit"]) {
      await settings(page, "organization", section);
      expect(await page.locator("dialog[open]").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  }
});

test("phone audit filters use a sheet and Back restores the active sidebar row", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "Pawel");
  await settings(page, "organization", "audit");
  await expect(page.getByLabel("Person", { exact: true })).not.toBeVisible();
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  const active = sections.getByRole("button", { name: "Audit log", exact: true });
  await dialog(page).getByRole("button", { name: "Organization", exact: true }).click();
  await expect(active).toBeInViewport();
  await expect(active).toHaveAttribute("aria-current", "page");
  await active.click();
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Filter audit log", exact: true });
  await sheet.getByLabel("Person", { exact: true }).selectOption("user_pawel");
  await sheet.getByLabel("Dates", { exact: true }).selectOption("custom");
  await expect(sheet.getByLabel("From", { exact: true })).toBeVisible();
  await sheet.getByLabel("To", { exact: true }).fill("2026-10-16");
  await sheet.getByRole("button", { name: "Show results", exact: true }).click();
  await expect(page.getByRole("button", { name: "Filter (2)", exact: true })).toBeFocused();
  await dialog(page).getByRole("button", { name: "Organization", exact: true }).click();
  await sections.getByRole("button", { name: "General", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "General", exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Organization", exact: true }).click();
  await expect(sections.getByRole("button", { name: "General", exact: true })).toHaveAttribute("aria-current", "page");
  expect(await sections.evaluate((element) => element.scrollLeft)).toBe(0);
});

test("team details save on blur and deletion requires confirmation", async ({ page }) => {
  await signIn(page, "Pawel");
  const org = await (await page.request.get("/v1/organization/settings")).json();
  const team = await mutate(page.request, "/teams", org.revision, { name: "UI temporary team", settings: {} });
  try {
    await settings(page, "organization", "people");
    await page.getByRole("button", { name: /^UI temporary team/ }).click();
    await page.getByLabel("Team name", { exact: true }).fill("UI renamed team");
    await page.getByLabel("Team name", { exact: true }).blur();
    await expect(page.getByRole("heading", { name: "UI renamed team", exact: true })).toBeVisible();
    await expect(page.getByLabel("Team name", { exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Back to People", exact: true }).click();
    await expect(page.getByRole("button", { name: /^UI renamed team/ })).toBeFocused();
    await page.getByRole("button", { name: /^UI renamed team/ }).click();
    await page.getByRole("button", { name: "Delete team", exact: true }).click();
    const confirm = page.getByRole("group", { name: "Delete team confirmation", exact: true });
    await expect(confirm).toContainText("Members lose access granted by this team");
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByLabel("Team name", { exact: true })).toHaveValue("UI renamed team");
    await page.getByRole("button", { name: "Delete team", exact: true }).click();
    await confirm.getByRole("button", { name: "Delete team", exact: true }).click();
    await expect(page.getByRole("region", { name: "Organization people", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^UI renamed team/ })).toHaveCount(0);
  } finally {
    const teams: Array<{ id: string; revision: number }> = await (await page.request.get("/v1/teams")).json();
    const remaining = teams.find((row) => row.id === team.id);
    if (remaining) await mutate(page.request, `/teams/${remaining.id}/delete`, remaining.revision, {});
  }
});
