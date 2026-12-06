import { databaseUrl } from "@veltic/db";
import { initializeInstanceConfig, type InstanceConfiguration } from "./instance-config.ts";

export interface ApiConfig {
  databaseUrl: string;
  port: number;
  /** The web app's origin; Better Auth only accepts credentialed requests from it. */
  webOrigin: string;
  /** Base URL Better Auth uses for links and callbacks. */
  apiOrigin: string;
  authSecret: string;
  /** Sign-in: only these reverse proxies may supply forwarded client IPs. */
  trustedProxies?: string[];
  /** Allows seeded development credentials without production password throttling. */
  devPasswords: boolean;
  /** Single-domain self-hosted server with persisted bootstrap configuration. */
  selfHost?: boolean;
  /** Also enabled by VELTIC_SETUP=on for isolated fresh-database verification. */
  setupEnabled?: boolean;
  passwordSignin?: boolean;
  instanceConfig?: InstanceConfiguration;
  // Hosting
  production?: boolean;
  signups?: "closed" | "open";
  webDist?: string;
  /** Device transport through the main API origin; production requires an explicit opt-in. */
  hostsEnabled?: boolean;
}

export function loadConfig(env = process.env): ApiConfig {
  const instanceConfig = initializeInstanceConfig(env);
  const production = env.NODE_ENV === "production";
  const secret = env.BETTER_AUTH_SECRET ?? (production ? "" : "veltic-local-development-secret-not-for-production");
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required in production");
  if (production && !env.DATABASE_URL) throw new Error("DATABASE_URL is required in production");
  if (production && env.INTEGRATIONS_FAKE_ORIGIN)
    throw new Error("INTEGRATIONS_FAKE_ORIGIN is a test setting and is refused in production");
  if (production && (!env.API_ORIGIN || !env.WEB_ORIGIN))
    throw new Error("API_ORIGIN and WEB_ORIGIN are required in production");
  if (production && [env.API_ORIGIN, env.WEB_ORIGIN].some((origin) => new URL(origin!).protocol !== "https:"))
    throw new Error("Production API_ORIGIN and WEB_ORIGIN must use HTTPS");
  const signups = env.VELTIC_SIGNUPS ?? (production || instanceConfig.selfHost ? "closed" : "open");
  if (signups !== "closed" && signups !== "open") throw new Error("VELTIC_SIGNUPS must be closed or open");
  if (env.VELTIC_PASSWORD_SIGNIN && !["on", "off"].includes(env.VELTIC_PASSWORD_SIGNIN))
    throw new Error("VELTIC_PASSWORD_SIGNIN must be on or off");
  if (env.VELTIC_SETUP && !["on", "off"].includes(env.VELTIC_SETUP)) throw new Error("VELTIC_SETUP must be on or off");
  const port = Number(env.API_PORT ?? 8787);
  return {
    databaseUrl: env.DATABASE_URL ?? databaseUrl(),
    port,
    webOrigin: env.WEB_ORIGIN ?? "http://localhost:5180",
    apiOrigin: env.API_ORIGIN ?? env.WEB_ORIGIN ?? "http://localhost:5180",
    authSecret: secret,
    // Sign-in
    trustedProxies: env.API_TRUSTED_PROXIES?.split(",")
      .map((proxy) => proxy.trim())
      .filter(Boolean),
    devPasswords: !production && env.VELTIC_DEV_PASSWORDS !== "0",
    selfHost: instanceConfig.selfHost,
    setupEnabled: instanceConfig.selfHost || env.VELTIC_SETUP === "on",
    passwordSignin: env.VELTIC_PASSWORD_SIGNIN
      ? env.VELTIC_PASSWORD_SIGNIN === "on"
      : instanceConfig.selfHost || (!production && env.VELTIC_DEV_PASSWORDS !== "0"),
    instanceConfig,
    production,
    signups,
    webDist: env.WEB_DIST,
    hostsEnabled: env.VELTIC_HOSTS === "on" || !production,
  };
}
