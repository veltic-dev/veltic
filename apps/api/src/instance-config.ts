import { createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const secretNames = ["BETTER_AUTH_SECRET", "VELTIC_SECRETS_KEY", "PREVIEW_LINK_SECRET", "LIVE_SECRET"] as const;
type SecretName = (typeof secretNames)[number];
type Secrets = Record<SecretName, string>;
type StoredSecrets = Partial<Secrets> & { VELTIC_SECRETS_KEY_SHA256?: string };
export type ConfigurationSource = {
  name: string;
  source: "explicit" | "generated" | "derived" | "default";
};
export type InstanceConfiguration = {
  selfHost: boolean;
  values: ConfigurationSource[];
  secretsPath?: string;
};
type TrackedValue = ConfigurationSource & { value: string };
const provenance = new WeakMap<NodeJS.ProcessEnv, Map<string, TrackedValue>>();
const configurationNames = [
  "VELTIC_DOMAIN",
  "DATABASE_URL",
  "API_ORIGIN",
  "WEB_ORIGIN",
  "PREVIEW_ORIGIN",
  "API_TRUSTED_PROXIES",
  ...secretNames,
  "MODEL_MODE",
  "SANDBOX_DRIVER",
  "VELTIC_GIT_ORIGIN",
  "INTEGRATION_BROKER_ORIGIN",
  "VELTIC_HOSTS",
  "VELTIC_SETUP",
  "VELTIC_PASSWORD_SIGNIN",
  "VELTIC_OPERATOR_EMAILS",
  "SMTP_URL",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "WEB_PUSH_PUBLIC_KEY",
  "WEB_PUSH_PRIVATE_KEY",
];
const fingerprint = (value: string) => createHash("sha256").update(value).digest("hex");
const mismatchedKey = () =>
  new Error(
    "VELTIC_SECRETS_KEY differs from instance secrets.json. Refusing to start because stored data would be unreadable. Restore the original encryption key.",
  );

// Only the bundled Caddy address is trusted unless explicitly configured.
export const SELF_HOST_TRUSTED_PROXIES = "172.30.212.10/32";

function domainName(value: string) {
  const domain = value.trim().toLowerCase();
  if (
    domain.length > 253 ||
    !domain.includes(".") ||
    !domain.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    throw new Error("VELTIC_DOMAIN must be a DNS hostname without a scheme, path or port.");
  return domain;
}

function readSecrets(filename: string, env: NodeJS.ProcessEnv): Secrets | null {
  let descriptor: number;
  let secrets: StoredSecrets;
  try {
    descriptor = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error("Cannot open instance secrets.json. Check its ownership and permissions.", {
      cause: error,
    });
  }
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > 16_384) throw new Error("Invalid secrets file");
    fchmodSync(descriptor, 0o600);
    const data: unknown = JSON.parse(readFileSync(descriptor, "utf8"));
    if (!data || typeof data !== "object") throw new Error("Invalid secrets file");
    for (const name of ["BETTER_AUTH_SECRET", "PREVIEW_LINK_SECRET"] as const) {
      const value = (data as Record<string, unknown>)[name];
      if (typeof value !== "string" || !value) throw new Error("Invalid secrets file");
    }
    secrets = data as StoredSecrets;
    if (secrets.LIVE_SECRET !== undefined && (typeof secrets.LIVE_SECRET !== "string" || !secrets.LIVE_SECRET))
      throw new Error("Invalid live secret");
    if (secrets.VELTIC_SECRETS_KEY) {
      validateEncryptionKey(secrets.VELTIC_SECRETS_KEY);
      if (secrets.VELTIC_SECRETS_KEY_SHA256) throw new Error("Ambiguous encryption key");
    } else if (!/^[a-f0-9]{64}$/.test(secrets.VELTIC_SECRETS_KEY_SHA256 ?? "")) {
      throw new Error("Missing encryption key");
    }
  } catch {
    throw new Error(
      "Invalid instance secrets.json. Restore the original file; regenerating it could make data unreadable.",
    );
  } finally {
    closeSync(descriptor);
  }
  if (secrets.VELTIC_SECRETS_KEY_SHA256) {
    if (env.VELTIC_SECRETS_KEY === undefined)
      throw new Error(
        "VELTIC_SECRETS_KEY is required because instance secrets.json records an external encryption key.",
      );
    if (fingerprint(env.VELTIC_SECRETS_KEY) !== secrets.VELTIC_SECRETS_KEY_SHA256) throw mismatchedKey();
    secrets.VELTIC_SECRETS_KEY = env.VELTIC_SECRETS_KEY;
  }
  if (!secrets.LIVE_SECRET) {
    // Deterministic migration makes concurrent upgrades agree without changing existing identities.
    secrets.LIVE_SECRET = Buffer.from(
      hkdfSync("sha256", Buffer.from(secrets.VELTIC_SECRETS_KEY!, "base64"), "", "veltic-live-secret-v1", 32),
    ).toString("base64");
    const stored = { ...secrets };
    if (stored.VELTIC_SECRETS_KEY_SHA256) delete stored.VELTIC_SECRETS_KEY;
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try {
      const upgradedDescriptor = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        writeFileSync(upgradedDescriptor, `${JSON.stringify(stored)}\n`);
        fsyncSync(upgradedDescriptor);
      } finally {
        closeSync(upgradedDescriptor);
      }
      renameSync(temporary, filename);
      const directoryDescriptor = openSync(path.dirname(filename), constants.O_RDONLY);
      try {
        fsyncSync(directoryDescriptor);
      } finally {
        closeSync(directoryDescriptor);
      }
    } finally {
      try {
        unlinkSync(temporary);
      } catch {
        /* Already renamed, or failed before creation. */
      }
    }
  }
  return Object.fromEntries(secretNames.map((name) => [name, secrets[name]])) as Secrets;
}

function validateEncryptionKey(value: string) {
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value)
    throw new Error("VELTIC_SECRETS_KEY must be a base64-encoded 32-byte key.");
}

function persistentSecrets(directory: string, env: NodeJS.ProcessEnv) {
  const filename = path.join(directory, "secrets.json");
  const existing = readSecrets(filename, env);
  if (existing) return existing;
  const values = Object.fromEntries(
    secretNames.map((name) => [name, env[name] ?? randomBytes(32).toString("base64")]),
  ) as Secrets;
  validateEncryptionKey(values.VELTIC_SECRETS_KEY);
  for (const name of secretNames) if (!values[name]) throw new Error(`${name} must not be empty.`);
  const stored: StoredSecrets = { ...values };
  if (env.VELTIC_SECRETS_KEY !== undefined) {
    delete stored.VELTIC_SECRETS_KEY;
    stored.VELTIC_SECRETS_KEY_SHA256 = fingerprint(values.VELTIC_SECRETS_KEY);
  }
  const temporary = path.join(directory, `.secrets-${randomUUID()}.tmp`);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const descriptor = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try {
      writeFileSync(descriptor, `${JSON.stringify(stored)}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    // Link only a fully written file, without overwriting a concurrent first boot.
    try {
      linkSync(temporary, filename);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return readSecrets(filename, env)!;
    }
    const directoryDescriptor = openSync(directory, constants.O_RDONLY);
    try {
      fsyncSync(directoryDescriptor);
    } finally {
      closeSync(directoryDescriptor);
    }
    return values;
  } catch {
    throw new Error("Cannot persist instance secrets.json. Mount a writable instance directory owned by the app user.");
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // Cleanup is best effort; any abandoned temporary file also has mode 0600.
    }
  }
}

export function instanceConfiguration(env = process.env): ConfigurationSource[] {
  return configurationNames
    .filter((name) => env[name] !== undefined)
    .map((name) => {
      const previous = provenance.get(env)?.get(name);
      return { name, source: previous?.value === env[name] ? previous!.source : "explicit" };
    });
}

/** Startup-only: update the environment before constructing auth, workers or preview servers. */
export function initializeInstanceConfig(
  env = process.env,
  options: { log?: (message: string) => void } = {},
): InstanceConfiguration {
  if (!env.VELTIC_DOMAIN) return { selfHost: false, values: instanceConfiguration(env) };
  const domain = domainName(env.VELTIC_DOMAIN);
  const tracked = provenance.get(env) ?? new Map<string, TrackedValue>();
  provenance.set(env, tracked);
  const set = (name: string, fallback: string, source: "generated" | "derived" | "default") => {
    const previous = tracked.get(name);
    if (env[name] !== undefined) {
      if (!previous || previous.value !== env[name]) tracked.set(name, { name, source: "explicit", value: env[name] });
      return;
    }
    env[name] = fallback;
    tracked.set(name, { name, source, value: fallback });
    options.log?.(`[config] ${source} ${name}`);
  };
  set("VELTIC_DOMAIN", domain, "derived");
  const origin = `https://${domain}`;
  set("API_ORIGIN", origin, "derived");
  set("WEB_ORIGIN", origin, "derived");
  set("PREVIEW_ORIGIN", `https://{id}.preview.${domain}`, "derived");
  set("API_TRUSTED_PROXIES", SELF_HOST_TRUSTED_PROXIES, "default");
  set("VELTIC_GIT_ORIGIN", env.API_ORIGIN!, "derived");
  set("INTEGRATION_BROKER_ORIGIN", env.API_ORIGIN!, "derived");
  set("MODEL_MODE", env.NODE_ENV === "test" ? "mock" : "live", "default");
  set("SANDBOX_DRIVER", "runner", "default");
  set("VELTIC_HOSTS", "on", "default");
  const directory = env.VELTIC_INSTANCE_DIR ?? "/data/instance";
  const secrets = persistentSecrets(directory, env);
  if (env.VELTIC_SECRETS_KEY !== undefined && env.VELTIC_SECRETS_KEY !== secrets.VELTIC_SECRETS_KEY)
    throw mismatchedKey();
  for (const name of secretNames) set(name, secrets[name], "generated");
  return { selfHost: true, values: instanceConfiguration(env), secretsPath: path.join(directory, "secrets.json") };
}
