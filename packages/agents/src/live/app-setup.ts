import { requireOwnWorkspace, schema, type Db } from "@veltic/db";
import { assertSecretFreeAppSetup, effectiveAppSetup, saveStartupCommands } from "@veltic/gitsvc";
import { Agentd } from "@veltic/sandbox";
import { savedAppSetup, type SavedAppSetup, type WorkspaceBody } from "@veltic/shared";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { and, eq, inArray } from "drizzle-orm";
import type { Row } from "../store.ts";
import { redactWorkspaceData } from "../redaction.ts";
import { liveOf, registerApp, update } from "./common.ts";
import { ensureAppSetupChecks } from "./app-checks.ts";
import { workingFileContent } from "../file-store.ts";
import { mapRepositories } from "./repository-map.ts";
import path from "node:path";

const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
async function setups(db: Db, row: Row) {
  const repos = await db
    .select()
    .from(schema.repositories)
    .where(
      and(
        eq(schema.repositories.accountId, row.accountId),
        eq(schema.repositories.projectId, row.projectId),
        inArray(schema.repositories.slug, (row.body as WorkspaceBody).repos ?? []),
      ),
    );
  return Promise.all(
    repos.map(async (repo) => ({
      repo,
      setup: await effectiveAppSetup(db, { accountId: row.accountId, userId: row.ownerUserId }, repo.id),
    })),
  );
}
export async function appSetupInstructions(db: Db, row: Row) {
  const configs = await setups(db, row);
  const body = row.body as WorkspaceBody;
  const mapped = mapRepositories(
    await Promise.all(
      configs.map(async ({ repo, setup }) => {
        const paths = [
          ...new Set([
            ...Object.keys((repo.files ?? {}) as Record<string, string>),
            ...Object.keys(body.fileManifest?.[repo.slug] ?? {}),
          ]),
        ];
        const readable = paths
          .filter((file) =>
            /(?:^|\/)(?:package\.json|pnpm-workspace\.yaml|turbo\.json|README[^/]*|brief\.md|DECISIONS\.md|Dockerfile|(?:docker-)?compose\.[^/]+|\.env\.example|\.dev\.vars\.example|(?:next|vite|nuxt)[^/]*config\.[^/]+|(?:server|api|client)\.[cm]?[jt]s)$/.test(
              file,
            ),
          )
          .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
          .slice(0, 32);
        const files: Record<string, string> = Object.fromEntries(
          paths.filter((file) => /\.html?$|\.tf$|(?:^|\/)docs?\//i.test(file)).map((file) => [file, ""]),
        );
        await Promise.all(
          readable.map(async (file) => {
            const cached =
              body.files?.[repo.slug]?.[file] ??
              (body.fileManifest?.[repo.slug]?.[file]?.changed
                ? undefined
                : (repo.files as Record<string, string>)[file]);
            const content = cached ?? (await workingFileContent(db, row, body, repo.slug, file));
            if (content !== null) files[file] = content.slice(0, 200_000);
          }),
        );
        return { slug: repo.slug, files, setup };
      }),
    ),
  );
  return redactWorkspaceData(
    db,
    row,
    `Repository map (detected hints; verify while mapping the first plan step):\n${JSON.stringify(mapped)}\nRepository app setup (commands, never secret values):\n${configs.map(({ repo, setup }) => `${repo.slug}: ${JSON.stringify(savedAppSetup.parse(setup))}`).join("\n")}\nUse the declared directories and ports. Static directories can run with serve_static without installing a server. Give each repository a preview when it can show something. After successfully starting and checking the app, call save_app_setup with repository (slug), installCommand, processes (name, command, cwd relative to the repository, port, readinessPath), envFile and at least one meaningful check. For Node apps use the existing test, typecheck, lint or build scripts. For a static site, check that its entry file exists and contains the expected title. Never use a no-op or a success message as a check. This saves only your private setup; only a person can share defaults or choose required checks.`,
  );
}
export async function saveAgentAppSetup(db: Db, row: Row, agentd: Pick<Agentd, "exec" | "processes">, raw: unknown) {
  const input = (raw ?? {}) as { repository?: unknown };
  let config = savedAppSetup.parse(raw);
  const available = await setups(db, row);
  const chosen = available.find(({ repo }) => repo.slug === input.repository || repo.id === input.repository);
  if (!chosen) throw new Error("Select a repository in this workspace.");
  if (!config.processes.length) throw new Error("Declare at least one successfully started app process.");
  await assertSecretFreeAppSetup(db, { ...row, workspaceId: row.id }, config);
  config = savedAppSetup.parse(await ensureAppSetupChecks(agentd, chosen.repo.slug, config));
  await assertSecretFreeAppSetup(db, { ...row, workspaceId: row.id }, config);
  const running = await agentd.processes();
  for (const process of config.processes) {
    if (
      !running.some(
        (p) =>
          p.status === "running" &&
          p.port === process.port &&
          p.command === process.command &&
          (path.posix.normalize(p.cwd).endsWith(`/${path.posix.normalize(`${chosen.repo.slug}/${process.cwd}`)}`) ||
            p.cwd === path.posix.normalize(`${chosen.repo.slug}/${process.cwd}`)),
      )
    )
      throw new Error(`Start ${process.name} with the declared command, directory and port before saving.`);
    const ready = await agentd.exec(
      `curl --fail --silent --max-time 15 ${quote(`http://127.0.0.1:${process.port}${process.readinessPath}`)} >/dev/null`,
      { timeoutMs: 20_000 },
    );
    if (ready.code !== 0 || ready.timedOut)
      throw new Error(`${process.name} is not ready at its declared readiness path.`);
  }
  return db.transaction(async (tx) => {
    const current = await requireOwnWorkspace(tx, { accountId: row.accountId, userId: row.ownerUserId }, row.id, {
      lock: true,
    });
    if ((current.body as WorkspaceBody).workMode && (current.body as WorkspaceBody).workMode !== "build")
      throw new Error("Switch to Build mode before saving app setup.");
    const setup = await effectiveAppSetup(tx, { accountId: row.accountId, userId: row.ownerUserId }, chosen.repo.id);
    if (setup.source === "private" && JSON.stringify(savedAppSetup.parse(setup)) === JSON.stringify(config))
      return "The working app setup is already saved privately.";
    await saveStartupCommands(
      { db: tx, accountId: row.accountId, userId: row.ownerUserId },
      { repoId: chosen.repo.id, expectedRevision: chosen.setup.revision, ...config },
    );
    return "Saved the working app setup privately for later workspaces.";
  });
}
export async function startConfiguredApps(
  db: Db,
  row: Row,
  agentd: Pick<Agentd, "processes" | "exec" | "startProcess" | "stopProcess">,
) {
  const configs = (await setups(db, row)).filter((config) => config.setup.source !== "detected");
  const running = await agentd.processes();
  const ports = new Set<number>();
  for (const { setup } of configs)
    for (const process of setup.processes) {
      if (ports.has(process.port))
        throw new Error(
          `Multiple repository setups declare port ${process.port}. Choose distinct ports before starting apps.`,
        );
      ports.add(process.port);
    }
  const results = await Promise.allSettled(
    configs.map(async ({ repo, setup }) => {
      await installConfiguredRepo(agentd, repo, setup);
      const declared: Array<
        SavedAppSetup["processes"][number] & { repo: string; displayName: string; service: "web" | "api" }
      > = [];
      const primary = setup.processes.find((p) => /^(web|frontend|app)$/.test(p.name)) ?? setup.processes[0];
      for (const process of setup.processes) {
        const app = {
          ...process,
          name: `${repo.slug}-${process.name}`,
          displayName: process.name,
          repo: repo.slug,
          cwd: process.cwd === "." ? repo.slug : `${repo.slug}/${process.cwd}`,
          service: process === primary ? ("web" as const) : ("api" as const),
        };
        const existing = running.find((p) => p.status === "running" && p.port === process.port);
        const cwd = existing && path.posix.normalize(existing.cwd);
        const sameDirectory = cwd === app.cwd || cwd?.endsWith(`/${app.cwd}`);
        const sameProcess = existing?.name === app.name && existing.command === process.command && sameDirectory;
        if (existing && !sameProcess) {
          const repoDirectory = sameDirectory || existing.name === app.name;
          if (!repoDirectory)
            throw new Error(
              `Port ${process.port} is already used by another repository. Update app setup before starting ${process.name}.`,
            );
          await agentd.stopProcess(existing.name);
        }
        if (!sameProcess) await agentd.startProcess(app);
        declared.push(app);
      }
      await update(db, row, (draft) => {
        const live = liveOf(draft.body);
        for (const app of declared) registerApp(draft, live, app);
        draft.body.live = live;
      });
      for (const app of declared) {
        const ready = await agentd.exec(
          `curl --fail --silent --retry 30 --retry-connrefused --retry-delay 1 --max-time 5 ${quote(`http://localhost:${app.port}${app.readinessPath}`)} >/dev/null`,
          { timeoutMs: 90_000 },
        );
        if (ready.code !== 0 || ready.timedOut) {
          await update(db, row, (draft) => {
            const terminal = draft.body.terminals.find((t) => t.port === app.port);
            if (terminal) terminal.status = "stopped";
            const process = draft.body.live?.processes?.find((p) => p.name === app.name);
            if (process) process.status = "stopped";
            draft.event(
              `${app.name} did not become ready on port ${app.port}. Check its logs and app setup.`,
              "system",
            );
          });
          throw new Error(`${app.name} did not become ready on port ${app.port}.`);
        }
      }
      return declared.map((process) => `${process.name}:${process.port}`);
    }),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
  return results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
}

/* Installs are supervised background processes, so independent repositories make progress
   together and a control-plane restart can reattach to an install already running. */
async function installConfiguredRepo(
  agentd: Pick<Agentd, "processes" | "startProcess" | "stopProcess">,
  repo: { id: string; slug: string },
  setup: SavedAppSetup,
) {
  if (!setup.installCommand || !setup.processes.length) return;
  const marker = `../.veltic/app-setup/${repo.id}.install`;
  const hash = `const fs=require("node:fs");const hash=require("node:crypto").createHash("sha256").update(process.argv[1]);for(const file of ["package.json","pnpm-lock.yaml","package-lock.json","npm-shrinkwrap.json","yarn.lock","pnpm-workspace.yaml"])if(fs.existsSync(file))hash.update(fs.readFileSync(file));process.stdout.write(hash.digest("hex"));`;
  const command = `export CI=1; veltic_setup_hash=$(node -e ${quote(hash)} ${quote(setup.installCommand)}) && if [ "$(cat ${quote(marker)} 2>/dev/null)" != "$veltic_setup_hash" ] || { [ ! -d node_modules ] && [ ! -f .pnp.cjs ]; }; then { ${setup.installCommand}\n} && mkdir -p ../.veltic/app-setup && printf '%s' "$veltic_setup_hash" > ${quote(marker)}; fi`;
  const name = `veltic-install-${repo.id}`;
  const running = (await agentd.processes()).find((process) => process.name === name && process.status === "running");
  if (running && running.command !== command) {
    await agentd.stopProcess(name);
  }
  let process =
    running?.command === command
      ? running
      : await agentd.startProcess({ name, command, cwd: repo.slug, restartPolicy: "never" });
  const timeoutAt = process.startedAt + setup.installTimeoutSeconds * 1000;
  while (process.status === "running" || process.status === "stopping") {
    if (Date.now() >= timeoutAt) {
      await agentd.stopProcess(name);
      throw new Error(`${repo.slug}: configured dependency install timed out.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    const current = (await agentd.processes()).find((candidate) => candidate.name === name);
    if (!current) throw new Error(`${repo.slug}: configured dependency install is no longer available.`);
    process = current;
  }
  if (process.exitCode !== 0)
    throw new Error(
      `${repo.slug}: configured dependency install failed. Inspect the workspace output before starting apps.`,
    );
}
export function appSetupTools(db: Db, row: Row, agentd: Agentd): ToolDefinition[] {
  return [
    {
      name: "save_app_setup",
      label: "Save working app setup",
      description:
        "After successfully starting the app, save its install command, named processes, ports, readiness paths, env filename and at least one meaningful check for later agents. Use existing test/typecheck/lint/build scripts or a static entry file and expected title check. Saves privately; contains no secrets.",
      parameters: Type.Object({
        repository: Type.String(),
        installCommand: Type.String(),
        envFile: Type.Optional(Type.String()),
        processes: Type.Array(
          Type.Object({
            name: Type.String(),
            command: Type.String(),
            cwd: Type.String(),
            port: Type.Number(),
            readinessPath: Type.Optional(Type.String()),
          }),
        ),
        checks: Type.Array(Type.String()),
        installTimeoutSeconds: Type.Optional(Type.Number()),
        checkTimeoutSeconds: Type.Optional(Type.Number()),
      }),
      execute: async (_id, input) => ({
        content: [{ type: "text" as const, text: await saveAgentAppSetup(db, row, agentd, input) }],
        details: undefined,
      }),
    },
  ];
}
