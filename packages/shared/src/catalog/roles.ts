/* Agent roles: reusable setups for new agents. A starter is a role nobody edits; personal
   roles are only yours and project roles are shared with members (stored by the settings
   area). Generated from mockups-mvp/roles.js. Tools and skills are samples; nothing is connected. */
export interface RoleTool {
  name: string;
  short: string;
  note: string;
  claude: string;
  copilot: string;
}
export interface Role {
  id: string;
  name: string;
  icon: string;
  color: string;
  purpose: string;
  model: { mode: string; id?: string };
  rules: Array<{ id: string; text: string }>;
  tools: string[];
  skills: string[];
  mode: string;
  limit: number | null;
  target: string;
  scope: string;
  starter?: boolean;
  v: number;
}

export const ROLE_TOOLS: Record<string, RoleTool> = {
  github: {
    name: "GitHub issues",
    short: "GitHub",
    note: "Issues and pull requests",
    claude: "mcp__github",
    copilot: "githubRepo",
  },
  linear: {
    name: "Linear",
    short: "Linear",
    note: "Read and update tickets",
    claude: "mcp__linear",
    copilot: "linear",
  },
  sentry: {
    name: "Sentry",
    short: "Sentry",
    note: "Errors and stack traces",
    claude: "mcp__sentry",
    copilot: "sentry",
  },
  figma: {
    name: "Figma",
    short: "Figma",
    note: "Designs and tokens",
    claude: "mcp__figma",
    copilot: "figma",
  },
  postgres: {
    name: "Postgres (read-only)",
    short: "Postgres",
    note: "Query the app’s database",
    claude: "mcp__postgres",
    copilot: "postgres",
  },
  browser: {
    name: "Browser",
    short: "Browser",
    note: "Open and click through the preview",
    claude: "WebFetch",
    copilot: "fetch",
  },
};

export const ROLE_SKILLS: Record<string, { name: string; note: string }> = {
  tests: {
    name: "Write tests",
    note: "Adds focused tests next to each change",
  },
  release: {
    name: "Release notes",
    note: "Summarises merged work for users",
  },
  a11y: {
    name: "Accessibility check",
    note: "Labels, contrast and keyboard paths",
  },
  security: {
    name: "Security review",
    note: "Secrets, injection and unsafe input",
  },
};

export const ROLE_MODEL_MODES: Record<string, string> = {
  default: "Your default for new agents",
  deep: "Strongest available",
  fast: "Fastest available",
  context: "Best for long reading",
  fixed: "A specific model",
};

export const ROLE_TARGETS: Record<string, string> = {
  "": "Project default",
  managed: "Veltic Cloud",
  cloud: "Your cloud",
  machine: "Your machine",
};

export const ROLE_WORK_MODES: Record<string, string> = {
  "": "Project default",
  build: "Build",
  plan: "Plan",
  discuss: "Discuss",
};

export const ROLE_ICONS = ["🛠️", "🔍", "🐞", "🧪", "📝", "🎨", "🛡️", "🚀", "📦", "⚡", "🧭", "💬"];

export const ROLE_FORMATS: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  copilot: "Copilot",
  opencode: "OpenCode",
};

export const STARTER_ROLES: Role[] = [
  {
    id: "starter-builder",
    name: "Builder",
    icon: "🛠️",
    color: "violet",
    purpose: "Builds features end to end from your description.",
    model: {
      mode: "default",
    },
    rules: [],
    tools: [],
    skills: [],
    mode: "",
    limit: null,
    target: "",
    starter: true,
    scope: "starter",
    v: 1,
  },
  {
    id: "starter-reviewer",
    name: "Reviewer",
    icon: "🔍",
    color: "sky",
    purpose: "Reviews changes for correctness, clarity and risk before they’re shared.",
    model: {
      mode: "deep",
    },
    rules: [
      {
        id: "starter-reviewer-0",
        text: "Read the whole change and its task before commenting.",
      },
      {
        id: "starter-reviewer-1",
        text: "Lead with problems that would break users; style comes last.",
      },
      {
        id: "starter-reviewer-2",
        text: "Name the exact file and line for every finding.",
      },
      {
        id: "starter-reviewer-3",
        text: "Suggest a concrete fix for each problem you raise.",
      },
      {
        id: "starter-reviewer-4",
        text: "Don’t change files; propose edits for the owner to apply.",
      },
      {
        id: "starter-reviewer-5",
        text: "Say plainly when the change looks ready.",
      },
    ],
    tools: ["github", "sentry"],
    skills: ["security"],
    mode: "plan",
    limit: 5,
    target: "",
    starter: true,
    scope: "starter",
    v: 1,
  },
  {
    id: "starter-fixer",
    name: "Bug fixer",
    icon: "🐞",
    color: "rose",
    purpose: "Reproduces a bug, fixes the cause and proves it with a test.",
    model: {
      mode: "deep",
    },
    rules: [
      {
        id: "starter-fixer-0",
        text: "Reproduce the bug before changing code, and note how.",
      },
      {
        id: "starter-fixer-1",
        text: "Fix the cause, not the symptom.",
      },
      {
        id: "starter-fixer-2",
        text: "Add a test that fails before the fix and passes after it.",
      },
      {
        id: "starter-fixer-3",
        text: "Keep the change as small as the fix allows.",
      },
    ],
    tools: ["sentry", "github", "browser"],
    skills: ["tests"],
    mode: "build",
    limit: 10,
    target: "",
    starter: true,
    scope: "starter",
    v: 1,
  },
  {
    id: "starter-tests",
    name: "Test writer",
    icon: "🧪",
    color: "sage",
    purpose: "Adds missing tests around existing behaviour without changing it.",
    model: {
      mode: "default",
    },
    rules: [
      {
        id: "starter-tests-0",
        text: "Don’t change application code to make a test pass; ask first.",
      },
      {
        id: "starter-tests-1",
        text: "Cover the edge cases named in the task.",
      },
      {
        id: "starter-tests-2",
        text: "Use the test tools already in the repository.",
      },
    ],
    tools: [],
    skills: ["tests"],
    mode: "build",
    limit: 5,
    target: "",
    starter: true,
    scope: "starter",
    v: 1,
  },
  {
    id: "starter-docs",
    name: "Docs writer",
    icon: "📝",
    color: "amber",
    purpose: "Writes and updates docs, READMEs and release notes from the code.",
    model: {
      mode: "context",
    },
    rules: [
      {
        id: "starter-docs-0",
        text: "Write for someone new to the project.",
      },
      {
        id: "starter-docs-1",
        text: "Check every command and path against the code.",
      },
      {
        id: "starter-docs-2",
        text: "Keep sentences short and use the product’s own names.",
      },
    ],
    tools: ["github"],
    skills: ["release"],
    mode: "build",
    limit: 5,
    target: "",
    starter: true,
    scope: "starter",
    v: 1,
  },
  {
    id: "starter-ui",
    name: "UI polisher",
    icon: "🎨",
    color: "teal",
    purpose: "Tightens spacing, states and accessibility in the interface.",
    model: {
      mode: "default",
    },
    rules: [
      {
        id: "starter-ui-0",
        text: "Keep changes visual; ask before changing behaviour.",
      },
      {
        id: "starter-ui-1",
        text: "Check keyboard focus and contrast for anything you touch.",
      },
      {
        id: "starter-ui-2",
        text: "Reuse existing components and tokens before adding new ones.",
      },
    ],
    tools: ["figma", "browser"],
    skills: ["a11y"],
    mode: "build",
    limit: 10,
    target: "",
    starter: true,
    scope: "starter",
    v: 1,
  },
];

/* Sample agent files for import, one per harness format. */
export const ROLE_SAMPLES: Record<string, string> = {
  claude:
    "---\nname: security-reviewer\ndescription: Reviews code changes for security issues. Use after any change that touches sign-in, input handling or secrets.\ntools: Read, Grep, Glob, mcp__github, mcp__sentry\nmodel: opus\n---\n\nYou are a security reviewer for a web application. This is a sample file.\n\n- Check every new endpoint for authentication and authorization.\n- Flag unvalidated input that reaches SQL, the shell or HTML.\n- Never print secrets; refer to them by name.\n- Rank findings by how likely and how harmful they are.\n",
  copilot:
    "---\nname: Docs helper\ndescription: Keeps the README and API docs in step with the code.\ntools: ['codebase', 'search', 'editFiles', 'githubRepo', 'fetch']\nmodel: GPT-5\n---\n\nUpdate documentation to match the current code. This is a sample file.\n\n- Prefer short sentences and real examples.\n- Run every command you document before writing it down.\n- Link to the source file for each API you describe.\n",
};
