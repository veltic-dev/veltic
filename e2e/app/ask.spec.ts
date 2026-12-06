import { setThemeInstant } from "./helpers.ts";
import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { projectId, signIn } from "./helpers.ts";

/* Ask Veltic: the launcher box and ⌘K open the same conversation; answers link what you can
   see; actions come back as plans you approve, and decisions Ask never makes open their
   dialog. Sarah starts the agent, so Pawel's seeded agents stay as other tests expect. */
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const shots = "/tmp/veltic-ui/polish-pass/ask-tanstack";
interface Snapshot {
  text: string;
  status: string | null;
  links: number;
  plan: boolean;
}

async function observeTurn(page: Page, question: string) {
  await page.evaluate((q) => {
    const state = window as typeof window & { askSnapshots: Snapshot[]; askObserver?: MutationObserver };
    state.askObserver?.disconnect();
    state.askSnapshots = [];
    state.askObserver = new MutationObserver(() => {
      const turn = [...document.querySelectorAll("article")].find(
        (el) => el.getAttribute("aria-label") === q.slice(0, 60),
      );
      if (!turn) return;
      const snapshot = {
        text: turn.textContent ?? "",
        status: turn.getAttribute("data-status"),
        links: turn.querySelectorAll("a").length,
        plan: Boolean(turn.querySelector('[aria-label^="Plan:"]')),
      };
      if (JSON.stringify(snapshot) !== JSON.stringify(state.askSnapshots.at(-1))) state.askSnapshots.push(snapshot);
    });
    state.askObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-status"],
    });
  }, question);
}

const snapshots = (page: Page) =>
  page.evaluate(() => (window as typeof window & { askSnapshots: Snapshot[] }).askSnapshots);

async function askFromHome(page: Page, question: string) {
  const input = page.getByRole("search").getByRole("textbox", { name: "Ask Veltic" });
  await input.fill(question);
  await input.press("Enter");
  return page.getByRole("dialog", { name: "Ask Veltic" });
}

test("the launcher box and ⌘K ask Veltic, and answers link your own agents", async ({ page }) => {
  const threadIds: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/ask/chat") threadIds.push(request.postDataJSON().threadId);
  });
  await signIn(page, "Pawel");
  await page.getByRole("search").getByRole("textbox", { name: "Ask Veltic" }).fill("What needs me?");
  await page.getByRole("search").getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  const ask = page.getByRole("dialog", { name: "Ask Veltic" });
  await expect(ask).toBeVisible();
  const log = ask.getByRole("log", { name: "Ask Veltic conversation" });
  await expect(log).toContainText("need you");
  await expect(log.getByRole("link", { name: "CSV validation" }).first()).toBeVisible();
  await expect(ask).toContainText("Sees only what you can see. Actions wait for your approval.");
  await expect(ask.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  await ask.getByRole("textbox", { name: "Ask Veltic" }).press("ArrowUp");
  await expect(ask.getByRole("textbox", { name: "Ask Veltic" })).toHaveValue("What needs me?");
  await ask.getByRole("textbox", { name: "Ask Veltic" }).fill("");

  await ask.getByRole("button", { name: "New conversation" }).click();
  await expect(log.getByRole("heading", { name: "Ask Veltic" })).toBeVisible();
  await ask.getByRole("textbox", { name: "Ask Veltic" }).press("Backspace");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();

  await palette.getByLabel("Search or jump to").fill("what did my agents do overnight");
  await expect(palette.getByRole("option").first()).toContainText("Ask Veltic");
  await palette.getByLabel("Search or jump to").press("Enter");
  await expect(ask.getByRole("log")).toContainText("Here's the latest from your agents");
  await expect(ask.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  expect(threadIds).toHaveLength(2);
  expect(threadIds[1]).not.toBe(threadIds[0]);
  await page.keyboard.press("Escape");

  await page.keyboard.press(`${MOD}+k`);
  await palette.getByLabel("Search or jump to").fill("csv");
  await palette.getByLabel("Search or jump to").press("Tab");
  await expect(ask).toBeVisible();
  await expect(ask.getByRole("log")).toContainText("Here's the latest from your agents");
});

test("text streams as labels before final links and the unchanged approval card", async ({ page }) => {
  await signIn(page, "Pawel");
  const question = "Pause CSV validation";
  await observeTurn(page, question);
  const ask = await askFromHome(page, question);
  const turn = ask.getByRole("article", { name: question, exact: true });
  await expect(turn.getByRole("region", { name: "Plan: Pause an agent" })).toContainText("Needs your approval");
  await expect(turn.getByRole("link", { name: "CSV validation", exact: true })).toBeVisible();
  const seen = await snapshots(page);
  const partial = seen.filter((snapshot) => snapshot.status === "streaming");
  expect(new Set(partial.map((snapshot) => snapshot.text)).size).toBeGreaterThan(1);
  expect(partial.every((snapshot) => !snapshot.links && !snapshot.plan)).toBe(true);
  expect(partial.some((snapshot) => snapshot.text.includes("CSV validation"))).toBe(true);
  expect(partial.every((snapshot) => !/\[(?:agent|task|project):/.test(snapshot.text))).toBe(true);
  expect(seen.at(-1)).toMatchObject({ status: "done", links: 1, plan: true });
});

test("Stop keeps the partial answer, and the next question completes", async ({ page }) => {
  const messageCounts: number[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/ask/chat") messageCounts.push(request.postDataJSON().messages.length);
  });
  await signIn(page, "Pawel");
  const question = "What did my agents do overnight?";
  // Stop on the first visible text before a fast mock stream can finish during actionability checks.
  const stopped = page.evaluate(
    (q) =>
      new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
          const dialog = document.querySelector('[role="dialog"][aria-label="Ask Veltic"]');
          const turn = [...(dialog?.querySelectorAll("article") ?? [])].find(
            (el) => el.getAttribute("aria-label") === q,
          );
          const stop = [...(dialog?.querySelectorAll("button") ?? [])].find((el) => el.textContent?.trim() === "Stop");
          if (turn?.getAttribute("data-status") !== "streaming" || !turn.textContent?.includes("Here's") || !stop)
            return;
          observer.disconnect();
          stop.click();
          resolve();
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      }),
    question,
  );
  const ask = await askFromHome(page, question);
  const turn = ask.getByRole("article", { name: question, exact: true });
  await stopped;
  await expect(turn).toHaveAttribute("data-status", "done");
  const stoppedText = await turn.textContent();
  expect(stoppedText?.length).toBeGreaterThan(question.length);
  await expect(turn.getByRole("link")).toHaveCount(0);
  await expect(ask.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  const input = ask.getByRole("textbox", { name: "Ask Veltic" });
  await input.fill("What needs me?");
  await input.press("Enter");
  const next = ask.getByRole("article", { name: "What needs me?", exact: true });
  await expect(next.getByRole("link", { name: "CSV validation", exact: true }).first()).toBeVisible();
  await expect(turn).toHaveText(stoppedText ?? "");
  expect(messageCounts).toEqual([1, 1]);
});

test("a project scope chip widens the streamed request to all projects", async ({ page }) => {
  await signIn(page, "Pawel");
  const lumen = await projectId(page, "lumen");
  await page.goto(`/projects/${lumen}`);
  await page.getByRole("button", { name: "Search or jump to", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox", { name: "Search or jump to" }).press("Tab");
  const ask = page.getByRole("dialog", { name: "Ask Veltic" });
  await expect(ask.getByRole("button", { name: "Scope: Lumen. Widen to all your projects" })).toBeVisible();
  await ask.getByRole("button", { name: "Scope: Lumen. Widen to all your projects" }).click();
  await expect(ask.getByRole("button", { name: "Scope: all your projects. Narrow to Lumen" })).toBeVisible();
  const request = page.waitForRequest((r) => new URL(r.url()).pathname === "/ask/chat");
  await ask.getByRole("textbox", { name: "Ask Veltic" }).fill("What needs me?");
  await ask.getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  expect((await request).postDataJSON().forwardedProps.projectId).toBeNull();
  await expect(ask.getByRole("link", { name: "CSV validation", exact: true }).first()).toBeVisible();
});

test("the existing panel and phone sheet in light and dark", async ({ page }) => {
  await mkdir(shots, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "Pawel");
  const ask = await askFromHome(page, "Pause CSV validation");
  await expect(ask.getByRole("region", { name: "Plan: Pause an agent" })).toContainText("Needs your approval");
  await expect(ask.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  for (const theme of ["light", "dark"])
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await setThemeInstant(page, theme);
      await expect(ask.getByRole("textbox", { name: "Ask Veltic" })).toBeVisible();
      await expect(ask.getByRole("button", { name: "Pause agent", exact: true })).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (viewport.width === 390) {
        await expect
          .poll(async () => {
            const bounds = await ask.boundingBox();
            return {
              left: Boolean(bounds && bounds.x >= 0),
              width: Boolean(bounds && bounds.width <= viewport.width),
              height: Boolean(bounds && bounds.height >= viewport.height - 2),
            };
          })
          .toEqual({ left: true, width: true, height: true });
      }
      await page.screenshot({ path: `${shots}/ask-plan-${viewport.width}-${theme}.png`, animations: "disabled" });
    }
});

test("a plan starts nothing until you approve it", async ({ page }) => {
  await signIn(page, "Sarah");
  await page
    .getByRole("search")
    .getByRole("textbox", { name: "Ask Veltic" })
    .fill("Start an agent to add a dark mode toggle in Lumen");
  await page.getByRole("search").getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  const plan = page.getByRole("region", { name: "Plan: Start an agent" });
  await expect(plan).toContainText("Needs your approval");
  await expect(plan).toContainText("Lumen");
  await plan.getByRole("button", { name: "Start agent" }).click();
  await expect(plan).toContainText("Done");
  await plan.getByRole("link", { name: "Open workspace" }).click();
  await expect(page).toHaveURL(/\/agents\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: /dark mode toggle/i }).first()).toBeVisible();
});

test("decisions Ask never makes open their own dialog", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.getByRole("search").getByRole("textbox", { name: "Ask Veltic" }).fill("Discard the email sign-in changes");
  await page.getByRole("search").getByRole("textbox", { name: "Ask Veltic" }).press("Enter");
  const handoff = page.getByRole("region", { name: "Discarding is confirmed in the workspace" });
  await expect(handoff).toContainText("Your decision");
  await handoff.getByRole("button", { name: "Review what would be discarded" }).click();
  await expect(page).toHaveURL(/\/agents\/[0-9a-f-]+$/);
  const confirm = page.getByRole("dialog", { name: "Discard working changes?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Keep changes" }).click();
  await expect(confirm).toBeHidden();
});
