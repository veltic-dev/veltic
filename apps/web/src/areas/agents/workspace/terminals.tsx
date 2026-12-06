import type { Workspace } from "@veltic/shared";
import { useRef, type FormEvent, type ReactNode } from "react";
import { useDialog } from "../../../lib/dialog.tsx";
import { Icon } from "../../../lib/icons.tsx";
import { useNotify } from "../../../lib/toast.tsx";
import { TabIndicator } from "../../../lib/ui.tsx";
import { body, revisionOf, useAgentMutation } from "../hooks.ts";
import { useNativeState } from "./native-shared.tsx";

/* Named workspace terminals: agent output, app services, native builds and extra shells. */
function terminalLine(line: string, key: number): ReactNode {
  if (/\[secret:[A-Z_][A-Z0-9_]*\]/.test(line))
    return (
      <span key={key}>
        {line.split(/(\[secret:[A-Z_][A-Z0-9_]*\])/g).map((part, index) =>
          part.startsWith("[secret:") ? (
            <span key={index} className="t-faint" title="Value hidden">
              {part}
            </span>
          ) : (
            terminalLine(part, index)
          ),
        )}
      </span>
    );
  if (/^\$ /.test(line))
    return (
      <span key={key}>
        <span className="t-prompt">$</span> <span className="t-command">{line.slice(2)}</span>
      </span>
    );
  if (line.includes("✓"))
    return (
      <span key={key} className="terminal-success">
        {line}
      </span>
    );
  if (/^\? /.test(line))
    return (
      <span key={key} className="t-question">
        {line}
      </span>
    );
  if (/\b(error|failed|fail|stopped)\b/i.test(line))
    return (
      <span key={key} className="t-error">
        {line}
      </span>
    );
  const parts: ReactNode[] = [];
  const pattern = /^(\d\d:\d\d:\d\d)|(https?:\/\/[^\s<]+)|\b(VITE|GET|POST|PUT|DELETE)\b|(\[[\w:-]+\])/g;
  let last = 0;
  for (const m of line.matchAll(pattern)) {
    const index = m.index ?? 0;
    parts.push(line.slice(last, index));
    const cls = m[1] || m[4] ? "t-faint" : m[2] ? "t-link" : "t-accent";
    parts.push(
      <span key={index} className={cls}>
        {m[0]}
      </span>,
    );
    last = index + m[0].length;
  }
  parts.push(line.slice(last));
  return <span key={key}>{parts}</span>;
}

export function Terminals({
  w,
  selected,
  onSelect,
  expanded,
  onExpand,
}: {
  w: Workspace;
  selected: string | null;
  onSelect: (id: string) => void;
  expanded: boolean;
  onExpand: () => void;
}) {
  const native = useNativeState(w);
  const liveNative = body(w).engine === "live" && native.data?.available;
  const buildName =
    native.data?.build.platform === "macos"
      ? "macOS build"
      : native.data?.build.platform === "android"
        ? "Android build"
        : "iOS build";
  /* android: a build terminal per native target, fed by that platform's build. */
  const buildFor = (target?: string) => {
    if (!liveNative || !target) return undefined;
    const build = native.data?.build;
    if (!build) return undefined;
    return target === "android"
      ? build.platform === "android"
        ? build
        : undefined
      : build.platform !== "android"
        ? build
        : undefined;
  };
  const terminals = body(w).terminals.map((terminal) =>
    liveNative && terminal.nativeTarget === "ios" ? { ...terminal, name: buildName } : terminal,
  );
  const hasAppleTerm = Boolean(
    native.data?.devices.some((d) => d.platform !== "android") ||
    native.data?.projects.some((p) => p.kind !== "gradle" && p.platform !== "android"),
  );
  const hasAndroidTerm = Boolean(
    native.data?.devices.some((d) => d.platform === "android") ||
    native.data?.projects.some((p) => p.kind === "gradle" || p.platform === "android") ||
    native.data?.build.platform === "android",
  );
  if (liveNative && (hasAppleTerm || !hasAndroidTerm) && !terminals.some((t) => t.nativeTarget === "ios"))
    terminals.push({
      id: "native-ios-build",
      name: buildName,
      repo: body(w).repos[0] ?? "",
      command: "xcodebuild",
      nativeTarget: "ios",
      status: native.data!.build.status,
      lines: native.data!.build.lines,
    });
  if (liveNative && hasAndroidTerm && !terminals.some((t) => t.nativeTarget === "android"))
    terminals.push({
      id: "native-android-build",
      name: "Android build",
      repo: body(w).repos[0] ?? "",
      command: "gradle assembleDebug",
      nativeTarget: "android",
      status: native.data!.build.status,
      lines: native.data!.build.lines,
    });
  const term = terminals.find((t) => t.id === selected) ?? terminals[0];
  const nativeBuild = buildFor(term?.nativeTarget);
  const lines = nativeBuild
    ? nativeBuild.lines.length
      ? nativeBuild.lines
      : [nativeBuild.summary || "No native build has run yet."]
    : (term?.lines ?? []);
  const dialog = useDialog();
  const notify = useNotify();
  const input = useRef<HTMLInputElement>(null);
  const process = useAgentMutation("process");
  const run = useAgentMutation("runCommand", {
    onDone: () => {
      if (input.current) input.current.value = "";
      input.current?.focus();
    },
  });
  const close = useAgentMutation("closeTerminal");
  const add = useAgentMutation("addTerminal", {
    done: "Terminal opened in your workspace.",
    onDone: (result) => {
      dialog.close();
      const created = body(result).terminals.at(-1);
      if (created) onSelect(created.id);
    },
  });
  if (!term) return null;
  const openAdd = () =>
    dialog.open({
      title: "New terminal",
      body: (
        <form
          id="terminal-new-form"
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            add.mutate({ workspaceId: w.id, repo: String(data.get("repo")), name: String(data.get("name")).trim() });
          }}
        >
          <label className="field">
            <span>Repository</span>
            <select name="repo">
              {body(w).repos.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Terminal name</span>
            <input name="name" placeholder="e.g. Database" required maxLength={24} autoFocus />
          </label>
          <p className="meta">
            {body(w).engine === "live"
              ? "An additional shell inside your private workspace. Its commands run where the workspace runs."
              : "An additional shell inside your private workspace. No commands run outside this demo."}
          </p>
        </form>
      ),
      footer: (
        <button className="button primary" type="submit" form="terminal-new-form">
          Open terminal
        </button>
      ),
    });
  return (
    <>
      <div className="terminal-bar">
        <div
          className="terminal-tabs"
          role="tablist"
          aria-label="Open terminals"
          onKeyDown={(e) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
            const i = terminals.findIndex((t) => t.id === term.id);
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? terminals.length - 1
                  : (i + (e.key === "ArrowRight" ? 1 : -1) + terminals.length) % terminals.length;
            e.preventDefault();
            onSelect(terminals[next]!.id);
            requestAnimationFrame(() =>
              e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus(),
            );
          }}
        >
          {terminals.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={t.id === term.id}
              aria-label={`${t.name}${t.port ? ` port ${t.port}` : ""}`}
              tabIndex={t.id === term.id ? 0 : -1}
              onClick={() => onSelect(t.id)}
            >
              {t.id === term.id && <TabIndicator />}
              <span className={`dot ${buildFor(t.nativeTarget) ? native.data?.build.status : t.status}`} />
              {t.name}
              {t.port ? (
                <>
                  {" "}
                  <span className="muted">:{t.port}</span>
                </>
              ) : null}
            </button>
          ))}
        </div>
        <div className="terminal-tools">
          <button className="icon-button" aria-label="New terminal" onClick={openAdd}>
            <Icon name="plus" size={13} />
          </button>
          <button
            className="icon-button"
            data-action="expand-terminal"
            aria-pressed={expanded}
            aria-label={expanded ? "Restore layout" : "Expand terminal"}
            onClick={onExpand}
          >
            <Icon name="chevronD" size={13} />
          </button>
        </div>
      </div>
      <div className="terminal-meta">
        <span>{term.repo}</span>
        <span>·</span>
        <span>
          {nativeBuild ? (nativeBuild.platform === "android" ? "gradle assembleDebug" : "xcodebuild") : term.command}
        </span>
        <span className="process-action">
          {term.nativeTarget ? (
            <span>
              {nativeBuild
                ? nativeBuild.status === "running"
                  ? "Building"
                  : nativeBuild.status === "succeeded"
                    ? "Build succeeded"
                    : nativeBuild.status === "failed"
                      ? "Build failed"
                      : "Build from Preview"
                : "Runner not connected"}
            </span>
          ) : term.id !== "agent" ? (
            <>
              <button
                className="button ghost small"
                aria-label={`${term.status === "running" ? "Stop" : "Start"} ${term.name} process`}
                disabled={process.isPending}
                onClick={() => {
                  if (w.status === "stopped") return notify("Start the workspace first. Its compute is stopped.");
                  const action = term.status === "running" ? "stop" : "start";
                  process.mutate(
                    { workspaceId: w.id, expectedRevision: revisionOf(w.id), terminalId: term.id, action },
                    { onSuccess: () => notify(`${term.name} process ${action === "start" ? "running" : "stopped"}.`) },
                  );
                }}
              >
                <Icon name={term.status === "running" ? "stop" : "play"} size={10} />
                {term.status === "running" ? "Stop" : "Start"}
              </button>
              <button
                className="button ghost small"
                aria-label={`Close ${term.name} terminal`}
                title={term.port ? "Close the terminal and stop its process" : "Close the terminal"}
                disabled={close.isPending}
                onClick={() => {
                  const next =
                    terminals.find((t) => t.id !== term.id && t.id === "agent") ??
                    terminals.find((t) => t.id !== term.id);
                  close.mutate(
                    { workspaceId: w.id, terminalId: term.id },
                    {
                      onSuccess: () => {
                        if (next) onSelect(next.id);
                        notify(
                          `${term.name}${term.port ? ` :${term.port}` : ""} closed${term.port ? "; its process stopped" : ""}.`,
                        );
                      },
                    },
                  );
                }}
              >
                <Icon name="close" size={10} />
                Close
              </button>
            </>
          ) : (
            "Agent output"
          )}
        </span>
      </div>
      <pre
        key={`${term.id}:${lines.length}`}
        className="terminal-output"
        role="log"
        aria-label={`${term.name} terminal output`}
        ref={(el) => el?.scrollTo(0, el.scrollHeight)}
      >
        {lines.map((line, i) => (
          <span key={i}>
            {terminalLine(line, i)}
            {i < lines.length - 1 ? "\n" : ""}
          </span>
        ))}
      </pre>
      <form
        className="terminal-input"
        id="terminal-form"
        onSubmit={(e) => {
          e.preventDefault();
          const command = input.current?.value.trim();
          if (command) run.mutate({ workspaceId: w.id, terminalId: term.id, command });
        }}
      >
        <span>›</span>
        <input
          ref={input}
          id="terminal-command"
          aria-label="Terminal command"
          autoComplete="off"
          disabled={Boolean(nativeBuild)}
          placeholder={
            nativeBuild
              ? "Use Build and run in Preview"
              : body(w).engine === "live"
                ? "Run a command in your workspace"
                : "Try pwd, status or help (demo)"
          }
        />
      </form>
    </>
  );
}
