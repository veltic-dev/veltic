import { expect, test, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import pg from "pg";
import { DATABASE_URL } from "./env.ts";
import { signIn } from "./helpers.ts";

const BINARY_PREFIX = "\u0001veltic:base64:";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAE/klEQVR4nO3SSY7cRhRFUa3PvZoqVUmKjn0TQTJ27J3YAROoScYdJGAgS+D7wBn+0bsffvnx9z9VBljggAcBNKAFHejBAEYwgRksYAURJLCBHRwgnz4oAAWgABSAAlAACuCaAfxaxq4ywAIHPAigAS3oQA8GMIIJzGABK4gggQ3s4AD5pAAUgAJQAApAASiAiwbwWxm7ygALHPAggAa0oAM9GMAIJjCDBawgggQ2sIMD5JMCUAAKQAEoAAWgAC4awO9l7CoDLHDAgwAa0IIO9GAAI5jADBawgggS2MAODpBPCkABKAAFoAAUgAK4aAB/lLGrDLDAAQ8CaEALOtCDAYxgAjNYwAoiSGADOzhAPikABaAAFIACUAAK4KIB/FnGrjLAAgc8CKABLehADwYwggnMYAEriCCBDezgAPmkABSAAlAACkABKICLBvBXGbvKAAsc8CCABrSgAz0YwAgmMIMFrCCCBDawgwPkkwJQAApAASgABaAALhrAxzJ2lQEWOOBBuHWV+1iGfxNBAhvYwQHySQE84BSAAlAACkABKID3EMCnMnaVARY44EG4dZX7VIZ/E0ECG9jBAfJJATzgFIACUAAKQAEogPcQwOcydpUBFjjgQbh1lftchn8TQQIb2MEB8kkBPOAUwP8UwOe2/HWgBwMYwQRmsIAVKAAFoAAUwOMC+FLGrjLAAgc8CLfuvS8lgC8d6MEARjCBGSxgBREksIEdHCCfFIACUAAKQAEoAAVw0QCeythVBljggAfh1r33VAJ46kAPBjCCCcxgASuIIIEN7OAA+aQAFIACUAAKQAEogIsG8FzGrjLAAgc8CLfuvecSwHMHejCAEUxgBgtYQQQJbGAHB8gnBaAAFIACUAAKQAFcNICvZewqAyxwwINw6977WgL42oEeDGAEE5jBAlYQQQIb2MEB8kkBKAAFoAAUgAJQABcN4KWMXWWABQ54EG7dey8lgJcO9GAAI5jADBawgggS2MAODpBPCkABKAAFoAAUgAK4aACvZewqAyxwwINw6957LQG8dqAHAxjBBGawgBVEkMAGdnCAfFIACkABKAAFoAAUwEUD+FbGrjLAAgc8CLfuvW8lgG8d6MEARjCBGSxgBREksIEdHCCffuoAftZTAApAASgABaAA3kMA38vYVQZY4IAH4dZV7nsZ/k0ECWxgBwfIJwXwgFMACkABKAAFoADeQwA/ythVBljggAfh1lXuRxn+TQQJbGAHB8gnBfCAUwAKQAHUAvhPA1rQgR4MYAQTmMECVqAAFMBDAzBl7CoDLHDAgwAa0IIO9GAAI5jADBawgggS2MAODpBPCkABKAAFoAAUgAK4aAC2jF1lgAUOeBBAA1rQgR4MYAQTmMECVhBBAhvYwQHySQEoAAWgABSAAlAAFw3AlbGrDLDAAQ8CaEALOtCDAYxgAjNYwAoiSGADOzhAPikABaAAFIACUAAK4KIB+DJ2lQEWOOBBAA1oQQd6MIARTGAGC1hBBAlsYAcHyCcFoAAUgAJQAApAAVw0gFDGrjLAAgc8CKABLehADwYwggnMYAEriCCBDezgAPmkABSAAlAACkABKICLBtCUsasMsMABDwJoQAs60IMBjGACM1jACiJIYAM7OEA+KQAFoAAUgAJQAArgogG0ZewqAyxwwIMAGtCCDvRgACOYwAwWsIIIEtjADg6QTwpAASiAKwfwL7qMnXlrxGanAAAAAElFTkSuQmCC";
const IMAGE = `data:image/png;base64,${PNG}`;
let projectToDelete: string | undefined;

async function sql<T>(fn: (db: pg.Client) => Promise<T>) {
  if (!/^\/veltic_e2e_/.test(new URL(DATABASE_URL).pathname))
    throw new Error("Binary fixtures require an e2e database");
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}
async function api<T>(page: Page, path: string, body?: unknown): Promise<T> {
  const response = await page.request.fetch(`/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
    ...(body === undefined ? {} : { data: body }),
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}
test.afterAll(async () => {
  if (projectToDelete) await sql((db) => db.query("delete from projects where id = $1", [projectToDelete]));
});

test("binary Changes publish an image review while size warnings and private files stay with the owner", async ({
  page,
  browser,
}, testInfo) => {
  const suffix = randomUUID().slice(0, 8);
  const repoSlug = `companion-binary-${suffix}`;
  await signIn(page, "Pawel");
  const project = await sql(async (db) => {
    const { rows } = await db.query(
      `insert into projects (account_id, slug, key, name, color)
      select account_id, $1, $2, 'Companion icon', 'blue' from projects where slug = 'lumen' returning id`,
      [`companion-binary-${suffix}`, `BIN${suffix.toUpperCase()}`],
    );
    const id = rows[0].id as string;
    projectToDelete = id;
    await db.query(
      `insert into project_members (account_id, project_id, user_id, role)
      select account_id, $1, user_id, role from project_members where project_id = (select id from projects where slug = 'lumen')`,
      [id],
    );
    await db.query(
      `insert into repositories (account_id, project_id, slug, name, sha, files)
      select account_id, id, $2, 'companion-ios', 'abc1234', $3::json from projects where id = $1`,
      [id, repoSlug, JSON.stringify({ "README.md": "Companion app icon\n" })],
    );
    return id;
  });
  const task = await api<{ id: string }>(page, `/projects/${project}/tasks`, {
    title: "Add the companion app icon",
    repos: [repoSlug],
  });
  const workspace = await sql(async (db) => {
    const fixtureFiles = {
      "README.md": "Companion app icon\n",
      "assets/icon.png": `${BINARY_PREFIX}${PNG}`,
      "assets/archive.bin": `${BINARY_PREFIX}${Buffer.from([0, 255, 0, 1]).toString("base64")}`,
      "src/private-notes.ts": "const ownerOnly = 'private-owner-note';\n",
    };
    const body = {
      repos: [repoSlug],
      branch: "pawel/companion-icon",
      progress: "Ready to review",
      updated: "Just now",
      usage: { model: 0.3, compute: 0.12, limit: 10 },
      seen: { user_pawel: 2 },
      terminals: [],
      collaborators: [],
      baseSha: { [repoSlug]: "abc1234" },
      files: { [repoSlug]: fixtureFiles },
      fileManifest: {
        [repoSlug]: Object.fromEntries(
          Object.entries(fixtureFiles).map(([path, content]) => {
            const bytes = content.startsWith(BINARY_PREFIX)
              ? Buffer.from(content.slice(BINARY_PREFIX.length), "base64")
              : Buffer.from(content);
            return [
              path,
              {
                size: bytes.length,
                kind: path.endsWith(".png") ? "image" : path.endsWith(".bin") ? "binary" : "text",
                hash: createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"),
                changed: path !== "README.md",
                storage: "sandbox",
              },
            ];
          }),
        ),
      },
      fileWarnings: [
        {
          repo: repoSlug,
          file: "assets/large.png",
          size: 10_000_001,
          limit: 10_000_000,
          reason: "File exceeds the binary review size limit and cannot be shared.",
        },
      ],
    };
    const { rows } = await db.query(
      `insert into agent_workspaces (account_id, project_id, owner_user_id, task_id, slug, name, status, model, body)
      select account_id, id, 'user_pawel', $2, $3, 'Private icon workspace', 'done', 'GPT-6 Astra', $4::jsonb from projects where id = $1 returning id`,
      [project, task.id, `private-icon-${suffix}`, JSON.stringify(body)],
    );
    const id = rows[0].id as string;
    for (const [index, [kind, data]] of (
      [
        ["plan", { plan: ["Create the companion app icon"] }],
        [
          "command",
          {
            command: `xcodebuild -project /Users/builder/Library/Developer/Veltic/workspaces/${id}/${repoSlug}/Companion.xcodeproj -scheme Companion test`,
          },
        ],
      ] as const
    ).entries())
      await db.query(
        `insert into agent_events (account_id, workspace_id, owner_user_id, seq, kind, text, data)
      select account_id, id, owner_user_id, $2, $3, 'Private transcript stays private', $4::jsonb from agent_workspaces where id = $1`,
        [id, index + 1, kind, JSON.stringify(data)],
      );
    return id;
  });

  await page.goto(`/agents/${workspace}`);
  const payload = await api<{ body: { files: object } }>(page, `/workspaces/${workspace}`);
  expect(payload.body.files).toEqual({});
  expect(JSON.stringify(payload)).not.toContain(PNG);
  await page.getByRole("tab", { name: "Files", exact: true }).click();
  await page.getByRole("button", { name: "Open README.md", exact: true }).click();
  await expect(page.getByRole("region", { name: "File viewer" })).toContainText("Companion app icon");
  await page.getByRole("button", { name: "Open assets/icon.png", exact: true }).click();
  await expect(page.getByRole("img", { name: "Preview of assets/icon.png" })).toHaveAttribute("src", IMAGE);
  await page.getByRole("button", { name: "Open assets/archive.bin", exact: true }).click();
  await expect(page.getByRole("region", { name: "File viewer" })).toContainText("Binary file, 4 B");
  await expect(page.getByRole("region", { name: "File viewer" }).getByRole("img")).toHaveCount(0);
  await page.getByRole("tab", { name: /Changes/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "assets/large.png" })).toContainText("cannot be shared");
  await page
    .getByRole("navigation", { name: "Changed files" })
    .getByRole("button", { name: `${repoSlug} / assets/icon.png`, exact: true })
    .click();
  await expect(page.getByText("Binary file, 1 KB", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Preview of assets/icon.png" })).toHaveAttribute("src", IMAGE);
  await expect(page.getByRole("img", { name: "Preview of assets/icon.png" })).toHaveJSProperty("naturalWidth", 128);
  await expect(page.locator("body")).not.toContainText(BINARY_PREFIX);
  await page.getByRole("button", { name: "Share changes", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Share changes for review" });
  await expect(share.getByRole("alert")).toContainText("assets/large.png");
  await expect(share.getByRole("checkbox", { name: /assets\/large\.png/ })).toHaveCount(0);
  await share.getByRole("checkbox", { name: /src\/private-notes\.ts/ }).uncheck();
  await share.getByRole("checkbox", { name: /assets\/archive\.bin/ }).uncheck();
  await share.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(share).toContainText("Cost $0.42");
  await expect(share).toContainText("xcodebuild -project Companion.xcodeproj");
  await expect(share).not.toContainText("/Users/builder");
  await share.getByRole("button", { name: "Share for review", exact: true }).click();
  await expect(share).toBeHidden();
  const reviews = await api<Array<{ id: string; taskId: string }>>(page, `/projects/${project}/shared-changes`);
  const reviewId = reviews.find((review) => review.taskId === task.id)!.id;
  const reviewerContext = await browser.newContext();
  try {
    const reviewer = await reviewerContext.newPage();
    await signIn(reviewer, "Sarah");
    const review = await api<{
      files: Array<{ file: string; rows: unknown[]; binary: { size: number; preview: string } }>;
    }>(reviewer, `/shared-changes/${reviewId}`);
    expect(review.files).toEqual([
      {
        repo: repoSlug,
        file: "assets/icon.png",
        rows: [],
        added: 0,
        removed: 0,
        binary: { size: Buffer.from(PNG, "base64").length, mime: "image/png", preview: IMAGE },
      },
    ]);
    expect(JSON.stringify(review)).not.toContain(BINARY_PREFIX);
    expect((await reviewer.request.get(`/v1/workspaces/${workspace}`)).status()).toBe(404);
    await reviewer.goto(`/projects/${project}?task=${task.id}`);
    const dialog = reviewer.getByRole("dialog");
    await dialog.getByText(`${repoSlug} / assets/icon.png`, { exact: true }).first().click();
    await expect(dialog.getByRole("img", { name: "Preview of assets/icon.png" })).toHaveAttribute("src", IMAGE);
    await expect(dialog.getByText("Binary file, 1 KB", { exact: true })).toBeVisible();
    await dialog.getByText("How it was built", { exact: true }).click();
    await expect(dialog).toContainText("Create the companion app icon");
    await expect(dialog).not.toContainText("Cost $");
    await expect(dialog).not.toContainText("/Users/builder");
    await expect(dialog).not.toContainText("private-owner-note");
    await expect(dialog).not.toContainText("src/private-notes.ts");
    await expect(dialog).not.toContainText("assets/large.png");
    await expect(dialog).not.toContainText(BINARY_PREFIX);
    await mkdir("/tmp/veltic-deleg/shots", { recursive: true });
    for (const width of [1440, 390]) {
      await reviewer.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      const image = dialog.getByRole("img", { name: "Preview of assets/icon.png" });
      await image.scrollIntoViewIfNeeded();
      await expect(image).toHaveJSProperty("naturalWidth", 128);
      await expect(image).toBeInViewport();
      expect(await reviewer.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await reviewer.screenshot({
        animations: "disabled",
        path: `/tmp/veltic-deleg/shots/companion-binary-review-${width}.png`,
      });
      await reviewer.screenshot({ animations: "disabled", path: testInfo.outputPath(`binary-review-${width}.png`) });
    }
  } finally {
    await reviewerContext.close();
  }
});
