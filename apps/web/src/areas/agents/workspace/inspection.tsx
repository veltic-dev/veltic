import { previewSandbox } from "../../../lib/preview.ts";
import { BinaryFileView } from "../../../lib/binary-file.tsx";
import { useQuery } from "@tanstack/react-query";
import type { Terminal, Workspace, WorkingChange } from "@veltic/shared";
import { Suspense, lazy, useEffect, useState } from "react";
import { trpc, trpcClient } from "../../../lib/api.ts";
import { WorkspaceFiles } from "./files.tsx";
import { Icon } from "../../../lib/icons.tsx";
import { useNotify } from "../../../lib/toast.tsx";
import { useShareChanges } from "../../board/open.tsx";
import { FirstRunMockup, firstRunMockup, FirstRunPanel, hasFirstRun } from "../../launcher/open.tsx";
import { useProject } from "../../../lib/session.ts";
import { Diff, diffStats, StatsLabel } from "../diff.tsx";
import { body } from "../hooks.ts";
import { defaultService, PreviewServices, PreviewKeysChip } from "./preview-services.tsx";
/* cleanup area: native previews load only for workspaces with native targets. */
import { NativeLiveToolbar, NativeToolbar, useNativeState } from "./native-shared.tsx";

const NativePreview = lazy(() => import("./native.tsx").then((m) => ({ default: m.NativePreview })));
const NativeLivePreview = lazy(() => import("./native-live.tsx").then((m) => ({ default: m.NativeLivePreview })));

/* Preview, Files and Changes (mockups-mvp/app.js inspection). The preview is the sample app
   the API serves for this workspace; it is private to you unless you create an app link. */
export type InspectionPanel = "preview" | "files" | "changes";

/* The frontend the preview shows: the one you picked, else the one that's running. */
export function frontendTerm(w: Workspace, chosen: string | null) {
  return defaultService(w, chosen);
}

function BootSteps({ w }: { w: Workspace }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, []);
  const b = body(w);
  const restoring = Boolean(b.restoring);
  const services =
    b.terminals
      .filter((t) => t.port && !t.nativeTarget)
      .map((t) => `${t.name} :${t.port}`)
      .reduce((text, name, i, all) => text + (i === 0 ? "" : i === all.length - 1 ? " and " : ", ") + name, "") ||
    "app services";
  const steps = [
    restoring ? "Reattach retained files and app data" : "Create your private workspace",
    restoring ? "Restore compute" : "Check out isolated worktrees",
    `Start ${services}`,
    "Wait for the frontend to respond",
  ];
  const progress = Math.min(0.999, Math.max(0, (now - new Date(w.updatedAt).getTime()) / 1800));
  const current = Math.min(steps.length - 1, Math.floor(progress * steps.length));
  if (b.engine === "live") return <p className="muted">{b.progress || "Waiting for the app service to respond"}</p>;
  return (
    <ol className="boot-steps" id="boot-steps" aria-label="Workspace start progress">
      {steps.map((step, i) => (
        <li key={step} className={i < current ? "done" : i === current ? "active" : "pending"}>
          {i < current ? (
            <Icon name="check" size={12} />
          ) : i === current ? (
            <span className="boot-spinner" aria-hidden="true" />
          ) : null}
          <span>{step}</span>
        </li>
      ))}
    </ol>
  );
}

function Preview({
  w,
  web,
  device,
  onDevice,
  onStart,
  onStartWeb,
}: {
  w: Workspace;
  web: Terminal;
  device: "desktop" | "phone";
  onDevice: (d: "desktop" | "phone") => void;
  onStart: () => void;
  onStartWeb: () => void;
}) {
  const notify = useNotify();
  const [reload, setReload] = useState(0);
  /* cleanup area: every preview, live or scripted, loads from the workspace's own
     origin behind a short-lived ticket; nothing preview-shaped runs on the app origin. */
  const livePreview = useQuery({
    ...trpc.agents.livePreview.queryOptions({ workspaceId: w.id, service: web.id }),
    enabled: web.status === "running",
    staleTime: 5 * 60_000,
  });
  const src = livePreview.data?.url ?? "about:blank";
  if (w.status === "stopped")
    return (
      <div className="preview-empty">
        <Icon name="stop" size={26} />
        <h2>Workspace stopped</h2>
        <p>
          No compute is running. Files, working changes and app data are retained. Start the workspace to bring the app
          back.
        </p>
        <button className="button" onClick={onStart}>
          <Icon name="play" size={13} />
          Start workspace
        </button>
      </div>
    );
  const available = web.status === "running" && w.status !== "starting";
  return (
    <>
      <div className="preview-toolbar">
        <div className="preview-address">
          <Icon name="lock" size={11} />
          <span>
            {web.repo} · {web.name} · :{web.port}
          </span>
        </div>
        <div className="device-toggle" role="group" aria-label="Preview width">
          <button
            className="icon-button"
            aria-pressed={device === "desktop"}
            aria-label="Desktop width"
            title="Desktop width"
            onClick={() => onDevice("desktop")}
          >
            <Icon name="monitor" size={13} />
          </button>
          <button
            className="icon-button"
            aria-pressed={device === "phone"}
            aria-label="Phone width"
            title="Phone width"
            onClick={() => onDevice("phone")}
          >
            <Icon name="phone" size={13} />
          </button>
        </div>
        <button
          className="icon-button"
          aria-label="Refresh preview"
          onClick={() => {
            setReload((n) => n + 1);
            notify("Preview refreshed.");
          }}
        >
          <Icon name="refresh" size={13} />
        </button>
        <a className="icon-button" href={src} target="_blank" rel="noopener" aria-label="Open preview in new tab">
          <Icon name="external" size={13} />
        </a>
      </div>
      {available ? (
        <div className={`preview-stage ${device}`}>
          {/* The preview is its own origin (IMPLEMENTATION_PLAN.md section 9); the ticket
              in its URL becomes a cookie there, never the app's session. */}
          <iframe
            key={reload}
            className="preview-frame"
            title={`${web.repo} live preview`}
            src={src}
            sandbox={previewSandbox(src, location.origin)}
          />
        </div>
      ) : w.status === "starting" ? (
        <div className="preview-empty">
          <h2>Starting your preview</h2>
          <p>It appears here as soon as the frontend is ready.</p>
          <BootSteps w={w} />
        </div>
      ) : (
        <div className="preview-empty">
          <Icon name="play" size={26} />
          <h2>Web process is stopped</h2>
          <p>The frontend process was stopped. The API and agent keep their own state in Terminals.</p>
          <button className="button" onClick={onStartWeb}>
            Start frontend
          </button>
        </div>
      )}
    </>
  );
}

function ChangedBinaryFile({ workspace, change }: { workspace: Workspace; change: WorkingChange }) {
  const metadata = body(workspace).fileManifest?.[change.repo]?.[change.file];
  const enabled = !change.deleted && metadata?.kind === "image" && !change.binary?.preview;
  const file = useQuery({
    queryKey: [...trpc.agents.file.pathKey(), workspace.id, change.repo, change.file, metadata?.hash],
    queryFn: () => trpcClient.agents.file.query({ workspaceId: workspace.id, repo: change.repo, path: change.file }),
    enabled,
  });
  return (
    <>
      <BinaryFileView
        file={change.file}
        binary={{ ...change.binary!, preview: file.data?.src ?? change.binary!.preview }}
      />
      {enabled && file.isPending && <p role="status">Loading image preview…</p>}
      {enabled && file.isError && <p role="alert">{file.error.message}</p>}
    </>
  );
}

function Changes({
  w,
  changes,
  warnings,
  file,
  onFile,
}: {
  w: Workspace;
  changes: WorkingChange[];
  warnings: NonNullable<ReturnType<typeof body>["fileWarnings"]>;
  file: string | null;
  onFile: (key: string) => void;
}) {
  const shareChanges = useShareChanges();
  if (!changes.length && !warnings.length)
    return (
      <div className="preview-empty">
        <Icon name="checkCircle" size={26} />
        <h2>No unshared changes</h2>
        <p>
          Your working files match project main.
          {body(w).changesShared ? " Snapshots you shared earlier stay on their tasks." : ""}
        </p>
      </div>
    );
  const change = changes.find((c) => `${c.repo}:${c.file}` === file) ?? changes[0];
  const totals = changes.reduce(
    (acc, c) => {
      const s = c.binary ? { added: 0, removed: 0 } : diffStats(c.base, c.content);
      return { added: acc.added + s.added, removed: acc.removed + s.removed };
    },
    { added: 0, removed: 0 },
  );
  return (
    <>
      {warnings.map((warning) => (
        <p className="notice warn" role="alert" key={`${warning.repo}:${warning.file}`}>
          {warning.repo} / {warning.file}: {warning.reason} ({Math.round(warning.size / 1000)} KB; limit{" "}
          {Math.round(warning.limit / 1_000_000)} MB). This file cannot be shared until it is smaller.
        </p>
      ))}
      <div className="changes-summary">
        <strong>
          {changes.length} changed {changes.length === 1 ? "file" : "files"}
        </strong>
        <span className="diff-stats">
          <span className="added">+{totals.added}</span>
          <span className="removed">−{totals.removed}</span>
        </span>
        <span className="muted">Private until you share for review</span>
        <button className="button small" onClick={() => shareChanges(w.id)}>
          <Icon name="branch" size={12} />
          Share…
        </button>
      </div>
      {change && (
        <div className="files-layout">
          <nav className="file-tree" aria-label="Changed files">
            {changes.map((c) => {
              const bits = c.file.split("/");
              const name = bits.pop();
              return (
                <button
                  key={`${c.repo}:${c.file}`}
                  className={`file-button change-button ${c === change ? "active" : ""}`}
                  aria-label={`${c.repo} / ${c.file}`}
                  onClick={() => onFile(`${c.repo}:${c.file}`)}
                >
                  <span className={`modified ${c.base ? "" : "added"}`} aria-hidden="true">
                    {c.base ? "M" : "A"}
                  </span>
                  <span className="change-path">
                    <strong>{name}</strong>
                    <small>
                      {c.repo}
                      {bits.length ? ` / ${bits.join("/")}` : ""}
                    </small>
                  </span>
                </button>
              );
            })}
          </nav>
          <div className="code-pane">
            <div className="code-heading">
              <span>
                {change.repo} / {change.file}
              </span>
              <span>
                {!change.binary && <StatsLabel before={change.base} after={change.content} />} ·{" "}
                {change.base ? "against project main" : "new file"}
              </span>
            </div>
            {change.message ? (
              <p className="meta" role="status">
                {change.message}
              </p>
            ) : change.binary ? (
              <ChangedBinaryFile workspace={w} change={change} />
            ) : (
              <Diff before={change.base} after={change.content} label="Change diff" />
            )}
          </div>
        </div>
      )}
    </>
  );
}

export interface InspectionState {
  panel: InspectionPanel;
  file: string | null;
  repo: string | null;
  service: string | null;
  device: "desktop" | "phone";
  native: string | null;
}

export function Inspection({
  w,
  changes,
  warnings,
  state,
  setState,
  onStart,
  onStartWeb,
  closedServices,
  onCloseService,
  onOpenService,
  missingKeys,
  onKeys,
}: {
  w: Workspace;
  changes: WorkingChange[];
  warnings: NonNullable<ReturnType<typeof body>["fileWarnings"]>;
  state: InspectionState;
  setState: (patch: Partial<InspectionState>) => void;
  onStart: () => void;
  onStartWeb: () => void;
  closedServices: string[];
  onCloseService: (id: string, neighbour: string | null) => void;
  onOpenService: (id: string) => void;
  missingKeys: number;
  onKeys: () => void;
}) {
  const b = body(w);
  const web = defaultService(w, state.service, closedServices);
  const nativeState = useNativeState(w);
  const hasNativeRunner = body(w).engine === "live" && nativeState.data?.available;
  /* android: offer the targets this host actually reports tooling evidence for. */
  const nd = nativeState.data;
  const hasAppleLive = Boolean(
    nd?.devices.some((d) => d.platform !== "android") ||
    nd?.projects.some((p) => p.kind !== "gradle" && p.platform !== "android") ||
    (nd && nd.build.platform !== "android" && nd.build.status !== "idle"),
  );
  const hasAndroidLive = Boolean(
    nd?.devices.some((d) => d.platform === "android") ||
    nd?.projects.some((p) => p.kind === "gradle" || p.platform === "android") ||
    nd?.build.platform === "android",
  );
  const native = hasNativeRunner
    ? [
        ...new Set([
          ...(hasAppleLive || !hasAndroidLive ? ["ios", "macos"] : []),
          ...(hasAndroidLive ? ["android"] : []),
          ...(b.mobileTargets ?? []),
        ]),
      ]
    : (b.mobileTargets ?? []);
  const nativeTarget =
    state.native ??
    (hasNativeRunner && web && !b.mobileTargets?.length && !nativeState.data?.projects.length
      ? "web"
      : hasAndroidLive && !hasAppleLive
        ? "android"
        : "ios");
  const project = useProject(w.projectId);
  const liveTarget =
    nativeTarget === "android"
      ? hasAndroidLive
      : nativeTarget === "ios" || nativeTarget === "macos"
        ? hasAppleLive || !hasAndroidLive
        : false;
  if (state.panel === "preview" && hasNativeRunner && nativeState.data && nativeTarget !== "web" && liveTarget)
    return (
      <Suspense fallback={null}>
        <NativeLivePreview
          key={`${w.id}:${nativeTarget}`}
          w={w}
          toolbarContent={<PreviewKeysChip count={missingKeys} onOpen={onKeys} />}
          native={nativeState.data}
          targets={native}
          hasWeb={Boolean(web)}
          target={nativeTarget}
          onTarget={(target) => setState({ native: target })}
        />
      </Suspense>
    );
  if (state.panel === "preview" && native.length && nativeTarget !== "web")
    return (
      <Suspense fallback={null}>
        <NativePreview
          toolbarContent={<PreviewKeysChip count={missingKeys} onOpen={onKeys} />}
          targets={hasNativeRunner ? native.filter((target) => target === "ios" || target === "android") : native}
          hasWeb={Boolean(web)}
          target={state.native}
          onTarget={(target) => setState({ native: target })}
        />
      </Suspense>
    );
  if (state.panel === "files") {
    const repo = state.repo && b.repos.includes(state.repo) ? state.repo : (b.repos[0] ?? "");
    return (
      <WorkspaceFiles
        key={repo}
        workspace={w}
        repos={b.repos}
        repo={repo}
        onRepo={(r) => setState({ repo: r })}
        modified={(path) => changes.some((c) => c.repo === repo && c.file === path)}
      />
    );
  }
  if (state.panel === "changes")
    return (
      <Changes w={w} changes={changes} warnings={warnings} file={state.file} onFile={(file) => setState({ file })} />
    );
  /* A new project's first run (mockups-mvp/entry.js) plays in Preview until the app is up;
     an Explore project then previews its static mockup. */
  const serviceRow = (
    <PreviewServices
      w={w}
      selected={web?.id ?? null}
      closed={closedServices}
      onSelect={onOpenService}
      onClose={onCloseService}
      missingKeys={missingKeys}
      onKeys={onKeys}
    />
  );
  if (project && hasFirstRun(w))
    return (
      <>
        {serviceRow}
        <FirstRunPanel workspace={w} project={project} />
      </>
    );
  const mockup = firstRunMockup(w);
  if (project && mockup)
    return (
      <>
        {serviceRow}
        <FirstRunMockup workspaceId={w.id} mockup={mockup} project={project} />
      </>
    );
  if (!frontendTerm(w, null))
    return (
      <>
        {serviceRow}
        <div className="preview-empty">
          <Icon name="terminal" size={28} />
          <h2>No frontend in this workspace</h2>
          <p>{b.repos.join(", ")} runs without a web frontend. Use Files and Terminals to inspect its work.</p>
          <button className="button" onClick={() => setState({ panel: "files" })}>
            Open files
          </button>
        </div>
      </>
    );
  return (
    <>
      {native.length > 0 &&
        (hasNativeRunner ? (
          <NativeLiveToolbar targets={native} hasWeb target="web" onTarget={(target) => setState({ native: target })} />
        ) : (
          <NativeToolbar targets={native} hasWeb target="web" onTarget={(target) => setState({ native: target })} />
        ))}
      {serviceRow}
      {web && (
        <Preview
          w={w}
          web={web}
          device={state.device}
          onDevice={(device) => setState({ device })}
          onStart={onStart}
          onStartWeb={onStartWeb}
        />
      )}
    </>
  );
}
