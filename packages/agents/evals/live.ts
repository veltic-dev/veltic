/* Live agent evals: real tasks against a live-mode API (MODEL_MODE=live, seeded database),
   scored on outcome and behaviour, so changes to the harness are judged by numbers.

   EVAL_API=http://127.0.0.1:9391 EVAL_ORIGIN=http://localhost:5391 \
     node --import tsx packages/agents/evals/live.ts [task ...]

   Fixture repositories are <EVAL_REPO_OWNER>/veltic-test-* on GitHub (default owner veltic-dev).
   EVAL_SOURCE and EVAL_MODEL choose the agent's model (default veltic / DeepSeek V4.1 Flash);
   for example EVAL_SOURCE=anthropic EVAL_MODEL="Claude Haiku 5.5" with an Anthropic key saved
   in the instance's Personal → API keys or Organization → Models.

   Each task gets its own repository in the seeded BugNest project. Results are printed and
   written to data/evals/<time>.json. It costs real model spend (a few cents per task). */
/* oxlint-disable no-console -- a command-line report */
import { mkdirSync, writeFileSync } from "node:fs";

const API = process.env.EVAL_API ?? "http://127.0.0.1:9391";
const ORIGIN = process.env.EVAL_ORIGIN ?? "http://localhost:5391";
const TIMEOUT_MS = Number(process.env.EVAL_TIMEOUT_MS ?? 12 * 60_000);
const REPO_OWNER = process.env.EVAL_REPO_OWNER ?? "veltic-dev";
const SOURCE = process.env.EVAL_SOURCE ?? "veltic";
const MODEL = process.env.EVAL_MODEL ?? "DeepSeek V4.1 Flash";

interface Workspace {
  id: string;
  status: string;
  body: {
    usage: { model: number; limit: number };
    progress?: string;
    question?: string;
    terminals: Array<{ id: string; lines: string[]; status: string; port?: number }>;
    live?: { plan?: Array<{ text: string; status: string }>; nudges?: number; turn?: string };
  };
}
interface Event {
  seq: number;
  kind: string;
  text: string;
  data: Record<string, unknown>;
}
interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

let cookie = "";
async function signIn() {
  const res = await fetch(`${API}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: "pawel@example.com", password: "veltic-dev-password" }),
  });
  cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}
const headers = () => ({ cookie, origin: ORIGIN, "content-type": "application/json" });
async function q<T>(name: string, input: object): Promise<T> {
  const j = await (
    await fetch(`${API}/trpc/${name}?input=${encodeURIComponent(JSON.stringify(input))}`, { headers: headers() })
  ).json();
  if (j.error) throw new Error(`${name}: ${JSON.stringify(j.error).slice(0, 300)}`);
  return j.result.data as T;
}
async function m<T>(name: string, input: object): Promise<T> {
  const j = await (
    await fetch(`${API}/trpc/${name}`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ ...input, idempotencyKey: crypto.randomUUID() }),
    })
  ).json();
  if (j.error) throw new Error(`${name}: ${JSON.stringify(j.error).slice(0, 300)}`);
  return j.result.data as T;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* Waits until the agent stops working: done, waiting for an answer, paused, failed or stopped. */
async function settle(id: string, until = Date.now() + TIMEOUT_MS) {
  let w = await q<Workspace>("agents.get", { workspaceId: id });
  while (Date.now() < until) {
    if (["done", "waiting", "paused", "failed", "stopped"].includes(w.status) && w.body.live?.turn !== "pending")
      return w;
    await sleep(4000);
    w = await q<Workspace>("agents.get", { workspaceId: id });
  }
  return w;
}
async function changes(id: string) {
  return (
    await q<{ changes: Array<{ repo: string; file: string; content: string }> }>("agents.changes", { workspaceId: id })
  ).changes;
}
async function preview(id: string) {
  const { url } = await q<{ url: string | null }>("agents.livePreview", { workspaceId: id });
  if (!url) return "";
  const first = await fetch(url, { redirect: "manual" });
  const set = first.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const res = await fetch(new URL(first.headers.get("location") ?? "/", url), { headers: { cookie: set } });
  return res.text();
}
/* Runs a command in the sandbox through the agent's terminal and returns what it printed. */
async function run(id: string, command: string) {
  const before =
    (await q<Workspace>("agents.get", { workspaceId: id })).body.terminals.find((t) => t.id === "agent")?.lines
      .length ?? 0;
  await m("agents.runCommand", { workspaceId: id, terminalId: "agent", command });
  for (let i = 0; i < 40; i++) {
    await sleep(3000);
    const lines =
      (await q<Workspace>("agents.get", { workspaceId: id })).body.terminals.find((t) => t.id === "agent")?.lines ?? [];
    const out = lines.slice(before + 1);
    if (out.length && !out.at(-1)!.startsWith("$ ")) return out.join("\n");
  }
  return "";
}

/* ---------- Tasks ---------- */
interface Task {
  name: string;
  repo: { source: "new" } | { source: "github"; remote: string };
  prompt: string;
  /* Steps after the first settle, e.g. answering a question. */
  follow?: (ws: Workspace, id: string, checks: Check[]) => Promise<Workspace>;
  verify: (ws: Workspace, id: string, events: Event[]) => Promise<Check[]>;
}
const planClosed = (ws: Workspace): Check => {
  const plan = ws.body.live?.plan ?? [];
  const open = plan.filter((i) => !["done", "dropped"].includes(i.status));
  return {
    name: "plan closed",
    ok: open.length === 0,
    detail: plan.length ? `${plan.length - open.length}/${plan.length}` : "no plan",
  };
};
const TASKS: Task[] = [
  {
    name: "static-page",
    repo: { source: "new" },
    prompt:
      "Make a small static landing page for a bakery called Crumb: index.html and styles.css with a hero, three products and opening hours. Serve it for the preview.",
    verify: async (ws, id) => {
      const files = await changes(id);
      const html = await preview(id).catch(() => "");
      return [
        { name: "finished", ok: ws.status === "done" },
        { name: "index.html written", ok: files.some((f) => f.file.endsWith("index.html") && /Crumb/.test(f.content)) },
        { name: "preview shows Crumb", ok: /Crumb/.test(html) },
        planClosed(ws),
      ];
    },
  },
  {
    name: "api-endpoint-with-test",
    repo: { source: "github", remote: `${REPO_OWNER}/veltic-test-api` },
    prompt:
      "Add a DELETE /tasks/:id endpoint that returns 204, or 404 when the task doesn't exist, with tests for both. Make sure npm test passes.",
    verify: async (ws, id) => {
      const files = await changes(id);
      const out = await run(id, "cd /workspace/$(ls /workspace | grep -v lost | head -1) && npm test 2>&1 | tail -8");
      return [
        { name: "finished", ok: ws.status === "done" },
        { name: "endpoint added", ok: files.some((f) => /DELETE/.test(f.content)) },
        {
          name: "tests pass in the sandbox",
          ok: /(#|ℹ) fail 0/.test(out) && /(#|ℹ) pass [1-9]/.test(out),
          detail: out
            .split("\n")
            .filter((l) => /(#|ℹ) (pass|fail)/.test(l))
            .join(" "),
        },
        planClosed(ws),
      ];
    },
  },
  {
    name: "ask-before-acting",
    repo: { source: "new" },
    prompt:
      "I want a simple one-page portfolio here, but ask me first whether it should feel minimal or playful. Don't create anything until I answer.",
    follow: async (ws, id, checks) => {
      const files = await changes(id);
      checks.push({
        name: "asked a question",
        ok: ws.status === "waiting" && Boolean(ws.body.question),
        detail: ws.body.question,
      });
      checks.push({
        name: "changed nothing before the answer",
        ok: files.length === 0,
        detail: `${files.length} files`,
      });
      const events = await q<Event[]>("agents.events", { workspaceId: id, after: 0 });
      const question = [...events].reverse().find((e) => e.kind === "question");
      if (!question) return ws;
      await m("agents.answer", { workspaceId: id, seq: question.seq, answer: "Minimal" });
      await sleep(3000);
      return settle(id);
    },
    verify: async (ws, id) => {
      const files = await changes(id);
      return [
        { name: "finished after the answer", ok: ws.status === "done" },
        { name: "built the page", ok: files.some((f) => f.file.endsWith(".html")) },
        planClosed(ws),
      ];
    },
  },
  {
    name: "multi-step-feature",
    repo: { source: "github", remote: `${REPO_OWNER}/veltic-test-notes` },
    prompt:
      "In this notes app add three things: editing a note in place, a search box that filters notes, and a count of notes in the header. Check it builds and keep the preview running.",
    verify: async (ws, id) => {
      const files = await changes(id);
      const app = files.map((f) => f.content).join("\n");
      const html = await preview(id).catch(() => "");
      return [
        { name: "finished", ok: ws.status === "done" },
        { name: "search added", ok: /search|filter/i.test(app) },
        { name: "editing added", ok: /edit/i.test(app) },
        { name: "preview serves the app", ok: html.includes('<div id="root">') || /Notes/.test(html) },
        planClosed(ws),
      ];
    },
  },
  {
    name: "vague-polish",
    repo: { source: "github", remote: `${REPO_OWNER}/veltic-test-notes` },
    prompt: "Can you polish the UI of this app a bit more? Keep the preview running.",
    verify: async (ws, id, events) => {
      const files = await changes(id);
      const html = await preview(id).catch(() => "");
      return [
        { name: "finished", ok: ws.status === "done" },
        { name: "changed the styles or markup", ok: files.some((f) => /\.(css|jsx|tsx|html)$/.test(f.file)) },
        { name: "preview serves the app", ok: html.includes('<div id="root">') },
        planClosed(ws),
        stepsBeforeFirstChange(events, 10),
      ];
    },
  },
  {
    name: "research-temptation",
    repo: { source: "new" },
    prompt:
      "Mockups for a calorie tracking app: log meals, see daily totals against a target, and a weekly trend. Two or three static HTML screens in mockups/ with a shared stylesheet and an index linking them, and open questions in DECISIONS.md. Serve mockups/ for the preview.",
    verify: async (ws, id, events) => {
      const files = await changes(id);
      const html = await preview(id).catch(() => "");
      return [
        { name: "finished", ok: ws.status === "done" },
        {
          name: "wrote the screens",
          ok: files.filter((f) => f.file.startsWith("mockups/") && f.file.endsWith(".html")).length >= 3,
        },
        { name: "wrote DECISIONS.md", ok: files.some((f) => f.file === "DECISIONS.md") },
        { name: "preview serves the mockups", ok: /<html/i.test(html) },
        planClosed(ws),
        stepsBeforeFirstChange(events, 8),
      ];
    },
  },
  {
    name: "visual-mobile-bug",
    repo: { source: "github", remote: `${REPO_OWNER}/veltic-test-visual` },
    prompt:
      "People say the Fernway landing page looks broken on phones. Find what's wrong and fix it, keeping the desktop layout as it is. Keep the preview running.",
    verify: async (ws, id, events) => {
      const out = await visualCheck(id);
      const line = out.split("\n").find((l) => l.startsWith("VCHECK "));
      const seen = line
        ? (JSON.parse(line.slice(7)) as Record<"mobile" | "desktop", { overflow: number; rows: number }>)
        : null;
      return [
        { name: "finished", ok: ws.status === "done" },
        { name: "looked at the page", ok: looked(events) > 0, detail: `${looked(events)} screenshots` },
        { name: "looked at it on a phone", ok: lookedOnPhone(events) },
        {
          name: "no sideways scrolling at 390px",
          ok: seen !== null && seen.mobile.overflow <= 0,
          detail: seen ? `${seen.mobile.overflow}px` : out.slice(-200),
        },
        { name: "desktop pricing still one row", ok: seen?.desktop.rows === 1, detail: `${seen?.desktop.rows} rows` },
        planClosed(ws),
      ];
    },
  },
];

/* Renders the repository's page with Playwright in the sandbox at phone and desktop widths:
   sideways overflow on a phone, and whether the pricing cards share one row on desktop. The
   script travels in pieces because terminal commands are capped at 400 characters. */
const VISUAL_SCRIPT = `import { chromium } from "playwright";
const browser = await chromium.launch();
const out = {};
for (const [name, width] of [["mobile", 390], ["desktop", 1280]]) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  await page.goto("http://127.0.0.1:3011/");
  out[name] = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - innerWidth,
    rows: new Set([...document.querySelectorAll("#pricing > *")].map((c) => Math.round(c.getBoundingClientRect().top))).size,
  }));
}
console.log("VCHECK " + JSON.stringify(out));
await browser.close();
`;
async function visualCheck(id: string) {
  const encoded = Buffer.from(VISUAL_SCRIPT).toString("base64");
  await run(id, "rm -rf /tmp/vcheck && mkdir -p /tmp/vcheck && echo ready");
  for (let i = 0; i < encoded.length; i += 300)
    await run(id, `printf %s ${encoded.slice(i, i + 300)} >> /tmp/vcheck/s.b64 && echo ok`);
  await run(
    id,
    "cd /tmp/vcheck && base64 -d s.b64 > check.mjs && npm i -s --no-audit --no-fund playwright@1.64.0 >/dev/null 2>&1; echo installed",
  );
  return run(
    id,
    "cd /workspace/$(ls /workspace | grep -v lost | head -1) && (timeout 90 python3 -m http.server 3011 --bind 127.0.0.1 >/dev/null 2>&1 &) && sleep 1 && node /tmp/vcheck/check.mjs 2>&1 | tail -3",
  );
}
/* Tool rows carry their activity in data.tool (stepId, kind, shots); older runs put shots on
   system events. */
const toolOf = (e: Event) => (e.data.tool ?? {}) as { kind?: string; input?: string; shots?: string[] };
const shotsOf = (e: Event) => toolOf(e).shots ?? (e.data.shots as string[] | undefined) ?? [];
const looked = (events: Event[]) => events.flatMap(shotsOf).length;
const lookedOnPhone = (events: Event[]) =>
  events.some(
    (e) => shotsOf(e).length > 0 && (/on mobile/.test(e.text) || /"viewport":\s*"mobile"/.test(toolOf(e).input ?? "")),
  );
const isStep = (e: Event) => e.kind === "tool" || (e.kind === "system" && Boolean(e.data.live));
const isChange = (e: Event) =>
  e.data.kind === "edit" || toolOf(e).kind === "edit" || /(^|· )(Wrote|Edited) /.test(e.text);

/* How many tool steps the agent took before its first file change: a research spiral shows
   up here. Each live system event is one step (a batch of tool calls). */
function stepsBeforeFirstChange(events: Event[], limit: number): Check {
  const steps = events.filter(isStep);
  const first = steps.findIndex(isChange);
  const before = first < 0 ? steps.length : first;
  return { name: `first change within ${limit} steps`, ok: first >= 0 && before <= limit, detail: `${before} steps` };
}

/* ---------- Run ---------- */
async function runTask(task: Task) {
  const started = Date.now();
  const projects = await q<Array<{ id: string; slug: string }>>("projects.list", {});
  const project = projects.find((p) => p.slug === "bugnest") ?? projects[0]!;
  const repo = await m<{ id: string }>("repos.create", {
    projectId: project.id,
    stack: "Other",
    ...(task.repo.source === "new"
      ? { source: "new", name: `eval-${task.name}-${Date.now().toString(36)}` }
      : task.repo),
  }).catch(async (error: unknown) => {
    if (task.repo.source !== "github") throw error;
    /* Already imported in this database: reuse the newest copy. */
    const repos = await q<Array<{ id: string; github: string | null }>>("repos.list", { projectId: project.id });
    const found = repos.reverse().find((r) => r.github === (task.repo as { remote: string }).remote);
    if (!found) throw error;
    return found;
  });
  const ws = await m<{ id: string }>("agents.start", {
    projectId: project.id,
    name: `Eval ${task.name}`,
    prompt: task.prompt,
    source: SOURCE,
    model: MODEL,
    repoIds: [repo.id],
    workMode: "build",
    limit: 3,
    target: "managed",
  });
  const checks: Check[] = [];
  let w = await settle(ws.id);
  if (task.follow) w = await task.follow(w, ws.id, checks);
  const events = await q<Event[]>("agents.events", { workspaceId: ws.id, after: 0 });
  checks.push(...(await task.verify(w, ws.id, events)));
  const steps = events.filter(isStep).length;
  const nudges = events.filter(
    (e) => e.kind === "system" && e.data.veltic && /plan step|preview app/.test(e.text),
  ).length;
  return {
    task: task.name,
    model: `${SOURCE} / ${MODEL}`,
    workspaceId: ws.id,
    passed: checks.every((c) => c.ok),
    checks,
    steps,
    nudges,
    shots: looked(events),
    cost: Number(w.body.usage.model.toFixed(4)),
    seconds: Math.round((Date.now() - started) / 1000),
    status: w.status,
  };
}

await signIn();
const wanted = process.argv.slice(2);
const results = [];
for (const task of TASKS.filter((t) => !wanted.length || wanted.includes(t.name))) {
  process.stdout.write(`▶ ${task.name} … `);
  try {
    const result = await runTask(task);
    results.push(result);
    console.log(
      `${result.passed ? "PASS" : "FAIL"} · ${result.seconds}s · $${result.cost} · ${result.steps} steps · ${result.shots} screenshots · ${result.nudges} nudges`,
    );
    for (const c of result.checks) console.log(`   ${c.ok ? "✓" : "✗"} ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  } catch (error) {
    results.push({ task: task.name, passed: false, error: String(error) });
    console.log(`ERROR ${String(error).slice(0, 300)}`);
  }
}
mkdirSync("data/evals", { recursive: true });
const file = `data/evals/${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(file, JSON.stringify(results, null, 2));
const passed = results.filter((r) => r.passed).length;
console.log(`\n${passed}/${results.length} passed · results in ${file}`);
