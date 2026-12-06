import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  savedAppSetup,
  type StartupCommands,
  SETUP_PROFILES,
  RUBRIC_CHECK_ID,
  setupProfileId,
  type AppSetup,
  type SetupProfileId,
} from "@veltic/shared";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { Field, StatePill } from "../../lib/ui.tsx";
import { reason, stale, useAppSetup, useRepo, useRepos, useSetupCache } from "./data.ts";
import { NAME_PATTERN } from "./new-repo.tsx";
import type { RepoActions } from "./open.tsx";
import { useAddSecret } from "../secrets/open.tsx";
import { useSecrets } from "../secrets/data.ts";

/* Reuse the app setup dialog for real commands and explicit project defaults in live mode.
   Mock mode retains the setup examples and deterministic sample recovery steps. */
const BUILD_LOG = 'ERR_PNPM_NO_SCRIPT: Missing script "build"\nExpected: pnpm build';

type Step = "secret" | "database" | "build";
type Change =
  | { kind: "example"; profile: SetupProfileId }
  | ({ kind: "commands" } & StartupCommands)
  | { kind: "step"; step: Step }
  | { kind: "check" };

function useSetupChange(repoId: string) {
  const notify = useNotify();
  const save = useSetupCache();
  const queryClient = useQueryClient();
  const active = useIsMutating({ mutationKey: ["repos.appSetup", repoId] });
  const mutation = useMutation({
    mutationKey: ["repos.appSetup", repoId],
    mutationFn: ({ setup, change }: { setup: AppSetup; change: Change }) => {
      const base = { repoId, expectedRevision: setup.revision, idempotencyKey: idempotencyKey() };
      if (change.kind === "example")
        return trpcClient.repos.chooseSetupExample.mutate({ ...base, profile: change.profile });
      if (change.kind === "commands") return trpcClient.repos.saveStartupCommands.mutate({ ...base, ...change });
      if (change.kind === "step") return trpcClient.repos.resolveSetupStep.mutate({ ...base, step: change.step });
      return trpcClient.repos.runSetupChecks.mutate(base);
    },
    onSuccess: (setup, { change }) => {
      save(setup);
      if (change.kind === "commands")
        notify(
          setup.live
            ? "App setup saved. New workspaces and later agents will use it."
            : "Startup commands saved. Retry setup to verify them.",
        );
      if (change.kind === "check" && setup.stage === "configured")
        notify("Complete the missing setup steps, then retry.");
    },
    onError: (error) => {
      if (stale(error)) void queryClient.invalidateQueries({ queryKey: trpc.repos.appSetup.queryKey({ repoId }) });
      notify(
        stale(error)
          ? "Your app setup changed in another tab. It now shows the latest."
          : reason(error, "That didn’t work. Try again."),
        { tone: "warn" },
      );
    },
  });
  return { ...mutation, isPending: mutation.isPending || active > 0 };
}

export function SetupBody({ repoId, focusChecks }: { repoId: string; focusChecks?: boolean }) {
  const repo = useRepo(repoId).data;
  const setup = useAppSetup(repoId).data;
  const change = useSetupChange(repoId);
  const addSecret = useAddSecret();
  const secrets = useSecrets(repo?.projectId).data;
  if (!repo || !setup) return null;
  const run = (c: Change) => !change.isPending && change.mutate({ setup, change: c });
  if (setup.live)
    return (
      <LiveSetupBody key={setup.revision} repoId={repoId} setup={setup} name={repo.name} focusChecks={focusChecks} />
    );
  const profile = SETUP_PROFILES[setup.profile];
  const ready = setup.stage === "ready";
  const checking = setup.stage === "checking";
  const failed = setup.stage === "failed";
  const secretReady =
    !profile.needsSecret ||
    setup.secret ||
    secrets?.some((secret) => secret.name === "MAIL_API_KEY" && secret.effective);
  const dbReady = !profile.needsDatabase || setup.database;
  const examples = (
    <form
      id="env-profile-form"
      key={`profile-${setup.revision}`}
      onSubmit={(e) => {
        e.preventDefault();
        const chosen = setupProfileId.safeParse(new FormData(e.currentTarget).get("profile"));
        if (chosen.success) run({ kind: "example", profile: chosen.data });
      }}
    >
      <Field label="Setup example">
        <select name="profile" defaultValue={setup.profile}>
          {setupProfileId.options.map((id) => (
            <option key={id} value={id}>
              {SETUP_PROFILES[id].name}
            </option>
          ))}
        </select>
      </Field>
      <button className="button small" type="submit" disabled={change.isPending}>
        Inspect setup
      </button>
    </form>
  );
  return (
    <>
      <div className="env-dialog-context">
        <strong>{repo.name}</strong>
        <StatePill
          status={ready ? "running" : setup.enabled ? "waiting" : "detected"}
          label={ready ? "Ready" : setup.enabled ? "Setup in progress" : "Detected"}
        />
      </div>
      {setup.enabled ? (
        <details className="env-details">
          <summary>Try another setup example</summary>
          {examples}
        </details>
      ) : (
        examples
      )}
      <div className="env-service-list">
        <div>
          <span>
            <Icon name="globe" size={14} />
            Frontend
          </span>
          <code>{setup.web} · :3000</code>
        </div>
        {setup.api && (
          <>
            <div>
              <span>
                <Icon name="terminal" size={14} />
                API
              </span>
              <code>{setup.api} · :4000</code>
            </div>
            <div>
              <span>
                <Icon name="database" size={14} />
                Postgres
              </span>
              <span>Private app data</span>
            </div>
          </>
        )}
      </div>
      <details className="env-details">
        <summary>Startup commands</summary>
        <form
          id="env-command-form"
          key={`commands-${setup.revision}`}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            run({
              kind: "commands",
              web: String(data.get("web") ?? "").trim(),
              api: String(data.get("api") ?? "").trim(),
            });
          }}
        >
          <Field label="Frontend command">
            <input name="web" defaultValue={setup.web} required maxLength={140} />
          </Field>
          <Field label="API command">
            <input
              name="api"
              defaultValue={setup.api}
              maxLength={140}
              placeholder="Leave empty for a frontend-only app"
            />
          </Field>
          <p className="meta">Commands are saved as demo configuration; nothing executes on your machine.</p>
          <button className="button small" type="submit" disabled={change.isPending}>
            Save commands
          </button>
        </form>
      </details>
      {setup.enabled ? (
        <ol className="env-steps" aria-label="Setup checks">
          <li>
            <span>
              <Icon name="checkCircle" size={15} />
              Dependencies detected
            </span>
            <small>{profile.stack}</small>
          </li>
          <li className={secretReady ? "" : "env-attention"}>
            <span>
              <Icon name={secretReady ? "checkCircle" : "alert"} size={15} />
              {secretReady ? "Configuration ready" : "Missing MAIL_API_KEY"}
            </span>
            {secretReady ? (
              <small>Sample configuration only</small>
            ) : (
              <>
                <small>Mail delivery uses a demo value. No real credentials are needed.</small>
                <button
                  type="button"
                  className="button small"
                  disabled={change.isPending}
                  onClick={() => run({ kind: "step", step: "secret" })}
                >
                  Use sample value
                </button>
                <button
                  type="button"
                  className="button small"
                  onClick={() => addSecret({ projectId: repo.projectId, initialName: "MAIL_API_KEY" })}
                >
                  Add MAIL_API_KEY
                </button>
              </>
            )}
          </li>
          {profile.needsDatabase && (
            <li className={dbReady ? "" : "env-attention"}>
              <span>
                <Icon name={dbReady ? "checkCircle" : "database"} size={15} />
                {dbReady ? "Database prepared" : "Database needs setup"}
              </span>
              <small>
                {dbReady
                  ? "3 sample records · durable app data"
                  : "Create tables and seed sample records in this private demo."}
              </small>
              {!dbReady && (
                <button
                  type="button"
                  className="button small"
                  disabled={change.isPending}
                  onClick={() => run({ kind: "step", step: "database" })}
                >
                  Prepare demo database
                </button>
              )}
            </li>
          )}
          <li className={failed ? "env-attention" : ""}>
            <span>
              <Icon name={ready ? "checkCircle" : failed ? "alert" : "clock"} size={15} />
              {ready
                ? "Build passed · app services ready"
                : checking
                  ? "Checking build and services…"
                  : failed
                    ? "Build failed"
                    : "Build and start services"}
            </span>
            {failed ? (
              <>
                <pre className="env-log">{setup.error || BUILD_LOG}</pre>
                <button
                  type="button"
                  className="button small"
                  disabled={change.isPending}
                  onClick={() => run({ kind: "step", step: "build" })}
                >
                  Add demo build script
                </button>
              </>
            ) : (
              <small>
                {ready
                  ? "Open the app in your private workspace."
                  : setup.buildFixed
                    ? "Build script repaired. Retry to verify."
                    : "Runs after configuration and database are ready."}
              </small>
            )}
          </li>
        </ol>
      ) : (
        <p className="meta">
          Inspect a setup example to explore configuration and recovery. Existing workspaces stay as they are until you
          run setup.
        </p>
      )}
      <p className="meta env-demo-note">
        Local setup simulation. Secrets, database and build checks are sample values.
      </p>
    </>
  );
}

export function SetupFooter({ repoId, actions }: { repoId: string; actions: RepoActions }) {
  const dialog = useDialog();
  const repo = useRepo(repoId).data;
  const setup = useAppSetup(repoId).data;
  const change = useSetupChange(repoId);
  const mine = useQuery({
    ...trpc.agents.listMine.queryOptions({ projectId: repo?.projectId ?? "" }),
    enabled: Boolean(repo),
  });
  if (!repo || !setup) return null;
  const existing = mine.data?.find((a) => ((a.body as { repos?: string[] }).repos ?? []).includes(repo.slug));
  const checking = setup.stage === "checking";
  return (
    <>
      <button type="button" className="button" onClick={dialog.close}>
        Close
      </button>
      {setup.stage === "ready" || setup.live ? (
        existing ? (
          <a
            className="button primary"
            href={`/agents/${existing.id}`}
            onClick={(e) => {
              e.preventDefault();
              dialog.close();
              actions.nav.agent(existing.id);
            }}
          >
            Open app workspace
          </a>
        ) : (
          <button
            type="button"
            className="button primary"
            onClick={() =>
              actions.startAgent({
                projectId: repo.projectId,
                repoId: repo.id,
                name: `${repo.name} app`,
                prompt: "Start the configured app and help me build the next feature.",
              })
            }
          >
            Start app workspace
          </button>
        )
      ) : (
        <button
          type="button"
          className="button primary"
          disabled={checking || change.isPending}
          onClick={() => change.mutate({ setup, change: { kind: "check" } })}
        >
          {checking ? "Checking…" : setup.enabled ? "Retry setup" : "Run setup checks"}
        </button>
      )}
    </>
  );
}

export function ChooseRepoBody({ projectId, actions }: { projectId: string; actions: RepoActions }) {
  const repos = useRepos(projectId).data;
  if (!repos) return null;
  return (
    <div className="env-choice-list">
      {repos.length ? (
        repos.map((r) => (
          <button key={r.id} type="button" className="button" onClick={() => actions.setup(r.id)}>
            <span>
              {r.name}
              <small>{r.stack}</small>
            </span>
            <Icon name="arrowR" size={14} />
          </button>
        ))
      ) : (
        <p>No repositories yet. Create a starter to try the setup flow.</p>
      )}
    </div>
  );
}

export function StarterBody({ projectId, actions }: { projectId: string; actions: RepoActions }) {
  const dialog = useDialog();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationKey: ["repos.create", "starter"],
    mutationFn: (v: { name: string; profile: SetupProfileId }) =>
      trpcClient.repos.create.mutate({
        projectId,
        source: "starter",
        name: v.name,
        template: v.profile,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (repo) => {
      void queryClient.invalidateQueries({ queryKey: trpc.repos.list.queryKey({ projectId }) });
      dialog.close();
      actions.nav.repo(repo.id, { setup: true });
    },
    onError: (error) => notify(reason(error, "The starter wasn’t created. Try again."), { tone: "warn" }),
  });
  return (
    <>
      <p>A small supported project with sample source and a guided app setup.</p>
      <form
        id="env-starter-form"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          if (!create.isPending)
            create.mutate({
              name: String(data.get("name") ?? "").trim(),
              profile: data.get("profile") === "static" ? "static" : "starter",
            });
        }}
      >
        <Field label="Repository name">
          <input name="name" defaultValue="my-starter" required pattern={NAME_PATTERN} maxLength={60} />
        </Field>
        <Field label="Starter">
          <select name="profile">
            <option value="starter">React + API + Postgres</option>
            <option value="static">React frontend only</option>
          </select>
        </Field>
        <p className="meta">Local demo files. No package install or cloud service is created.</p>
      </form>
    </>
  );
}

function LiveSetupBody({
  repoId,
  setup,
  name,
  focusChecks,
}: {
  repoId: string;
  setup: AppSetup;
  name: string;
  focusChecks?: boolean;
}) {
  const checksField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusChecks) checksField.current?.focus();
  }, [focusChecks]);
  const dialog = useDialog();
  const change = useSetupChange(repoId);
  const notify = useNotify();
  const [processes, setProcesses] = useState(
    setup.processes.map((process) => ({ ...process, editKey: crypto.randomUUID() })),
  );
  const [requireAll, setRequireAll] = useState(setup.requiredChecks === null);
  const [requireRubric, setRequireRubric] = useState(setup.requiredChecks?.includes(RUBRIC_CHECK_ID) ?? false);
  const checkOptions = [
    ...new Set([
      ...(setup.installCommand ? ["dependencies"] : []),
      ...setup.checks,
      ...(setup.requiredChecks ?? []),
      RUBRIC_CHECK_ID,
    ]),
  ];
  return (
    <>
      <div className="env-dialog-context">
        <strong>{name}</strong>
        <StatePill
          status="detected"
          label={
            setup.source === "detected"
              ? "Detected proposal"
              : setup.source === "project"
                ? "Project default"
                : "Your saved setup"
          }
        />
      </div>
      <p className="meta">
        {setup.source === "detected"
          ? "Review the detected commands and ports, then save them before starting a workspace."
          : "New workspaces and later agents reuse this configuration."}
      </p>
      <form
        id="env-command-form"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const parsed = savedAppSetup.safeParse({
            installCommand: data.get("installCommand"),
            envFile: data.get("envFile"),
            installTimeoutSeconds: Number(data.get("installTimeoutSeconds")),
            checkTimeoutSeconds: Number(data.get("checkTimeoutSeconds")),
            checks: String(data.get("checks") ?? "")
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean),
            processes: processes.map((_, i) => ({
              name: data.get(`name-${i}`),
              command: data.get(`command-${i}`),
              cwd: data.get(`cwd-${i}`),
              port: Number(data.get(`port-${i}`)),
              readinessPath: data.get(`readiness-${i}`),
            })),
          });
          if (!parsed.success) {
            notify(parsed.error.issues[0]?.message ?? "Check the setup fields.", { tone: "warn" });
            return;
          }
          change.mutate({
            setup,
            change: {
              kind: "commands",
              ...parsed.data,
              ...(data.has("shareWithProject") ? { shareWithProject: true } : {}),
              expectedRepositoryRevision: setup.repositoryRevision,
              ...(setup.canManageRequiredChecks
                ? { requiredChecks: data.has("requireAll") ? null : data.getAll("requiredChecks").map(String) }
                : {}),
            },
          });
        }}
      >
        <Field label="Install command">
          <input name="installCommand" defaultValue={setup.installCommand} maxLength={1000} />
        </Field>
        {processes.map((process, i) => (
          <fieldset className="fieldset env-details" key={process.editKey}>
            <legend>App process {i + 1}</legend>
            <Field label="Process name">
              <input name={`name-${i}`} defaultValue={process.name} required maxLength={60} />
            </Field>
            <Field label="Start command">
              <input name={`command-${i}`} defaultValue={process.command} required maxLength={1000} />
            </Field>
            <Field label="Directory inside repository">
              <input name={`cwd-${i}`} defaultValue={process.cwd} required />
            </Field>
            <Field label="Port">
              <input name={`port-${i}`} type="number" min={1} max={65535} defaultValue={process.port} required />
            </Field>
            <Field label="Readiness path">
              <input name={`readiness-${i}`} defaultValue={process.readinessPath} required />
            </Field>
            <button
              type="button"
              className="button small"
              onClick={() => setProcesses(processes.filter((_, n) => n !== i))}
            >
              Remove process
            </button>
          </fieldset>
        ))}
        <button
          type="button"
          className="button small"
          disabled={processes.length >= 12}
          onClick={() =>
            setProcesses([
              ...processes,
              {
                editKey: crypto.randomUUID(),
                name: `app-${processes.length + 1}`,
                command: "",
                cwd: ".",
                port: 3000 + processes.length,
                readinessPath: "/",
              },
            ])
          }
        >
          Add process
        </button>
        <Field label="Environment filename">
          <input name="envFile" defaultValue={setup.envFile} required />
        </Field>
        {setup.configuration && (setup.configuration.secrets.length > 0 || setup.configuration.bindings.length > 0) && (
          <div className="st-group" aria-label="Detected configuration">
            <h3>Configuration this app needs</h3>
            {setup.configuration.secrets.map((key) => (
              <p className="meta" key={key.name}>
                <code>{key.name}</code> · {key.optional ? "Optional" : "Required"} · {key.why}
                {key.foundIn[0] && (
                  <>
                    {" "}
                    · Found in{" "}
                    <code>
                      {key.foundIn[0].path}:{key.foundIn[0].line}
                    </code>
                  </>
                )}
              </p>
            ))}
            {setup.configuration.bindings.map((binding) => (
              <p className="meta" key={binding.name}>
                <code>{binding.name}</code> · {binding.note}
              </p>
            ))}
          </div>
        )}
        <p className="meta" data-secret-setup-hook="repository">
          Missing secret?{" "}
          <a href="/settings/personal/secrets" onClick={dialog.close}>
            Open your Secrets
          </a>{" "}
          to manage values delivered in each repository’s .env.local. Other env filenames need your app’s own loader.
        </p>
        <Field label="Check commands, one per line">
          <textarea ref={checksField} name="checks" defaultValue={setup.checks.join("\n")} rows={4} />
        </Field>
        <Field label="Install timeout (seconds)">
          <input
            name="installTimeoutSeconds"
            type="number"
            min={1}
            max={3600}
            defaultValue={setup.installTimeoutSeconds}
          />
        </Field>
        <Field label="Timeout per check (seconds)">
          <input name="checkTimeoutSeconds" type="number" min={1} max={3600} defaultValue={setup.checkTimeoutSeconds} />
        </Field>
        {setup.canManageRequiredChecks && (
          <fieldset className="fieldset env-details">
            <legend>Required checks for merge</legend>
            <label className="check-option">
              <input
                name="requireAll"
                type="checkbox"
                checked={requireAll}
                onChange={(event) => {
                  setRequireAll(event.target.checked);
                  if (event.target.checked) setRequireRubric(false);
                }}
              />
              <span>Require all command checks (including newly added commands)</span>
            </label>
            <p className="meta">
              To choose individual commands, clear Require all command checks. Save new commands first to select them
              below. Done when is optional until selected.
            </p>
            {checkOptions.map((command) => (
              <label key={command} className="check-option">
                <input
                  name="requiredChecks"
                  type="checkbox"
                  value={command}
                  {...(command === RUBRIC_CHECK_ID
                    ? {
                        checked: requireRubric,
                        onChange: (event: ChangeEvent<HTMLInputElement>) => {
                          setRequireRubric(event.target.checked);
                          if (event.target.checked) setRequireAll(false);
                        },
                      }
                    : { defaultChecked: setup.requiredChecks === null || setup.requiredChecks.includes(command) })}
                />
                <span>{command === RUBRIC_CHECK_ID ? "Done when" : command}</span>
              </label>
            ))}
          </fieldset>
        )}
        {setup.shared && <p className="meta">A project default is available. Saving privately keeps that default.</p>}
        <label className="check-option">
          <input name="shareWithProject" type="checkbox" />
          <span>Share these commands as the project default</span>
        </label>
        <p className="meta">
          Your own setup takes precedence. Shared commands and ports contain no secrets. Review command output is
          visible to project reviewers.
        </p>
        {setup.shared && (
          <button
            type="button"
            className="button small"
            disabled={change.isPending}
            onClick={() =>
              change.mutate({
                setup,
                change: {
                  kind: "commands",
                  shareWithProject: false,
                  expectedRepositoryRevision: setup.repositoryRevision,
                },
              })
            }
          >
            Remove project default
          </button>
        )}
        <button className="button small primary" type="submit" disabled={change.isPending}>
          {change.isPending ? "Saving…" : "Save app setup"}
        </button>
      </form>
    </>
  );
}
