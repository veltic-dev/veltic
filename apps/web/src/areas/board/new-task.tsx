import { useMutation } from "@tanstack/react-query";
import { newTask, type TaskStatus } from "@veltic/shared";
import { useState, type FormEvent } from "react";
import { idempotencyKey, trpcClient } from "../../lib/api.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Field } from "../../lib/ui.tsx";
import { errorText, RepoOptions, useBoardDialog, useRefresh, useRepos } from "./shared.tsx";

/* New task (mockups-mvp/app.js newTask): shared with members and assigned to you, in the
   column it was added from. */
export function useNewTaskDialog() {
  const dialog = useBoardDialog();
  return (projectId: string, status: TaskStatus = "todo") =>
    dialog.open({
      title: "New task",
      body: <NewTaskForm projectId={projectId} status={status} />,
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Cancel
          </button>
          <button className="button primary" type="submit" form="new-task-form">
            Create task
          </button>
        </>
      ),
    });
}

function NewTaskForm({ projectId, status }: { projectId: string; status: TaskStatus }) {
  const repos = useRepos(projectId);
  const notify = useNotify();
  const refresh = useRefresh();
  const dialog = useBoardDialog();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [chosen, setChosen] = useState<string[] | null>(null);
  const selected = chosen ?? (repos.data ?? []).map((r) => r.slug);
  const create = useMutation({
    mutationFn: (input: ReturnType<typeof newTask.parse>) =>
      trpcClient.board.createTask.mutate({ ...input, projectId, idempotencyKey: idempotencyKey() }),
    onSuccess: () => {
      refresh();
      dialog.close();
      notify("Task added to the shared board.");
    },
    onError: (error) => notify(errorText(error, "The task wasn’t created. Try again."), { tone: "warn" }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = newTask.safeParse({ title, description, repos: selected, status });
    if (!parsed.success) return notify(parsed.error.issues[0]?.message ?? "Check the task details.", { tone: "warn" });
    create.mutate(parsed.data);
  };
  return (
    <form id="new-task-form" onSubmit={submit}>
      <Field label="Task">
        <input
          name="title"
          placeholder="What needs to happen?"
          required
          maxLength={100}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label="Description">
        <textarea
          name="description"
          placeholder="A little context for you and your team"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <div className="field">
        <span>Repositories</span>
        <RepoOptions repos={repos.data} selected={selected} onChange={setChosen} />
      </div>
      <p className="meta">Shared with project members. Assigned to you.</p>
    </form>
  );
}
