/* Deterministic sample data. No cloud, Git, model or email calls. */
const MVP_KEY = "veltic.mvp.v1";
const MVP_USERS = {
  pawel: {
    id: "pawel",
    name: "Pawel",
    initials: "P",
    email: "pawel@example.com",
  },
  sarah: {
    id: "sarah",
    name: "Sarah",
    initials: "S",
    email: "sarah@example.com",
  },
};
const MVP_PROJECTS = [
  {
    id: "lumen",
    name: "Lumen",
    mark: "L",
    description: "Customer analytics for small teams",
    members: ["pawel", "sarah"],
    color: "violet",
  },
  {
    id: "ferryman",
    name: "Ferryman",
    mark: "F",
    description: "Shipment tools and workflows",
    members: ["pawel"],
    color: "sage",
  },
  {
    id: "kava",
    name: "Kava",
    mark: "K",
    description: "A quieter place to read",
    members: ["pawel"],
    color: "clay",
  },
];
const SHARED_WEB = {
  "src/app.tsx": `import { Dashboard } from './pages/dashboard';\nimport { Router } from './router';\n\nexport default function App() {\n  return (\n    <Router>\n      <Dashboard />\n    </Router>\n  );\n}\n`,
  "src/pages/login.tsx": `import { Button } from '../components/button';\n\nexport function Login() {\n  return (\n    <main className="auth-layout">\n      <h1>Welcome back.</h1>\n      <p>Sign in to your Lumen workspace.</p>\n      <Button>Continue with GitHub</Button>\n    </main>\n  );\n}\n`,
  "src/components/button.tsx": `import type { ButtonHTMLAttributes } from 'react';\n\ntype Props = ButtonHTMLAttributes<HTMLButtonElement>;\n\nexport function Button({ children, ...props }: Props) {\n  return <button {...props}>{children}</button>;\n}\n`,
  "src/styles.css": `:root {\n  color: #24242a;\n  background: #fafafa;\n  font-family: system-ui, sans-serif;\n}\n\n.auth-layout {\n  max-width: 360px;\n  margin: 80px auto;\n}\n`,
  "package.json":
    '{\n  "name": "lumen-web",\n  "scripts": { "dev": "vite --host 0.0.0.0", "test": "vitest" },\n  "dependencies": { "react": "example", "vite": "example" }\n}',
  "README.md":
    "# Lumen web\n\nCustomer analytics frontend.\n\nStart: pnpm dev\nAPI: http://api:4000\n",
};
const PRIVATE_LOGIN = `import { useState } from 'react';
import { Button } from '../components/button';
import { requestSignInLink } from '../lib/auth';

export function Login() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    await requestSignInLink(email);
    setSent(true);
  }

  return (
    <main className="auth-layout">
      <h1>{sent ? 'Check your inbox.' : 'Welcome back.'}</h1>
      <p>Sign in to your Lumen workspace.</p>
      <form onSubmit={handleSubmit}>
        <label htmlFor="email">Email address</label>
        <input id="email" type="email" required
          value={email} onChange={e => setEmail(e.target.value)} />
        <Button type="submit">Send sign-in link</Button>
      </form>
    </main>
  );
}
`;
const SHARED_API = {
  "src/server.ts": `import Fastify from 'fastify';\nimport { health } from './routes/health';\n\nconst server = Fastify({ logger: true });\nserver.register(health);\nawait server.listen({ port: 4000, host: '0.0.0.0' });\n`,
  "src/routes/health.ts": `export async function health(server) {\n  server.get('/health', async () => ({ status: 'ok' }));\n}\n`,
  "src/db/schema.ts": `export const users = {\n  id: 'uuid',\n  email: 'text',\n  createdAt: 'timestamp',\n};\n`,
  "package.json":
    '{\n  "name": "lumen-api",\n  "scripts": { "dev": "tsx watch src/server.ts", "test": "vitest" }\n}',
  "README.md": "# Lumen API\n\nFastify API and Postgres data layer.\n",
};
const PRIVATE_API = `import { sendSignInLink } from '../mail';
import { createToken } from '../tokens';

export async function auth(server) {
  server.post('/auth/email', async (request, reply) => {
    const { email } = request.body;
    const token = await createToken(email);
    await sendSignInLink({ email, token });
    return reply.code(202).send({ accepted: true });
  });
}
`;
const MVP_SEED = {
  viewer: "pawel",
  demoRevision: 4,
  /* Pawel brings the Claude subscription he already pays for. */
  aiConnections: {
    pawel: {
      claude: {
        status: "connected",
        label: "Pawel’s Claude Max",
        connectedAt: "2026-09-02T08:30:00.000Z",
      },
    },
  },
  repositories: [
    {
      id: "lumen-web",
      project: "lumen",
      name: "lumen-web",
      stack: "React · TypeScript",
      description: "App and marketing frontend",
      branch: "main",
      sha: "a84f2c1",
      github: "Larkspur/lumen-web",
      sync: "ahead",
      ahead: 2,
      files: SHARED_WEB,
    },
    {
      id: "lumen-api",
      project: "lumen",
      name: "lumen-api",
      stack: "Node · Postgres",
      description: "API, authentication and data",
      branch: "main",
      sha: "7c12e90",
      github: null,
      sync: "none",
      ahead: 0,
      files: SHARED_API,
    },
    {
      id: "ferryman-core",
      project: "ferryman",
      name: "ferryman-core",
      stack: "Rust",
      description: "Shipment import and validation",
      branch: "main",
      sha: "f62ba90",
      github: "Larkspur/ferryman-core",
      sync: "synced",
      ahead: 0,
      files: {
        "src/main.rs": 'fn main() {\n    println!("Ferryman ready");\n}\n',
        "README.md": "# Ferryman\n\nShipment tools.\n",
      },
    },
    {
      id: "kava-web",
      project: "kava",
      name: "kava-web",
      stack: "React · TypeScript",
      description: "Reading list app",
      branch: "main",
      sha: "4d8e913",
      github: null,
      sync: "none",
      ahead: 0,
      files: {
        "src/app.tsx":
          "export default function App() {\n  return <h1>Your reading list</h1>;\n}\n",
        "README.md": "# Kava\n\nA quieter place to read.\n",
      },
    },
  ],
  tasks: [
    {
      id: "LUM-24",
      project: "lumen",
      title: "Export a date range as CSV",
      description:
        "Let a customer export the events shown in their current date range.",
      repos: ["lumen-web", "lumen-api"],
      status: "todo",
      assignee: "pawel",
      priority: "normal",
    },
    {
      id: "LUM-25",
      project: "lumen",
      title: "Empty state for a new workspace",
      description: "Help a new workspace connect its first event source.",
      repos: ["lumen-web"],
      status: "todo",
      assignee: "sarah",
      priority: "normal",
    },
    {
      id: "LUM-21",
      project: "lumen",
      title: "Add email sign-in",
      description:
        "Add email sign-in alongside GitHub. Keep the response generic, and make tokens expire after 15 minutes.",
      repos: ["lumen-web", "lumen-api"],
      status: "doing",
      assignee: "pawel",
      priority: "high",
    },
    {
      id: "LUM-22",
      project: "lumen",
      title: "Tighten webhook validation",
      description: "Validate webhook signatures and reject stale timestamps.",
      repos: ["lumen-api"],
      status: "doing",
      assignee: "sarah",
      priority: "normal",
    },
    {
      id: "LUM-19",
      project: "lumen",
      title: "Remember dashboard filters",
      description: "Persist the selected period and event filter.",
      repos: ["lumen-web"],
      status: "review",
      assignee: "pawel",
      priority: "normal",
    },
    {
      id: "LUM-18",
      project: "lumen",
      title: "Add the workspace switcher",
      description: "Move between workspaces from the sidebar.",
      repos: ["lumen-web"],
      status: "done",
      assignee: "sarah",
      priority: "normal",
    },
    {
      id: "LUM-17",
      project: "lumen",
      title: "Handle expired sessions",
      description: "Return to sign-in when a session expires.",
      repos: ["lumen-api", "lumen-web"],
      status: "done",
      assignee: "pawel",
      priority: "normal",
    },
    {
      id: "FRY-12",
      project: "ferryman",
      title: "Validate CSV import headers",
      description: "Report missing columns before writing shipment rows.",
      repos: ["ferryman-core"],
      status: "doing",
      assignee: "pawel",
      priority: "normal",
    },
    {
      id: "KAV-1",
      project: "kava",
      title: "Build the reading list",
      description: "Save links and mark articles as read.",
      repos: ["kava-web"],
      status: "todo",
      assignee: "pawel",
      priority: "normal",
    },
  ],
  agents: [
    {
      id: "email-signin",
      owner: "pawel",
      project: "lumen",
      name: "Email sign-in",
      model: "GPT-6 Astra",
      repos: ["lumen-web", "lumen-api"],
      task: "LUM-21",
      status: "running",
      branch: "pawel/email-signin",
      collaborators: ["auth-api"],
      progress: "Connecting the sign-in form to the API",
      updated: "Now",
      usage: { model: 1.84, compute: 0.42, limit: 10 },
      seen: { pawel: 3 },
      events: [
        {
          kind: "user",
          text: "Add email sign-in. Keep GitHub login and reuse our token service.",
          time: "14:08",
        },
        {
          kind: "agent",
          text: "I’ll update the form and connect it to the API. The existing GitHub flow stays in place.",
          time: "14:08",
        },
        {
          kind: "handoff",
          text: "Auth API is handling the token endpoint in lumen-api.",
          agent: "auth-api",
          time: "14:09",
        },
        {
          kind: "work",
          text: "Updated the sign-in form and added an email state. Web and API previews started automatically.",
          time: "14:12",
        },
        {
          kind: "check",
          text: "8 checks passed. Waiting for the API response shape.",
          time: "14:14",
        },
      ],
      files: {
        "lumen-web": {
          ...SHARED_WEB,
          "src/pages/login.tsx": PRIVATE_LOGIN,
          "src/lib/auth.ts":
            'export async function requestSignInLink(email: string) {\n  return fetch("/api/auth/email", {\n    method: "POST",\n    headers: { "Content-Type": "application/json" },\n    body: JSON.stringify({ email }),\n  });\n}\n',
        },
        "lumen-api": { ...SHARED_API, "src/routes/auth.ts": PRIVATE_API },
      },
      terminals: [
        {
          id: "agent",
          name: "Agent",
          repo: "lumen-web",
          command: "agent run",
          status: "running",
          lines: [
            "14:08  Starting email sign-in across 2 repositories",
            "14:09  Delegated token endpoint to Auth API",
            "14:12  Updated src/pages/login.tsx",
            "14:14  ✓ 8 checks passed",
            "14:14  Connecting the form to the API…",
          ],
        },
        {
          id: "web",
          name: "Web",
          repo: "lumen-web",
          port: 3000,
          command: "pnpm dev",
          status: "running",
          lines: [
            "$ pnpm dev",
            "  VITE  ready in 284 ms",
            "  ➜  Local:   http://localhost:3000/",
            "  ➜  Preview: connected",
            "14:12:04  [vite] page reload src/pages/login.tsx",
          ],
        },
        {
          id: "api",
          name: "API",
          repo: "lumen-api",
          port: 4000,
          command: "pnpm dev",
          status: "running",
          lines: [
            "$ pnpm dev",
            "[14:09:02] Database connected",
            "[14:09:02] Server listening on 0.0.0.0:4000",
            "[14:13:27] GET /health 200 (2 ms)",
            "[14:14:01] POST /auth/email 202 (34 ms)",
          ],
        },
      ],
      shares: [],
      changesShared: false,
    },
    {
      id: "auth-api",
      owner: "pawel",
      project: "lumen",
      name: "Auth API",
      model: "DeepSeek V4.1 Flash",
      repos: ["lumen-api"],
      task: "LUM-21",
      status: "running",
      branch: "pawel/auth-api",
      collaborators: ["email-signin"],
      progress: "Testing token expiry and replay protection",
      updated: "1m ago",
      usage: { model: 4.12, compute: 0.31, limit: 5 },
      events: [
        {
          kind: "handoff",
          text: "Email sign-in requested an email token endpoint.",
          agent: "email-signin",
          time: "14:09",
        },
        {
          kind: "agent",
          text: "Reusing the token service. The endpoint returns 202 for both known and unknown addresses.",
          time: "14:10",
        },
        {
          kind: "check",
          text: "Token expiry checks passed. Testing replay protection.",
          time: "14:13",
        },
      ],
      files: {
        "lumen-api": { ...SHARED_API, "src/routes/auth.ts": PRIVATE_API },
      },
      terminals: [
        {
          id: "agent",
          name: "Agent",
          repo: "lumen-api",
          command: "agent run",
          status: "running",
          lines: [
            "$ agent run",
            "✓ Token expiry tests passed",
            "Running replay protection tests…",
          ],
        },
        {
          id: "api",
          name: "API",
          repo: "lumen-api",
          port: 4000,
          command: "pnpm dev",
          status: "running",
          lines: [
            "$ pnpm dev",
            "Database connected",
            "Server listening on :4000",
          ],
        },
      ],
      shares: [],
      changesShared: false,
    },
    {
      id: "csv-import",
      owner: "pawel",
      project: "ferryman",
      name: "CSV validation",
      model: "Claude Sonnet 5.5",
      repos: ["ferryman-core"],
      task: "FRY-12",
      status: "waiting",
      branch: "pawel/csv-validation",
      collaborators: [],
      progress: "Needs your choice on unknown columns",
      updated: "6m ago",
      aiAccess: { source: "claude", session: 1 },
      usage: { model: 0, compute: 0.12, limit: 10 },
      events: [
        {
          kind: "user",
          text: "Validate the CSV headers before we write any shipment rows.",
          time: "14:02",
        },
        {
          kind: "agent",
          text: "Required columns are validated and missing ones are reported with their line numbers.",
          time: "14:07",
        },
        {
          kind: "question",
          text: "Some customer files include extra columns we don’t recognise. Should unknown columns be ignored, or should the whole import be rejected?",
          options: ["Ignore unknown columns", "Reject the import"],
          time: "14:08",
        },
      ],
      files: {
        "ferryman-core": {
          "src/main.rs":
            'fn main() {\n    println!("Validating shipment headers…");\n}\n',
        },
      },
      terminals: [
        {
          id: "agent",
          name: "Agent",
          repo: "ferryman-core",
          command: "agent run",
          status: "waiting",
          lines: [
            "✓ Required column validation added",
            "? Ignore or reject unknown columns?",
          ],
        },
      ],
      shares: [],
      changesShared: false,
    },
    {
      id: "sarah-webhooks",
      owner: "sarah",
      project: "lumen",
      name: "Webhook signatures",
      model: "Claude Sonnet 5.5",
      repos: ["lumen-api"],
      task: "LUM-22",
      status: "running",
      branch: "sarah/webhook-signatures",
      collaborators: [],
      progress: "Checking signature timing",
      updated: "Now",
      usage: { model: 0.9, compute: 0.2, limit: 10 },
      events: [
        {
          kind: "user",
          text: "Check webhook signature timing and reject replays.",
          time: "14:11",
        },
        {
          kind: "agent",
          text: "Adding signature validation tests in my workspace.",
          time: "14:12",
        },
      ],
      files: {
        "lumen-api": {
          ...SHARED_API,
          "src/routes/webhooks.ts":
            "export async function webhooks(server) {\n  // Private work in progress.\n}\n",
        },
      },
      terminals: [
        {
          id: "agent",
          name: "Agent",
          repo: "lumen-api",
          command: "agent run",
          status: "running",
          lines: ["Checking webhook timing…", "Running signature tests…"],
        },
      ],
      shares: [],
      changesShared: false,
    },
  ],
  sharedChanges: [
    {
      id: "review-dashboard-filters",
      project: "lumen",
      task: "LUM-19",
      author: "sarah",
      status: "review",
      time: "13:40",
      checks: { passed: 6, failed: 0, revision: "a84f2c1" },
      changes: [
        {
          repo: "lumen-web",
          file: "src/pages/dashboard.tsx",
          base: "",
          baseSha: "a84f2c1",
          content:
            "import { useEffect, useState } from 'react';\n\nconst KEY = 'lumen.dashboard.filters';\n\nexport function useDashboardFilters() {\n  const [filters, setFilters] = useState(() => {\n    const saved = localStorage.getItem(KEY);\n    return saved ? JSON.parse(saved) : { period: '7d', event: 'all' };\n  });\n  useEffect(() => {\n    localStorage.setItem(KEY, JSON.stringify(filters));\n  }, [filters]);\n  return [filters, setFilters];\n}\n",
        },
        {
          repo: "lumen-web",
          file: "src/app.tsx",
          base: SHARED_WEB["src/app.tsx"],
          baseSha: "a84f2c1",
          content:
            "import { Dashboard } from './pages/dashboard';\nimport { FiltersProvider } from './pages/filters';\nimport { Router } from './router';\n\nexport default function App() {\n  return (\n    <Router>\n      <FiltersProvider>\n        <Dashboard />\n      </FiltersProvider>\n    </Router>\n  );\n}\n",
        },
      ],
    },
  ],
  previewShares: [],
  operations: [],
};

MVP_SEED.handoffs = [
  {
    id: "auth-contract",
    owner: "pawel",
    project: "lumen",
    from: "auth-api",
    to: "email-signin",
    repos: ["lumen-api"],
    summary:
      "API contract ready: POST /auth/email returns 202. Connect the form to this endpoint.",
    status: "pending",
  },
];

/* Additional workspace examples; all activity below is fictional demo content. */
MVP_PROJECTS.push(
  {
    id: "aldera",
    name: "Aldera",
    mark: "A",
    description: "Code review across related repositories",
    members: ["pawel"],
    color: "violet",
  },
  {
    id: "bugnest",
    name: "BugNest",
    mark: "B",
    description: "Frontend failures and regression tests",
    members: ["pawel"],
    color: "sage",
  },
);
for (const [project, names, taskName, agentId] of [
  [
    "aldera",
    ["aldera", "aldera-web", "aldera-demo"],
    "Refine the review navigation",
    "aldera-review",
  ],
  [
    "bugnest",
    ["bugnest", "bugnest-web", "bugnest-sample-apps"],
    "Improve the replay timeline",
    "bugnest-replay",
  ],
]) {
  const repos = names.map((name, i) => ({
    id: name,
    project,
    name,
    description:
      i === 0
        ? "Main application"
        : i === 1
          ? "Product website"
          : "Sample applications",
    stack: i === 0 ? "TypeScript · API" : "React · TypeScript",
    branch: "main",
    sha: "d30c104",
    github: null,
    sync: "none",
    ahead: 0,
    files: {
      "README.md": `# ${name}\n\nVeltic UI fixture only. No real repository content or running app is connected.\n`,
    },
  }));
  MVP_SEED.repositories.push(...repos);
  const task = {
    id: project === "aldera" ? "ACU-1" : "BUG-1",
    project,
    title: taskName,
    description: "Example project work for the Veltic mockup.",
    repos: names,
    status: "doing",
    assignee: "pawel",
    priority: "normal",
  };
  MVP_SEED.tasks.push(task);
  MVP_SEED.agents.push({
    id: agentId,
    owner: "pawel",
    project,
    name: project === "aldera" ? "Review navigation" : "Replay timeline",
    model: "GPT-6 Astra",
    repos: names,
    task: task.id,
    status: "running",
    branch: `pawel/${agentId}`,
    collaborators: [],
    progress: taskName,
    updated: "Now",
    usage: { model: 0.2, compute: 0.05, limit: 10 },
    events: [
      {
        kind: "user",
        text: taskName + ". Keep the existing behavior.",
        time: "Now",
      },
      {
        kind: "agent",
        text: "I’ll inspect the related repositories and work on this project’s changes here.",
        time: "Now",
      },
    ],
    files: Object.fromEntries(repos.map((r) => [r.id, { ...r.files }])),
    terminals: [
      {
        id: "agent",
        name: "Agent",
        repo: names[0],
        command: "agent run",
        status: "running",
        lines: ["Demo workspace ready. No live agent connected."],
      },
    ],
    shares: [],
    changesShared: false,
  });
}
const NATIVE_FILES = {
  "kava-ios": {
    "Kava/LibraryView.swift":
      'import SwiftUI\n\nstruct LibraryView: View {\n    var body: some View {\n        NavigationStack {\n            List(ReadingList.sample) { article in\n                NavigationLink(article.title) {\n                    ArticleView(article: article)\n                }\n            }\n            .navigationTitle("Your library")\n        }\n    }\n}\n',
    "README.md":
      "# Kava iOS\n\nSwiftUI source fixture. Native builds require a macOS runner.\nThe Veltic phone preview is an interactive HTML concept.\n",
  },
  "kava-android": {
    "app/src/main/java/dev/kava/LibraryScreen.kt":
      'package dev.kava\n\nimport androidx.compose.material3.*\nimport androidx.compose.runtime.Composable\n\n@Composable\nfun LibraryScreen(onOpen: (Article) -> Unit) {\n    Scaffold(topBar = { Text("Your library") }) {\n        ArticleList(ReadingList.sample, onOpen)\n    }\n}\n',
    "README.md":
      "# Kava Android\n\nKotlin / Compose source fixture. Emulator runner not connected.\nThe Veltic phone preview is an interactive HTML concept.\n",
  },
  "kava-api": {
    "src/server.ts":
      '// Kava API fixture\nexport const readingList = [\n  { id: "one", title: "A little room to think" },\n  { id: "two", title: "The shape of a good day" }\n];\n',
    "README.md":
      "# Kava API\n\nShared API for the iOS and Android reading apps.\n",
  },
};
for (const [id, files] of Object.entries(NATIVE_FILES))
  MVP_SEED.repositories.push({
    id,
    name: id,
    project: "kava",
    description: id.endsWith("ios")
      ? "Native iOS reader"
      : id.endsWith("android")
        ? "Native Android reader"
        : "Reading list API",
    stack: id.endsWith("ios")
      ? "Swift · SwiftUI"
      : id.endsWith("android")
        ? "Kotlin · Compose"
        : "Node · Postgres",
    branch: "main",
    sha: "e30ca55",
    github: null,
    sync: "none",
    ahead: 0,
    files,
  });
MVP_SEED.tasks.push({
  id: "KAV-2",
  project: "kava",
  title: "Build the native reading flow",
  description:
    "Explore a reading list across iOS and Android. UI concept only.",
  repos: Object.keys(NATIVE_FILES),
  status: "doing",
  assignee: "pawel",
  priority: "normal",
});
MVP_SEED.agents.push({
  id: "mobile-reader",
  owner: "pawel",
  project: "kava",
  name: "Native reader",
  model: "GPT-6 Astra",
  repos: Object.keys(NATIVE_FILES),
  task: "KAV-2",
  status: "running",
  branch: "pawel/native-reader",
  collaborators: [],
  progress: "Refining the reading flow for iOS and Android",
  updated: "Now",
  usage: { model: 1.1, compute: 0.3, limit: 10 },
  mobileTargets: ["ios", "android"],
  events: [
    {
      kind: "user",
      text: "Build the reading flow in SwiftUI and Kotlin Compose, using the same API.",
      time: "10:12",
    },
    {
      kind: "agent",
      text: "I’ve sketched the library and article screens. You can try both platform concepts in Preview and inspect their source files.",
      time: "10:13",
    },
    {
      kind: "system",
      text: "Native runtime not connected. The device preview is interactive HTML, not compiled Swift or Kotlin.",
      time: "10:13",
    },
  ],
  files: NATIVE_FILES,
  terminals: [
    {
      id: "agent",
      name: "Agent",
      repo: "kava-ios",
      command: "agent run",
      status: "running",
      lines: ["Demo workspace · SwiftUI + Kotlin Compose + API"],
    },
    {
      id: "ios-build",
      nativeTarget: "ios",
      name: "iOS build",
      repo: "kava-ios",
      command: "xcodebuild (planned)",
      status: "stopped",
      lines: [
        "Concept only. No native build executed.",
        "Requires a connected macOS build/simulator runner.",
      ],
    },
    {
      id: "android-build",
      nativeTarget: "android",
      name: "Android build",
      repo: "kava-android",
      command: "gradle assembleDebug (planned)",
      status: "stopped",
      lines: [
        "Concept only. No native build executed.",
        "Android emulator acceleration and streaming need a validated runner.",
      ],
    },
    {
      id: "api",
      name: "API",
      repo: "kava-api",
      port: 4000,
      command: "pnpm dev",
      status: "running",
      lines: ["Demo API output", "GET /reading-list → 200 (fixture)"],
    },
  ],
  shares: [],
  changesShared: false,
});
MVP_SEED.demoRevision = 3;
