import { expect, it } from "vitest";
import {
  NEVER_BROKERED_HOSTS,
  neverBrokeredHost,
  parseSecretEnv,
  parseSecretEnvReview,
  secretBindingIssue,
  secretHost,
  secretHostAllowed,
  secretName,
  suggestSecret,
} from "./secrets.ts";
it("limits locked secret egress to exact policy hosts, known providers and organization secrets", () => {
  const policy = { allowedHosts: ["approved.example"], allowWorkspaceExtensions: false };
  expect(secretHostAllowed(policy, "personal", "approved.example")).toBe(true);
  expect(secretHostAllowed(policy, "project", "api.stripe.com")).toBe(true);
  expect(secretHostAllowed(policy, "organization", "custom.example")).toBe(true);
  for (const host of ["custom.example", "api.stripe.com.attacker.test", "*.stripe.com"])
    expect(secretHostAllowed(policy, "personal", host)).toBe(false);
  expect(secretHostAllowed({ ...policy, allowWorkspaceExtensions: true }, "personal", "custom.example")).toBe(true);
});
it("parses comments, export, quoted multiline, CRLF, literal hashes and last assignment wins", () => {
  expect(
    parseSecretEnv(
      "# ignored\r\nexport A=\"one\\ntwo\" # comment\nB=hello#literal\nC=hello # comment\nD='line1\nline2'\nA=last\nEMPTY=\n",
    ),
  ).toEqual([
    { name: "A", value: "last" },
    { name: "B", value: "hello#literal" },
    { name: "C", value: "hello" },
    { name: "D", value: "line1\nline2" },
    { name: "EMPTY", value: "" },
  ]);
  expect(parseSecretEnv('A="quotes\\\" and \\\\ and \\n"')[0]?.value).toBe('quotes" and \\ and \n');
  for (const text of ["bad=key", 'A="unclosed', 'A="ok" trailing', "not-an-assignment", "A=bad\0"])
    expect(() => parseSecretEnv(text)).toThrow(/.+/);
});
it("recovers readable assignments around parse problems without exposing source values in problems", () => {
  const result = parseSecretEnvReview('GOOD=first\nBROKEN="private-line\nNEXT=second\nBAD="ok" trailing\nLAST=third\n');
  expect(result.entries.map(({ name, value }) => ({ name, value }))).toEqual([
    { name: "GOOD", value: "first" },
    { name: "NEXT", value: "second" },
    { name: "LAST", value: "third" },
  ]);
  expect(result.problems).toEqual([
    { line: 2, reason: "a quote isn't closed" },
    { line: 4, reason: "there is text after the closing quote" },
  ]);
  expect(JSON.stringify(result.problems)).not.toContain("private-line");
});
it("keeps skipped review rows, suggests obvious name fixes and marks earlier duplicate assignments", () => {
  const result = parseSecretEnvReview(
    'export KEY=first\r\nKEY=last\nEMPTY=\nnext-public-url=https://example.com\n12BAD=value\nPEM="line 1\nline 2"\n',
  );
  expect(result.problems).toEqual([]);
  expect(result.entries).toMatchObject([
    { name: "KEY", value: "first", duplicate: true },
    { name: "KEY", value: "last", duplicate: false },
    { name: "EMPTY", value: "", validName: true },
    { name: "next-public-url", validName: false, suggestedName: "NEXT_PUBLIC_URL" },
    { name: "12BAD", validName: false },
    { name: "PEM", value: "line 1\nline 2" },
  ]);
  expect(result.entries[4]).not.toHaveProperty("suggestedName");
});
it("validates names and hosts and protects all official harness destinations including overlapping wildcards", () => {
  for (const host of NEVER_BROKERED_HOSTS) expect(neverBrokeredHost(host)).toBe(true);
  expect(neverBrokeredHost("console.anthropic.com")).toBe(true);
  expect(neverBrokeredHost("*.openai.com")).toBe(true);
  expect(neverBrokeredHost("anthropic.com.attacker.test")).toBe(false);
  expect(secretBindingIssue("brokered", ["api.openai.com"])).toContain("app mode");
  expect(secretBindingIssue("brokered", [])).toContain("destination host");
  expect(secretBindingIssue("app", ["api.openai.com"])).toBeNull();
  expect(secretHost.safeParse("*.api.example.com").success).toBe(true);
  for (const host of ["HTTPS://foo.com", "API.EXAMPLE.COM", "*.com", "127.0.0.1", "example.com/path"])
    expect(secretHost.safeParse(host).success).toBe(false);
  expect(secretName.safeParse("A".repeat(129)).success).toBe(false);
});
it("suggests provider modes without storing or returning the value", () => {
  expect(suggestSecret("TWITTER_CONSUMER_SECRET", "fixture").mode).toBe("app");
  expect(suggestSecret("X_BEARER_TOKEN", "fixture").hosts).toContain("api.x.com");
  for (const name of [
    "BLUESKY_PASSWORD",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "SENTRY_DSN",
    "DATABASE_URL",
    "SUPABASE_KEY",
  ])
    expect(suggestSecret(name, "fixture").mode, name).toBe("app");
  expect(suggestSecret("BRAVE_API_KEY", "fixture").hosts).toEqual(["api.search.brave.com"]);
  expect(suggestSecret("BUGNEST_FW_API_KEY", "fixture")).toMatchObject({
    mode: "brokered",
    hosts: ["api.fireworks.ai"],
  });
  expect(suggestSecret("TOKEN", "sk-or-v1-fixture").hosts).toEqual(["openrouter.ai"]);
  expect(suggestSecret("UNKNOWN", "fixture").reason).toContain("host");
  expect(suggestSecret("GROK_API_KEY", "fixture")).toMatchObject({ mode: "app", hosts: ["api.x.ai"] });
  expect(suggestSecret("XAI_API_KEY", "fixture").mode).toBe("app");
  expect(suggestSecret("GEMINI_API_KEY", "fixture")).toMatchObject({
    mode: "brokered",
    hosts: ["generativelanguage.googleapis.com"],
  });
  expect(suggestSecret("GOOGLE_AI_KEY", "fixture").mode).toBe("brokered");
  expect(suggestSecret("UNRECOGNIZED", "AIza_import_fixture").hosts).toEqual(["generativelanguage.googleapis.com"]);
});

it("retains service destinations for app-mode keys, including OAuth names and pasted env assignments", () => {
  for (const name of ["BLUESKY_PASSWORD", "BSKY_APP_PASSWORD"]) {
    expect(suggestSecret(name, "synthetic-value"), name).toMatchObject({ mode: "app", hosts: ["bsky.social"] });
  }
  for (const name of ["X_API_KEY", "X_CLIENT_SECRET", "TWITTER_CONSUMER_SECRET"]) {
    expect(suggestSecret(name, "synthetic-value"), name).toMatchObject({
      mode: "app",
      hosts: ["api.x.com", "api.twitter.com", "upload.twitter.com"],
    });
  }
  expect(suggestSecret("OPENAI_API_KEY", "synthetic-value")).toMatchObject({ mode: "app", hosts: ["api.openai.com"] });
  const pasted = parseSecretEnv("BLUESKY_PASSWORD=fixture\nX_CLIENT_SECRET=fixture\nOPENAI_API_KEY=fixture");
  expect(pasted.map(({ name, value }) => suggestSecret(name, value).hosts)).toEqual([
    ["bsky.social"],
    ["api.x.com", "api.twitter.com", "upload.twitter.com"],
    ["api.openai.com"],
  ]);
});

it("keeps PEM padding and assignment-like lines inside a closed multiline quoted value", () => {
  const pem = "-----BEGIN PRIVATE KEY-----\nQUJDREVGRw==\n-----END PRIVATE KEY-----";
  const result = parseSecretEnvReview(`SIGNING_KEY="${pem}"\nOTHER=okay`);
  expect(result.problems).toEqual([]);
  expect(result.entries.map(({ name, value }) => ({ name, value }))).toEqual([
    { name: "SIGNING_KEY", value: pem },
    { name: "OTHER", value: "okay" },
  ]);
  const literal = parseSecretEnvReview('TEXT="first line\nNESTED=still text\nlast line"\nOTHER=okay');
  expect(literal.problems).toEqual([]);
  expect(literal.entries[0]?.value).toBe("first line\nNESTED=still text\nlast line");
  const invalidTail = parseSecretEnvReview(`SIGNING_KEY="${pem}" unexpected\nOTHER=okay`);
  expect(invalidTail.problems).toEqual([{ line: 1, reason: "there is text after the closing quote" }]);
  expect(invalidTail.entries.map(({ name }) => name)).toEqual(["OTHER"]);
});
it("keeps equals signs inside both styles of quoted multiline JSON", () => {
  for (const source of [
    ["CONFIG='{", '  "filter": "a=b"', "}'", "OTHER=okay"].join("\n"),
    ['CONFIG="{', '  \\"filter\\": \\"a=b\\"', '}"', "OTHER=okay"].join("\n"),
  ]) {
    const result = parseSecretEnvReview(source);
    expect(result.problems).toEqual([]);
    expect(result.entries.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: "CONFIG", value: '{\n  "filter": "a=b"\n}' },
      { name: "OTHER", value: "okay" },
    ]);
  }
});
it("recovers a later quoted assignment, including an empty value, after an unclosed quote", () => {
  for (const [assignment, expectedValue] of [
    [`NEXT=""`, ""],
    [`NEXT="a=b"`, "a=b"],
    [`NEXT='single value'`, "single value"],
  ]) {
    const result = parseSecretEnvReview([`BROKEN="unclosed fixture`, assignment!, "OTHER=okay"].join("\n"));
    expect(result.problems).toEqual([{ line: 1, reason: "a quote isn't closed" }]);
    expect(result.entries.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: "NEXT", value: expectedValue },
      { name: "OTHER", value: "okay" },
    ]);
  }
});

it("validates file secret paths before delivery", async () => {
  const { secretFileDelivery } = await import("./secrets.ts");
  expect(secretFileDelivery.parse({ repo: "siftly", path: "mockups/openrouter-key.txt" })).toEqual({
    repo: "siftly",
    path: "mockups/openrouter-key.txt",
  });
  for (const path of [
    "../outside.key",
    "/absolute.key",
    "C:/outside.key",
    "nested/../../outside.key",
    ".git/config",
    "nested/.git/config",
    "nested\\outside.key",
    "key\n.txt",
    "*.key",
    "!key.txt",
  ]) {
    expect(secretFileDelivery.safeParse({ repo: "siftly", path }).success, path).toBe(false);
  }
});
