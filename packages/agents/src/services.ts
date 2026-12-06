import { effectiveAppSetup } from "@veltic/gitsvc";
import {
  notFound,
  staleRevision,
  VelticError,
  type ContractInput,
  type contracts,
  type Workspace,
} from "@veltic/shared";
import { appProcessName, liveOf, registerApp } from "./live/common.ts";
import { isLive, liveProcess } from "./live/messages.ts";
import { own, projectRepos, type Ctx } from "./store.ts";

type StartServiceInput = Omit<ContractInput<typeof contracts.startService>, "idempotencyKey">;

export async function startService({ db, ...ctx }: Ctx, input: StartServiceInput): Promise<Workspace> {
  const draft = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (draft.status === "stopped" || draft.body.live?.stopPending)
    throw new VelticError("BAD_REQUEST", "Start the workspace first. Its compute is stopped or stopping.");
  const repos = await projectRepos(db, ctx.accountId, draft.row.projectId, draft.body.repos);
  const repo = repos.find((candidate) => candidate.id === input.repoId);
  if (!repo) throw notFound("Repository");
  const setup = await effectiveAppSetup(db, ctx, repo.id);
  if (input.expectedSetupRevision !== undefined && setup.revision !== input.expectedSetupRevision)
    throw staleRevision("Your app setup");
  const configured = setup.processes.find((process) => process.name === input.processName);
  if (!configured) throw new VelticError("BAD_REQUEST", "This app service is not declared in your repository setup.");
  const name = appProcessName(repo.slug, configured.name);
  const terminalId = `app-${name}`;
  const live = liveOf(draft.body);
  const collision =
    draft.body.terminals.some((terminal) => terminal.port === configured.port && terminal.id !== terminalId) ||
    live.processes?.some((process) => process.port === configured.port && process.name !== name);
  if (collision)
    throw new VelticError(
      "BAD_REQUEST",
      `Port ${configured.port} is assigned to another app service. Choose a different port in app setup.`,
    );
  const primary = setup.processes.find((process) => /^(web|frontend|app)$/.test(process.name)) ?? setup.processes[0];
  const previous = draft.terminal(terminalId);
  registerApp(draft, live, {
    name,
    displayName: configured.name,
    repo: repo.slug,
    command: configured.command,
    cwd: configured.cwd === "." ? repo.slug : `${repo.slug}/${configured.cwd}`,
    port: configured.port,
    service: configured === primary ? "web" : "api",
    status: isLive(draft) ? "stopped" : "running",
    recommended: previous?.recommended,
  });
  draft.body.live = live;
  if (isLive(draft)) {
    draft.terminal(terminalId)!.status = "starting";
    liveProcess(draft, terminalId, "start");
  }
  draft.event(`${isLive(draft) ? "Starting" : "Started"} ${repo.slug} · ${configured.name}.`, "system");
  return draft.commit(db);
}
