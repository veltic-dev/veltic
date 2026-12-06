import { createHash } from "node:crypto";
import type { Db } from "@veltic/db";
import { hasAndroidSdk, type Agentd, type WorkspaceHealth } from "@veltic/sandbox";
import type { WorkspaceAppProcess as AppProcess, LiveState, Terminal, WorkspaceBody } from "@veltic/shared";
import { forEngine, type Draft, type Row } from "../store.ts";

/* Helpers the live runner and the pi harness share: locked engine writes, terminal lines,
   working files and app processes. */
export const TERMINAL_LINES = 300;
export const liveOf = (body: WorkspaceBody): LiveState => body.live ?? { turn: "idle", steps: 0 };

export type WorkspaceEnvironment = Pick<
  WorkspaceHealth,
  "root" | "agentdDir" | "os" | "arch" | "host" | "apple" | "android"
>;
export const CONTAINER_WORKSPACE: WorkspaceEnvironment = {
  root: "/workspace",
  agentdDir: "/opt/veltic",
  os: "linux",
  arch: "x64",
  host: false,
  apple: null,
  android: null,
};
export const hasXcode = (workspace: WorkspaceEnvironment) => workspace.os === "darwin" && !!workspace.apple?.xcode;
/* android: an Android SDK with an emulator image on this host. */
export const hasAndroid = (workspace: WorkspaceEnvironment) => hasAndroidSdk(workspace);
export const relativePath = (value: string, root = CONTAINER_WORKSPACE.root) => {
  const base = root.replace(/\/$/, "");
  if (value === base) return ".";
  return value.startsWith(`${base}/`) ? value.slice(base.length + 1) : value;
};

/* Applies a change to the workspace under its lock. Engine writes don't bump the revision. */
export async function update(db: Db, row: Pick<Row, "id" | "accountId">, change: (d: Draft) => void | Promise<void>) {
  return db.transaction(async (tx) => {
    const d = await forEngine(tx, row.accountId, row.id);
    if (!d) return null;
    await change(d);
    await d.commit(tx, { bump: false });
    return d;
  });
}
export const agentTerminal = (d: Draft) => d.terminal("agent");
export const pushLines = (t: Terminal | undefined, lines: string[]) => {
  if (!t) return;
  t.lines.push(...lines);
  if (t.lines.length > TERMINAL_LINES) t.lines.splice(0, t.lines.length - TERMINAL_LINES);
};

export type Base = Record<string, Record<string, string>>;
const observations = new WeakMap<
  Base,
  {
    baseSha: Record<string, string>;
    deleted: Record<string, string[]>;
    warnings: NonNullable<WorkspaceBody["fileWarnings"]>;
    metadata: NonNullable<WorkspaceBody["fileManifest"]>;
  }
>();
/* Only working changes cross into the control plane; published files stay in Git. */
export async function workingFiles(agentd: Agentd, base: Base, repos: string[]) {
  const out: Base = {};
  const observed = {
    baseSha: {} as Record<string, string>,
    deleted: {} as Record<string, string[]>,
    warnings: [] as NonNullable<WorkspaceBody["fileWarnings"]>,
    metadata: {} as NonNullable<WorkspaceBody["fileManifest"]>,
  };
  for (const repo of repos) {
    const changes = await agentd.changes(repo);
    out[repo] = { ...changes.changed };
    observed.metadata[repo] = changes.metadata ?? {};
    observed.deleted[repo] = changes.deleted;
    if (changes.baseSha) observed.baseSha[repo] = changes.baseSha;
    observed.warnings.push(...(changes.warnings ?? []).map((warning) => ({ repo, ...warning })));
  }
  observations.set(out, observed);
  return out;
}
export function applyFiles(d: Draft, files: Base) {
  const observed = observations.get(files);
  if (observed) {
    d.body.fileWarnings = observed.warnings;
    d.body.deletedFiles = observed.deleted;
    for (const [repo, sha] of Object.entries(observed.baseSha)) {
      const seen = (d.body.gitBaseSha ??= {});
      if ((seen[repo] ?? d.body.baseSha?.[repo]) !== sha) (d.body.baseSha ??= {})[repo] = sha;
      seen[repo] = sha;
    }
  }
  for (const [repo, map] of Object.entries(files)) {
    const before = d.body.files[repo] ?? {};
    const previousManifest = d.body.fileManifest?.[repo] ?? {};
    d.body.files[repo] = map;
    if (d.body.fileManifest?.[repo])
      d.body.fileManifest[repo] = Object.fromEntries(
        Object.entries(d.body.fileManifest[repo]!).filter(([, file]) => !file.changed),
      );
    if (observed?.metadata[repo])
      (d.body.fileManifest ??= {})[repo] = {
        ...d.body.fileManifest?.[repo],
        ...Object.fromEntries(
          Object.entries(observed.metadata[repo]!).map(([path, file]) => [
            path,
            previousManifest[path]?.hash === file.hash && previousManifest[path]?.storage === "git"
              ? previousManifest[path]!
              : file,
          ]),
        ),
      };
    const order = (d.body.fileOrder ??= {})[repo] ?? Object.keys(before);
    d.body.fileOrder[repo] = [...order.filter((f) => f in map), ...Object.keys(map).filter((f) => !order.includes(f))];
  }
}
/* One app per port: a new app on a port replaces whatever Veltic ran there, its terminal
   included, so the preview always follows the process that serves that port. Returns the
   replaced processes' names, which the caller stops in the sandbox. */
export function replacedBy(state: LiveState, app: Pick<AppProcess, "name" | "port">) {
  return (state.processes ?? []).filter((p) => p.name !== app.name && p.port === app.port).map((p) => p.name);
}
/* What went wrong, for the owner: a database error's own reason rather than drizzle's dump of
   the whole query and its parameters. */
export function reason(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? error.cause.message : "";
  const message = error.message.startsWith("Failed query:") && cause ? `saving failed: ${cause}` : error.message;
  return message.length > 300 ? `${message.slice(0, 300).toWellFormed()}…` : message;
}

export function registerApp(d: Draft, state: LiveState, app: AppProcess) {
  const repo = app.repo ?? app.cwd.split("/")[0] ?? "";
  if (app.recommended) for (const process of state.processes ?? []) process.recommended = false;
  if (app.recommended) for (const terminal of d.body.terminals) terminal.recommended = false;
  const replaced = replacedBy(state, app);
  state.processes = [
    ...(state.processes ?? []).filter((p) => p.name !== app.name && p.port !== app.port),
    {
      name: app.name,
      displayName: app.displayName,
      repo,
      recommended: app.recommended ?? false,
      status: app.status ?? "running",
      command: app.command,
      cwd: app.cwd,
      port: app.port,
      service: app.service,
      restartPolicy: app.restartPolicy,
      seq: 0,
    },
  ];
  const id = `app-${app.name}`;
  const previous = d.terminal(id) ?? d.body.terminals.find((t) => replaced.some((name) => t.id === `app-${name}`));
  const terminal: Terminal = {
    id,
    name: app.displayName ?? app.name,
    recommended: app.recommended ?? false,
    repo,
    command: app.command,
    status: app.status ?? "running",
    port: app.port,
    service: app.service,
    lines: [...(previous?.lines ?? []).slice(-40), `$ ${app.command}`],
  };
  const gone = new Set([id, ...replaced.map((name) => `app-${name}`)]);
  const at = d.body.terminals.findIndex((t) => gone.has(t.id));
  const rest = d.body.terminals.filter((t) => !gone.has(t.id));
  rest.splice(at < 0 ? rest.length : Math.min(at, rest.length), 0, terminal);
  d.body.terminals = rest;
  return replaced;
}

export type { WorkspaceAppProcess as AppProcess } from "@veltic/shared";

export function appProcessName(repo: string, name: string) {
  const slug = (text: string) => text.replace(/[^a-z0-9-]/gi, "-").toLowerCase();
  const repository = slug(repo);
  const prefix = `${repository.length <= 32 ? repository : `${repository.slice(0, 23)}-${createHash("sha256").update(repo).digest("hex").slice(0, 8)}`}-`;
  const service = slug(name) || "site";
  const full = service.startsWith(prefix) ? service : `${prefix}${service}`;
  return full.length <= 76
    ? full
    : `${full.slice(0, 63)}-${createHash("sha256").update(full).digest("hex").slice(0, 12)}`;
}
