import { expect, test } from "@playwright/test";
import { projectId, signIn } from "./helpers.ts";

test("project deletion confirms the name and finishes through a durable job", async ({ page }) => {
  await signIn(page, "Pawel");
  const created = await page.request.post("/v1/projects", {
    headers: { "idempotency-key": crypto.randomUUID() },
    data: {
      name: `Delete ${Date.now()}`,
      prompt: "A static bakery site",
      preset: "custom",
      source: "veltic",
      model: "GPT-6 Astra",
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { project } = await created.json();
  await page.goto(`/settings/project/general?id=${project.id}`);
  await page.getByRole("button", { name: "Delete project", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Delete ${project.name}?` });
  await expect(dialog.getByRole("button", { name: "Keep project" })).toBeFocused();
  await expect(dialog).toContainText("other people’s private workspaces");
  await expect(dialog).toContainText("GitHub and billing records stay");
  const remove = dialog.getByRole("button", { name: "Delete project", exact: true });
  await expect(remove).toBeDisabled();
  await dialog.getByRole("textbox").fill("wrong name");
  await expect(remove).toBeDisabled();
  await page.screenshot({ path: "/tmp/hosted-delete-project-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(remove).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: "/tmp/hosted-delete-project-mobile.png" });
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(remove).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `/tmp/hosted-delete-project-${width}.png` });
  }
  await dialog.getByRole("textbox").fill(project.name);
  await remove.click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible({ timeout: 20_000 });
  const projects: Array<{ id: string }> = await (await page.request.get("/v1/projects")).json();
  expect(projects.some((row) => row.id === project.id)).toBe(false);
});

test("project members do not see the delete action", async ({ page }) => {
  await signIn(page, "Sarah");
  const id = await projectId(page, "lumen");
  await page.goto(`/settings/project/general?id=${id}`);
  await expect(page.getByRole("dialog", { name: "Project settings", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete project", exact: true })).toHaveCount(0);
});
