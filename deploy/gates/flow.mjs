// Drives a fresh self-hosted Veltic through its public HTTPS origin, the way a
// browser would: claim /setup, sign in, finish setup, create a project and read
// back what a restore or upgrade must preserve. verify-gates.sh runs it inside the
// installed app image on the server and reads one JSON line from stdout.
// Inputs come from the environment so secrets never appear in argv.
const origin = process.env.GATE_ORIGIN;
const email = process.env.GATE_EMAIL;
const password = process.env.GATE_PASSWORD;
const projectName = process.env.GATE_PROJECT ?? "Gate check";
const action = process.argv[2];
if (!origin || !email || !password || !action) throw new Error("GATE_ORIGIN, GATE_EMAIL, GATE_PASSWORD and an action are required.");

// Mirrors SOURCE_DEFAULT_MODELS in packages/shared; this script runs without the workspace.
const DEFAULT_MODELS = {
  veltic: "DeepSeek V4.1 Flash",
  anthropic: "Claude Sonnet 5.5",
  claude: "Claude Sonnet 5.5",
  openai: "GPT-6.1 Sol",
  openrouter: "DeepSeek V4.1 Flash",
  google: "Gemini 3.1 Pro",
};
let cookie = "";
const headers = (extra = {}) => ({ origin, ...(cookie ? { cookie } : {}), ...extra });
async function request(path, init = {}) {
  const response = await fetch(`${origin}${path}`, { redirect: "manual", ...init, headers: headers(init.headers) });
  const text = await response.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: response.status, body, response };
}
async function json(path, init) {
  const result = await request(path, init);
  if (result.status >= 400) throw new Error(`${init?.method ?? "GET"} ${path}: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
  return result.body;
}
const trpcQuery = async (name, input = {}) =>
  (await json(`/trpc/${name}?input=${encodeURIComponent(JSON.stringify(input))}`)).result.data;
const trpcMutation = async (name, input) =>
  (
    await json(`/trpc/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  ).result.data;
// /v1 takes a mutation's expected revision as If-Match, never from the body.
const v1 = (path, { revision, ...init } = {}) =>
  json(`/v1${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      "idempotency-key": crypto.randomUUID(),
      ...(revision === undefined ? {} : { "if-match": String(revision) }),
      ...init.headers,
    },
  });

async function signIn() {
  const result = await request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (result.status !== 200) throw new Error(`Sign-in failed: ${result.status} ${JSON.stringify(result.body).slice(0, 200)}`);
  cookie = result.response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

async function snapshot() {
  const me = await v1("/me");
  const instance = await v1("/instance");
  const projects = await v1("/projects");
  const project = projects.find((candidate) => candidate.name === projectName);
  const repositories = project ? await v1(`/projects/${project.id}/repositories`) : [];
  return {
    signedIn: me.email,
    organization: me.accountName,
    version: instance.version,
    migrations: instance.database.migrations,
    runner: { status: instance.runner.status, isolation: instance.runner.isolation, workspaces: instance.runner.workspaceCount },
    project: project ? { id: project.id, name: project.name } : null,
    repositories: repositories.map((repository) => ({ id: repository.id, name: repository.name })),
    setupPage: (await request("/setup")).status,
  };
}

async function waitForRunner(seconds) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const { runner } = await v1("/instance");
    if (runner.status === "connected" || Date.now() > deadline) return runner;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

async function firstRun() {
  const evidence = {};
  const status = await trpcQuery("setup.status");
  evidence.setupRequired = status.required;
  evidence.setupPageBefore = (await request("/setup")).status;
  if (status.required && status.step === "owner") {
    const code = process.env.GATE_SETUP_CODE;
    if (!code) throw new Error("Setup is required but no setup code was found in the logs.");
    await trpcMutation("setup.claim", { code, name: "Gate Owner", email, password, organization: "Gate Check" });
    evidence.claimed = true;
  }
  await signIn();
  evidence.signedIn = true;
  const provider = process.env.GATE_MODEL_PROVIDER;
  const key = process.env.GATE_MODEL_KEY;
  if ((await trpcQuery("setup.status")).required) {
    let officialClisOnly = true;
    if (provider && key) {
      const keys = await v1("/me/provider-keys");
      const existing = keys.personal.find((candidate) => candidate.provider === provider);
      const saved = await v1("/me/provider-keys/save", {
        method: "POST",
        revision: existing?.revision ?? 0,
        body: JSON.stringify({ provider, scope: "personal", key, expectedKeyId: existing?.id ?? null }),
      });
      const checked = await v1("/me/provider-keys/check", {
        method: "POST",
        revision: saved.revision,
        body: JSON.stringify({ provider, scope: "personal", expectedKeyId: saved.id }),
      });
      evidence.modelKey = { provider, check: checked.checkStatus, message: checked.checkMessage };
      officialClisOnly = checked.checkStatus !== "ok";
    }
    await trpcMutation("setup.complete", { officialClisOnly });
    evidence.officialClisOnly = officialClisOnly;
  }
  evidence.setupPageAfter = (await request("/setup")).status;
  evidence.runner = await waitForRunner(120);
  const projects = await v1("/projects");
  let project = projects.find((candidate) => candidate.name === projectName);
  if (!project) {
    // Without a checked key the first agent is Claude Code, which waits in its sandbox for sign-in.
    const source = evidence.modelKey?.check === "ok" ? (provider === "fireworks" ? "veltic" : provider) : "claude";
    const created = await v1("/projects", {
      method: "POST",
      body: JSON.stringify({
        name: projectName,
        prompt: "Create a web page that says Hello Veltic, start it, and show the preview.",
        preset: "explore",
        source,
        model: DEFAULT_MODELS[source],
      }),
    });
    project = created.project;
    evidence.workspaceId = created.workspaceId;
  }
  evidence.project = { id: project.id, name: project.name };
  return evidence;
}

const run = { "first-run": firstRun, snapshot: async () => (await signIn(), snapshot()) }[action];
if (!run) throw new Error(`Unknown action ${action}`);
process.stdout.write(`${JSON.stringify(await run())}\n`);
