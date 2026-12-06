import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";
import type { SandboxEgressPolicy } from "./sandboxes.ts";

export const secretScope = z.enum(["organization", "project", "personal"]);
export const secretMode = z.enum(["brokered", "app"]);
export const secretName = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]{0,127}$/, "Use an uppercase environment variable name, up to 128 characters.");
export const secretHost = z
  .string()
  .max(253)
  .regex(
    /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    "Use a lowercase hostname, optionally starting with *.",
  );
export const secretHosts = z.array(secretHost).max(20);
export const secretValue = z
  .string()
  .max(65536)
  .refine((s) => !s.includes("\0"), "A secret cannot contain a null character.");
export const secretBrokerValue = z
  .string()
  .regex(
    /^[\x20-\x7e]{8,16384}$/,
    "Secrets sent only to hosts need 8 to 16384 printable characters. Choose Visible to the app for this value.",
  );

/* Official harness traffic always keeps its supported provider path (invariant 6). */
export const NEVER_BROKERED_HOSTS = [
  "api.anthropic.com",
  "*.anthropic.com",
  "claude.ai",
  "*.claude.ai",
  "claude.com",
  "*.claude.com",
  "chatgpt.com",
  "*.chatgpt.com",
  "auth.openai.com",
  "api.openai.com",
  "api.x.ai",
  "accounts.x.ai",
  "auth.x.ai",
  "api.meta.ai",
  "auth.meta.com",
] as const;
const covers = (pattern: string, host: string) =>
  pattern === host || (pattern.startsWith("*.") && host.endsWith(pattern.slice(1)));
export function neverBrokeredHost(host: string) {
  return NEVER_BROKERED_HOSTS.some((blocked) => covers(blocked, host) || covers(host, blocked));
}
export function secretBindingIssue(mode: "brokered" | "app", hosts: string[]) {
  if (mode === "app") return null;
  if (!hosts.length) return "Brokered secrets need at least one destination host.";
  const blocked = hosts.find(neverBrokeredHost);
  return blocked
    ? `${blocked} is used by official coding harnesses or Veltic's gateway. Choose app mode; its model traffic cannot be brokered.`
    : null;
}

export const secretFilePath = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || "*?[]#!".includes(char)) &&
      !value.split("/").some((part) => !part || part === "." || part === ".." || part === ".git") &&
      !/^[a-zA-Z]:/.test(value),
    "Use a repository-relative file path without traversal or Git metadata.",
  );
export const secretFileDelivery = z.object({
  repo: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[a-zA-Z0-9_.-]+$/)
    .optional(),
  path: secretFilePath,
});
export type SecretFileDelivery = z.infer<typeof secretFileDelivery>;

export const secretMetadata = z.object({
  id,
  name: secretName,
  scope: secretScope,
  projectId: id.nullable(),
  ownerUserId: z.string().nullable(),
  mode: secretMode.optional(),
  delivery: secretFileDelivery.nullable().optional(),
  hosts: secretHosts.optional(),
  hint: z.string().nullable().optional(),
  createdBy: z.string().optional(),
  updatedBy: z.string().optional(),
  revision,
  createdAt: timestamp.optional(),
  updatedAt: timestamp.optional(),
  lastUsedAt: timestamp.nullable().optional(),
  useCount: z.number().int().nonnegative().optional(),
  canManage: z.boolean(),
  effective: z.boolean(),
  overriddenBy: id.nullable(),
  precedenceNote: z.string().nullable(),
});
export type SecretMetadata = z.infer<typeof secretMetadata>;
export type SecretScope = z.infer<typeof secretScope>;
export type SecretMode = z.infer<typeof secretMode>;
export type SecretSuggestion = { mode: SecretMode; hosts: string[]; reason: string };

type KnownProvider = {
  name: string;
  names: RegExp;
  prefix?: RegExp;
  mode: SecretMode;
  hosts: string[];
  reason: string;
};
export const KNOWN_SECRET_PROVIDERS: readonly KnownProvider[] = [
  {
    name: "Application configuration",
    names:
      /SUPABASE|DATABASE|DB_URL|POSTGRES|MYSQL|REDIS|JWT|SIGNING|PRIVATE_KEY|CLIENT_SECRET|SESSION_SECRET|COOKIE_SECRET|OAUTH.*SECRET|WEBHOOK.*SECRET/,
    prefix: /^(?:postgres(?:ql)?|mysql|redis):\/\//,
    mode: "app",
    hosts: [],
    reason: "Database connections and signing keys must be visible to the app.",
  },
  {
    name: "X OAuth",
    names: /(?:TWITTER|^X_).*(?:SECRET|CONSUMER|ACCESS_TOKEN|API_KEY)/,
    mode: "app",
    hosts: ["api.x.com", "api.twitter.com", "upload.twitter.com"],
    reason: "OAuth 1.0a credentials sign requests and must be visible to the app.",
  },
  {
    name: "X",
    names: /(?:TWITTER|^X_).*(?:TOKEN|KEY)/,
    mode: "brokered",
    hosts: ["api.x.com", "api.twitter.com", "upload.twitter.com"],
    reason: "X bearer credentials are HTTP credentials.",
  },
  {
    name: "Bluesky",
    names: /BLUESKY|BSKY/,
    mode: "app",
    hosts: ["bsky.social"],
    reason: "Bluesky app passwords are sent in a login body.",
  },
  {
    name: "OpenRouter",
    names: /OPENROUTER/,
    prefix: /^sk-or-v1-/,
    mode: "brokered",
    hosts: ["openrouter.ai"],
    reason: "OpenRouter uses an HTTP bearer credential.",
  },
  {
    name: "Anthropic",
    names: /ANTHROPIC|CLAUDE/,
    prefix: /^sk-ant-/,
    mode: "app",
    hosts: ["api.anthropic.com"],
    reason: "Official coding harness model traffic cannot be brokered.",
  },
  {
    name: "OpenAI",
    names: /OPENAI/,
    prefix: /^sk-(?:proj-|svcacct-)/,
    mode: "app",
    hosts: ["api.openai.com"],
    reason: "Official coding harness model traffic cannot be brokered.",
  },
  {
    name: "xAI",
    names: /XAI|GROK/,
    mode: "app",
    hosts: ["api.x.ai"],
    reason: "Official coding harness model traffic cannot be brokered.",
  },
  {
    name: "Google AI Studio",
    names: /GEMINI|GOOGLE.*(?:API|AI).*KEY/,
    prefix: /^AIza/,
    mode: "brokered",
    hosts: ["generativelanguage.googleapis.com"],
    reason: "Google AI Studio uses an HTTP API credential.",
  },
  {
    name: "Fireworks",
    names: /FIREWORKS|_FW_/,
    prefix: /^fw_/,
    mode: "brokered",
    hosts: ["api.fireworks.ai"],
    reason:
      "Your app's own calls to Fireworks can use a stand-in; Veltic's gateway calls Fireworks from outside the sandbox.",
  },
  {
    name: "TypeSafe",
    names: /TYPESAFE|TYPE_SAFE/,
    mode: "brokered",
    hosts: ["api.typesafe.ai"],
    reason: "TypeSafe uses an HTTP API credential.",
  },
  {
    name: "Brave",
    names: /BRAVE/,
    prefix: /^BSA/,
    mode: "brokered",
    hosts: ["api.search.brave.com"],
    reason: "Brave Search uses an HTTP credential.",
  },
  {
    name: "GitHub",
    names: /GITHUB|GH_TOKEN/,
    prefix: /^(?:gh[pousr]_|github_pat_)/,
    mode: "brokered",
    hosts: ["api.github.com"],
    reason: "GitHub API tokens use an HTTP authorization header.",
  },
  {
    name: "Stripe",
    names: /STRIPE/,
    prefix: /^(?:sk|rk)_(?:test|live)_/,
    mode: "brokered",
    hosts: ["api.stripe.com"],
    reason: "Stripe secret keys use HTTP authorization.",
  },
  {
    name: "Resend",
    names: /RESEND/,
    prefix: /^re_/,
    mode: "brokered",
    hosts: ["api.resend.com"],
    reason: "Resend uses an HTTP bearer credential.",
  },
  { name: "Sentry", names: /SENTRY/, mode: "app", hosts: [], reason: "A Sentry DSN is application configuration." },
  {
    name: "Postmark",
    names: /POSTMARK/,
    mode: "brokered",
    hosts: ["api.postmarkapp.com"],
    reason: "Postmark uses an HTTP server token.",
  },
  {
    name: "SendGrid",
    names: /SENDGRID/,
    prefix: /^SG\./,
    mode: "brokered",
    hosts: ["api.sendgrid.com"],
    reason: "SendGrid uses an HTTP bearer credential.",
  },
  {
    name: "Slack",
    names: /SLACK.*(?:BOT|TOKEN)/,
    prefix: /^xoxb-/,
    mode: "brokered",
    hosts: ["slack.com"],
    reason: "Slack bot tokens use HTTP authorization.",
  },
  {
    name: "Linear",
    names: /LINEAR/,
    prefix: /^lin_api_/,
    mode: "brokered",
    hosts: ["api.linear.app"],
    reason: "Linear uses an HTTP authorization credential.",
  },
  {
    name: "Supabase or database",
    names: /SUPABASE|DATABASE|DB_URL|POSTGRES|MYSQL|REDIS|JWT|SIGNING|OAUTH.*SECRET/,
    prefix: /^(?:postgres(?:ql)?|mysql|redis):\/\//,
    mode: "app",
    hosts: [],
    reason: "Database connections and signing keys must be visible to the app.",
  },
];
export function suggestSecret(name: string, value: string): SecretSuggestion {
  const provider =
    KNOWN_SECRET_PROVIDERS.find((p) => p.names.test(name)) ?? KNOWN_SECRET_PROVIDERS.find((p) => p.prefix?.test(value));
  return provider
    ? {
        mode: provider.mode,
        hosts: [
          ...(provider.hosts.length
            ? provider.hosts
            : (KNOWN_SECRET_PROVIDERS.find((item) => item.names.test(name) && item.hosts.length)?.hosts ?? [])),
        ],
        reason: provider.reason,
      }
    : { mode: "app", hosts: [], reason: "Unknown credential. Brokering needs a declared HTTP destination host." };
}

export function secretHostAllowed(policy: SandboxEgressPolicy, scope: string, host: string) {
  return (
    policy.allowWorkspaceExtensions ||
    policy.allowedHosts.includes(host) ||
    KNOWN_SECRET_PROVIDERS.some((provider) => provider.hosts.includes(host)) ||
    scope === "organization"
  );
}

/* Parsing is shared with import forms so values stay in their local form memory. The API
   returns only suggestions and metadata, never the parsed values. */
export function parseSecretEnv(text: string): { name: string; value: string }[] {
  const entries = new Map<string, string>();
  let pos = 0;
  while (pos < text.length) {
    while (pos < text.length && /[\s]/.test(text[pos]!)) pos++;
    if (pos >= text.length) break;
    if (text[pos] === "#") {
      while (pos < text.length && text[pos] !== "\n") pos++;
      continue;
    }
    const start = pos;
    const match = /^(?:export[ \t]+)?([A-Z_][A-Z0-9_]{0,127})[ \t]*=[ \t]*/.exec(text.slice(pos));
    if (!match) throw new Error(`Invalid environment assignment on line ${text.slice(0, start).split("\n").length}.`);
    const name = match[1]!;
    pos += match[0].length;
    let value = "";
    const quote = text[pos];
    if (quote === '"' || quote === "'") {
      pos++;
      let closed = false;
      while (pos < text.length) {
        const char = text[pos++]!;
        if (char === quote) {
          closed = true;
          break;
        }
        if (char === "\\" && quote === '"' && pos < text.length) {
          const next = text[pos++]!;
          value +=
            next === "n"
              ? "\n"
              : next === "r"
                ? "\r"
                : next === "t"
                  ? "\t"
                  : next === '"' || next === "\\"
                    ? next
                    : `\\${next}`;
        } else value += char;
      }
      if (!closed) throw new Error(`Unclosed quote for ${name}.`);
      while (text[pos] === " " || text[pos] === "\t" || text[pos] === "\r") pos++;
      if (text[pos] && text[pos] !== "#" && text[pos] !== "\n") throw new Error(`Unexpected text after ${name}.`);
      while (pos < text.length && text[pos] !== "\n") pos++;
    } else {
      const end = text.indexOf("\n", pos);
      const line = text.slice(pos, end < 0 ? text.length : end);
      value = line.split(/\s+#/)[0]!.trimEnd();
      if (value.startsWith("#")) value = "";
      pos = end < 0 ? text.length : end;
    }
    if (value.includes("\0")) throw new Error(`Null character in ${name}.`);
    entries.set(name, value);
  }
  return [...entries].map(([name, value]) => ({ name, value }));
}

export type SecretEnvReviewEntry = {
  line: number;
  name: string;
  value: string;
  validName: boolean;
  suggestedName?: string;
  duplicate: boolean;
};
export type SecretEnvParseProblem = { line: number; reason: string };

/* Unlike the strict API parser, review recovers each assignment independently. Values
   remain in the caller's form memory; problems contain no source text or values. */
export function parseSecretEnvReview(text: string): {
  entries: SecretEnvReviewEntry[];
  problems: SecretEnvParseProblem[];
} {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const entries: SecretEnvReviewEntry[] = [];
  const problems: SecretEnvParseProblem[] = [];
  const assignment = /^(?:export[ \t]+)?([^=\n]+?)[ \t]*=[ \t]*(.*)$/;
  for (let index = 0; index < lines.length; index++) {
    const source = lines[index]!.trimStart();
    if (!source || source.startsWith("#")) continue;
    const line = index + 1;
    const match = assignment.exec(source);
    if (!match) {
      problems.push({ line, reason: "an assignment is missing" });
      continue;
    }
    const name = match[1]!.trim();
    let raw = match[2]!;
    let value = "";
    const quote = raw[0];
    if (quote === '"' || quote === "'") {
      let position = 1;
      let closed = false;
      let recoveryIndex: number | undefined;
      while (true) {
        while (position < raw.length) {
          const char = raw[position++]!;
          if (char === quote) {
            closed = true;
            break;
          }
          if (char === "\\" && quote === '"' && position < raw.length) {
            const next = raw[position++]!;
            value +=
              next === "n"
                ? "\n"
                : next === "r"
                  ? "\r"
                  : next === "t"
                    ? "\t"
                    : next === '"' || next === "\\"
                      ? next
                      : `\\${next}`;
          } else value += char;
        }
        if (closed || index + 1 >= lines.length) break;
        if (recoveryIndex === undefined && assignment.test(lines[index + 1]!.trimStart())) recoveryIndex = index + 1;
        value += "\n";
        raw = lines[++index]!;
        position = 0;
      }
      const validTail = closed && /^[ \t]*(?:#.*)?$/.test(raw.slice(position));
      const nextAssignment = closed ? assignment.exec(raw.trimStart()) : null;
      const quoteStartsAssignment =
        nextAssignment?.[2]?.startsWith(quote) && position === raw.length - nextAssignment[2].length + 1;
      if (!closed || (!validTail && recoveryIndex !== undefined && quoteStartsAssignment)) {
        problems.push({ line, reason: "a quote isn't closed" });
        if (recoveryIndex !== undefined) index = recoveryIndex - 1;
        continue;
      }
      if (!validTail) {
        problems.push({ line, reason: "there is text after the closing quote" });
        continue;
      }
    } else {
      value = raw.split(/\s+#/)[0]!.trimEnd();
      if (value.startsWith("#")) value = "";
    }
    if (!secretValue.safeParse(value).success) {
      problems.push({
        line,
        reason: value.includes("\0") ? "the value contains a null character" : "the value is larger than 64 KB",
      });
      continue;
    }
    const validName = secretName.safeParse(name).success;
    const suggestedName = name.toUpperCase().replace(/[\s-]+/g, "_");
    entries.push({
      line,
      name,
      value,
      validName,
      duplicate: false,
      ...(!validName && secretName.safeParse(suggestedName).success ? { suggestedName } : {}),
    });
  }
  const seen = new Set<string>();
  for (const entry of entries.toReversed()) {
    entry.duplicate = seen.has(entry.name);
    seen.add(entry.name);
  }
  return { entries, problems };
}
