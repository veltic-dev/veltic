import { noteFile, type Product, type WorkspaceBody } from "@veltic/shared";

/* The scripted work a simulated agent does (mockups-mvp/workflows.js WF_SCENARIOS). Each
   scenario asks one question, builds a first version that fails one check, then fixes it.
   Everything is deterministic: the same prompt and answers always produce the same files. */
export interface Scenario {
  title: string;
  prompt: string;
  question: string;
  options: string[];
  choices: string[];
  steps: string[];
  check: string;
  failure: string;
  requiresApproval?: boolean;
}

export const SCENARIOS: Record<string, Scenario> = {
  large: {
    title: "Update the app across repositories",
    prompt: "Make a large change across several repositories and check the complete flow.",
    question: "Ready to go ahead?",
    options: ["Go ahead", "Change the plan"],
    choices: ["approved"],
    steps: [
      "Map the repositories and their dependencies",
      "Update the shared API contract",
      "Implement the server changes",
      "Connect the screen and its states",
      "Check the complete flow and the affected repositories",
    ],
    check: "Cross-repository flow",
    failure: "The empty state renders before data loads. Show a loading state first.",
    requiresApproval: true,
  },
  signin: {
    title: "Add email sign-in",
    prompt: "Add email sign-in and keep the existing GitHub option.",
    question: "How should people sign in?",
    options: ["Email link", "Email and password"],
    choices: ["email", "password"],
    steps: ["Update the sign-in form", "Connect the authentication API", "Check invalid and successful sign-ins"],
    check: "Sign-in validation",
    failure: "Invalid input shows a generic error. Show a useful inline email error before submitting.",
  },
  csv: {
    title: "Import customer records",
    prompt: "Let customers import a CSV, preview their records and fix invalid rows.",
    question: "What should happen to columns we do not recognise?",
    options: ["Ignore extra columns", "Reject the file"],
    choices: ["ignore", "reject"],
    steps: [
      "Add a CSV upload and preview",
      "Validate rows against the import policy",
      "Check extra columns and save valid records",
    ],
    check: "CSV unknown columns",
    failure: "The importer applies the wrong unknown-column policy. The preview and validator must agree.",
  },
  filters: {
    title: "Remember dashboard filters",
    prompt: "Keep the selected date range and event filter when I return to the dashboard.",
    question: "How long should the dashboard remember the filters?",
    options: ["Across visits", "This session only"],
    choices: ["persistent", "session"],
    steps: ["Add the date and event filters", "Store the selected preferences", "Verify reload and reset behaviour"],
    check: "Saved filters",
    failure: "Reset leaves an old filter in storage. A reload restores the wrong selection.",
  },
  feature: {
    title: "Build the feature",
    prompt: "",
    question: "Should this ship behind a feature flag?",
    options: ["Behind a flag", "On for everyone"],
    choices: ["flag", "on"],
    steps: ["Add the screen and its states", "Connect it to the API", "Check the empty and error states"],
    check: "Feature smoke test",
    failure: "The empty state renders before data loads. Show a loading state first.",
  },
};

/* The scenario a prompt reads as. Prompts that match none get the general feature script. */
export function scenarioFor(prompt = "") {
  if (
    /(?:large|multi-step|multi step|risky) (?:request|change|feature|task)|(?:across|several|multiple) repositor|deploy|migrat(?:e|ion)|delet(?:e|ing) data/i.test(
      prompt,
    )
  )
    return "large";
  if (/csv|import|customer record/i.test(prompt)) return "csv";
  if (/filter|dashboard|date range/i.test(prompt)) return "filters";
  if (/sign[ -]?in|log[ -]?in|auth|password/i.test(prompt)) return "signin";
  return "feature";
}

const words = (text: string) =>
  text
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(a|an|the|to|and|for|of|in|on|with|add|build|make|create|please|our|my)$/i.test(w))
    .slice(0, 3);
/* A component name and file slug from the prompt, e.g. "Build the billing page" → BillingPage. */
export function featureName(prompt: string) {
  const picked = words(prompt);
  const parts = picked.length ? picked : ["Feature"];
  return {
    component: parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(""),
    slug: parts.map((w) => w.toLowerCase()).join("-"),
    title: parts.map((w) => w.toLowerCase()).join(" "),
  };
}

const frontendRepo = (body: WorkspaceBody) =>
  body.terminals.find((t) => t.service === "web" || t.port === 3000)?.repo ?? body.repos[0] ?? "";
const backendRepo = (body: WorkspaceBody) =>
  body.terminals.find((t) => t.service === "api" || t.port === 4000)?.repo ?? frontendRepo(body);

/* Writes the scenario's working files. `fixed` is the corrected second revision. */
export function writeCode(body: WorkspaceBody, product: Product, fixed: boolean) {
  const frontend = frontendRepo(body);
  const backend = backendRepo(body);
  const written: Array<[string, string]> = [];
  const files = (repo: string) => ({
    set: (path: string, content: string) => {
      (body.files[repo] ??= {})[path] = content;
      written.push([repo, path]);
    },
  });
  const p = product;
  if (p.scenario === "signin") {
    const password = p.choice === "password";
    files(frontend).set(
      "src/pages/login.tsx",
      `import { useState } from 'react';\n\nexport function Login() {\n  const [email, setEmail] = useState('');\n${password ? "  const [password, setPassword] = useState('');\n" : ""}  const [error, setError] = useState('');\n  async function submit(event) {\n    event.preventDefault();\n${fixed ? "    if (!email.includes('@')) return setError('Enter a valid email');\n" : ""}    await fetch('/api/auth/${password ? "password" : "email"}', { method: 'POST', body: JSON.stringify({ email${password ? ", password" : ""} }) });\n  }\n  return <form onSubmit={submit}>\n    <h1>Welcome back.</h1>\n    <input aria-label="Email address" value={email} onChange={e => setEmail(e.target.value)} />\n${password ? '    <input aria-label="Password" type="password" value={password} onChange={e => setPassword(e.target.value)} />\n' : ""}    <p role="alert">{error}</p>\n    <button>Continue with ${password ? "password" : "email"}</button>\n    <a href="/api/auth/github">Continue with GitHub</a>\n  </form>;\n}\n`,
    );
    files(backend).set(
      "src/routes/signin.ts",
      `export const signInMode = '${p.choice}';\nexport const validateBeforeSend = ${fixed};\nexport const tokenExpiryMinutes = 15;\n`,
    );
  } else if (p.scenario === "csv") {
    files(frontend).set(
      "src/pages/import.tsx",
      `export const importPolicy = '${p.choice}';\nexport const previewColumns = ['name', 'email'];\nexport function validateRow(row) {\n  return row.email?.includes('@') ? null : 'Enter a valid email';\n}\nexport const allowUnknownColumns = ${fixed ? p.choice === "ignore" : p.choice !== "ignore"};\nexport const previewBeforeSaving = true;\n`,
    );
    files(backend).set(
      "src/routes/import.ts",
      `export function importRecords(rows) {\n  const valid = rows.filter(row => row.email?.includes('@'));\n  return { records: valid, count: valid.length, policy: '${p.choice}' };\n}\n`,
    );
  } else if (p.scenario === "filters") {
    files(frontend).set(
      "src/pages/filters.tsx",
      `const storage = ${p.choice === "session" ? "sessionStorage" : "localStorage"};\nconst key = 'dashboard.filters';\nexport const defaultFilters = { period: '7d', event: 'all' };\nexport function saveFilters(filters) { storage.setItem(key, JSON.stringify(filters)); }\nexport function resetFilters() {\n${fixed ? "  storage.removeItem(key);\n" : ""}  return defaultFilters;\n}\n`,
    );
  } else {
    const { component, slug, title } = featureName(p.prompt);
    const flag = p.choice === "flag";
    files(frontend).set(
      `src/pages/${slug}.tsx`,
      `import { useEffect, useState } from 'react';\n${flag ? "import { useFlag } from '../lib/flags';\n" : ""}\nexport function ${component}() {\n${flag ? `  const enabled = useFlag('${slug}');\n` : ""}  const [items, setItems] = useState(null);\n  useEffect(() => {\n    fetch('/api/${slug}').then(r => r.json()).then(setItems);\n  }, []);\n${flag ? "  if (!enabled) return null;\n" : ""}${fixed ? '  if (items === null) return <p role="status">Loading…</p>;\n' : ""}  if (!items?.length) return <p>No ${title} yet.</p>;\n  return <ul>{items.map(item => <li key={item.id}>{item.name}</li>)}</ul>;\n}\n`,
    );
    files(backend).set(
      `src/routes/${slug}.ts`,
      `export async function ${component.charAt(0).toLowerCase() + component.slice(1)}(server) {\n  server.get('/${slug}', async () => [{ id: 1, name: 'First ${title}' }]);\n}\n`,
    );
  }
  for (const [repo, path] of written) noteFile(body, repo, path);
}

/* The workspace checks for the shown revision. Simulated; they never run code. */
export function workflowChecks(product: Product | undefined) {
  const shown = product && ["plan", "building"].includes(product.phase) ? product.previewBefore : product;
  const scenario = shown ? SCENARIOS[shown.scenario] : undefined;
  const failed = shown?.phase === "failed";
  return [
    { name: "Typecheck", status: "passed", output: "tsc --noEmit: 0 errors (simulated)." },
    {
      name: scenario?.check ?? "App smoke test",
      status: failed ? "failed" : "passed",
      output: failed && scenario ? scenario.failure : "Expected interaction and resulting app state match (simulated).",
    },
  ];
}
