import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "./env.ts";
import { initializeInstanceConfig, instanceConfiguration, SELF_HOST_TRUSTED_PROXIES } from "./instance-config.ts";

const directories: string[] = [];
const encryptionKey = Buffer.alloc(32, 1).toString("base64");
function environment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const directory = mkdtempSync(path.join(tmpdir(), "veltic-instance-config-"));
  directories.push(directory);
  return { VELTIC_DOMAIN: "veltic.example.com", VELTIC_INSTANCE_DIR: directory, ...extra };
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("single-domain self-host configuration", () => {
  it("migrates the live identity independently of auth rotation and preserves all old secrets", () => {
    const first = environment();
    const initialized = initializeInstanceConfig(first);
    const stored = JSON.parse(readFileSync(initialized.secretsPath!, "utf8"));
    delete stored.LIVE_SECRET;
    writeFileSync(initialized.secretsPath!, JSON.stringify(stored));
    const upgraded: NodeJS.ProcessEnv = {
      VELTIC_DOMAIN: first.VELTIC_DOMAIN,
      VELTIC_INSTANCE_DIR: first.VELTIC_INSTANCE_DIR,
      BETTER_AUTH_SECRET: "replacement-auth-secret-long-enough-for-production",
    };
    initializeInstanceConfig(upgraded);
    expect(upgraded.LIVE_SECRET).not.toBe(upgraded.BETTER_AUTH_SECRET);
    expect(Buffer.from(upgraded.LIVE_SECRET!, "base64")).toHaveLength(32);
    expect(JSON.parse(readFileSync(initialized.secretsPath!, "utf8"))).toMatchObject(stored);
    const restarted = { VELTIC_DOMAIN: first.VELTIC_DOMAIN, VELTIC_INSTANCE_DIR: first.VELTIC_INSTANCE_DIR };
    initializeInstanceConfig(restarted);
    expect(restarted).toMatchObject({ LIVE_SECRET: upgraded.LIVE_SECRET });
    expect(statSync(initialized.secretsPath!).mode & 0o777).toBe(0o600);
  });

  it("does not trust arbitrary private networks by default", () => {
    const env = environment();
    initializeInstanceConfig(env);
    expect(env.API_TRUSTED_PROXIES).toBe("172.30.212.10/32");
    expect(loadConfig(env).trustedProxies).not.toContain("10.0.0.0/8");
  });

  it("derives origins, proxy ranges and runtime defaults using the existing preview template", () => {
    const env = environment();
    const result = initializeInstanceConfig(env);
    expect(env).toMatchObject({
      API_ORIGIN: "https://veltic.example.com",
      WEB_ORIGIN: "https://veltic.example.com",
      PREVIEW_ORIGIN: "https://{id}.preview.veltic.example.com",
      VELTIC_GIT_ORIGIN: "https://veltic.example.com",
      INTEGRATION_BROKER_ORIGIN: "https://veltic.example.com",
      API_TRUSTED_PROXIES: SELF_HOST_TRUSTED_PROXIES,
      MODEL_MODE: "live",
      SANDBOX_DRIVER: "runner",
      VELTIC_HOSTS: "on",
    });
    expect(result.selfHost).toBe(true);
    expect(result.values).toContainEqual({ name: "API_ORIGIN", source: "derived" });
    expect(result.values).toContainEqual({ name: "VELTIC_DOMAIN", source: "explicit" });
  });

  it("generates independent 32-byte secrets, persists them atomically with mode 0600, and reuses them", () => {
    const first = environment();
    const result = initializeInstanceConfig(first);
    const stored = JSON.parse(readFileSync(result.secretsPath!, "utf8"));
    expect(Object.keys(stored).sort()).toEqual([
      "BETTER_AUTH_SECRET",
      "LIVE_SECRET",
      "PREVIEW_LINK_SECRET",
      "VELTIC_SECRETS_KEY",
    ]);
    expect(new Set(Object.values(stored)).size).toBe(4);
    for (const name of Object.keys(stored)) {
      expect(Buffer.from(first[name]!, "base64")).toHaveLength(32);
      expect(stored[name]).toBe(first[name]);
    }
    expect(statSync(result.secretsPath!).mode & 0o777).toBe(0o600);
    const second = { VELTIC_DOMAIN: first.VELTIC_DOMAIN, VELTIC_INSTANCE_DIR: first.VELTIC_INSTANCE_DIR };
    initializeInstanceConfig(second);
    expect(second).toMatchObject(stored);
    expect(instanceConfiguration(second)).toContainEqual({ name: "VELTIC_SECRETS_KEY", source: "generated" });
  });

  it("preserves every explicit environment override", () => {
    const env = environment({
      API_ORIGIN: "https://api.example.com",
      WEB_ORIGIN: "https://web.example.com",
      PREVIEW_ORIGIN: "https://{id}-preview.example.com",
      API_TRUSTED_PROXIES: "172.20.0.1/32",
      MODEL_MODE: "mock",
      SANDBOX_DRIVER: "fly",
      VELTIC_HOSTS: "off",
      VELTIC_GIT_ORIGIN: "https://git.example.com",
      INTEGRATION_BROKER_ORIGIN: "https://broker.example.com",
      BETTER_AUTH_SECRET: "explicit-auth-secret-long-enough-for-production",
      VELTIC_SECRETS_KEY: encryptionKey,
      PREVIEW_LINK_SECRET: "explicit-preview-secret-long-enough-for-production",
      LIVE_SECRET: "explicit-live-secret-long-enough-for-production",
    });
    const before = { ...env };
    const result = initializeInstanceConfig(env);
    expect(env).toEqual(before);
    expect(result.values.every((entry) => entry.source === "explicit")).toBe(true);
  });

  it("allows auth and preview overrides while refusing a different persisted encryption key", () => {
    const first = environment();
    initializeInstanceConfig(first);
    const overridden = {
      VELTIC_DOMAIN: first.VELTIC_DOMAIN,
      VELTIC_INSTANCE_DIR: first.VELTIC_INSTANCE_DIR,
      BETTER_AUTH_SECRET: "replacement-auth-secret-long-enough-for-production",
      PREVIEW_LINK_SECRET: "replacement-preview-secret-long-enough-for-production",
    };
    initializeInstanceConfig(overridden);
    expect(overridden.BETTER_AUTH_SECRET).toBe("replacement-auth-secret-long-enough-for-production");
    expect(overridden.PREVIEW_LINK_SECRET).toBe("replacement-preview-secret-long-enough-for-production");
    expect(() => initializeInstanceConfig({ ...overridden, VELTIC_SECRETS_KEY: encryptionKey })).toThrow(
      "VELTIC_SECRETS_KEY differs from instance secrets.json",
    );
    expect(() =>
      initializeInstanceConfig({ ...overridden, VELTIC_SECRETS_KEY: first.VELTIC_SECRETS_KEY }),
    ).not.toThrow();
  });

  it("fingerprints an external encryption key without copying it into the data volume", () => {
    const env = environment({ VELTIC_SECRETS_KEY: encryptionKey });
    const result = initializeInstanceConfig(env);
    const stored = readFileSync(result.secretsPath!, "utf8");
    expect(stored).not.toContain(encryptionKey);
    expect(JSON.parse(stored)).toMatchObject({ VELTIC_SECRETS_KEY_SHA256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const restarted = { VELTIC_DOMAIN: env.VELTIC_DOMAIN, VELTIC_INSTANCE_DIR: env.VELTIC_INSTANCE_DIR };
    expect(() => initializeInstanceConfig(restarted)).toThrow("VELTIC_SECRETS_KEY is required");
    expect(() => initializeInstanceConfig({ ...restarted, VELTIC_SECRETS_KEY: encryptionKey })).not.toThrow();
    expect(() =>
      initializeInstanceConfig({ ...restarted, VELTIC_SECRETS_KEY: Buffer.alloc(32, 2).toString("base64") }),
    ).toThrow("VELTIC_SECRETS_KEY differs from instance secrets.json");
  });

  it("logs only configuration names and keeps provenance stable when initialized twice", () => {
    const env = environment();
    const lines: string[] = [];
    const first = initializeInstanceConfig(env, { log: (message) => lines.push(message) });
    const second = initializeInstanceConfig(env, { log: (message) => lines.push(message) });
    expect(second).toEqual(first);
    expect(lines).toContain("[config] generated BETTER_AUTH_SECRET");
    expect(lines).toContain("[config] derived API_ORIGIN");
    for (const value of [env.BETTER_AUTH_SECRET, env.VELTIC_SECRETS_KEY, env.PREVIEW_LINK_SECRET, env.API_ORIGIN])
      expect(lines.join("\n")).not.toContain(value);
    expect(first.values.every((entry) => Object.keys(entry).sort().join(",") === "name,source")).toBe(true);
  });

  it("does not regenerate malformed secrets or follow a secrets file symlink", () => {
    const env = environment();
    const filename = path.join(env.VELTIC_INSTANCE_DIR!, "secrets.json");
    writeFileSync(filename, "invalid-json");
    expect(() => initializeInstanceConfig(env)).toThrow("Restore the original file");
    expect(readFileSync(filename, "utf8")).toBe("invalid-json");
    rmSync(filename);
    const target = path.join(env.VELTIC_INSTANCE_DIR!, "target.json");
    writeFileSync(target, "unchanged");
    symlinkSync(target, filename);
    expect(() => initializeInstanceConfig(env)).toThrow("Cannot open instance secrets.json");
    expect(readFileSync(target, "utf8")).toBe("unchanged");
  });

  it("rejects invalid domains and encryption keys without exposing their contents", () => {
    for (const domain of ["https://example.com", "example.com/path", "example.com:443", "invalid", "a..example.com"])
      expect(() => initializeInstanceConfig(environment({ VELTIC_DOMAIN: domain }))).toThrow("VELTIC_DOMAIN must be");
    expect(() => initializeInstanceConfig(environment({ VELTIC_SECRETS_KEY: "invalid-key" }))).toThrow(
      "VELTIC_SECRETS_KEY must be a base64-encoded 32-byte key",
    );
  });

  it("keeps development and test configuration deterministic, and supports forced setup without a domain", () => {
    const plain: NodeJS.ProcessEnv = { NODE_ENV: "test" };
    expect(initializeInstanceConfig(plain)).toEqual({ selfHost: false, values: [] });
    expect(plain).toEqual({ NODE_ENV: "test" });
    expect(loadConfig(plain)).toMatchObject({
      selfHost: false,
      setupEnabled: false,
      passwordSignin: true,
      devPasswords: true,
    });
    expect(loadConfig({ NODE_ENV: "test", VELTIC_SETUP: "on" })).toMatchObject({ setupEnabled: true, selfHost: false });
    const env = environment({ NODE_ENV: "test" });
    initializeInstanceConfig(env);
    expect(env.MODEL_MODE).toBe("mock");
  });

  it("reports explicit hosted configuration names without their values", () => {
    const env = { DATABASE_URL: "postgres://secret@localhost/unused", SMTP_URL: "smtps://secret@example.com:465" };
    expect(initializeInstanceConfig(env)).toEqual({
      selfHost: false,
      values: [
        { name: "DATABASE_URL", source: "explicit" },
        { name: "SMTP_URL", source: "explicit" },
      ],
    });
  });

  it("loads production from the domain and database URL, with closed signup and password sign-in", () => {
    const env = environment({ NODE_ENV: "production", DATABASE_URL: "postgres://test@localhost/unused" });
    expect(loadConfig(env)).toMatchObject({
      production: true,
      selfHost: true,
      setupEnabled: true,
      passwordSignin: true,
      devPasswords: false,
      signups: "closed",
      hostsEnabled: true,
      webOrigin: "https://veltic.example.com",
      apiOrigin: "https://veltic.example.com",
    });
    expect(loadConfig({ ...env, VELTIC_PASSWORD_SIGNIN: "off" }).passwordSignin).toBe(false);
    expect(() => loadConfig({ ...env, VELTIC_PASSWORD_SIGNIN: "invalid" })).toThrow("VELTIC_PASSWORD_SIGNIN must be");
  });
});
