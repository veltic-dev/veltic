import { mkdir } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { WEB } from "./env.ts";
import { revealSettingsDetail, projectId, setPrefs, signIn } from "./helpers.ts";

const destination = "/tmp/veltic-deleg/shots/ui-2-r2";
test.skip(process.env.UI_PEOPLE_SHOTS !== "1", "Run with UI_PEOPLE_SHOTS=1 to save the design review screenshots.");

async function post(request: APIRequestContext, path: string, revision: number, data: object) {
  const response = await request.post(`/v1${path}`, {
    headers: { "idempotency-key": crypto.randomUUID(), "if-match": String(revision) },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function createInvitation(request: APIRequestContext, email: string, project?: string) {
  const organization = await (await request.get("/v1/organization/settings")).json();
  const invitation = await post(request, "/organization/join-invitations", organization.revision, {
    email,
    role: "member",
    projects: project ? [{ projectId: project, role: "member" }] : [],
  });
  const messages: Array<{ invitationId: string | null; text: string }> = await (
    await request.get("/api/dev/outbox")
  ).json();
  const message = messages.find((row) => row.invitationId === invitation.id)!;
  return { ...invitation, token: message.text.match(/token=([^\s]+)/)![1]! };
}

async function revoke(request: APIRequestContext, id: string) {
  const invitations: Array<{ id: string; status: string; revision: number }> = await (
    await request.get("/v1/organization/join-invitations")
  ).json();
  const invitation = invitations.find((row) => row.id === id && row.status === "pending");
  if (invitation) await post(request, `/organization/join-invitations/${id}/revoke`, invitation.revision, {});
}

for (const width of [1280, 390]) {
  for (const theme of ["dark", "light"] as const) {
    test(`UI-2 screenshots at ${width}px in ${theme}`, async ({ page, request, browser }) => {
      test.setTimeout(120_000);
      await mkdir(destination, { recursive: true });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      const shot = async (surface: string, target: Page = page) => {
        await target.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        });
        expect(await target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        for (const modal of await target.getByRole("dialog").all())
          expect(await modal.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        await target.screenshot({
          path: `${destination}/${surface}-${width}-${theme}.png`,
          fullPage: true,
          animations: "disabled",
        });
      };
      const settings = async (scope: string, section: string, id?: string) => {
        await page.goto(`/settings/${scope}/${section}${id ? `?id=${id}` : ""}`);
        await revealSettingsDetail(page);
        await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
      };
      await signIn(page, "Pawel");
      const me = await (await page.request.get("/v1/me")).json();
      await setPrefs(page, { appearance: { ...me.prefs.appearance, theme } });
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const lumen = await projectId(page, "lumen");
      const organization = await (await page.request.get("/v1/organization/settings")).json();
      const team = await post(page.request, "/teams", organization.revision, {
        name: "Design",
        settings: { monthlyBudget: 120 },
      });
      let current = await post(page.request, `/teams/${team.id}/member`, team.revision, {
        userId: "user_sarah",
        present: true,
      });
      current = await post(page.request, `/teams/${team.id}/member`, current.revision, {
        userId: "user_pawel",
        present: true,
      });
      await post(page.request, `/teams/${team.id}/project`, current.revision, {
        projectId: lumen,
        present: true,
        role: "member",
      });
      const invitation = await createInvitation(page.request, `ui-shots-${width}-${theme}@example.com`, lumen);
      const signed = await request.post("/api/auth/sign-in/email", {
        headers: { origin: WEB },
        data: { email: "olga@example.com", password: "veltic-dev-password" },
      });
      expect(signed.ok()).toBe(true);
      const orbitProjects: Array<{ id: string }> = await (await request.get("/v1/projects")).json();
      const pending = await createInvitation(request, "pawel@example.com", orbitProjects[0]!.id);
      const context = await browser.newContext({
        baseURL: WEB,
        viewport: { width, height: width === 390 ? 844 : 1000 },
      });
      await context.addInitScript((chosenTheme) => {
        localStorage.setItem("veltic.appearance.v1", JSON.stringify({ theme: chosenTheme }));
      }, theme);
      try {
        await settings("organization", "people");
        await expect(page.getByRole("button", { name: `Revoke invitation for ${invitation.email}` })).toBeVisible();
        await shot("organization-people");
        await page
          .getByRole("heading", { name: "Pending invitations", exact: true })
          .evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
        await shot("pending-invitations");
        await page.getByRole("dialog").getByRole("button", { name: "Invite", exact: true }).click();
        await page.getByLabel("Emails", { exact: true }).fill("alex@example.com, jo@example.com");
        await page.getByRole("button", { name: "Lumen", exact: true }).click();
        await page
          .getByRole("form", { name: "Invite people" })
          .evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
        await shot("invite-people");
        await page.getByRole("form", { name: "Invite people" }).getByRole("button", { name: "Cancel" }).click();
        await page.getByRole("button", { name: "Create a team", exact: true }).click();
        await page.getByLabel("Name", { exact: true }).fill("Platform");
        await page
          .getByRole("form", { name: "Create a team" })
          .evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
        await shot("create-team");
        await page.getByRole("form", { name: "Create a team" }).getByRole("button", { name: "Cancel" }).click();
        await page.getByRole("button", { name: /^Design/ }).click();
        await expect(page.getByLabel("Team member Sarah", { exact: true })).toHaveAttribute("aria-pressed", "true");
        await page.getByRole("region", { name: "Design team settings", exact: true }).evaluate((element) => {
          if (element.parentElement) element.parentElement.scrollTop = 0;
        });
        await shot("team-settings");
        await page.getByRole("button", { name: "Delete team", exact: true }).click();
        await shot("delete-team");
        await page
          .getByRole("group", { name: "Delete team confirmation", exact: true })
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        await page
          .getByLabel("Team project Lumen", { exact: true })
          .locator("..")
          .evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
        await shot("team-project-access");
        await settings("project", "people", lumen);
        await expect(page.getByRole("dialog")).toContainText("via Design team");
        await shot("project-people");
        await settings("organization", "billing");
        await page
          .getByRole("region", { name: "Organization spend", exact: true })
          .evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
        for (const [name, suffix] of [
          ["Members", "members"],
          ["Projects", "projects"],
          ["Teams", "teams"],
        ]) {
          await page.getByRole("radio", { name, exact: true }).check();
          await shot(`billing-${suffix}`);
        }
        await settings("personal", "general");
        await expect(page.getByRole("dialog")).toContainText("Your organization's billing admins");
        await shot("profile");
        await settings("organization", "network");
        await expect(page.getByRole("heading", { name: "Always allowed", exact: true })).toBeVisible();
        await shot("organization-network");
        await page
          .getByRole("heading", { name: "Also allowed", exact: true })
          .evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
        await shot("organization-network-hosts");
        await page.getByRole("button", { name: "Add host", exact: true }).click();
        await page.getByLabel("Hostname", { exact: true }).fill("api.partner.example.com");
        await page.getByLabel("Hostname", { exact: true }).scrollIntoViewIfNeeded();
        await shot("allow-host");
        const projectSettings = await (await page.request.get(`/v1/projects/${lumen}/settings`)).json();
        await post(page.request, `/projects/${lumen}/settings`, projectSettings.revision, {
          patch: { name: projectSettings.name },
        });
        await settings("organization", "audit");
        await expect(page.getByRole("region", { name: "Organization audit log", exact: true })).toBeVisible();
        await shot("organization-audit");
        if (width === 390) {
          await page.getByRole("button", { name: /^Filter/ }).click();
          await expect(page.getByRole("dialog", { name: "Filter audit log" })).toBeVisible();
          await page
            .getByRole("dialog", { name: "Filter audit log" })
            .getByLabel("Dates", { exact: true })
            .selectOption("custom");
          await shot("audit-filters");
          await page.getByRole("button", { name: "Show results", exact: true }).click();
        }
        await page.goto("/");
        await expect(page.getByRole("main")).toContainText("Orbit Co invited you");
        await shot("home-invitation");
        const publicPage = await context.newPage();
        await publicPage.goto(`/join#token=${invitation.token}`);
        await expect(publicPage.getByRole("button", { name: "Join", exact: true })).toBeVisible();
        await shot("join", publicPage);
        await publicPage.goto("/sign-in");
        await expect(publicPage.getByLabel("Password", { exact: true })).toBeVisible();
        await shot("sign-in-password", publicPage);
        await publicPage.getByRole("button", { name: "Email me a link or code", exact: true }).click();
        await publicPage.getByLabel("Email", { exact: true }).fill("pawel@example.com");
        await shot("sign-in-email", publicPage);
        await publicPage.getByRole("button", { name: "Send", exact: true }).click();
        await expect(publicPage.getByRole("textbox", { name: "Digit 1", exact: true })).toBeVisible();
        await shot("sign-in-code", publicPage);
        await publicPage.goto("/sign-in");
        await publicPage.getByRole("link", { name: "Use an invitation code", exact: true }).click();
        await expect(publicPage.getByLabel("Invitation ID", { exact: true })).toBeVisible();
        await shot("invitation-code", publicPage);
      } finally {
        await context.close();
        await revoke(page.request, invitation.id);
        await revoke(request, pending.id);
        const teams: Array<{ id: string; revision: number }> = await (await page.request.get("/v1/teams")).json();
        const found = teams.find((row) => row.id === team.id);
        if (found) await post(page.request, `/teams/${team.id}/delete`, found.revision, {});
        await setPrefs(page, { appearance: me.prefs.appearance });
      }
    });
  }
}
