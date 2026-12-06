import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  detectRepoConfiguration,
  isRepoConfigurationFile,
  repoConfiguration,
  REPO_CONFIGURATION_PROVIDERS,
} from "./repo-config.ts";
import { detectRepoConfiguration as detectStandalone } from "./repo-config-runtime.mjs";

function fixture(name: string) {
  const root = fileURLToPath(new URL(`../../fixtures/repo-configuration/${name}/`, import.meta.url));
  const files: Record<string, string> = {};
  function read(directory: string, prefix = "") {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory()) read(`${directory}/${entry.name}`, `${path}/`);
      else files[path] = readFileSync(`${directory}/${entry.name}`, "utf8");
    }
  }
  read(root);
  return files;
}

it("finds server calls across a Siftly-style server and lib, without UI profile links or documentation", () => {
  const files = fixture("network");
  const result = detectRepoConfiguration(files);
  expect(result.network.map(({ host }) => host)).toEqual([
    "api.github.com",
    "api.search.brave.com",
    "bsky.social",
    "digg.com",
    "hn.algolia.com",
    "public.api.bsky.app",
    "www.reddit.com",
  ]);
  expect(result.network.find(({ host }) => host === "digg.com")?.foundIn).toEqual([
    { path: "mockups/lib/endpoints.mjs", line: 1 },
  ]);
  expect(result.network.find(({ host }) => host === "hn.algolia.com")?.foundIn).toEqual([
    { path: "mockups/lib/discovery.mjs", line: 13 },
    { path: "mockups/server.mjs", line: 5 },
  ]);
  expect(repoConfiguration.parse(result)).toEqual(result);
  expect(detectStandalone(files, { providers: REPO_CONFIGURATION_PROVIDERS })).toEqual(result);
});

it("resolves URL constants, templates, URL constructors and axios or got options only when requested", () => {
  const result = detectRepoConfiguration({
    "server.ts": [
      'const BASE = "https://API.SERVICE.invalid";',
      'const UNUSED = "https://unused.invalid";',
      'const DOC_URL = new URL("https://not-requested.invalid");',
      "const endpoint = `${BASE}/items/${id}`;",
      "fetch(endpoint);",
      'fetch(new URL("/more", BASE));',
      'axios.get("https://axios.invalid/items");',
      'axios.get("/items", { baseURL: "https://options.invalid" });',
      'got("https://got.invalid/items");',
      'axios.defaults.baseURL = "https://defaults.invalid";',
      "fetch(`https://templates.invalid/items/${encodeURIComponent(id)}`);",
      "fetch(",
      '  "https://multiline.invalid/path",',
      ");",
    ].join("\n"),
  });
  expect(result.network.map(({ host }) => host)).toEqual([
    "api.service.invalid",
    "axios.invalid",
    "defaults.invalid",
    "got.invalid",
    "multiline.invalid",
    "options.invalid",
    "templates.invalid",
  ]);
  expect(result.network.find(({ host }) => host === "multiline.invalid")?.foundIn).toEqual([
    { path: "server.ts", line: 13 },
  ]);
  expect(result.network.find(({ host }) => host === "api.service.invalid")?.foundIn).toEqual([
    { path: "server.ts", line: 1 },
  ]);
});

it("ignores local, example, non-HTTPS, unresolved and non-call URLs", () => {
  const result = detectRepoConfiguration({
    "server.mjs": [
      'fetch("https://localhost:4000/data");',
      'fetch("https://api.localhost/data");',
      'fetch("https://127.0.0.1/data");',
      'fetch("https://[::1]/data");',
      'fetch("https://example.com/data");',
      'fetch("https://api.example.com/data");',
      'fetch("http://plaintext.invalid/data");',
      'fetch("https://user:private@credential.invalid/data");',
      "fetch(`https://${hostname}/data`);",
      'const unused = "https://unused.invalid";',
      "const A = B; const B = A; axios.create(A);",
      'fetch("/api/local");',
    ].join("\n"),
    "docs/guide.md": 'fetch("https://docs.invalid");',
  });
  expect(result.network).toEqual([]);
});

it("retains known app-mode service destinations when credentials are delivered as files", () => {
  const result = detectRepoConfiguration(
    {
      ".gitignore": "*-key.txt\n",
      "mockups/server.mjs": [
        'const bsky = readFileSync("bsky-key.txt", "utf8");',
        'const openai = process.env.OPENAI_API_KEY || readFileSync("openai-key.txt", "utf8");',
        "const oauth = process.env.X_CLIENT_SECRET;",
      ].join("\n"),
    },
    { repository: "siftly" },
  );
  expect(result.secrets.find(({ name }) => name === "BSKY_API_KEY")).toMatchObject({
    mode: "app",
    hosts: ["bsky.social"],
    delivery: { repo: "siftly", path: "bsky-key.txt" },
  });
  expect(result.secrets.find(({ name }) => name === "OPENAI_API_KEY")).toMatchObject({
    mode: "app",
    hosts: ["api.openai.com"],
    delivery: { repo: "siftly", path: "openai-key.txt" },
  });
  expect(result.secrets.find(({ name }) => name === "X_CLIENT_SECRET")).toMatchObject({
    mode: "app",
    hosts: ["api.x.com", "api.twitter.com", "upload.twitter.com"],
  });
});

it("finds all Next.js keys once, with every source and browser visibility", () => {
  const result = detectRepoConfiguration(fixture("nextjs"));
  expect(result.secrets.map(({ name, required }) => [name, required])).toEqual([
    ["DATABASE_URL", true],
    ["NEXT_PUBLIC_SUPABASE_URL", true],
    ["X_BEARER_TOKEN", false],
  ]);
  expect(result.secrets[0]?.foundIn).toEqual([
    { path: ".env.example", line: 2, kind: "env-template" },
    { path: "app/page.tsx", line: 1, kind: "code" },
  ]);
  expect(result.secrets[1]).toMatchObject({ mode: "app", hosts: [], reason: "Built into the browser app." });
  expect(result.secrets[2]).toMatchObject({
    mode: "brokered",
    hosts: ["api.x.com", "api.twitter.com", "upload.twitter.com"],
    optional: true,
  });
  expect(repoConfiguration.parse(result)).toEqual(result);
});

it("distinguishes Node fallbacks, ignores comments, strings, provided and existing names", () => {
  const result = detectRepoConfiguration(fixture("node"), { existingNames: ["BRAVE_API_KEY"] });
  expect(result.secrets.map(({ name, required }) => [name, required])).toEqual([
    ["OPENROUTER_API_KEY", true],
    ["CACHE_URL", false],
    ["FEATURE_LABEL", false],
  ]);
  expect(result.secrets[0]).toMatchObject({ mode: "brokered", hosts: ["openrouter.ai"] });
  expect(result.bindings).toEqual([]);
});

it("describes Cloudflare bindings without asking for cloud credentials for local development", () => {
  const result = detectRepoConfiguration(fixture("cloudflare"));
  expect(result.secrets).toEqual([]);
  expect(result.bindings).toEqual([
    {
      name: "DB",
      type: "D1",
      foundIn: [{ path: "wrangler.toml", line: 5, kind: "wrangler" }],
      note: "Cloudflare binding; local development uses wrangler's local database, no key needed",
    },
  ]);
  const stores = detectRepoConfiguration({
    "apps/worker/wrangler.toml": [
      "[[env.preview.kv_namespaces]]",
      'binding = "CACHE"',
      'id = "local"',
      "[[r2_buckets]]",
      'binding = "UPLOADS"',
      'bucket_name = "local"',
    ].join("\n"),
    "apps/worker/index.ts": "const db = process.env.CACHE;",
  });
  expect(stores.secrets).toEqual([]);
  expect(stores.bindings.map(({ name, type }) => [name, type])).toEqual([
    ["CACHE", "KV"],
    ["UPLOADS", "R2"],
  ]);
  expect(
    detectRepoConfiguration({
      "apps/worker/wrangler.toml": '[[kv_namespaces]]\nbinding = "CACHE"',
      "other/index.ts": "const cache = process.env.CACHE;",
    }).secrets,
  ).toHaveLength(1);
});

it("finds Python required access, getenv defaults and or fallbacks", () => {
  const result = detectRepoConfiguration(fixture("python"));
  expect(result.secrets.map(({ name, required }) => [name, required])).toEqual([
    ["DATABASE_URL", true],
    ["RESEND_API_KEY", true],
    ["CACHE_URL", false],
    ["LOG_LEVEL", false],
  ]);
  expect(result.secrets.find(({ name }) => name === "RESEND_API_KEY")?.foundIn).toEqual([
    { path: "app.py", line: 4, kind: "code" },
  ]);
});

it("finds each supported template, README environment tables and compose interpolation", () => {
  const files = Object.fromEntries(
    [".env.example", ".env.sample", ".env.template", ".env.local.example", ".dev.vars.example", "example.env"].map(
      (path, index) => [`app${index}/${path}`, "# required\nTEMPLATE_KEY=private-template-value"],
    ),
  );
  const result = detectRepoConfiguration({
    ...files,
    "README.md": [
      "# Example",
      "`NOT_A_KEY` is mentioned outside configuration.",
      "## Environment variables",
      "| Name | Required | Purpose |",
      "| --- | --- | --- |",
      "| `README_KEY` | Yes | Example feature |",
      "- `OPTIONAL_README_KEY`: optional analytics.",
      "## Contributing",
      "`ALSO_NOT_A_KEY`",
    ].join("\n"),
    "docker-compose.yml": [
      "services:",
      "  web:",
      "    environment:",
      "      - COMPOSE_KEY",
      '      FIXED_VALUE: "fixed"',
      "      BLANK_KEY:",
      "      URL: ${DATABASE_URL:?Set a database}",
      "      CACHE: ${CACHE_URL:-memory}",
      '      LITERAL: "$${ESCAPED_KEY}"',
    ].join("\n"),
  });
  expect(result.secrets.map(({ name, required }) => [name, required])).toEqual([
    ["BLANK_KEY", true],
    ["COMPOSE_KEY", true],
    ["DATABASE_URL", true],
    ["README_KEY", true],
    ["TEMPLATE_KEY", true],
    ["CACHE_URL", false],
    ["OPTIONAL_README_KEY", false],
  ]);
  expect(result.secrets.find(({ name }) => name === "TEMPLATE_KEY")?.foundIn).toHaveLength(6);
  expect(JSON.stringify(result)).not.toContain("private-template-value");
  expect(JSON.stringify(result)).not.toContain("fixed");
});

it("supports Deno, Vite, Rust and Go references, including multi-line fallbacks", () => {
  const result = detectRepoConfiguration({
    "main.ts": [
      'const deno = Deno.env.get("DENO_KEY");',
      'const optional = Deno.env.get("DENO_OPTIONAL") ?? "demo";',
      "const exposed = import.meta.env.VITE_STRIPE_KEY;",
      "const ignored = import.meta.env.DEV;",
      "const multiline = (process.env.MULTILINE_KEY)",
      '  ?? "fallback";',
    ].join("\n"),
    "src/main.rs": [
      'let key = std::env::var("RUST_KEY").expect("required");',
      'let optional = env::var("RUST_OPTIONAL").unwrap_or_else(|_| "local".into());',
    ].join("\n"),
    "main.go": [
      'key := os.Getenv("GO_KEY")',
      'fallback := os.Getenv("GO_OPTIONAL")',
      'if fallback == "" { fallback = "local" }',
    ].join("\n"),
  });
  expect(result.secrets.map(({ name, required }) => [name, required])).toEqual([
    ["DENO_KEY", true],
    ["GO_KEY", true],
    ["RUST_KEY", true],
    ["VITE_STRIPE_KEY", true],
    ["DENO_OPTIONAL", false],
    ["GO_OPTIONAL", false],
    ["MULTILINE_KEY", false],
    ["RUST_OPTIONAL", false],
  ]);
  expect(result.secrets.find(({ name }) => name === "VITE_STRIPE_KEY")).toMatchObject({
    mode: "app",
    hosts: [],
    reason: "Built into the browser app.",
  });
});

it("treats a name as required when any source uses it without a fallback", () => {
  const result = detectRepoConfiguration({
    ".env.example": "# Optional for a background job\nSERVICE_KEY=",
    "worker.ts": 'const optional = process.env.SERVICE_KEY || "disabled";',
    "server.ts": "const required = process.env.SERVICE_KEY;",
  });
  expect(result.secrets).toHaveLength(1);
  expect(result.secrets[0]).toMatchObject({ name: "SERVICE_KEY", required: true, optional: false });
  expect(result.secrets[0]?.foundIn).toHaveLength(3);
});

it("uses code fallbacks to classify names from templates and scans interpolated expressions", () => {
  const result = detectRepoConfiguration({
    ".env.example": "TEMPLATE_KEY=\n",
    "server.ts": [
      'const optional = process.env.TEMPLATE_KEY ?? "demo";',
      "const text = `description process.env.NOT_A_KEY ${process.env.INTERPOLATED_KEY}`;",
      "const nested = `nested ${JSON.stringify({ a: process.env.NESTED_KEY })}`;",
    ].join("\n"),
    "server.py": "value = f\"database: {os.environ['PYTHON_INTERPOLATED']}\"",
    "lib.rs": "fn configure<'a>(text: &'a str) { let key = env::var(\"RUST_LIFETIME_KEY\"); }",
  });
  expect(result.secrets.map(({ name, required }) => [name, required])).toEqual([
    ["INTERPOLATED_KEY", true],
    ["NESTED_KEY", true],
    ["PYTHON_INTERPOLATED", true],
    ["RUST_LIFETIME_KEY", true],
    ["TEMPLATE_KEY", false],
  ]);
});

it("ignores quoted multiline template contents and keeps Vite built-ins scoped to Vite", () => {
  const result = detectRepoConfiguration({
    ".env.template": 'SIGNING_KEY="first line\nNESTED_VALUE=example\nlast line"\nOTHER_KEY=',
    "server.ts":
      "const mode = process.env.MODE; const base = process.env.BASE_URL; const provided = import.meta.env.BASE_URL;",
  });
  expect(result.secrets.map(({ name }) => name)).toEqual(["BASE_URL", "MODE", "OTHER_KEY", "SIGNING_KEY"]);
});

it("reads plain README variable lists, underlined sections and compose environment arrays", () => {
  const result = detectRepoConfiguration({
    "README.md":
      "Configuration\n-------------\n- PLAIN_KEY: needed for requests.\n- OPTIONAL_KEY: optional feature.\n\nOther section\n-------------\nOUTSIDE_KEY is not setup.",
    "compose.yaml":
      "services:\n  web:\n    environment: [ARRAY_KEY, 'OTHER_ARRAY_KEY']\n    # Example: ${COMMENT_KEY}\n",
  });
  expect(result.secrets.map(({ name, required }) => [name, required])).toEqual([
    ["ARRAY_KEY", true],
    ["OTHER_ARRAY_KEY", true],
    ["PLAIN_KEY", true],
    ["OPTIONAL_KEY", false],
  ]);
});

it("uses the same detector in standalone MCP and shared consumers without returning repository values", () => {
  const files = { ...fixture("nextjs"), ".env.local": "PRIVATE_KEY=must-not-appear" };
  expect(detectStandalone(files, { providers: REPO_CONFIGURATION_PROVIDERS })).toEqual(detectRepoConfiguration(files));
  expect(JSON.stringify(detectRepoConfiguration(files))).not.toContain("must-not-appear");
  for (const path of [
    "node_modules/a/index.js",
    ".git/config",
    ".next/server.js",
    "dist/index.js",
    "target/main.rs",
    ".env",
    ".env.local",
    "tests/server.ts",
    "worker.test.ts",
    "../server.ts",
    "/server.ts",
  ])
    expect(isRepoConfigurationFile(path), path).toBe(false);
  for (const path of [
    "src/server.ts",
    "app/.env.local.example",
    "wrangler.toml",
    "compose.yaml",
    "README.md",
    "app.py",
  ])
    expect(isRepoConfigurationFile(path), path).toBe(true);
});

it("finds ignored credential files through file APIs, path joins and env-or-file fallbacks", () => {
  const result = detectRepoConfiguration(
    {
      ".gitignore": "*-key.txt\n*.key\n*.pem\ncredentials.json\n.dev.vars\n!tracked.key\n",
      "mockups/server.mjs": [
        "const HERE = path.dirname(fileURLToPath(import.meta.url));",
        'const openrouter = process.env.OPENROUTER_API_KEY || readFileSync(path.join(HERE, "openrouter-key.txt"), "utf8").trim();',
        'const GEMINI_FILE = path.join(__dirname, "secrets", "gemini-key.txt");',
        'const gemini = await readFile(GEMINI_FILE, "utf8");',
        'const signing = readFileSync(path.join(__dirname, "signing.pem"), "utf8");',
        'const tracked = readFileSync("tracked.key", "utf8");',
        '// readFileSync("comment-key.txt", "utf8")',
        'const quoted = `readFileSync("quoted-key.txt", "utf8")`;',
      ].join("\n"),
      "main.py":
        'with open("credentials.json") as credentials:\n  settings = json.load(credentials)\nconfig = open(".dev.vars")\n',
      "mockups/openrouter-key.txt": "must-never-appear-in-the-result",
      "credentials.json": '{"private":"must-never-appear-either"}',
    },
    { repository: "siftly" },
  );
  expect(result.secrets.map(({ name }) => name)).toEqual([
    "CREDENTIALS_KEY",
    "DEV_VARS_KEY",
    "GEMINI_API_KEY",
    "OPENROUTER_API_KEY",
    "SIGNING_KEY",
  ]);
  expect(result.secrets.find(({ name }) => name === "OPENROUTER_API_KEY")).toMatchObject({
    required: true,
    optional: false,
    delivery: { repo: "siftly", path: "mockups/openrouter-key.txt" },
    mode: "brokered",
    hosts: ["openrouter.ai"],
  });
  expect(result.secrets.find(({ name }) => name === "GEMINI_API_KEY")?.delivery).toEqual({
    repo: "siftly",
    path: "mockups/secrets/gemini-key.txt",
  });
  expect(result.secrets.find(({ name }) => name === "CREDENTIALS_KEY")?.delivery?.path).toBe("credentials.json");
  expect(repoConfiguration.parse(result)).toEqual(result);
  expect(JSON.stringify(result)).not.toContain("must-never-appear");
});

it("maps small env-or-file key loaders to their env name and repository-relative file", () => {
  const files = {
    ".gitignore": "*-key.txt\n",
    "mockups/server.mjs": [
      "const ROOT = dirname(fileURLToPath(import.meta.url));",
      "function loadKey(envName, fileName) {",
      '  const value = (process.env[envName] || "").trim();',
      "  if (value) return value;",
      "  try { return readFileSync(join(ROOT, fileName), 'utf8').trim(); }",
      "  catch { return ''; }",
      "}",
      'const gemini = loadKey("GEMINI_API_KEY", "gemini-key.txt");',
      'const fireworks = loadKey("FIREWORKS_API_KEY", "fireworks-key.txt");',
    ].join("\n"),
  };
  const result = detectRepoConfiguration(files, { repository: "siftly" });
  expect(result.secrets.map(({ name, delivery }) => ({ name, delivery }))).toEqual([
    { name: "FIREWORKS_API_KEY", delivery: { repo: "siftly", path: "mockups/fireworks-key.txt" } },
    { name: "GEMINI_API_KEY", delivery: { repo: "siftly", path: "mockups/gemini-key.txt" } },
  ]);
  expect(detectRepoConfiguration(files, { existingNames: ["GEMINI_API_KEY"] }).secrets.map(({ name }) => name)).toEqual(
    ["FIREWORKS_API_KEY"],
  );
});

it("requires credential filename patterns and Git ignore rules, including nested rules and exclusions", () => {
  const result = detectRepoConfiguration({
    ".gitignore": "/private/*\n!private/tracked.key\n",
    "app/.gitignore": "/local.pem\n",
    "src/server.ts": [
      'readFileSync("private/client.key");',
      'readFileSync("private/tracked.key");',
      'readFileSync("private/data.json");',
      'readFileSync("unignored-key.txt");',
      'readFileSync("../outside.key");',
      'readFileSync("/absolute.key");',
    ].join("\n"),
    "app/server.ts": 'readFileSync(path.join(__dirname, "local.pem")); readFileSync("other/local.pem");',
  });
  expect(result.secrets.map(({ delivery }) => delivery?.path)).toEqual(["private/client.key", "app/local.pem"]);
});

it("resolves file-only helpers used as an environment fallback", () => {
  const result = detectRepoConfiguration({
    ".gitignore": "*-key.txt\n",
    "mockups/server.mjs": [
      "function readKey(filename) {",
      "  try { return fs.readFileSync(path.join(__dirname, filename), 'utf8').trim(); }",
      "  catch { return ''; }",
      "}",
      'const key = process.env.OPENROUTER_API_KEY || readKey("openrouter-key.txt");',
    ].join("\n"),
  });
  expect(result.secrets).toHaveLength(1);
  expect(result.secrets[0]).toMatchObject({
    name: "OPENROUTER_API_KEY",
    required: true,
    delivery: { path: "mockups/openrouter-key.txt" },
  });
});

it("honors Git exclude priority, recursive ignore globs and Python directory joins", () => {
  const result = detectRepoConfiguration({
    ".git/info/exclude": "*.key\n",
    ".gitignore": "**/*-key.txt\n!tracked.key\n*.pem\n",
    "server.ts": 'readFileSync("root-key.txt"); readFileSync("tracked.key");',
    "service/main.py":
      'with open(os.path.join(os.path.dirname(__file__), "private.pem")) as value:\n  key = value.read()',
  });
  expect(result.secrets.map(({ delivery }) => delivery?.path)).toEqual(["service/private.pem", "root-key.txt"]);
});

it("resolves a helper's local file path and ignores credential files opened only for writing", () => {
  const result = detectRepoConfiguration({
    ".gitignore": "*-key.txt\ncredentials.json\n",
    "mockups/server.mjs": [
      "function readKey(filename) {",
      "  const keyPath = path.join(__dirname, filename);",
      "  try { return fs.readFileSync(keyPath, 'utf8').trim(); } catch { return ''; }",
      "}",
      'const key = process.env.GEMINI_API_KEY || readKey("gemini-key.txt");',
    ].join("\n"),
    "init.py": 'with open("credentials.json", "w") as output:\n  output.write("generated")',
  });
  expect(result.secrets).toHaveLength(1);
  expect(result.secrets[0]).toMatchObject({ name: "GEMINI_API_KEY", delivery: { path: "mockups/gemini-key.txt" } });
});
