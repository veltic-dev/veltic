import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { deliverWorkspaceSecrets } from "@veltic/agents";
import {
  admitWorkspaceStart,
  redactSecretData,
  redactSecrets,
  resolveSecrets,
  schema,
  secretsLiveSecret,
} from "@veltic/db";
import { Agentd, driverFor, type BrowseResult, type BrowseStep } from "@veltic/sandbox";
import { detectAppSetup, effectiveAppSetup, publishedBundle } from "@veltic/gitsvc";
import { sandboxEgressPolicy, type SavedAppSetup } from "@veltic/shared";
import { eq } from "drizzle-orm";
import {
  shotIdentity,
  type Observation,
  type ProductRunInput,
  type ProductShot,
  type PublishedRepository,
  type RunnerSettings,
} from "./runners.ts";

interface Rule {
  id: string;
  selector: string;
  message: string;
  criterion?: string;
}
interface Diagnostics {
  rules: Rule[];
  axeAvailable: boolean;
  loadMs: number;
  selectors: string[];
}
interface AuditResult extends BrowseResult {
  diagnostics: Diagnostics;
}
export interface WalkthroughObservation extends Omit<Observation, "confidence"> {
  kind: "rule" | "judgment";
}

export const AXE_VERSION = "4.10.3";
const AXE_SOURCE = readFileSync(new URL("./vendor/axe-core-4.10.3/axe.min.js.txt", import.meta.url), "utf8");

const shell = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;

export function journeyActions(steps: string[]): BrowseStep[] {
  return steps.slice(0, 20).flatMap((raw): BrowseStep[] => {
    const match = /^(click|hover|press|goto|fill|scroll)\s+(.+)$/i.exec(raw.trim());
    if (!match) return [];
    const action = match[1]!.toLowerCase();
    const value = match[2]!.trim();
    if (action === "press") return [{ action, key: value }];
    if (action === "goto") return value.startsWith("/") && !value.startsWith("//") ? [{ action, path: value }] : [];
    if (action === "fill") {
      const [selector, ...text] = value.split("=");
      return text.length ? [{ action, selector: selector!.trim(), value: text.join("=").trim() }] : [];
    }
    if (action === "click" || action === "hover" || action === "scroll")
      return [{ action, ...(/^[#.[]/.test(value) ? { selector: value } : { text: value }) }];
    return [];
  });
}

/* This is injected into the existing browser tool, before its screenshot. Rules run
   against the actual DOM. The model receives their results, never an evaluate tool. */
const DIAGNOSTICS = `async () => {
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden"; };
  const selector = (el) => {
    if (el.id) return "#" + CSS.escape(el.id);
    const name = el.tagName.toLowerCase();
    const parent = el.parentElement;
    if (!parent) return name;
    const index = [...parent.children].filter((x) => x.tagName === el.tagName).indexOf(el) + 1;
    return name + ":nth-of-type(" + index + ")";
  };
  const nodes = [...document.querySelectorAll("button,a,input,select,textarea,[role=button],[data-empty-state]")].filter(visible);
  const rules = [];
  for (const el of nodes) {
    const path = selector(el);
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 1 || r.left < -1) rules.push({ id: "horizontal-overflow", selector: path, message: "Control extends beyond the " + innerWidth + " px viewport; left=" + Math.round(r.left) + ", right=" + Math.round(r.right), criterion: "WCAG 1.4.10" });
    const named = (el.getAttribute("aria-label") || "").trim() || (el.getAttribute("aria-labelledby") || "").split(/\\s+/).some((id) => (document.getElementById(id)?.textContent || "").trim()) || (el.labels && [...el.labels].some((l) => (l.textContent || "").trim())) || ["button", "submit", "reset", "hidden"].includes(el.type);
    if (["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) && !named) rules.push({ id: "label", selector: path, message: "Form control has no associated label or ARIA name.", criterion: "WCAG 3.3.2" });
    if (el.matches("[data-empty-state]") && !el.querySelector("a,button,[role=button]") && /no .+ yet|nothing here|empty/i.test(el.innerText)) rules.push({ id: "empty-state-guidance", selector: path, message: "Empty state has no action: " + el.innerText.slice(0, 200) });
  }
  if (window.axe) {
    const axe = await window.axe.run(document, { resultTypes: ["violations"] });
    for (const violation of axe.violations.slice(0, 20)) for (const node of violation.nodes.slice(0, 3)) rules.push({ id: "axe:" + violation.id, selector: node.target.join(" "), message: violation.help + ": " + (node.failureSummary || "").slice(0, 400), criterion: violation.tags.filter((t) => t.startsWith("wcag")).join(", ") });
  }
  const navigation = performance.getEntriesByType("navigation")[0];
  return { rules: rules.slice(0, 30), axeAvailable: Boolean(window.axe), loadMs: Math.round(navigation?.loadEventEnd || navigation?.duration || 0), selectors: nodes.map(selector).slice(0, 200) };
}`;

/* Reuses browser.mjs unchanged except for a diagnostics hook. No source on the host is
   rewritten. axe-core is injected from the pinned vendored browser asset. */
export function auditScript(agentdDir: string): string {
  return `import { readFile, writeFile, unlink } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const agentdDir = ${JSON.stringify(agentdDir)};
const axe = await readFile("/workspace/.product-axe.min.js", "utf8");
let source = await readFile(agentdDir + "/browser.mjs", "utf8");
const anchor = "const info = (await evaluate(PAGE_INFO)";
if (!source.includes(anchor)) throw new Error("The browser diagnostic hook needs an updated adapter.");
source = source.replace('from "./host.mjs"', 'from ' + JSON.stringify(pathToFileURL(agentdDir + "/host.mjs").href));
source = source.replace(anchor, "if (" + JSON.stringify(Boolean(axe)) + ") await evaluate(" + JSON.stringify(axe) + "); const diagnostics = await evaluate(" + JSON.stringify("(" + ${JSON.stringify(DIAGNOSTICS)} + ")()") + "); const info = (await evaluate(PAGE_INFO)");
source = source.replace('text: info.text ?? "",', 'text: info.text ?? "", diagnostics,');
const modulePath = "/workspace/.product-browser.mjs";
await writeFile(modulePath, source);
try {
  const { browse } = await import(pathToFileURL(modulePath).href);
  const input = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
  const result = await browse(input);
  console.log(JSON.stringify(result));
} finally { await unlink(modulePath).catch(() => {}); }
`;
}

export function walkthroughProcesses(repo: PublishedRepository, setup: SavedAppSetup) {
  const processes = setup.processes.length
    ? setup.processes
    : "index.html" in repo.files
      ? [
          {
            name: "web",
            cwd: ".",
            port: 3000,
            readinessPath: "/",
            command: "python3 -m http.server 3000 --bind 127.0.0.1",
          },
        ]
      : [];
  return processes.map((process) => ({
    ...process,
    name: `${repo.slug}-${process.name}`,
    cwd: process.cwd === "." ? repo.slug : `${repo.slug}/${process.cwd}`,
  }));
}

export function walkthroughTarget(repo: PublishedRepository, processes: ReturnType<typeof walkthroughProcesses>) {
  const score = (process: (typeof processes)[number]) => {
    const folder = process.cwd === repo.slug ? "" : process.cwd.slice(repo.slug.length + 1) + "/";
    const manifest = repo.files[`${folder}package.json`] ?? "";
    const framework = /"(?:next|vite|react|vue|svelte)"\s*:/.test(manifest) || /\b(next|vite)\b/.test(process.command);
    const localName = process.name.slice(repo.slug.length + 1);
    return (framework ? 10 : 0) + (/(?:^|-)(web|frontend|client|ui)(?:$|-)/i.test(localName) ? 5 : 0);
  };
  return [...processes].sort((a, b) => score(b) - score(a))[0];
}

export function inferApp(
  repo: PublishedRepository,
): { cwd: string; install: string; command: string; port: number } | null {
  const setup = detectAppSetup(repo.files);
  const process = walkthroughTarget(repo, walkthroughProcesses(repo, setup));
  return process
    ? {
        cwd: process.cwd,
        install: `cd ${shell(repo.slug)} && ${setup.installCommand || "true"}`,
        command: process.command,
        port: process.port,
      }
    : null;
}

function readinessCommand(processes: ReturnType<typeof walkthroughProcesses>) {
  const routes = processes.map((process) => `http://127.0.0.1:${process.port}${process.readinessPath}`);
  const script = `const urls = ${JSON.stringify(routes)};
const until = Date.now() + 180000;
await Promise.all(urls.map(async (url) => {
  while (Date.now() < until) {
    try { const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
      if (response.status < 400) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("App readiness timed out for " + new URL(url).pathname);
}));`;
  return `node --input-type=module -e ${shell(script)}`;
}

export function walkthroughShotId(runId: string, journey: RunnerSettings["journeys"][number], viewport: string) {
  return shotIdentity(runId, JSON.stringify([journey.name, journey.path, journey.steps, viewport]));
}

export function validateWalkthroughPorts(processes: Array<{ port: number }>) {
  const ports = new Set<number>();
  for (const process of processes) {
    if (ports.has(process.port))
      throw new Error(
        `Multiple repository setups declare port ${process.port}. Choose distinct ports before running Walkthrough.`,
      );
    ports.add(process.port);
  }
}

export async function collectWalkthrough(
  input: ProductRunInput,
  repos: PublishedRepository[],
  journeys: RunnerSettings["journeys"],
): Promise<{ observations: WalkthroughObservation[]; shots: ProductShot[]; checkComplete: boolean }> {
  const configured = await Promise.all(
    repos.map(async (repo) => ({
      repo,
      setup: await effectiveAppSetup(input.db, { accountId: input.accountId, userId: input.serviceUserId }, repo.id),
    })),
  );
  const apps = configured
    .map(({ repo, setup }) => ({ repo, setup, processes: walkthroughProcesses(repo, setup) }))
    .filter((app) => app.processes.length);
  validateWalkthroughPorts(apps.flatMap((configuredApp) => configuredApp.processes));
  const app = [...apps].sort((a, b) => {
    const frontend = (candidate: typeof a) =>
      candidate.processes.some((p) =>
        /(?:^|-)(web|frontend|client|ui)(?:$|-)/i.test(p.name.slice(candidate.repo.slug.length + 1)),
      );
    return Number(frontend(b)) - Number(frontend(a));
  })[0];
  if (!app)
    throw new Error(
      "No published web app startup script was found. Save the repository's App setup and share it with the project.",
    );
  const target = walkthroughTarget(app.repo, app.processes)!;
  const secrets = await resolveSecrets(input.db, {
    accountId: input.accountId,
    projectId: input.projectId,
    ownerUserId: input.serviceUserId,
    projectAgent: true,
  });
  const secretHosts = secrets.filter((secret) => secret.mode === "brokered").flatMap((secret) => secret.hosts);
  const driver = driverFor(process.env.SANDBOX_DRIVER ?? "docker");
  const token = randomBytes(32).toString("base64url");
  const [organizationPolicy] = await input.db
    .select()
    .from(schema.sandboxPolicies)
    .where(eq(schema.sandboxPolicies.accountId, input.accountId));
  const policy = sandboxEgressPolicy.parse(organizationPolicy?.policy ?? {});
  const scope = {
    workspaceId: input.runId,
    accountId: input.accountId,
    projectId: input.projectId,
    ownerUserId: input.serviceUserId,
    purpose: "review" as const,
    expiresAt: Date.now() + 2 * 60 * 60_000,
    egress: { allowedHosts: [...new Set([...policy.allowedHosts, ...secretHosts])], controlPlaneOrigins: [] },
  };
  const ref = await input.db.transaction(async (tx) => {
    await admitWorkspaceStart(tx, scope);
    const created = await driver.create(scope, token);
    try {
      await tx.insert(schema.reviewSandboxes).values({ ...created, ...scope });
    } catch (error) {
      await driver.destroy(created);
      throw error;
    }
    return created;
  });
  try {
    const agentd = new Agentd(ref, token);
    await agentd.ready();
    const health = await agentd.workspaceHealth();
    for (const repo of repos) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(repo.slug))
        throw new Error("The published repository slug is not safe for a sandbox path.");
      const bundle = await publishedBundle(repo.id, repo.sha);
      const bundlePath = `${repo.slug}.bundle`;
      await agentd.writeFiles({ [bundlePath]: bundle.toString("base64") }, { base64: true });
      const checkout = await agentd.exec(
        `git init ${shell(repo.slug)} && git -C ${shell(repo.slug)} fetch --no-tags ../${shell(bundlePath)} HEAD && git -C ${shell(repo.slug)} checkout --detach ${shell(repo.sha)} && rm ${shell(bundlePath)}`,
      );
      if (checkout.code !== 0) throw new Error("Could not check out the project's published Git revision.");
    }
    await deliverWorkspaceSecrets({
      agentd,
      workspaceId: input.runId,
      repos: repos.map((repo) => repo.slug),
      secrets,
      liveSecret: secretsLiveSecret(),
      onHost: health.host,
      root: health.root,
    });
    for (const configuredApp of apps) {
      if (configuredApp.setup.installCommand) {
        const installed = await agentd.exec(configuredApp.setup.installCommand, {
          cwd: configuredApp.repo.slug,
          timeoutMs: configuredApp.setup.installTimeoutSeconds * 1000,
        });
        if (installed.code !== 0)
          throw new Error(
            `Published app dependency setup failed: ${redactSecrets(installed.stderr, secrets).slice(-300)}`,
          );
      }
      for (const process of configuredApp.processes)
        await agentd.startProcess({
          name: process.name,
          command: process.command,
          cwd: process.cwd,
          port: process.port,
          env: { PORT: String(process.port), NODE_ENV: "development" },
        });
    }
    const ready = await agentd.exec(readinessCommand(apps.flatMap((configuredApp) => configuredApp.processes)), {
      timeoutMs: 190_000,
    });
    if (ready.code !== 0)
      throw new Error(
        "The published app did not become ready on its configured ports. Check App setup and any required secrets.",
      );
    await agentd.writeFiles({ ".product-audit.mjs": auditScript(health.agentdDir), ".product-axe.min.js": AXE_SOURCE });
    const observations: WalkthroughObservation[] = [];
    const shots: ProductShot[] = [];
    let checkComplete = journeys.length > 0 && journeys.length <= 6;
    for (const journey of journeys.slice(0, 6)) {
      if (!journey.path.startsWith("/") || journey.path.startsWith("//")) {
        checkComplete = false;
        continue;
      }
      const actions = journeyActions(journey.steps);
      if (actions.length !== journey.steps.length) checkComplete = false;
      for (const viewport of ["mobile", "desktop"] as const) {
        const payload = Buffer.from(
          JSON.stringify({ port: target.port, path: journey.path, viewport, actions }),
        ).toString("base64");
        const execution = await agentd.exec(`node .product-audit.mjs ${shell(payload)}`, { timeoutMs: 150_000 });
        if (execution.code !== 0)
          throw new Error(`Published app walkthrough failed: ${redactSecrets(execution.stderr, secrets).slice(-300)}`);
        const raw = JSON.parse(execution.stdout.trim().split("\n").at(-1) ?? "null") as AuditResult | null;
        const result = raw ? { ...redactSecretData({ ...raw, image: "" }, secrets), image: raw.image } : null;
        if (!result?.image || !result.diagnostics)
          throw new Error("The walkthrough returned no screenshot or diagnostics.");
        if (
          result.steps.length !== actions.length ||
          result.steps.some((step) => step.includes(": failed")) ||
          !result.status ||
          result.status >= 400 ||
          !result.diagnostics.axeAvailable
        )
          checkComplete = false;
        const shot: ProductShot = {
          id: walkthroughShotId(input.runId, journey, viewport),
          path: journey.path,
          viewport: result.viewport.width,
          mimeType: result.mimeType,
          data: result.image,
        };
        shots.push(shot);
        const evidence = [
          {
            kind: "screenshot" as const,
            shotId: shot.id,
            path: journey.path,
            note: `${journey.name}, ${result.viewport.width} px. Screenshot captured after verified browser steps: ${result.steps.join("; ") || "opened the published route"}.`,
          },
        ];
        for (const rule of result.diagnostics.rules) {
          observations.push({
            id: `observed-${observations.length}`,
            identity: `${journey.path}:${result.viewport.width}:${rule.id}:${rule.selector}`,
            kind: "rule",
            title:
              rule.id === "label"
                ? "A form control has no accessible name"
                : rule.id === "horizontal-overflow"
                  ? `A control overflows at ${result.viewport.width} px`
                  : rule.id === "empty-state-guidance"
                    ? "An empty state offers no guidance"
                    : "An accessibility rule failed",
            problem: rule.message,
            evidence: [
              ...evidence,
              {
                kind: "code",
                path: journey.path,
                note: `Observed selector ${rule.selector}; rule ${rule.id}${rule.criterion ? `; ${rule.criterion}` : ""}.`,
              },
            ],
            severity: "p2",
            proposedChange: "Fix the observed rule failure and repeat this journey.",
            predictedMetric: `Zero ${rule.id} failures in this journey.`,
          });
        }
        for (const line of result.console.filter((c) => /error|uncaught|request failed/i.test(c)).slice(0, 3)) {
          observations.push({
            id: `observed-${observations.length}`,
            identity: `${journey.path}:console:${line.replace(/\d+/g, "#")}`,
            kind: "rule",
            title: "The published journey reports a console error",
            problem: line,
            evidence: [
              ...evidence,
              {
                kind: "quote",
                quote: line.slice(0, 240),
                path: journey.path,
                note: "Exact browser console output collected while the journey ran.",
              },
            ],
            severity: "p1",
            proposedChange: "Fix the console error in the published journey.",
            predictedMetric: "Zero console errors on the same journey.",
          });
        }
        if (result.diagnostics.loadMs > 5000)
          observations.push({
            id: `observed-${observations.length}`,
            identity: `${journey.path}:slow-load`,
            kind: "rule",
            title: "The first page load is slow",
            problem: `The navigation load event took ${result.diagnostics.loadMs} ms.`,
            evidence: [
              ...evidence,
              {
                kind: "metric",
                path: journey.path,
                note: `Performance navigation loadEventEnd: ${result.diagnostics.loadMs} ms.`,
              },
            ],
            severity: "p2",
            proposedChange: "Inspect the initial request waterfall and reduce the blocking work.",
            predictedMetric: "Navigation load event below 5000 ms in the same environment.",
          });
      }
    }
    return {
      observations: redactSecretData(observations, secrets),
      shots: shots.map((shot) => ({ ...redactSecretData({ ...shot, data: "" }, secrets), data: shot.data })),
      checkComplete,
    };
  } finally {
    await driver.destroy(ref);
    await input.db.delete(schema.reviewSandboxes).where(eq(schema.reviewSandboxes.workspaceId, input.runId));
  }
}
