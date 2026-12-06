import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  exploreReference,
  SG_STACKS,
  sgAppRepoName,
  sgBrief,
  type ExploreSource,
  type Project,
  type SgStackId,
} from "@veltic/shared";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { idempotencyKey, isCode, trpc, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { shortSha } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { CommitSha } from "../../lib/ui.tsx";
import { MockupThumb } from "./first-run.tsx";

/* Explore → Build (mockups-mvp/stage.js): pick a stack, tick the published screens in scope
   and the open questions that become Decision tasks, then review the generated brief.
   Only published files are used; conversations never carry over. */
interface Wizard {
  step: 1 | 2 | 3;
  stack: SgStackId;
  screens: string[] | null;
  questions: number[] | null;
  brief: string;
  briefFor: string;
}
function createStore(initial: Wizard) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (patch: Partial<Wizard>) => {
      state = { ...state, ...patch };
      for (const l of listeners) l();
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}
type Store = ReturnType<typeof createStore>;
const useWizard = (store: Store) => useSyncExternalStore(store.subscribe, store.get);
const chosen = (w: Wizard, source: ExploreSource) => w.screens ?? source.screens.map((s) => s.file);
const asked = (w: Wizard, source: ExploreSource) => w.questions ?? source.questions.map((_, i) => i);
/* The brief is drafted when you reach it, and again only if the choices behind it changed. */
function draftBrief(w: Wizard, source: ExploreSource, project: Project): Partial<Wizard> {
  const screens = chosen(w, source);
  const questions = asked(w, source);
  const key = JSON.stringify([w.stack, screens, questions, source.repo.sha]);
  if (w.briefFor === key) return {};
  return {
    briefFor: key,
    brief: sgBrief(
      { name: project.name, brief: source.brief, description: project.description },
      source.repo,
      w.stack,
      source.screens.filter((x) => screens.includes(x.file)),
      questions.flatMap((i) => source.questions[i] ?? []),
    ),
  };
}

function Steps({ step }: { step: number }) {
  return (
    <ol className="sg-progress" aria-label="Steps">
      {["Stack", "Screens", "Brief"].map((label, i) => (
        <li key={label} aria-current={i + 1 === step ? "step" : undefined} className={i + 1 < step ? "is-done" : ""}>
          <span>{i + 1 < step ? <Icon name="check" size={11} /> : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

function WizardBody({ store, project }: { store: Store; project: Project }) {
  const w = useWizard(store);
  const queryClient = useQueryClient();
  const notify = useNotify();
  const source = useQuery(trpc.projects.exploreSource.queryOptions({ projectId: project.id }));
  const brief = useRef<HTMLTextAreaElement>(null);
  const publish = useMutation({
    mutationFn: () =>
      trpcClient.projects.publishExplore.mutate({ projectId: project.id, idempotencyKey: idempotencyKey() }),
    onSuccess: (next) => {
      queryClient.setQueryData(trpc.projects.exploreSource.queryKey({ projectId: project.id }), next);
      void queryClient.invalidateQueries({ queryKey: trpc.repos.pathKey() });
      store.set({ screens: null });
      notify(`Published to ${next.repo.name} main at ${shortSha(next.repo.sha)}.`);
    },
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  const s = source.data;
  const screens = s ? chosen(w, s) : [];
  const questions = s ? asked(w, s) : [];
  useEffect(() => {
    if (w.step === 3) brief.current?.focus({ preventScroll: true });
  }, [w.step]);
  if (source.isError)
    return (
      <div className="sg-wizard" id="sg-wizard">
        <p className="sg-lead">{source.error.message}</p>
      </div>
    );
  if (!s)
    return (
      <div className="sg-wizard" id="sg-wizard">
        <Steps step={w.step} />
        <p className="sg-lead">Reading {project.name}’s explore repository…</p>
      </div>
    );
  const others = s.shareNames;
  const mockups = s.unpublished.filter((u) => u.file.startsWith("mockups/"));
  const stack = SG_STACKS[w.stack];
  const appName = sgAppRepoName(project.name, w.stack);
  return (
    <div className="sg-wizard" id="sg-wizard">
      <Steps step={w.step} />
      {w.step === 1 && (
        <>
          <p className="sg-lead">
            {project.name} is in the Explore stage: mockups, notes and decisions in <strong>{s.repo.name}</strong>. Pick
            what to build. The explore repository stays as a read-only reference, pinned at its current revision.
          </p>
          <fieldset className="sg-stacks">
            <legend>Stack</legend>
            {(Object.keys(SG_STACKS) as SgStackId[]).map((id) => {
              const option = SG_STACKS[id];
              return (
                <label
                  key={id}
                  className={`sg-option ${w.stack === id ? "is-selected" : ""} ${option.disabled ? "is-disabled" : ""}`}
                >
                  <input
                    type="radio"
                    name="sg-stack"
                    value={id}
                    checked={w.stack === id}
                    disabled={option.disabled}
                    onChange={() => store.set({ stack: id })}
                  />
                  <span>
                    <strong>
                      {option.name}
                      {option.recommended && <span className="np-tag">Recommended</span>}
                    </strong>
                    <small>{option.copy}</small>
                    {option.stack && (
                      <small className="sg-stack-line">
                        {option.stack} · creates {sgAppRepoName(project.name, id)}
                      </small>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>
        </>
      )}
      {w.step === 2 && (
        <>
          {s.unpublished.length > 0 && (
            <section className="sg-publish" aria-label="Unpublished work">
              <div>
                <strong>
                  {mockups.length
                    ? `${mockups.length} ${mockups.length === 1 ? "mockup is" : "mockups are"} still in your workspace`
                    : "Notes are still in your workspace"}
                </strong>
                <p>
                  {s.unpublished.length} {s.unpublished.length === 1 ? "file" : "files"} from{" "}
                  {[...new Set(s.unpublished.map((u) => u.workspace))].join(", ")} haven’t been published to main. The
                  build references exact published versions, so publish them first.{" "}
                  {others.length
                    ? `Publishing makes them visible to ${others.join(" and ")}.`
                    : "You’re the only member."}
                </p>
              </div>
              <button type="button" className="button" disabled={publish.isPending} onClick={() => publish.mutate()}>
                <Icon name="upload" size={13} />
                Publish {s.unpublished.length} {s.unpublished.length === 1 ? "file" : "files"}
              </button>
            </section>
          )}
          {s.screens.length ? (
            <fieldset className="sg-screens">
              <legend>
                Screens in scope{" "}
                <span className="meta">
                  {screens.length} of {s.screens.length}
                </span>
              </legend>
              <div className="sg-screen-grid">
                {s.screens.map((x) => {
                  const on = screens.includes(x.file);
                  return (
                    <label key={x.file} className={`sg-screen ${on ? "is-selected" : ""}`}>
                      <MockupThumb html={x.html} label={x.title} />
                      <span className="sg-screen-copy">
                        <input
                          type="checkbox"
                          name="sg-screen"
                          value={x.file}
                          checked={on}
                          onChange={(e) =>
                            store.set({
                              screens: e.target.checked ? [...screens, x.file] : screens.filter((f) => f !== x.file),
                            })
                          }
                        />
                        <span>
                          <strong>{x.title}</strong>
                          <small>
                            {x.file.replace(/^mockups\//, "")} @ {x.hash}
                          </small>
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : (
            <div className="sg-empty">
              <Icon name="file" size={18} />
              <p>
                No published mockups yet.
                {s.unpublished.length
                  ? " Publish your workspace’s mockups above to choose screens."
                  : " Ask your Explore agent to mock up a screen first."}
              </p>
            </div>
          )}
          {s.questions.length > 0 && (
            <fieldset className="sg-questions">
              <legend>Open questions become Decision tasks</legend>
              {s.questions.map((q, i) => (
                <label key={q} className="check-option">
                  <input
                    type="checkbox"
                    name="sg-question"
                    value={i}
                    checked={questions.includes(i)}
                    onChange={(e) =>
                      store.set({ questions: e.target.checked ? [...questions, i] : questions.filter((n) => n !== i) })
                    }
                  />
                  <span>{q}</span>
                </label>
              ))}
            </fieldset>
          )}
          <p className="meta sg-private">
            <Icon name="lock" size={11} />
            Conversations with your Explore agents stay private. Only published files and DECISIONS.md are used.
          </p>
        </>
      )}
      {w.step === 3 && (
        <>
          <p className="sg-lead">
            Veltic writes this to <code>docs/brief.md</code> in the new repository. Every screen points at an exact
            mockup version. Edit anything before you start.
          </p>
          <label className="sg-brief">
            <span className="sr-only">Build brief</span>
            <textarea
              ref={brief}
              id="sg-brief"
              spellCheck
              aria-label="Build brief"
              value={w.brief}
              onChange={(e) => store.set({ brief: e.target.value })}
            />
          </label>
          <ul className="sg-summary">
            <li>
              <Icon name="git" size={13} />
              Creates <strong>{appName}</strong> · {stack.stack}
            </li>
            <li>
              <Icon name="board" size={13} />
              Adds{" "}
              <strong>
                {screens.length} screen {screens.length === 1 ? "task" : "tasks"}
              </strong>
              {questions.length > 0 && (
                <>
                  {" "}
                  and{" "}
                  <strong>
                    {questions.length} Decision {questions.length === 1 ? "task" : "tasks"}
                  </strong>
                </>
              )}{" "}
              to the board
            </li>
            <li>
              <Icon name="bookmark" size={13} />
              Pins <strong>{s.repo.name}</strong> at <CommitSha sha={s.repo.sha} /> as the reference
            </li>
          </ul>
        </>
      )}
    </div>
  );
}

function WizardFooter({
  store,
  project,
  onClose,
  onDone,
}: {
  store: Store;
  project: Project;
  onClose: () => void;
  onDone: (result: { project: Project; taskKeys: string[]; repo: string }) => void;
}) {
  const w = useWizard(store);
  const notify = useNotify();
  const source = useQuery(trpc.projects.exploreSource.queryOptions({ projectId: project.id }));
  const s = source.data;
  const screens = s ? chosen(w, s) : [];
  const convert = useMutation({
    mutationFn: () =>
      trpcClient.projects.startBuilding.mutate({
        projectId: project.id,
        stack: w.stack,
        screens,
        questions: s ? asked(w, s) : [],
        brief: w.brief,
        expectedRevision: s?.revision ?? project.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (result) =>
      onDone({ project: result.project, taskKeys: result.taskKeys, repo: sgAppRepoName(project.name, w.stack) }),
    onError: (error) =>
      notify(
        isCode(error, "PRECONDITION_FAILED")
          ? "This project changed since you opened it. Refresh and try again."
          : error.message,
        { tone: "warn" },
      ),
  });
  if (w.step === 1)
    return (
      <>
        <button className="button" onClick={onClose}>
          Cancel
        </button>
        <button className="button primary" disabled={!s} onClick={() => store.set({ step: 2 })}>
          Choose screens
        </button>
      </>
    );
  if (w.step === 2)
    return (
      <>
        <button className="button" onClick={() => store.set({ step: 1 })}>
          Back
        </button>
        <button
          className="button primary"
          disabled={!screens.length || !s?.screens.length}
          onClick={() =>
            screens.length && s
              ? store.set({ step: 3, ...draftBrief(w, s, project) })
              : notify("Choose at least one screen.")
          }
        >
          Review the brief
        </button>
      </>
    );
  return (
    <>
      <button className="button" onClick={() => store.set({ step: 2 })}>
        Back
      </button>
      <button className="button primary" disabled={convert.isPending} onClick={() => convert.mutate()}>
        <Icon name="rocket" size={13} />
        Start building
      </button>
    </>
  );
}

/* Opens the wizard for an Explore project. Other areas call it from the board header. */
export function useStartBuildingDialog() {
  const dialog = useDialog();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const projects = useProjects();
  return (projectId: string) => {
    const project = projects.data?.find((p) => p.id === projectId);
    if (!project || project.stage !== "explore") {
      notify("Only projects in the Explore stage can start building.");
      return;
    }
    const store = createStore({ step: 1, stack: "fullstack", screens: null, questions: null, brief: "", briefFor: "" });
    void queryClient.invalidateQueries({ queryKey: trpc.projects.exploreSource.queryKey({ projectId }) });
    dialog.open({
      title: `Start building ${project.name}`,
      body: <WizardBody store={store} project={project} />,
      footer: (
        <WizardFooter
          store={store}
          project={project}
          onClose={dialog.close}
          onDone={({ project: built, taskKeys, repo }) => {
            dialog.close();
            queryClient.setQueryData(trpc.projects.list.queryKey({}), (all) =>
              all?.map((p) => (p.id === built.id ? built : p)),
            );
            void queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() });
            void queryClient.invalidateQueries({ queryKey: trpc.board.pathKey() });
            void queryClient.invalidateQueries({ queryKey: trpc.repos.pathKey() });
            void navigate({ to: "/projects/$projectId", params: { projectId: built.id } });
            notify(`${built.name} is in the Build stage: ${repo} and ${taskKeys.length} tasks are ready.`);
          }}
        />
      ),
    });
  };
}

/* The board header's stage chip: Explore with Start building, or Built from its reference. */
export function StageChip({ project, onStart }: { project: Project; onStart: () => void }) {
  if (project.stage === "explore")
    return (
      <>
        <span className="stage-chip">
          <Icon name="compass" size={11} />
          Explore stage
        </span>
        <button type="button" className="stage-action" onClick={onStart}>
          <Icon name="rocket" size={12} />
          Start building
        </button>
      </>
    );
  const reference = exploreReference.safeParse(project.settings.explore);
  if (!reference.success) return null;
  return (
    <Link
      className="stage-chip build"
      to="/repositories/$repoId"
      params={{ repoId: reference.data.repo }}
      title="Built from these mockups"
    >
      <Icon name="bookmark" size={11} />
      Built from {reference.data.repoName} @ <CommitSha sha={reference.data.sha} />
    </Link>
  );
}

/* On phones the title block is hidden, so a strip under the view tabs carries the stage. */
export function StagePhoneStrip({ project, onStart }: { project: Project; onStart: () => void }) {
  if (project.stage !== "explore") return null;
  return (
    <div className="sg-phone-stage">
      <span>
        <Icon name="compass" size={12} />
        Explore stage · mockups only
      </span>
      <button type="button" className="stage-action" onClick={onStart}>
        <Icon name="rocket" size={12} />
        Start building
      </button>
    </div>
  );
}
