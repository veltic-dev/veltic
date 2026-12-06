import { test, expect, type Page } from "@playwright/test";

const key = "veltic.mvp.v1";
async function switchUser(page: Page, name: "Pawel" | "Sarah") {
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: "Demo tools", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: new RegExp(`${name} View`) }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
}
async function publishSignIn(page: Page) {
  await page.goto("agent.html?id=email-signin");
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await page.getByRole("button", { name: "Share for review", exact: true }).click();
  await page.goto("project.html?project=lumen&task=LUM-21");
  await expect(page.getByRole("dialog")).toContainText("Snapshot from Pawel");
}

test("task discussion, attachments and scope persist for another member", async ({ page }) => {
  await page.goto("project.html?project=lumen&task=LUM-24");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Task discussion", { exact: true }).click();
  await dialog.getByLabel("Task comment", { exact: true }).fill("The report must include the selected date range.");
  await dialog.getByLabel("Attachment (optional)").setInputFiles({ name: "example.txt", mimeType: "text/plain", buffer: Buffer.from("date,event\n2026-09-19,signup") });
  await dialog.getByRole("button", { name: "Post comment", exact: true }).click();
  await expect(dialog.getByRole("link", { name: "example.txt" })).toBeVisible();
  await dialog.getByText(/Scope and priority/).click();
  await dialog.getByLabel("Priority", { exact: true }).selectOption("high");
  await dialog.getByLabel("Blocked by", { exact: true }).selectOption("LUM-21");
  await dialog.getByRole("checkbox", { name: /lumen-api/ }).uncheck();
  await dialog.getByRole("button", { name: "Save task", exact: true }).click();
  await switchUser(page, "Sarah");
  await page.goto("project.html?project=lumen&task=LUM-24");
  await expect(dialog).toContainText("The report must include the selected date range.");
  await expect(dialog.getByRole("link", { name: "example.txt" })).toBeVisible();
  await expect(dialog).toContainText("Blocked by:");
  await dialog.getByText(/Scope and priority/).click();
  await expect(dialog.getByLabel("Priority", { exact: true })).toHaveValue("high");
  await expect(dialog.getByRole("checkbox", { name: /lumen-api/ })).not.toBeChecked();
  await expect(dialog.getByLabel("Blocked by", { exact: true })).toHaveValue("LUM-21");
});

test("review feedback revises private code and publishes a new immutable candidate", async ({ page }) => {
  await publishSignIn(page);
  const original = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).sharedChanges.find((s: any) => s.task === "LUM-21"), key);
  await page.getByRole("button", { name: "Close dialog" }).click();
  await switchUser(page, "Sarah");
  await page.goto("project.html?project=lumen&task=LUM-21");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Review discussion", { exact: true }).click();
  await dialog.getByLabel("Review comment", { exact: true }).fill("Trim whitespace in the email address before submitting.");
  await dialog.getByLabel("Review outcome").selectOption("request");
  await dialog.getByRole("button", { name: "Post review", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Merge 3 files into main" })).toBeDisabled();
  await expect(dialog).not.toContainText("Send selected feedback to my agent");
  await page.getByRole("button", { name: "Close dialog" }).click();
  await switchUser(page, "Pawel");
  await page.goto("project.html?project=lumen&task=LUM-21");
  await dialog.getByRole("checkbox", { name: "Send this thread to my agent" }).check();
  await dialog.getByRole("button", { name: "Send selected feedback to my agent" }).click();
  await dialog.getByRole("link", { name: "Open agent feedback" }).click();
  await page.getByRole("button", { name: "Pause agent", exact: true }).click();
  await page.getByRole("button", { name: "Apply review feedback" }).click();
  await expect(page.getByTestId("notification")).toContainText("Start or resume this workspace");
  await page.getByRole("button", { name: "Resume agent", exact: true }).click();
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    state.agents.find((a: any) => a.id === "email-signin").files["lumen-web"]["src/pages/login.tsx"] += "\n// My newer private attempt\n";
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  await page.getByRole("button", { name: "Apply review feedback" }).click();
  await expect(dialog).toContainText("Preserve your newer work");
  await dialog.getByRole("button", { name: "Save checkpoint and apply feedback" }).click();
  const retained = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).agents.find((a: any) => a.id === "email-signin").checkpoints, key);
  expect(retained.some((c: any) => c.files["lumen-web"]["src/pages/login.tsx"].includes("My newer private attempt"))).toBe(true);
  await page.getByRole("button", { name: "Share revised snapshot", exact: true }).click();
  await page.getByRole("button", { name: "Share for review", exact: true }).click();
  const snapshots = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).sharedChanges.filter((s: any) => s.task === "LUM-21"), key);
  expect(snapshots).toHaveLength(2);
  expect(snapshots[0].changes).toEqual(original.changes);
  expect(snapshots[0].status).toBe("superseded");
  expect(snapshots[1].candidate).not.toBe(original.candidate);
  expect(snapshots[1].version).toBe(2);
  expect(snapshots[1].comments[0].resolved).toBe(false);
  expect(snapshots[1].comments[0].addressed).toBe(true);
  expect(snapshots[1].checkRuns.every((c: any) => c.candidate === snapshots[1].candidate)).toBe(true);
  await page.goto("project.html?project=lumen&task=LUM-21");
  await expect(dialog).toContainText("Version 2");
  await expect(dialog).toContainText("Previous snapshot");
  await expect(dialog.getByRole("button", { name: /Merge .* files? into main/ })).toBeDisabled();
  await page.getByRole("button", { name: "Close dialog" }).click();
  await switchUser(page, "Sarah");
  await page.goto("project.html?project=lumen&task=LUM-21");
  await dialog.getByRole("button", { name: "Resolve thread", exact: true }).click();
  await expect(dialog.getByRole("button", { name: /Merge .* files? into main/ })).toBeEnabled();
});

test("checks are candidate-bound and failed checks prevent merge", async ({ page }) => {
  await publishSignIn(page);
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const share = state.sharedChanges.find((s: any) => s.task === "LUM-21");
    share.checkRuns[0].candidate = "old-candidate";
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Checks are outdated");
  await expect(dialog.getByRole("button", { name: "Merge 3 files into main" })).toBeDisabled();
  await dialog.getByText(/of .* checks passed · s/).click();
  await dialog.getByRole("button", { name: "Run candidate checks" }).click();
  await expect(dialog.getByRole("button", { name: "Merge 3 files into main" })).toBeEnabled();
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const share = state.sharedChanges.find((s: any) => s.task === "LUM-21");
    share.checkRuns[0].status = "failed";
    share.checkRuns[0].output = "Expected email validation before request.";
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  await expect(dialog).toContainText("Required checks must pass");
  await dialog.getByText(/of .* checks passed · s/).click();
  await dialog.getByRole("button", { name: "Run candidate checks" }).click();
  await expect(dialog.getByRole("button", { name: "Merge 3 files into main" })).toBeDisabled();
});

test("unscripted review feedback needs an explicit file correction before a new snapshot", async ({ page }) => {
  await page.goto("agent.html?id=email-signin");
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const agent = state.agents.find((a: any) => a.id === "email-signin");
    agent.files = Object.fromEntries(agent.repos.map((id: string) => [id, { ...state.repositories.find((r: any) => r.id === id).files }]));
    agent.files["lumen-web"]["README.md"] += "\n## Getting started\nRun pnpm dev.\n";
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await page.getByRole("button", { name: "Share for review", exact: true }).click();
  await page.goto("project.html?project=lumen&task=LUM-21");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Review discussion", { exact: true }).click();
  await dialog.getByLabel("Review comment", { exact: true }).fill("Explain how to run the test suite.");
  await dialog.getByLabel("Review outcome").selectOption("request");
  await dialog.getByRole("button", { name: "Post review", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "Send this thread to my agent" }).check();
  await dialog.getByRole("button", { name: "Send selected feedback to my agent" }).click();
  await dialog.getByRole("link", { name: "Open agent feedback" }).click();
  await page.getByRole("button", { name: "Apply review feedback" }).click();
  await expect(dialog).toContainText("Edit the review correction");
  await dialog.getByRole("button", { name: "Save private correction" }).click();
  await expect(page.getByTestId("notification")).toContainText("Make a change to the file");
  const contents = await dialog.getByLabel("Revised file contents").inputValue();
  await dialog.getByLabel("Revised file contents").fill(contents + "\nRun pnpm test to check the app.\n");
  await dialog.getByRole("button", { name: "Save private correction" }).click();
  await page.getByRole("button", { name: "Share revised snapshot", exact: true }).click();
  await page.getByRole("button", { name: "Share for review", exact: true }).click();
  const snapshots = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).sharedChanges.filter((s: any) => s.task === "LUM-21"), key);
  expect(snapshots).toHaveLength(2);
  expect(snapshots[0].changes[0].content).not.toContain("Run pnpm test");
  expect(snapshots[1].changes[0].content).toContain("Run pnpm test");
  expect(snapshots[1].comments[0].resolved).toBe(false);
});

test("partial merge truthfully retains remaining work and retry preserves first result", async ({ page }) => {
  await publishSignIn(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Try a merge interruption", { exact: true }).click();
  await dialog.getByRole("button", { name: "Interrupt next merge" }).click();
  await dialog.getByRole("button", { name: "Merge 3 files into main" }).click();
  await expect(dialog).toContainText("Partially merged");
  await expect(dialog).toContainText("Not merged. Retry is available.");
  const first = await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    return { task: state.tasks.find((t: any) => t.id === "LUM-21").status, share: state.sharedChanges.find((s: any) => s.task === "LUM-21") };
  }, key);
  expect(first.task).toBe("review");
  expect(first.share.mergeResults["lumen-web"].merged).toBe(true);
  expect(first.share.mergeResults["lumen-api"].merged).toBe(false);
  await page.reload();
  await dialog.getByRole("button", { name: "Retry remaining repositories" }).click();
  await expect(dialog).toContainText("Merged into main");
  const last = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).sharedChanges.find((s: any) => s.task === "LUM-21"), key);
  expect(last.mergeResults["lumen-web"].sha).toBe(first.share.mergeResults["lumen-web"].sha);
  expect(last.mergeResults["lumen-api"].merged).toBe(true);
});

test("stale review is reconciled privately before a replacement is published", async ({ page }) => {
  await publishSignIn(page);
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key)!);
    const repo = state.repositories.find((r: any) => r.id === "lumen-web");
    const agent = state.agents.find((a: any) => a.id === "email-signin");
    agent.files["lumen-web"]["notes/private-draft.md"] = "Unrelated private work, keep unpublished.";
    agent.files["lumen-web"]["src/components/button.tsx"] += "\n// Private button exploration\n";
    repo.sha = "new-main";
    repo.files["README.md"] += "\nNew published instructions.\n";
    repo.files["src/components/button.tsx"] += "\n// Published button change\n";
    localStorage.setItem(key, JSON.stringify(state));
  }, key);
  await page.reload();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Base moved");
  await dialog.getByRole("button", { name: "Update in my workspace" }).click();
  await expect(dialog).toContainText("Reconcile in your workspace");
  await expect(dialog).toContainText("Your unshared work also changed this file");
  await dialog.getByRole("button", { name: "Apply resolution privately" }).click();
  await expect(page).toHaveURL(/agent.html\?id=email-signin/);
  const beforeShare = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key);
  expect(beforeShare.repositories.find((r: any) => r.id === "lumen-web").sha).toBe("new-main");
  expect(beforeShare.sharedChanges.find((s: any) => s.task === "LUM-21").status).toBe("review");
  const privateFiles = beforeShare.agents.find((a: any) => a.id === "email-signin").files["lumen-web"];
  expect(privateFiles["README.md"]).toContain("New published instructions");
  expect(privateFiles["notes/private-draft.md"]).toContain("Unrelated private work");
  expect(privateFiles["src/components/button.tsx"]).toContain("Private button exploration");
  await page.getByRole("button", { name: "Share revised snapshot" }).click();
  await expect(dialog.getByRole("checkbox", { name: /notes\/private-draft.md/ })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /src\/components\/button.tsx/ })).not.toBeChecked();
  await page.getByRole("button", { name: "Share for review" }).click();
  await page.goto("project.html?project=lumen&task=LUM-21");
  await expect(dialog).toContainText("Version 2");
  await expect(dialog.getByRole("button", { name: /Merge .* files? into main/ })).toBeEnabled();
  await dialog.getByRole("button", { name: "Merge 3 files into main" }).click();
  const published = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).repositories.find((r: any) => r.id === "lumen-web").files, key);
  expect(published["README.md"]).toContain("New published instructions");
  expect(published["src/components/button.tsx"]).toContain("Published button change");
  expect(published["src/components/button.tsx"]).not.toContain("Private button exploration");
  expect(published["notes/private-draft.md"]).toBeUndefined();
});

for (const destination of ["another task", "already merged task"])
  test(`publishing a correction preserves the prior review on ${destination}`, async ({ page }) => {
    await publishSignIn(page);
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Review discussion", { exact: true }).click();
    await dialog.getByLabel("Review comment", { exact: true }).fill("Trim whitespace before submitting the email.");
    await dialog.getByRole("button", { name: "Post review", exact: true }).click();
    await dialog.getByRole("checkbox", { name: "Send this thread to my agent" }).check();
    await dialog.getByRole("button", { name: "Send selected feedback to my agent" }).click();
    await dialog.getByRole("link", { name: "Open agent feedback" }).click();
    await page.getByRole("button", { name: "Apply review feedback" }).click();
    if (destination === "already merged task") {
      await page.goto("project.html?project=lumen&task=LUM-21");
      await dialog.getByRole("button", { name: "Merge 3 files into main" }).click();
      await page.goto("agent.html?id=email-signin");
    }
    await page.getByRole("button", { name: "Share revised snapshot" }).click();
    if (destination === "another task") await dialog.getByLabel("Project task").selectOption("LUM-24");
    await dialog.getByRole("button", { name: "Share for review" }).click();
    const reviews = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).sharedChanges.filter((s: any) => s.author === "pawel"), key);
    expect(reviews).toHaveLength(2);
    expect(reviews[0].status).toBe(destination === "another task" ? "review" : "merged");
    expect(reviews[0].replacedBy).toBeUndefined();
    expect(reviews[1].task).toBe(destination === "another task" ? "LUM-24" : "LUM-21");
    expect(reviews[1].comments).toEqual([]);
  });

test("membership removal revokes access and invitations can be accepted by the recipient", async ({ page }) => {
  await page.goto("project.html?project=lumen");
  await page.getByRole("button", { name: "2 members", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await dialog.getByRole("button", { name: "Remove member", exact: true }).click();
  await expect(dialog).not.toContainText("sarah@example.com · Project member");
  await dialog.getByLabel("Invite by email").fill("sarah@example.com");
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await switchUser(page, "Sarah");
  await expect(page.getByRole("region", { name: "Project invitations" })).toContainText("Lumen");
  await page.goto("project.html?project=lumen");
  await expect(page.getByRole("heading", { name: "Project unavailable" })).toBeVisible();
  await page.goto("index.html");
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await page.goto("project.html?project=lumen");
  await expect(page.getByRole("region", { name: "Project Kanban board" })).toBeVisible();
  await page.goto("agent.html?id=email-signin");
  await expect(page.getByRole("heading", { name: "This workspace is private" })).toBeVisible();
});

test("GitHub divergence creates private reviewable resolution without changing published main", async ({ page }) => {
  await page.goto("repository.html?repo=lumen-web");
  await page.getByRole("button", { name: /GitHub/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Try a diverged GitHub branch", { exact: true }).click();
  await dialog.getByRole("button", { name: "Simulate incoming changes" }).click();
  await dialog.getByRole("button", { name: "Reconcile in my workspace" }).click();
  await dialog.getByRole("button", { name: "Apply resolution privately" }).click();
  const state = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key);
  expect(state.repositories.find((r: any) => r.id === "lumen-web").files["README.md"]).not.toContain("Use Node 22");
  expect(state.agents.find((a: any) => a.id === "email-signin").files["lumen-web"]["README.md"]).toContain("Use Node 22");
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  await page.getByRole("button", { name: "Share for review" }).click();
  await page.goto("project.html?project=lumen&task=LUM-21");
  await dialog.getByRole("button", { name: /Merge .* files? into main/ }).click();
  const merged = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).repositories.find((r: any) => r.id === "lumen-web"), key);
  expect(merged.files["README.md"]).toContain("Use Node 22");
  expect(merged.sync).toBe("ahead");
});
