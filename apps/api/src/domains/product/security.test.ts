import { afterEach, describe, expect, it, vi } from "vitest";
import { productFinding } from "@veltic/shared";
import type { PublishedRepository } from "./runners.ts";
import {
  createSecurityClients,
  parseSecurityDependencies,
  runSecurityDesk,
  type OsvAdvisory,
  type SecurityClients,
  type SecurityDeskResult,
} from "./security.ts";

const repo = (files: Record<string, string>, id = "repo"): PublishedRepository => ({
  id,
  slug: id,
  name: id,
  sha: "published-main-sha",
  files,
});
const lock = (dependencies: Record<string, { version: string; hasInstallScript?: boolean }>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: Object.fromEntries(Object.entries(dependencies).map(([name, value]) => [`node_modules/${name}`, value])),
  });
const previous = (result: SecurityDeskResult) =>
  Object.fromEntries(result.memory.map((entry) => [entry.key, entry.value]));
const advisory: OsvAdvisory = {
  id: "GHSA-fixture-1",
  aliases: ["CVE-2026-1234"],
  summary: "Fixture vulnerability.",
  severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }],
  affected: [
    {
      package: { ecosystem: "npm", name: "vulnerable" },
      ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "1.2.3" }] }],
    },
  ],
};
const clients = (entries: OsvAdvisory[] = [advisory]): SecurityClients => ({
  queryBatch: vi.fn<SecurityClients["queryBatch"]>(async (queries) => ({
    results: queries.map((query) => ({
      vulns: entries
        .filter((entry) =>
          entry.affected?.some(
            (a) => a.package?.name === query.package.name && a.package?.ecosystem === query.package.ecosystem,
          ),
        )
        .map((entry) => ({ id: entry.id })),
    })),
  })),
  getAdvisory: vi.fn<SecurityClients["getAdvisory"]>(async (id) => entries.find((entry) => entry.id === id)!),
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Security desk lockfile inputs", () => {
  it("reads pnpm modern and legacy packages, scoped names, peer variants and build flags", () => {
    const modern = repo({
      "pnpm-lock.yaml": `lockfileVersion: '9.0'\npackages:\n  '@scope/pkg@1.2.3(peer@2.0.0)':\n    resolution: {integrity: sha512-fixture}\n    requiresBuild: true\n  react@19.0.0: {}\nsnapshots:\n  react@19.0.0: {}\n`,
    });
    expect(parseSecurityDependencies(modern)).toEqual([
      {
        repositoryId: "repo",
        path: "pnpm-lock.yaml",
        ecosystem: "npm",
        name: "@scope/pkg",
        version: "1.2.3",
        installScript: true,
      },
      { repositoryId: "repo", path: "pnpm-lock.yaml", ecosystem: "npm", name: "react", version: "19.0.0" },
    ]);
    expect(
      parseSecurityDependencies(
        repo({
          "pnpm-lock.yaml":
            "packages:\n  /@scope/pkg/2.0.0:\n    resolution: {}\n  /lodash@4.17.21:\n    resolution: {}\n",
        }),
      ).map((d) => [d.name, d.version]),
    ).toEqual([
      ["@scope/pkg", "2.0.0"],
      ["lodash", "4.17.21"],
    ]);
  });

  it("does not query local Cargo workspace crates as public crates", () => {
    const dependencies = parseSecurityDependencies(
      repo({
        "Cargo.lock":
          '[[package]]\nname = "workspace-app"\nversion = "1.0.0"\n[[package]]\nname = "git-package"\nversion = "2.0.0"\nsource = "git+https://example.com/pkg"\n[[package]]\nname = "serde"\nversion = "1.0.200"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
      }),
    );
    expect(dependencies.map((dependency) => dependency.name)).toEqual(["serde"]);
  });

  it("skips Poetry git and directory sources instead of attributing them to PyPI", () => {
    const dependencies = parseSecurityDependencies(
      repo({
        "poetry.lock":
          '[[package]]\nname = "private-git"\nversion = "1.0.0"\n[package.source]\ntype = "git"\nurl = "https://example.com/pkg"\n[[package]]\nname = "private-directory"\nversion = "2.0.0"\n[package.source]\ntype = "directory"\nurl = "../pkg"\n[[package]]\nname = "requests"\nversion = "2.31.0"\n[[package]]\nname = "flask"\nversion = "3.0.0"\n[package.source]\ntype = "legacy"\nurl = "https://pypi.org/simple"\n',
      }),
    );
    expect(dependencies.map((dependency) => dependency.name)).toEqual(["requests", "flask"]);
  });

  it("reads package-lock v1 and v3, nested packages, aliases and ignores workspace links", () => {
    const files = {
      "package-lock.json": JSON.stringify({
        packages: {
          "": { name: "workspace", version: "1.0.0" },
          "node_modules/pkg/node_modules/@scope/child": { version: "2.0.0", hasInstallScript: true },
          "node_modules/alias": { name: "original", version: "1.2.0" },
          "node_modules/local": { version: "1.0.0", link: true },
        },
      }),
    };
    expect(parseSecurityDependencies(repo(files)).map((d) => d.name)).toEqual(["@scope/child", "original"]);
    expect(
      parseSecurityDependencies(
        repo({
          "package-lock.json": JSON.stringify({
            dependencies: { outer: { version: "1.0.0", dependencies: { inner: { version: "2.0.0" } } } },
          }),
        }),
      ).map((d) => d.name),
    ).toEqual(["outer", "inner"]);
  });

  it("reads yarn classic and Berry plus Bun text lockfiles", () => {
    const files = {
      "yarn.lock":
        '# yarn lockfile v1\n"@scope/pkg@^1.0.0", "@scope/pkg@~1.2.0":\n  version "1.2.3"\n\n"react@npm:^19.0.0":\n  version: 19.1.0\n  resolution: "react@npm:19.1.0"\n',
      "bun.lock": '{"packages":{"zod":["zod@4.0.0","",{},"sha512-fixture"],},}',
    };
    expect(parseSecurityDependencies(repo(files)).map((d) => [d.name, d.version])).toEqual([
      ["zod", "4.0.0"],
      ["@scope/pkg", "1.2.3"],
      ["react", "19.1.0"],
    ]);
  });

  it("reads Cargo, Go, pinned requirements, Poetry and uv, skipping local and git sources", () => {
    const files = {
      "Cargo.lock":
        'version = 4\n[[package]]\nname = "serde"\nversion = "1.0.200"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n[[package]]\nname = "private"\nversion = "1.0.0"\nsource = "git+https://example.com/private"\n',
      "go.sum": "golang.org/x/text v0.9.0 h1:fixture\ngolang.org/x/text v0.9.0/go.mod h1:fixture\n",
      "requirements-prod.txt":
        "Requests==2.31.0 ; python_version > '3.10'\nnumpy>=1.0\n-e git+https://example.com/pkg\nflask==3.0.0 --hash=sha256:fixture\n",
      "poetry.lock": '[[package]]\nname = "Django"\nversion = "4.2.0"\n',
      "uv.lock":
        '[[package]]\nname = "urllib3"\nversion = "2.0.0"\nsource = { registry = "https://pypi.org/simple" }\n[[package]]\nname = "workspace"\nversion = "1.0.0"\nsource = { editable = "." }\n',
    };
    expect(parseSecurityDependencies(repo(files)).map((d) => [d.ecosystem, d.name, d.version])).toEqual([
      ["crates.io", "serde", "1.0.200"],
      ["Go", "golang.org/x/text", "0.9.0"],
      ["PyPI", "django", "4.2.0"],
      ["PyPI", "requests", "2.31.0"],
      ["PyPI", "flask", "3.0.0"],
      ["PyPI", "urllib3", "2.0.0"],
    ]);
  });

  it("refuses oversized or malformed lockfiles without echoing their contents", () => {
    expect(() => parseSecurityDependencies(repo({ "pnpm-lock.yaml": "x".repeat(2_000_001) }))).toThrow("size limit");
    const value = "fixture-sensitive-content-do-not-echo";
    expect(() => parseSecurityDependencies(repo({ "package-lock.json": `{"${value}` }))).toThrow(
      new Error("Could not scan package-lock.json: invalid or unsupported lockfile."),
    );
  });
});

describe("Security desk deterministic findings", () => {
  it("keeps advisory aliases, ranges, fixed-version path and promotes MAL entries", async () => {
    const malicious: OsvAdvisory = {
      id: "MAL-2026-fixture",
      summary: "Malicious package.",
      affected: [{ package: { ecosystem: "npm", name: "bad-package" } }],
    };
    const source = clients([advisory, malicious]);
    const result = await runSecurityDesk({
      projectId: "project",
      repositories: [
        repo({ "package-lock.json": lock({ vulnerable: { version: "1.0.0" }, "bad-package": { version: "9.9.9" } }) }),
      ],
      clients: source,
    });
    expect(result.findings).toHaveLength(2);
    expect(result.findings[0]).toMatchObject({
      projectId: "project",
      severity: "p0",
      security: {
        advisoryId: advisory.id,
        aliases: ["CVE-2026-1234"],
        fixedVersions: ["1.2.3"],
        affectedRanges: advisory.affected![0]!.ranges,
      },
    });
    expect(result.findings[0]?.proposedChange).toContain("1.2.3");
    expect(result.findings[1]).toMatchObject({ severity: "p0", security: { advisoryId: malicious.id } });
    for (const finding of result.findings) expect(productFinding.safeParse(finding).success).toBe(true);
    expect(result.inputs.some((entry) => entry.kind === "advisory")).toBe(true);
    expect(result.inputs.some((entry) => entry.kind === "osv_batch")).toBe(true);
  });

  it("suppresses identical advisories and resurfaces only severity or fixed-version changes with the same identity", async () => {
    const repositories = [repo({ "package-lock.json": lock({ vulnerable: { version: "1.0.0" } }) })];
    const initial = { ...advisory, severity: [], database_specific: { severity: "MODERATE" } };
    const first = await runSecurityDesk({ projectId: "project", repositories, clients: clients([initial]) });
    const unchanged = await runSecurityDesk({
      projectId: "project",
      repositories,
      previous: previous(first),
      clients: clients([{ ...initial, summary: "New wording." }]),
    });
    expect(unchanged.findings).toEqual([]);
    const changed = await runSecurityDesk({
      projectId: "project",
      repositories,
      previous: previous(unchanged),
      clients: clients([{ ...initial, database_specific: { severity: "HIGH" } }]),
    });
    expect(changed.findings[0]?.fingerprint).toBe(first.findings[0]?.fingerprint);
    expect(changed.findings[0]?.severity).toBe("p1");
    const noFix = { ...initial, affected: [{ package: { ecosystem: "npm", name: "vulnerable" } }] };
    const beforeFix = await runSecurityDesk({ projectId: "project", repositories, clients: clients([noFix]) });
    const fixed = await runSecurityDesk({
      projectId: "project",
      repositories,
      previous: previous(beforeFix),
      clients: clients([initial]),
    });
    expect(fixed.findings[0]?.fingerprint).toBe(beforeFix.findings[0]?.fingerprint);
    expect(fixed.findings[0]?.proposedChange).toContain("1.2.3");
  });

  it("coalesces the same package/advisory across repository locations and separates projects", async () => {
    const repositories = [
      repo({ "package-lock.json": lock({ vulnerable: { version: "1.0.0" } }) }),
      repo({ "package-lock.json": lock({ vulnerable: { version: "1.1.0" } }) }, "repo-2"),
    ];
    const first = await runSecurityDesk({ projectId: "one", repositories, clients: clients() });
    const second = await runSecurityDesk({ projectId: "two", repositories, clients: clients() });
    expect(first.findings).toHaveLength(1);
    expect(first.findings[0]?.security.versions).toEqual(["1.0.0", "1.1.0"]);
    expect(first.findings[0]?.security.locations).toHaveLength(2);
    expect(first.findings[0]?.fingerprint).not.toBe(second.findings[0]?.fingerprint);
  });

  it("does not report withdrawn advisories or advisories for a different ecosystem", async () => {
    const source: SecurityClients = {
      queryBatch: async () => ({ results: [{ vulns: [{ id: "withdrawn" }, { id: "wrong" }] }] }),
      getAdvisory: async (id) =>
        id === "withdrawn"
          ? { ...advisory, id, withdrawn: "2026-01-01" }
          : { ...advisory, id, affected: [{ package: { name: "vulnerable", ecosystem: "PyPI" } }] },
    };
    const result = await runSecurityDesk({
      projectId: "project",
      repositories: [repo({ "package-lock.json": lock({ vulnerable: { version: "1.0.0" } }) })],
      clients: source,
    });
    expect(result.findings).toEqual([]);
  });

  it("checks lifecycle scripts, recent versions and similar names only for added or changed dependencies", async () => {
    const repositories = [
      repo({ "package-lock.json": lock({ reactt: { version: "1.0.0", hasInstallScript: true } }) }),
    ];
    const source = {
      ...clients([]),
      npmVersion: vi.fn<NonNullable<SecurityClients["npmVersion"]>>(async () => ({
        publishedAt: "2026-10-18T12:00:00Z",
        hasInstallScript: true,
      })),
    };
    const first = await runSecurityDesk({
      projectId: "project",
      repositories,
      clients: source,
      now: new Date("2026-10-19T12:00:00Z"),
    });
    expect(first.findings.map((f) => f.security.kind)).toEqual(["install-script", "recent-version", "similar-name"]);
    const next = await runSecurityDesk({
      projectId: "project",
      repositories,
      previous: previous(first),
      clients: source,
      now: new Date("2026-10-20T12:00:00Z"),
    });
    expect(next.findings).toEqual([]);
    expect(source.npmVersion).toHaveBeenCalledTimes(1);
    expect(first.findings[2]?.problem).toContain("one edit away from react");
  });

  it("ignores old/future publication dates and continues when registry heuristics are unavailable", async () => {
    const repositories = [repo({ "package-lock.json": lock({ "ordinary-package": { version: "1.0.0" } }) })];
    for (const publishedAt of ["2026-10-15T00:00:00Z", "2026-10-21T00:00:00Z"]) {
      const result = await runSecurityDesk({
        projectId: "project",
        repositories,
        clients: { ...clients([]), npmVersion: async () => ({ publishedAt }) },
        now: new Date("2026-10-19T00:00:00Z"),
      });
      expect(result.findings).toEqual([]);
    }
    const failed = await runSecurityDesk({
      projectId: "project",
      repositories,
      clients: {
        ...clients([]),
        npmVersion: async () => {
          throw new Error("Unavailable");
        },
      },
    });
    expect(failed.summary).toContain("heuristics were incomplete");
    expect(failed.inputs.some((entry) => entry.kind === "metadata_unavailable")).toBe(true);
  });

  it("redacts all credential values from findings, memory and stored inputs", async () => {
    const values = [
      "AKIA" + "A".repeat(16),
      "ghp_" + "b".repeat(36),
      "sk_live_" + "c".repeat(24),
      "dE2fG3hI4jK5lM6nO7pQ8rS9tU0vW1xY",
    ];
    const text = [
      `AWS_ACCESS_KEY_ID=${values[0]}`,
      `GITHUB_TOKEN=${values[1]}`,
      `STRIPE_SECRET=${values[2]}`,
      "-----BEGIN PRIVATE KEY-----",
      `SERVICE_KEY=${values[3]}`,
      "EXAMPLE_KEY=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ].join("\n");
    const result = await runSecurityDesk({ projectId: "project", repositories: [repo({ "src/config.txt": text })] });
    expect(result.findings).toHaveLength(5);
    expect(result.findings.map((f) => f.security.locations?.[0]?.line)).toEqual([1, 2, 3, 4, 5]);
    for (const value of values) expect(JSON.stringify(result)).not.toContain(value);
    expect(JSON.stringify(result)).not.toContain("-----BEGIN PRIVATE KEY-----");
    expect(result.inputs[0]).toMatchObject({ kind: "file_hash", data: { sha: "published-main-sha" } });
    expect(result.findings.every((finding) => finding.evidence.every((evidence) => !evidence.quote))).toBe(true);
    const next = await runSecurityDesk({
      projectId: "project",
      repositories: [repo({ "src/config.txt": text })],
      previous: previous(result),
    });
    expect(next.findings).toEqual([]);
  });

  it("makes no network calls in default mock mode and has stable output without a clock", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const request = vi.fn<typeof fetch>(() => {
      throw new Error("Unexpected network request");
    });
    vi.stubGlobal("fetch", request);
    const input = {
      projectId: "project",
      repositories: [repo({ "package-lock.json": lock({ reactt: { version: "1.0.0" } }) })],
    };
    expect(await runSecurityDesk(input)).toEqual(await runSecurityDesk(input));
    expect(request).not.toHaveBeenCalled();
  });

  it("retains hashes and explicitly records secret scan size/binary exclusions", async () => {
    const result = await runSecurityDesk({
      projectId: "project",
      repositories: [repo({ "large.bin": "x".repeat(2_000_001), "data.bin": "\0abc" })],
    });
    expect(result.inputs.filter((i) => i.kind === "file_hash")).toHaveLength(2);
    expect(result.summary).toContain("skipped 2");
  });
});

describe("Security desk injected HTTP boundaries", () => {
  it("queries OSV batches, retrieves advisories and retains only safe npm metadata", async () => {
    const request = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.redirect).toBe("error");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(objectHeaders(init?.headers)["User-Agent"]).toBe("veltic-research");
      const body = String(url).includes("querybatch")
        ? { results: [{}] }
        : String(url).includes("vulns/")
          ? advisory
          : {
              time: { "1.0.0": "2026-10-19T00:00:00Z" },
              versions: {
                "1.0.0": {
                  scripts: { postinstall: "do not retain script content" },
                  _npmUser: { email: "do-not-retain@example.com" },
                },
              },
            };
      return new Response(JSON.stringify(body));
    });
    const source = createSecurityClients(request);
    expect(await source.queryBatch([{ package: { ecosystem: "npm", name: "vulnerable" }, version: "1.0.0" }])).toEqual({
      results: [{}],
    });
    expect(await source.getAdvisory(advisory.id)).toEqual(advisory);
    expect(await source.npmVersion!("@scope/pkg", "1.0.0")).toEqual({
      publishedAt: "2026-10-19T00:00:00Z",
      hasInstallScript: true,
    });
    expect(request.mock.calls[2]?.[0]).toBe("https://registry.npmjs.org/%40scope%2Fpkg");
    expect(request.mock.calls[0]?.[1]?.body).toContain('"queries"');
  });

  it("handles OSV pagination and caches advisory details for identical packages", async () => {
    const source = clients();
    source.queryBatch = vi.fn<SecurityClients["queryBatch"]>(async (queries) => ({
      results: queries.map((query) =>
        query.page_token
          ? { vulns: [{ id: advisory.id }] }
          : { vulns: [{ id: advisory.id }], next_page_token: "page-2" },
      ),
    }));
    const result = await runSecurityDesk({
      projectId: "project",
      repositories: [
        repo({ "package-lock.json": lock({ vulnerable: { version: "1.0.0" } }) }),
        repo({ "package-lock.json": lock({ vulnerable: { version: "1.0.0" } }) }, "two"),
      ],
      clients: source,
    });
    expect(source.queryBatch).toHaveBeenCalledTimes(2);
    expect(source.getAdvisory).toHaveBeenCalledTimes(1);
    expect(result.findings).toHaveLength(1);
    expect(result.inputs.filter((entry) => entry.kind === "osv_batch")).toHaveLength(2);
  });

  it("refuses incomplete batches, unexpected advisory ids and oversized responses", async () => {
    const source = createSecurityClients(async () => new Response(JSON.stringify({ results: [] })));
    await expect(source.queryBatch([{ package: { ecosystem: "npm", name: "pkg" }, version: "1.0.0" }])).rejects.toThrow(
      "incomplete batch",
    );
    const mismatched = createSecurityClients(async () => new Response(JSON.stringify({ id: "wrong" })));
    await expect(mismatched.getAdvisory("wanted")).rejects.toThrow("mismatched advisory");
    const oversized = createSecurityClients(async () => new Response("x".repeat(4_000_001)));
    await expect(oversized.getAdvisory("wanted")).rejects.toThrow("size limit");
  });
});

function objectHeaders(headers?: RequestInit["headers"]): Record<string, string> {
  return headers as Record<string, string>;
}
