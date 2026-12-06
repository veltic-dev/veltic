import { createHmac } from "node:crypto";
import path from "node:path";
import { recordDeliveredSecrets, resolveSecrets, type Db, type Executor } from "@veltic/db";
import type { Agentd, BrokeredSecret } from "@veltic/sandbox";
import { hostIdOf, secretFileDelivery, type SecretFileDelivery, type WorkspaceBody } from "@veltic/shared";
import type { Row } from "../store.ts";
import { liveOf, update } from "./common.ts";

export const SECRETS_BEGIN = "# >>> Veltic secrets (managed, do not edit)";
export const SECRETS_END = "# <<< Veltic secrets";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export interface DeliverySecret {
  id: string;
  name: string;
  value: string;
  mode: "brokered" | "app";
  hosts: string[];
  delivery?: SecretFileDelivery | null;
  revision: number;
}
export type SecretMetadata = Pick<DeliverySecret, "name" | "mode" | "hosts" | "delivery">;

/* These public SDK prefixes never include the credential's variable portion. */
const PUBLIC_SECRET_PREFIXES = [
  "sk-or-v1-",
  "sk-proj-",
  "sk-ant-",
  "sk-",
  "sk_test_",
  "sk_live_",
  "rk_test_",
  "rk_live_",
  "xoxb-",
  "github_pat_",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "re_",
  "lin_api_",
  "fw_",
];
export function secretPrefix(value: string) {
  return PUBLIC_SECRET_PREFIXES.find((prefix) => prefix.length <= 12 && value.startsWith(prefix)) ?? "";
}

export function secretPlaceholder(liveSecret: string, workspaceId: string, secret: DeliverySecret) {
  const digest = createHmac("sha256", liveSecret)
    .update(JSON.stringify(["veltic-secret-placeholder-v1", workspaceId, secret.id, secret.revision]))
    .digest();
  let bits = 0;
  let accumulator = 0;
  let token = "";
  for (const byte of digest) {
    accumulator = (accumulator << 8) | byte;
    bits += 8;
    while (bits >= 5 && token.length < 32) {
      bits -= 5;
      token += ALPHABET[(accumulator >>> bits) & 31];
    }
    if (token.length === 32) break;
  }
  return `${secretPrefix(secret.value)}vsec_${token}`;
}

export function managedSecretEnv(content: string, values: Array<{ name: string; value: string }>) {
  const block = values.length
    ? `${SECRETS_BEGIN}\n${values.map(({ name, value }) => `${name}=${JSON.stringify(value)}`).join("\n")}\n${SECRETS_END}`
    : "";
  const start = content.indexOf(SECRETS_BEGIN);
  if (start >= 0) {
    const end = content.indexOf(SECRETS_END, start + SECRETS_BEGIN.length);
    if (end < 0) throw new Error("The Veltic secrets block in .env.local is incomplete. Restore its closing marker.");
    return `${content.slice(0, start)}${block}${content.slice(end + SECRETS_END.length)}`;
  }
  if (!block) return content;
  return `${content}${content && !content.endsWith("\n") ? "\n" : ""}${block}\n`;
}

export function secretGitExclude(content: string, filePaths: string[] = [".env.local"]) {
  const patterns = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const required = [...new Set(filePaths)].map((file) => `/${file}`);
  if (!required.length || required.every((file, index) => patterns.at(-required.length + index) === file))
    return content;
  return `${content}${content && !content.endsWith("\n") ? "\n" : ""}${required.join("\n")}\n`;
}

type DeliveryAgentd = Pick<Agentd, "egressSecrets" | "readFile" | "writeFiles" | "deleteFiles">;

async function gitExcludePath(agentd: DeliveryAgentd, repo: string, root: string) {
  const git = await agentd.readFile(`${repo}/.git`);
  let dir = git.content?.startsWith("gitdir:")
    ? path.resolve(root, repo, git.content.slice("gitdir:".length).trim())
    : path.resolve(root, repo, ".git");
  const withinRoot = (directory: string) => {
    const relative = path.relative(root, directory);
    if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative))
      throw new Error(`Cannot exclude .env.local: the Git directory for ${repo} is outside the workspace.`);
    return relative;
  };
  const common = await agentd.readFile(`${withinRoot(dir)}/commondir`);
  if (common.content?.trim()) dir = path.resolve(dir, common.content.trim());
  return `${withinRoot(dir)}/info/exclude`;
}

export async function deliverWorkspaceSecrets(input: {
  agentd: DeliveryAgentd;
  workspaceId: string;
  repos: string[];
  secrets: DeliverySecret[];
  liveSecret: string;
  onHost: boolean;
  root?: string;
}) {
  const { agentd, workspaceId, secrets, liveSecret, onHost } = input;
  const manifestPath = ".veltic/secret-files.json";
  const manifest = (await agentd.readFile(manifestPath)).content;
  const previous = manifest ? (JSON.parse(manifest) as SecretFileDelivery[]) : [];
  const deliveredFiles: SecretFileDelivery[] = [];
  const brokered: BrokeredSecret[] = onHost
    ? []
    : secrets
        .filter((secret) => secret.mode === "brokered")
        .map((secret) => ({
          id: secret.id,
          name: secret.name,
          value: secret.value,
          hosts: secret.hosts,
          placeholder: secretPlaceholder(liveSecret, workspaceId, secret),
        }));
  let brokerUnavailable = onHost;
  let rejected: { name: string; error: string }[] = [];
  if (!onHost) {
    try {
      const result = await agentd.egressSecrets(brokered);
      /* A sandbox created before the broker can't trust its certificate authority. */
      if (result.intercepting === false && brokered.length) brokerUnavailable = true;
      rejected = (result.rejected ?? []).map((item) => ({
        name: brokered[item.index]?.name ?? "A secret",
        error: item.error,
      }));
    } catch (error) {
      if (!(error instanceof Error) || !/agentd \/egress\/secrets failed \(404\)/.test(error.message)) throw error;
      brokerUnavailable = true;
    }
  }
  const values = secrets
    .filter((secret) => !onHost || secret.mode === "app")
    .map((secret) => ({
      name: secret.name,
      value: secret.mode === "app" ? secret.value : secretPlaceholder(liveSecret, workspaceId, secret),
    }));
  const files: Record<string, string> = {};
  const credentialFiles: Record<string, string> = {};
  for (const repo of input.repos) {
    const envPath = `${repo}/.env.local`;
    const env = (await agentd.readFile(envPath)).content ?? "";
    const next = managedSecretEnv(env, values);
    if (next !== env) files[envPath] = next;
    const paths = [".env.local"];
    for (const secret of secrets) {
      if (!secret.delivery || (onHost && secret.mode !== "app")) continue;
      const delivery = secretFileDelivery.parse(secret.delivery);
      if (delivery.repo !== repo) continue;
      if (delivery.path === ".env.local")
        throw new Error("File secret delivery cannot replace the managed environment file.");
      const destination = `${repo}/${delivery.path}`;
      if (destination in credentialFiles) throw new Error("Two secrets cannot use the same delivery file.");
      credentialFiles[destination] =
        secret.mode === "app" ? secret.value : secretPlaceholder(liveSecret, workspaceId, secret);
      paths.push(delivery.path);
      deliveredFiles.push(delivery);
    }
    const excludePath = await gitExcludePath(agentd, repo, input.root ?? "/workspace");
    const exclude = (await agentd.readFile(excludePath)).content ?? "";
    const excluded = secretGitExclude(exclude, paths);
    if (excluded !== exclude) files[excludePath] = excluded;
  }
  const removed = previous
    .map((item) => secretFileDelivery.parse(item))
    .filter(
      (item) =>
        item.repo &&
        input.repos.includes(item.repo) &&
        !deliveredFiles.some((current) => current.repo === item.repo && current.path === item.path),
    )
    .map((item) => `${item.repo}/${item.path}`);
  if (removed.length) await agentd.deleteFiles(removed);
  if (deliveredFiles.length || previous.length) files[manifestPath] = JSON.stringify(deliveredFiles);
  if (Object.keys(files).length) await agentd.writeFiles(files, { mode: 0o600 });
  if (Object.keys(credentialFiles).length) await agentd.writeFiles(credentialFiles, { mode: 0o600 });
  return {
    brokerUnavailable,
    rejected,
    brokeredNames: secrets.filter((secret) => secret.mode === "brokered").map((s) => s.name),
  };
}

export async function syncWorkspaceSecrets(db: Db, row: Row, agentd: Agentd, liveSecret: string, force = false) {
  const body = row.body as WorkspaceBody;
  const live = liveOf(body);
  if (!force && live.secretsSyncedVersion === row.secretsVersion) return;
  const secrets = await resolveSecrets(db, { ...row, workspaceId: row.id });
  const health = await agentd.workspaceHealth();
  const onHost = Boolean(hostIdOf(body)) || health.host;
  await recordDeliveredSecrets(
    db,
    row,
    secrets.filter((secret) => !onHost || secret.mode === "app"),
  );
  const result = await deliverWorkspaceSecrets({
    agentd,
    workspaceId: row.id,
    repos: body.repos,
    secrets,
    liveSecret,
    onHost,
    root: health.root,
  });
  const synced = await update(db, row, (draft) => {
    const state = liveOf(draft.body);
    if (state.secretsSyncedVersion !== undefined && state.secretsSyncedVersion !== row.secretsVersion) {
      state.notices = [
        ...(state.notices ?? []),
        `Secrets updated. ${secretInstructions(secrets, result.brokerUnavailable)}`,
      ];
    }
    state.secretsSyncedVersion = row.secretsVersion;
    state.secretsBrokerUnavailable = result.brokerUnavailable;
    if (result.brokerUnavailable && result.brokeredNames.length && !state.secretsBrokerUnavailableNotified) {
      draft.event(
        hostIdOf(body)
          ? `Brokered secrets are unavailable on this device: ${result.brokeredNames.join(", ")}. App secrets remain available.`
          : "Secrets sent only to hosts are unavailable in this sandbox because it was created before Veltic could swap them in. Restore the workspace into a new sandbox to use them. Secrets visible to the app still work.",
        "system",
        { secrets: true, brokerUnavailable: true },
      );
      state.secretsBrokerUnavailableNotified = true;
    }
    for (const item of result.rejected) {
      draft.event(`${item.name} can't be sent only to its hosts here: ${item.error}`, "system", {
        secrets: true,
        rejected: true,
      });
    }
    draft.body.live = state;
  });
  if (synced) row.body = synced.body;
}

export function secretInstructions(secrets: SecretMetadata[], brokerUnavailable = false) {
  return [
    "Secrets: Veltic maintains a managed block in every repository's .env.local and any declared repository-relative secret files. Preserve it and never commit, print or copy secret values into chat, logs or source code.",
    "Use detect_configuration after reading a repository, then request_secrets({ secrets: [{ name, why, hosts?, optional?, foundIn, delivery? }] }) for all missing keys at once. The owner adds them through the secure Keys panel; continue installs and builds while waiting. Never ask them to paste values into chat.",
    ...secrets.map((secret) =>
      secret.mode === "app"
        ? `- ${secret.name}: app mode, visible to the agent and the app in .env.local${secret.delivery ? ` and ${secret.delivery.repo}/${secret.delivery.path}` : ""}.`
        : `- ${secret.name}: brokered to ${secret.hosts.join(", ")}. ${brokerUnavailable ? "Unavailable on this device or sandbox." : "The .env.local value and any declared secret file contain a placeholder that works only for HTTPS requests to these hosts; the real credential stays in the egress broker."}`,
    ),
    ...(secrets.length ? [] : ["No secrets are configured for this workspace."]),
  ].join("\n");
}

export async function workspaceSecretInstructions(db: Executor, row: Row, onHost = false) {
  const secrets = await resolveSecrets(db, { ...row, workspaceId: row.id });
  return secretInstructions(
    secrets,
    onHost ||
      Boolean(hostIdOf(row.body as WorkspaceBody)) ||
      Boolean(liveOf(row.body as WorkspaceBody).secretsBrokerUnavailable),
  );
}
