import { useQueries } from "@tanstack/react-query";
import type { Terminal, Workspace } from "@veltic/shared";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { body, isFrontend, revisionOf, useAgentMutation } from "../hooks.ts";
import { trpc } from "../../../lib/api.ts";
import { useRepos } from "../../repos/data.ts";
import { Icon } from "../../../lib/icons.tsx";
import "./preview-services.css";

export function previewServices(w: Workspace) {
  const b = body(w);
  return b.terminals
    .filter((terminal) => terminal.port && !terminal.nativeTarget)
    .map((terminal) => {
      const process = b.live?.processes?.find(
        (candidate) =>
          terminal.id === `app-${candidate.name}` ||
          (candidate.port === terminal.port && (!candidate.repo || candidate.repo === terminal.repo)),
      );
      return {
        ...terminal,
        name: process ? (process.displayName ?? process.name) : terminal.name,
        repo: process?.repo ?? terminal.repo,
        recommended: process?.recommended ?? terminal.recommended,
        status: terminal.status || process?.status || "unknown",
      };
    });
}

export function defaultService(w: Workspace, chosen: string | null, closed: string[] = []) {
  const services = previewServices(w).filter((service) => !closed.includes(service.id));
  const frontends = services.filter(isFrontend);
  return (
    services.find((service) => service.id === chosen) ??
    services.find((service) => service.recommended && service.status === "running") ??
    frontends.find((service) => service.status === "running") ??
    frontends[0] ??
    services.find((service) => service.status === "running") ??
    services[0]
  );
}

type Choice = {
  id: string;
  repo: string;
  service?: Terminal;
  setup?: { repoId: string; processName: string; revision: number };
};

export function PreviewServices({
  w,
  selected,
  closed,
  onSelect,
  onClose,
  missingKeys,
  onKeys,
}: {
  w: Workspace;
  selected: string | null;
  closed: string[];
  onSelect: (id: string) => void;
  onClose: (id: string, neighbour: string | null) => void;
  missingKeys: number;
  onKeys: () => void;
}) {
  const services = previewServices(w);
  const b = body(w);
  const repositories = useRepos(w.projectId).data ?? [];
  const unstarted = repositories.filter(
    (repo) => b.repos.includes(repo.slug) && !services.some((service) => service.repo === repo.slug),
  );
  const setups = useQueries({
    queries: unstarted.map((repo) => trpc.repos.appSetup.queryOptions({ repoId: repo.id })),
  });
  const choices: Choice[] = services.map((service) => ({ id: service.id, repo: service.repo, service }));
  for (const repo of b.repos)
    if (!services.some((service) => service.repo === repo)) {
      const index = unstarted.findIndex((candidate) => candidate.slug === repo);
      const setup = setups[index]?.data;
      const primary =
        setup?.processes.find((process) => /^(web|frontend|app)$/.test(process.name)) ?? setup?.processes[0];
      choices.push({
        id: `repo:${repo}`,
        repo,
        ...(primary && setup
          ? { setup: { repoId: setup.repoId, processName: primary.name, revision: setup.revision } }
          : {}),
      });
    }
  const overflowId = useId();
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });
  const setupApp = useAgentMutation("send", { done: "App setup requested." });
  const start = useAgentMutation("process", { done: "App service starting." });
  const startConfigured = useAgentMutation("startService", { done: "App service starting." });
  const open = choices.filter((choice) => choice.service && !closed.includes(choice.id));
  const chosen = open.find((choice) => choice.id === selected);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const measure = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const visible = open.filter((choice) => visibleIds.includes(choice.id));
  const hidden = open.filter((choice) => !visible.includes(choice));
  const menuChoices = choices.filter((choice) => !visible.includes(choice) || choice.service?.status !== "running");
  const state = (choice: Choice) =>
    ["running", "starting", "stopping", "unknown"].includes(choice.service?.status ?? "")
      ? choice.service!.status
      : "not running";
  const sameRepository = new Set(open.map((choice) => choice.repo)).size === 1;
  const fullLabel = (choice: Choice) =>
    `${choice.repo} · ${state(choice) === "running" ? choice.service!.name : services.filter((service) => service.repo === choice.repo).length > 1 ? `${choice.service!.name} · ${state(choice)}` : state(choice)}`;
  const label = (choice: Choice) =>
    sameRepository ? fullLabel(choice).slice(choice.repo.length + 3) : fullLabel(choice);
  const accessible = (choice: Choice) =>
    `${fullLabel(choice)}, ${state(choice)}${choice.service?.recommended ? ", recommended" : ""}${choice.service?.port ? `, port ${choice.service.port}` : ""}`;
  const measureKey = open.map((choice) => `${choice.id}:${label(choice)}`).join("|");
  useLayoutEffect(() => {
    const resize = () => {
      const widths = new Map(
        [...(measure.current?.children ?? [])].map((element) => [
          (element as HTMLElement).dataset.id!,
          element.getBoundingClientRect().width,
        ]),
      );
      let available = (group.current?.clientWidth ?? 0) - 6;
      const next: string[] = [];
      const ids = [...widths.keys()];
      const priority = selected ? [selected, ...ids.filter((id) => id !== selected)] : ids;
      for (const id of priority) {
        const width = widths.get(id);
        if (width === undefined || width > available) continue;
        next.push(id);
        available -= width + 2;
      }
      setVisibleIds((current) => (current.join("|") === next.join("|") ? current : next));
    };
    if (measure.current?.dataset.measureKey !== measureKey) return;
    resize();
    const observer = new ResizeObserver(resize);
    if (group.current) observer.observe(group.current);
    if (measure.current) observer.observe(measure.current);
    void document.fonts.ready.then(resize);
    return () => observer.disconnect();
  }, [measureKey, selected]);
  const focusChoice = (id: string | null) =>
    requestAnimationFrame(() => {
      const target = id
        ? root.current?.querySelector<HTMLButtonElement>(`[data-choice="${CSS.escape(id)}"]`)
        : opener.current;
      target?.focus();
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  const close = (choice: Choice) => {
    const index = open.indexOf(choice);
    const neighbour = open[index + 1] ?? open[index - 1];
    onClose(choice.id, selected === choice.id ? (neighbour?.id ?? null) : selected);
    focusChoice(selected === choice.id ? (neighbour?.id ?? null) : selected);
  };
  const navigate = (event: KeyboardEvent, choice: Choice) => {
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      close(choice);
      return;
    }
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = visible.indexOf(choice);
    const next =
      visible[
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? visible.length - 1
            : (index + (event.key === "ArrowRight" ? 1 : -1) + visible.length) % visible.length
      ];
    if (!next) return;
    onSelect(next.id);
    focusChoice(next.id);
  };
  const showMenu = (button: HTMLButtonElement) => {
    const rect = button.getBoundingClientRect();
    setMenuPosition({ top: rect.bottom + 4, left: Math.max(12, Math.min(rect.left, window.innerWidth - 312)) });
  };
  const content = (choice: Choice, compact = true) => (
    <>
      <span className={`dot ${choice.service?.status ?? "stopped"}`} aria-hidden="true" />
      <span>{compact ? label(choice) : fullLabel(choice)}</span>
      {choice.service?.recommended && (
        <span className="preview-recommended" aria-hidden="true">
          ★
        </span>
      )}
    </>
  );
  const canStart = (choice: Choice) =>
    choice.setup ||
    (choice.service &&
      choice.service.status !== "running" &&
      Boolean(choice.service.command) &&
      (b.engine !== "live" || b.live?.processes?.some((process) => choice.service?.id === `app-${process.name}`)));
  const startAction = (choice: Choice) =>
    canStart(choice) && (
      <button
        type="button"
        role="menuitem"
        className="button ghost small preview-start"
        disabled={
          start.isPending ||
          startConfigured.isPending ||
          w.status === "stopped" ||
          ["starting", "stopping"].includes(choice.service?.status ?? "")
        }
        aria-label={`Start ${choice.repo} · ${choice.service?.name ?? choice.setup!.processName}`}
        onClick={() => {
          if (choice.setup) {
            startConfigured.mutate({
              workspaceId: w.id,
              expectedRevision: revisionOf(w.id),
              repoId: choice.setup.repoId,
              processName: choice.setup.processName,
              expectedSetupRevision: choice.setup.revision,
            });
          } else if (choice.service) {
            start.mutate({
              workspaceId: w.id,
              terminalId: choice.service.id,
              action: "start",
              expectedRevision: revisionOf(w.id),
            });
          }
        }}
      >
        {choice.service?.status === "starting" ||
        (start.isPending && start.variables?.terminalId === choice.id) ||
        (startConfigured.isPending && startConfigured.variables?.repoId === choice.setup?.repoId)
          ? "Starting…"
          : choice.service?.status === "stopping"
            ? "Stopping…"
            : "Start"}
      </button>
    );
  return (
    <>
      <div className="preview-service-row" ref={root}>
        <div ref={measure} data-measure-key={measureKey} className="preview-services-measure" aria-hidden="true">
          {open.map((choice) => (
            <div className="preview-service-chip" data-id={choice.id} key={choice.id}>
              <span className="preview-service-label">{content(choice)}</span>
              <span className="preview-service-close icon-button">
                <Icon name="close" size={12} />
              </span>
            </div>
          ))}
        </div>
        <div ref={group} className="segmented preview-services" role="radiogroup" aria-label="Preview services">
          {visible.map((choice) => (
            <div
              className={`preview-service-chip${choice.service?.status !== "running" ? " is-stopped" : ""}`}
              key={choice.id}
            >
              <button
                type="button"
                role="radio"
                aria-checked={selected === choice.id}
                aria-label={accessible(choice)}
                title={`${choice.repo} · ${choice.service!.name} · :${choice.service!.port}`}
                data-choice={choice.id}
                tabIndex={selected === choice.id || (!chosen && choice === visible[0]) ? 0 : -1}
                onKeyDown={(event) => navigate(event, choice)}
                onClick={() => onSelect(choice.id)}
              >
                {content(choice)}
              </button>
              <button
                type="button"
                className="icon-button preview-service-close"
                aria-label={`Close ${choice.repo} · ${choice.service!.name}`}
                onClick={() => close(choice)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
        </div>
        <button
          ref={opener}
          type="button"
          className="icon-button preview-overflow"
          popoverTarget={overflowId}
          aria-haspopup="menu"
          aria-label="Open a service"
          title="Open a service"
          onClick={(event) => showMenu(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown") return;
            event.preventDefault();
            showMenu(event.currentTarget);
            menu.current?.showPopover();
            requestAnimationFrame(() =>
              menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(),
            );
          }}
        >
          <Icon name="plus" size={14} />
          {hidden.length > 0 && <span>{hidden.length}</span>}
        </button>
        <PreviewKeysChip count={missingKeys} onOpen={onKeys} />
      </div>
      <div
        ref={menu}
        id={overflowId}
        popover="auto"
        className="preview-service-menu"
        style={{ ...menuPosition, maxHeight: Math.max(120, window.innerHeight - menuPosition.top - 12) }}
        role="menu"
        aria-label="Open a service"
        onKeyDown={(event) => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          items[
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? items.length - 1
                : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length
          ]?.focus();
        }}
      >
        {menuChoices.length === 0 && <p className="muted">All services are open.</p>}
        {menuChoices.map((choice) => (
          <div key={choice.id}>
            <button
              type="button"
              role="menuitemradio"
              disabled={!choice.service}
              aria-checked={selected === choice.id}
              aria-label={`${closed.includes(choice.id) ? "Reopen " : ""}${accessible(choice)}`}
              onClick={() => {
                onSelect(choice.id);
                menu.current?.hidePopover();
                focusChoice(choice.id);
              }}
            >
              {content(choice, false)}
            </button>
            {closed.includes(choice.id) && (
              <button
                type="button"
                role="menuitem"
                className="button ghost small preview-start"
                aria-label={`Reopen ${choice.repo} · ${choice.service?.name}`}
                onClick={() => {
                  onSelect(choice.id);
                  menu.current?.hidePopover();
                }}
              >
                Reopen
              </button>
            )}
            {startAction(choice)}
            {!choice.service && !choice.setup && (
              <button
                type="button"
                role="menuitem"
                className="button ghost small preview-start"
                disabled={setupApp.isPending}
                aria-label={`Set up app in ${choice.repo}`}
                onClick={() => {
                  setupApp.mutate({
                    workspaceId: w.id,
                    expectedRevision: revisionOf(w.id),
                    message: `Set up the app in ${choice.repo}, start its services and verify its preview.`,
                    timing: "next",
                  });
                  menu.current?.hidePopover();
                }}
              >
                Set up app
              </button>
            )}
          </div>
        ))}
      </div>
      {!open.length && services.length > 0 && (
        <div className="preview-empty">
          <h2>No preview open</h2>
          <button
            type="button"
            className="button"
            popoverTarget={overflowId}
            aria-haspopup="menu"
            onClick={(event) => showMenu(event.currentTarget)}
          >
            <Icon name="plus" size={14} /> Open a service
          </button>
        </div>
      )}
    </>
  );
}

export function PreviewKeysChip({ count, onOpen }: { count: number; onOpen: () => void }) {
  if (!count) return null;
  return (
    <button
      type="button"
      className="preview-keys-chip"
      aria-label={`${count} ${count === 1 ? "key" : "keys"} missing. Some features are off. Open keys`}
      onClick={onOpen}
    >
      <Icon name="key" size={13} />
      <span>{count}</span>
      <span className="preview-keys-label">{count === 1 ? "key" : "keys"} missing</span>
    </button>
  );
}
