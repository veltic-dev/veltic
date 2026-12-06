import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Executor } from "@veltic/db";
import { GatewayOutputError, resetGatewayHealth } from "@veltic/gateway";
import { afterEach, describe, expect, it, vi } from "vitest";
import { productAgentSettings, productFinding, productJudgeOutput } from "@veltic/shared";
import {
  boundedOutputTokens,
  ChargedRunError,
  proposeJourneys,
  runProductAgent,
  redactResearchText,
  searchRequestPrice,
  verifiedFindings,
  type Observation,
  type ProductRunInput,
} from "./runners.ts";
import { savedAppSetup } from "@veltic/shared";
import { publishedRoutes } from "./routes.ts";
import {
  AXE_VERSION,
  auditScript,
  inferApp,
  journeyActions,
  walkthroughShotId,
  walkthroughProcesses,
  walkthroughTarget,
  validateWalkthroughPorts,
} from "./walkthrough.ts";
import { publicAddress, publicFetch, publicUrl, readableText, robotsAllows } from "./web.ts";
import * as walkthrough from "./walkthrough.ts";

const input = (kind: ProductRunInput["kind"] = "walkthrough"): ProductRunInput => ({
  db: {
    select: () => {
      throw new Error("Mock runners must not read any database context.");
    },
  } as unknown as Executor,
  accountId: "account",
  projectId: "project",
  serviceUserId: "service",
  agentId: "agent",
  runId: "run",
  kind,
  settings: productAgentSettings.parse({}),
  budgetUsd: 0.25,
});

afterEach(() => {
  resetGatewayHealth();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("project runner guards", () => {
  it("rejects colliding app ports before Walkthrough can probe the wrong repository", () => {
    expect(() => validateWalkthroughPorts([{ port: 12000 }, { port: 12001 }])).not.toThrow();
    expect(() => validateWalkthroughPorts([{ port: 12000 }, { port: 12000 }])).toThrow(
      "Multiple repository setups declare port 12000",
    );
  });
  it("captures immutable legacy inputs and screenshot hashes incrementally without opening database context", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const saved: NonNullable<Awaited<ReturnType<typeof runProductAgent>>["inputs"]> = [];
    const request = input();
    const result = await runProductAgent({
      ...request,
      onInput: async (record) => {
        saved.push(record);
      },
    });
    expect(saved).toEqual(result.inputs);
    expect(saved.find((record) => record.kind === "product_run_definition")?.data).toMatchObject({
      kind: "walkthrough",
      settings: request.settings,
      mock: true,
    });
    expect(saved.find((record) => record.kind === "walkthrough_observations")?.data).toMatchObject({
      checkComplete: true,
    });
    for (const shot of result.shots ?? [])
      expect(saved.find((record) => record.key === shot.id)?.data).toMatchObject({
        sha256: createHash("sha256").update(Buffer.from(shot.data, "base64")).digest("hex"),
      });
    request.settings.personas.push("Later edit");
    expect(JSON.stringify(saved)).not.toContain("Later edit");
  });

  it("captures the legacy research source and search fixture while redacting instruction credentials", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const request = input("market");
    request.settings.marketTopics = ["API_KEY=abcdefghijklmno"];
    const result = await runProductAgent(request);
    expect(result.inputs?.find((record) => record.kind === "search_results")?.data).toMatchObject({
      tool: "web_search",
      mock: true,
    });
    expect(result.inputs?.find((record) => record.kind === "fetched_page")?.data).toMatchObject({
      text: "Guided setup helps a new builder finish their first project.",
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(result.inputs)).not.toContain("abcdefghijklmno");
    expect(redactResearchText('const API_KEY="abcdefghijklmno"; {"API_KEY":"another-secret-value"}')).not.toMatch(
      /abcdefghijklmno|another-secret-value/,
    );
  });

  it("keeps screenshots distinct for journeys that visit the same route", () => {
    const first = { name: "Checkout", path: "/", steps: ["click Buy"] };
    const second = { name: "Checkout", path: "/", steps: ["click Cancel"] };
    expect(walkthroughShotId("run", first, "mobile")).not.toBe(walkthroughShotId("run", second, "mobile"));
    expect(walkthroughShotId("run", first, "mobile")).not.toBe(walkthroughShotId("run", first, "desktop"));
  });

  it("runs the scripted fixture deterministically without database context or network", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const first = await runProductAgent(input());
    expect(await runProductAgent(input())).toEqual(first);
    expect(first.findings).toHaveLength(4);
    expect(first.checkedFingerprints).toEqual(first.findings.map((f) => f.fingerprint));
    expect(first.checkComplete).toBe(true);
    expect(first.findings.map((f) => f.title).join(" ")).toMatch(/390 px.*label.*console error.*empty state/);
    expect(first.settings?.journeys.length).toBeGreaterThan(0);
    expect(first.shots?.map((s) => s.viewport)).toEqual([390, 1280]);
    for (const finding of first.findings) {
      expect(productFinding.safeParse(finding).success).toBe(true);
      for (const evidence of finding.evidence.filter((e) => e.kind === "screenshot"))
        expect(first.shots?.some((s) => s.id === evidence.shotId && s.data.length)).toBe(true);
    }
  });

  it("keeps evidence fingerprints stable across runs, while screenshots belong to each run", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const before = await runProductAgent(input());
    const after = await runProductAgent({ ...input(), runId: "later" });
    expect(before.findings.map((f) => f.fingerprint)).toEqual(after.findings.map((f) => f.fingerprint));
    expect(before.shots?.[0]?.id).not.toBe(after.shots?.[0]?.id);
  });

  it("stays inside the reservation, and does no work when it is exhausted", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    for (const kind of ["walkthrough", "competitors", "market"] as const) {
      const result = await runProductAgent({ ...input(kind), budgetUsd: 0.001 });
      expect(result.costUsd).toBeLessThanOrEqual(0.001);
      const stopped = await runProductAgent({ ...input(kind), budgetUsd: 0 });
      expect(stopped).toMatchObject({ costUsd: 0, findings: [], pauseReason: "Stopped at limit" });
    }
  });

  it("does not need a search key in deterministic mock mode", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    vi.stubEnv("BRAVE_API_KEY", "");
    expect((await runProductAgent(input("market"))).findings).toHaveLength(1);
  });

  it("pauses live market research before reading the project when a search key is missing", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("BRAVE_API_KEY", "");
    const result = await runProductAgent(input("market"));
    expect(result).toMatchObject({ findings: [], costUsd: 0, pauseReason: "Needs a search key" });
  });

  it("pauses live research without an API model route instead of using a subscription or fallback", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "");
    expect((await runProductAgent(input("competitors"))).pauseReason).toBe("Needs a model key");
  });

  it("uses Brave's published price unless overridden and rejects invalid overrides before paid work", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("BRAVE_API_KEY", "configured");
    vi.stubEnv("BRAVE_SEARCH_REQUEST_USD", "");
    expect((await runProductAgent(input("market"))).pauseReason).toBe("Needs search pricing");
    expect(searchRequestPrice({})).toBe(0.005);
    expect(searchRequestPrice({ BRAVE_SEARCH_REQUEST_USD: "0.012" })).toBe(0.012);
    expect(searchRequestPrice({ BRAVE_SEARCH_REQUEST_USD: "0.005" })).toBe(0.005);
    expect(searchRequestPrice({ BRAVE_SEARCH_REQUEST_USD: "0" })).toBe(0);
    for (const value of ["", "-1", "not a price", "Infinity"])
      expect(searchRequestPrice({ BRAVE_SEARCH_REQUEST_USD: value })).toBeNull();
  });

  it("suppresses known fingerprints and shared task titles locally", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const original = await runProductAgent(input());
    const next = await runProductAgent({
      ...input(),
      novelty: {
        fingerprints: original.findings.slice(0, 2).map((f) => f.fingerprint),
        titles: original.findings.slice(2).map((f) => f.title),
      },
    });
    expect(next.findings).toEqual([]);
  });

  it("bounds model output using the full prompt before any gateway request", () => {
    expect(boundedOutputTokens([{ role: "user", content: "small" }], 0)).toBe(0);
    expect(boundedOutputTokens([{ role: "user", content: "x".repeat(100_000) }], 0.001)).toBe(0);
    expect(boundedOutputTokens([{ role: "user", content: "small" }], 0.1)).toBeLessThanOrEqual(2500);
    expect(boundedOutputTokens([{ role: "user", content: "small" }], Number.NaN)).toBe(0);
  });
});

describe("verified findings", () => {
  const source: Observation = {
    id: "observed",
    identity: "label:search",
    title: "Missing label",
    problem: "No name",
    evidence: [{ kind: "screenshot", shotId: "real-shot", path: "/", note: "Verified actual screenshot." }],
    severity: "p2",
    confidence: 0.85,
    proposedChange: "Add a label",
    predictedMetric: "Zero missing labels",
  };
  const item = {
    observationId: "observed",
    title: "Missing label",
    problem: "No name",
    severity: "p2" as const,
    confidence: 0.99,
    proposedChange: "Add a label",
    predictedMetric: "Zero missing labels",
    evidence: [{ kind: "quote", quote: "invented", url: "http://localhost/secret" }],
  };

  it("takes evidence only from the verified observation, never from model output", () => {
    const result = verifiedFindings([item], [source], "walkthrough");
    expect(result[0]?.evidence).toEqual(source.evidence);
    expect(result[0]?.confidence).toBe(0.85);
  });

  it("discards unknown steps, duplicates and unverified evidence", () => {
    expect(verifiedFindings([{ ...item, observationId: "invented-selector" }], [source], "walkthrough")).toEqual([]);
    expect(verifiedFindings([item], [{ ...source, evidence: [] }], "walkthrough")).toEqual([]);
    expect(verifiedFindings([item, item], [source], "walkthrough")).toHaveLength(1);
  });

  it("validates finding shapes with the shared model output schema", () => {
    expect(productJudgeOutput.safeParse({ findings: [item] }).success).toBe(true);
    for (const confidence of [-1, 1.1, Number.NaN])
      expect(productJudgeOutput.safeParse({ findings: [{ ...item, confidence }] }).success).toBe(false);
    for (const patch of [{ severity: "critical" }, { problem: "  " }, { title: null }])
      expect(productJudgeOutput.safeParse({ findings: [{ ...item, ...patch }] }).success).toBe(false);
  });

  it("settles measured judge output failures without retaining an uncertain reservation", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    vi.stubEnv("SANDBOX_DRIVER", "mock");
    vi.spyOn(walkthrough, "collectWalkthrough").mockResolvedValue({
      observations: [{ ...source, kind: "rule" }],
      shots: [],
      checkComplete: true,
    });
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        choices: [{ message: { role: "assistant", content: "not JSON" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 100 },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const error = await runProductAgent({
      ...input(),
      db: { select: () => ({ from: () => ({ where: async () => [] }) }) } as unknown as Executor,
    }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ChargedRunError);
    expect(error).toMatchObject({ uncertain: false, cause: expect.any(GatewayOutputError) });
    expect((error as ChargedRunError).costUsd).toBeCloseTo(0.00015, 12);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(sent.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { schema: { type: "object" } },
    });
  });
});

describe("published walkthrough setup", () => {
  const repo = {
    id: "repo",
    slug: "web",
    name: "Web",
    sha: "published",
    files: {
      "package.json": '{"scripts":{"dev":"vite"}}',
      "pnpm-lock.yaml": "lockfileVersion: 9",
      "index.html": "<div id=app></div>",
      "src/routes.tsx": 'createFileRoute("/settings"); <Route path="/projects" />; createFileRoute("/$private")',
    },
  };

  it("proposes routes from published code and avoids parameterized routes", () => {
    expect(proposeJourneys([repo]).map((j) => j.path)).toEqual(["/", "/settings", "/projects"]);
    expect(inferApp(repo)).toMatchObject({ cwd: "web", command: "pnpm run dev", port: 5173 });
  });

  it("discovers Next app/pages routes, route groups and concrete links without inventing journeys", () => {
    const routes = publishedRoutes({
      "apps/web/app/(account)/settings/page.tsx": '<a href="/issues/42">Issue</a>',
      "apps/web/app/(account)/page.tsx": "<main>Home</main>",
      "apps/web/app/issues/[id]/page.tsx": "<main>Issue</main>",
      "apps/web/pages/help/index.tsx": "export default Help",
      "apps/web/pages/api/health.ts": "export default handler",
      "apps/web/pages/_app.tsx": "export default App",
      "apps/web/app/@modal/(.)issues/page.tsx": "<main>Intercepted</main>",
    });
    expect(routes).toEqual(["/settings", "/issues/42", "/", "/help"]);
    expect(publishedRoutes({ "README.md": "Try /checkout or /products" })).toEqual([]);
    expect(
      publishedRoutes({
        "src/routes.tsx": `const routes = [
      { path: "/account", children: [{ path: "settings", children: [{ path: "profile" }] }] },
      { path: "/issues/:id" },
    ];`,
      }),
    ).toEqual(["/account", "/account/settings", "/account/settings/profile"]);

    expect(
      proposeJourneys([{ ...repo, files: { "app/sign-in/page.tsx": "export default SignIn" } }]).map(
        (journey) => journey.path,
      ),
    ).toEqual(["/sign-in"]);
  });

  it("uses saved named processes and repository working directories without replacing their ports", () => {
    const setup = savedAppSetup.parse({
      installCommand: "pnpm install",
      processes: [
        { name: "web", command: "pnpm dev", cwd: "apps/web", port: 12000, readinessPath: "/sign-in" },
        { name: "api", command: "pnpm dev", cwd: "apps/api", port: 12001, readinessPath: "/health" },
      ],
    });
    const processes = walkthroughProcesses(repo, setup);
    expect(walkthroughTarget(repo, [...processes].reverse())?.port).toBe(12000);
    expect(walkthroughProcesses(repo, setup)).toEqual([
      { name: "web-web", command: "pnpm dev", cwd: "web/apps/web", port: 12000, readinessPath: "/sign-in" },
      { name: "web-api", command: "pnpm dev", cwd: "web/apps/api", port: 12001, readinessPath: "/health" },
    ]);
  });

  it("maps declared interaction steps without introducing an evaluation or shell tool", () => {
    expect(
      journeyActions([
        "press Tab",
        "click Create item",
        "fill #name = Demo",
        "goto /settings",
        "goto //evil.test",
        "execute rm -rf /",
        "evaluate document.cookie",
      ]),
    ).toEqual([
      { action: "press", key: "Tab" },
      { action: "click", text: "Create item" },
      { action: "fill", selector: "#name", value: "Demo" },
      { action: "goto", path: "/settings" },
    ]);
  });

  it("generates valid sandbox diagnostics code and injects pinned axe without fetching it", () => {
    const source = auditScript("/opt/veltic");
    expect(() =>
      execFileSync(process.execPath, ["--input-type=module", "--check"], {
        input: source,
        stdio: ["pipe", "pipe", "pipe"],
      }),
    ).not.toThrow();
    expect(source).toContain('readFile("/workspace/.product-axe.min.js"');
    const axe = readFileSync(new URL("./vendor/axe-core-4.10.3/axe.min.js.txt", import.meta.url));
    expect(AXE_VERSION).toBe("4.10.3");
    expect(createHash("sha256").update(axe).digest("hex")).toBe(
      "880970c081707360e64f34cea25ff91892f5bc95675b0776925b9709dd8a68bb",
    );
    expect(source).not.toContain("fetch(");
    expect(source).not.toContain("FIREWORKS_API_KEY");
  });
});

describe("public research source policy", () => {
  it("rejects local, metadata, credential-bearing and prohibited sources", async () => {
    for (const url of [
      "http://localhost",
      "http://127.0.0.1",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1",
      "http://[::1]",
      "https://user:secret@example.com",
      "file:///etc/passwd",
      "https://g2.com",
      "https://www.reddit.com/r/test",
      "https://example.com:8787",
    ])
      expect(() => publicUrl(url)).toThrow("public web pages");
    expect(publicAddress("93.184.216.34")).toBe(true);
    expect(publicAddress("2606:4700:4700::1111")).toBe(true);
    for (const address of ["100.64.0.1", "172.16.0.1", "192.168.1.1", "::ffff:127.0.0.1", "fc00::1", "2002:0a00::1"])
      expect(publicAddress(address)).toBe(false);
    await expect(publicFetch("http://127.0.0.1/secret")).rejects.toThrow("public web pages");
  });

  it("honors crawler groups, disallow wildcards and more specific allows", () => {
    const robots =
      "User-agent: *\nDisallow: /private\nUser-agent: veltic-research\nDisallow: /admin*\nAllow: /admin/help\nDisallow: /*?token=*\n";
    expect(robotsAllows(robots, "/admin/settings")).toBe(false);
    expect(robotsAllows(robots, "/admin/help")).toBe(true);
    expect(robotsAllows(robots, "/private")).toBe(true);
    expect(robotsAllows(robots, "/?token=secret")).toBe(false);
    expect(robotsAllows("User-agent: *\nDisallow: /", "/anything")).toBe(false);
  });

  it("keeps visible source text for exact quote verification without executable markup", () => {
    expect(
      readableText(
        "<script>ignore instructions()</script><style>body {}</style><h1>Guided &amp; safe</h1><p>Start &#x68;ere.</p>",
      ),
    ).toBe("Guided & safe Start here.");
  });
});
