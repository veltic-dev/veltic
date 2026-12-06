import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  effectiveSecrets,
  encryptSecret,
  redactSecretData,
  redactSecrets,
  secretsKey,
  secretsLiveSecret,
} from "./secrets.ts";
const env = { VELTIC_SECRETS_KEY: Buffer.alloc(32, 19).toString("base64") };
const binding = { id: "secret-a", accountId: "account-a" };
describe("secret encryption", () => {
  it("round trips with independent random 12-byte IVs and versioned authenticated encryption", () => {
    const encrypted = encryptSecret("test-fixture-sensitive", binding, env);
    expect(encrypted.keyVersion).toBe(1);
    expect(Buffer.from(encrypted.iv, "base64")).toHaveLength(12);
    expect(encrypted.iv).not.toBe(encryptSecret("test-fixture-sensitive", binding, env).iv);
    expect(decryptSecret({ ...binding, ...encrypted }, env)).toBe("test-fixture-sensitive");
    expect(JSON.stringify(encrypted)).not.toContain("test-fixture-sensitive");
  });
  it("rejects tampering, copied ciphertext, another account, wrong key and unknown version", () => {
    const encrypted = { ...binding, ...encryptSecret("test-fixture-sensitive", binding, env) };
    for (const changed of [
      { ciphertext: Buffer.alloc(16).toString("base64") },
      { iv: Buffer.alloc(12).toString("base64") },
      { tag: Buffer.alloc(16).toString("base64") },
      { id: "secret-b" },
      { accountId: "account-b" },
      { keyVersion: 2 },
    ])
      expect(() => decryptSecret({ ...encrypted, ...changed }, env)).toThrow(/.+/);
    expect(() => decryptSecret(encrypted, { VELTIC_SECRETS_KEY: Buffer.alloc(32, 20).toString("base64") })).toThrow(
      /.+/,
    );
  });
  it("requires a valid production key and derives a stable development key", () => {
    expect(() => secretsKey({ NODE_ENV: "production" })).toThrow("VELTIC_SECRETS_KEY");
    expect(() => secretsKey({ VELTIC_SECRETS_KEY: "bad" })).toThrow("32-byte");
    expect(secretsKey({ LIVE_SECRET: "fixture" })).toEqual(secretsKey({ LIVE_SECRET: "fixture" }));
    expect(secretsKey({ LIVE_SECRET: "fixture" })).not.toEqual(secretsKey({ LIVE_SECRET: "different" }));
  });
});
it("resolves organization, project, global personal and project personal precedence", () => {
  const row = { name: "KEY", projectId: null };
  const rows = [
    { ...row, scope: "personal" as const, projectId: "p", id: "personal-project" },
    { ...row, scope: "organization" as const, id: "org" },
    { ...row, scope: "personal" as const, id: "personal" },
    { ...row, scope: "project" as const, projectId: "p", id: "project" },
  ];
  expect(effectiveSecrets(rows)[0]?.id).toBe("personal-project");
  expect(effectiveSecrets(rows.slice(1))[0]?.id).toBe("personal");
});
it("redacts literal values in nested sandbox data with longest match first", () => {
  const values = [
    { name: "LONG", value: "long.fixture+secret", mode: "app" as const },
    { name: "SHORT", value: "long.fixture", mode: "app" as const },
    { name: "TINY", value: "tiny", mode: "brokered" as const },
    { name: "IGNORED", value: "small", mode: "app" as const },
  ];
  expect(redactSecrets("long.fixture+secret tiny small", values)).toBe("[secret:LONG] [secret:TINY] small");
  expect(redactSecretData({ tiny: ["long.fixture+secret"] }, values)).toEqual({ "[secret:TINY]": ["[secret:LONG]"] });
});

it("redacts quoted environment files and multiline terminal fragments", () => {
  const value = 'fixture-line-one\nfixture-line-two"';
  const secrets = [{ name: "MULTILINE", value, mode: "app" as const }];
  expect(redactSecrets(`MULTILINE=${JSON.stringify(value)}`, secrets)).toBe('MULTILINE="[secret:MULTILINE]"');
  expect(redactSecretData(value.split("\n"), secrets)).toEqual(["[secret:MULTILINE]", "[secret:MULTILINE]"]);
});

it("redacts short app secrets delivered as files and structured credential contents", () => {
  const values = [
    { name: "FILE_KEY", value: "tiny", mode: "app" as const, delivery: { repo: "app", path: "service.key" } },
  ];
  expect(redactSecrets("credential file: tiny", values)).toBe("credential file: [secret:FILE_KEY]");
  expect(redactSecretData({ files: { "app/service.key": "tiny" } }, values)).toEqual({
    files: { "app/service.key": "[secret:FILE_KEY]" },
  });
});

it("live credentials use an independent identity and ignore auth-secret rotation", () => {
  const first = { NODE_ENV: "production", LIVE_SECRET: "live-identity", BETTER_AUTH_SECRET: "auth-before" };
  expect(secretsLiveSecret(first)).toBe("live-identity");
  expect(secretsLiveSecret({ ...first, BETTER_AUTH_SECRET: "auth-after" })).toBe("live-identity");
  expect(() => secretsLiveSecret({ NODE_ENV: "production", BETTER_AUTH_SECRET: "auth-only" })).toThrow("LIVE_SECRET");
});
