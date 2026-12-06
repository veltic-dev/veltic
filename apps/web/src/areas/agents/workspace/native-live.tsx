import { useQuery } from "@tanstack/react-query";
import type { NativeState, SimulatorResult, Workspace } from "@veltic/shared";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { trpc, trpcClient } from "../../../lib/api.ts";
import { Icon } from "../../../lib/icons.tsx";
import { revisionOf, useAgentMutation } from "../hooks.ts";
/* cleanup area */
import { NativeLiveToolbar } from "./native-shared.tsx";

type SimulatorInput = Parameters<typeof trpcClient.agents.simulator.mutate>[0];
type Point = { x: number; y: number };

export function NativeLivePreview({
  w,
  native,
  targets,
  hasWeb,
  target,
  onTarget,
  toolbarContent,
}: {
  w: Workspace;
  native: NativeState;
  targets: string[];
  hasWeb: boolean;
  target: string;
  onTarget: (target: string) => void;
  toolbarContent?: ReactNode;
}) {
  const [projectPath, setProject] = useState("");
  const [schemeName, setScheme] = useState("");
  const [deviceId, setDevice] = useState("");
  const [text, setText] = useState("");
  const [shot, setShot] = useState<SimulatorResult | null>(null);
  const [captureError, setCaptureError] = useState("");
  const [screenshots, setScreenshots] = useState(false);
  const [visible, setVisible] = useState(true);
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const pointer = useRef<(Point & { at: number }) | null>(null);
  const attemptedStream = useRef("");
  const build = useAgentMutation("nativeBuild");
  const { mutate: simulatorAction, isPending: inputPending } = useAgentMutation("simulator");
  const macos = target === "macos";
  /* android */
  const android = target === "android";
  const platform = macos ? "macos" : android ? "android" : "ios";
  const projects = native.projects.filter((p) =>
    android ? p.kind === "gradle" || p.platform === "android" : p.kind !== "gradle" && p.platform !== "android",
  );
  const devices = native.devices.filter((d) => (android ? d.platform === "android" : d.platform !== "android"));
  const project = projects.find((p) => p.path === projectPath) ?? projects[0];
  const scheme = project?.schemes.includes(schemeName) ? schemeName : (project?.schemes[0] ?? "");
  const device = devices.find((d) => d.udid === deviceId) ?? devices[0];
  const stopped = w.status === "stopped";
  const activeDevice = !macos && device?.state.toLowerCase() === "booted" && !stopped;
  const streaming = Boolean(!macos && !android && !screenshots && native.stream?.udid === device?.udid);
  const livePreview = useQuery({
    ...trpc.agents.livePreview.queryOptions({ workspaceId: w.id, service: "native" }),
    enabled: streaming && !stopped,
    staleTime: 5 * 60_000,
  });
  const streamUrl = streaming ? livePreview.data?.url : null;
  const polling = !streamUrl && !stopped && (activeDevice || (macos && native.build.status === "succeeded"));
  const action = (input: Omit<SimulatorInput, "workspaceId" | "idempotencyKey">) =>
    simulatorAction({ workspaceId: w.id, platform, ...(device ? { device: device.udid } : {}), ...input });

  useEffect(() => {
    if (!streamUrl || !device) return;
    const origin = new URL(streamUrl, location.href).origin;
    const failed = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin) return;
      if (event.data?.type !== "veltic-native-stream-error" || event.data.udid !== device.udid) return;
      setScreenshots(true);
    };
    window.addEventListener("message", failed);
    return () => window.removeEventListener("message", failed);
  }, [streamUrl, device]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (android || !activeDevice || screenshots || streaming || attemptedStream.current === device.udid) return;
    attemptedStream.current = device.udid;
    simulatorAction({ workspaceId: w.id, action: "stream", device: device.udid });
  }, [android, activeDevice, device, screenshots, streaming, w.id, simulatorAction]);

  useEffect(() => {
    if ((!polling && !streamUrl) || !visible || stopped) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const capture = async () => {
      if (document.visibilityState === "hidden") {
        timer = setTimeout(() => void capture(), 500);
        return;
      }
      const started = Date.now();
      try {
        const result = await trpcClient.agents.nativeScreenshot.query({
          workspaceId: w.id,
          platform,
          ...(macos ? {} : { device: device?.udid }),
        });
        if (closed) return;
        if (result.image) {
          setShot(result);
          setCaptureError("");
        } else {
          setCaptureError(result.summary ?? "No screenshot is available yet.");
        }
      } catch (error) {
        if (closed) return;
        setCaptureError(error instanceof Error ? error.message : "Could not capture the simulator.");
      }
      if (!closed && polling) timer = setTimeout(() => void capture(), Math.max(0, 500 - (Date.now() - started)));
    };
    void capture();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [polling, streamUrl, stopped, visible, macos, platform, device?.udid, w.id]);

  const pointAt = (e: PointerEvent<HTMLElement>, contain = false): Point | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const size = shot?.screen;
    if (!size || !rect.width || !rect.height) return null;
    const width = size.width;
    const height = size.height;
    const viewport = shot?.viewport ?? size;
    const scale = contain ? Math.min(rect.width / viewport.width, rect.height / viewport.height) : 1;
    const displayedWidth = contain ? viewport.width * scale : rect.width;
    const displayedHeight = contain ? viewport.height * scale : rect.height;
    const x = e.clientX - rect.left - (rect.width - displayedWidth) / 2;
    const y = e.clientY - rect.top - (rect.height - displayedHeight) / 2;
    if (x < 0 || y < 0 || x > displayedWidth || y > displayedHeight) return null;
    return {
      x: (x / displayedWidth) * width,
      y: (y / displayedHeight) * height,
    };
  };
  const pointerDown = (e: PointerEvent<HTMLElement>, contain = false) => {
    if (macos || inputPending) return;
    const point = pointAt(e, contain);
    pointer.current = point ? { ...point, at: e.timeStamp } : null;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const pointerUp = (e: PointerEvent<HTMLElement>, contain = false) => {
    const from = pointer.current;
    pointer.current = null;
    const to = pointAt(e, contain);
    if (macos || !from || !to) return;
    const swipe = Math.hypot(to.x - from.x, to.y - from.y) > 10;
    if (!android && !swipe && e.timeStamp - from.at >= 500) {
      // TODO: send held touches when the simulator input adapter reports verified long-press support.
      setCaptureError("Long-press is not supported by this simulator stream yet.");
      return;
    }
    action({ action: swipe ? "swipe" : "tap", x: from.x, y: from.y, ...(swipe ? { toX: to.x, toY: to.y } : {}) });
  };
  const mode = stopped
    ? "Workspace stopped"
    : streamUrl
      ? "Live stream (MJPEG)"
      : macos
        ? "Window screenshots"
        : "Screenshots · up to 2 per second";

  return (
    <>
      <NativeLiveToolbar
        toolbarContent={toolbarContent}
        targets={targets}
        hasWeb={hasWeb}
        target={target}
        onTarget={onTarget}
      />
      <div className="native-live-controls" aria-label="Native build controls">
        <label>
          <span>Project</span>
          <select
            aria-label={android ? "Gradle project" : "Xcode project"}
            value={project?.path ?? ""}
            disabled={stopped || native.build.status === "running"}
            onChange={(e) => {
              setProject(e.target.value);
              setScheme("");
            }}
          >
            {projects.length ? (
              projects.map((p) => <option key={p.path}>{p.path}</option>)
            ) : (
              <option value="">{android ? "No Gradle project found" : "No Xcode project found"}</option>
            )}
          </select>
        </label>
        <label>
          <span>{android ? "App module" : "Scheme"}</span>
          <select
            aria-label={android ? "Android app module" : "Xcode scheme"}
            value={scheme}
            disabled={stopped || native.build.status === "running"}
            onChange={(e) => setScheme(e.target.value)}
          >
            {project?.schemes.length ? (
              project.schemes.map((s) => <option key={s}>{s}</option>)
            ) : (
              <option value="">{android ? "No app module found" : "No scheme found"}</option>
            )}
          </select>
        </label>
        {!macos && (
          <label>
            <span>Device</span>
            <select
              aria-label={android ? "Emulator device" : "Simulator device"}
              value={device?.udid ?? ""}
              disabled={stopped || native.build.status === "running"}
              onChange={(e) => {
                setDevice(e.target.value);
                setScreenshots(false);
                setShot(null);
                setCaptureError("");
              }}
            >
              {devices.length ? (
                devices.map((d) => (
                  <option key={d.udid} value={d.udid}>
                    {d.name} · {d.runtime}
                  </option>
                ))
              ) : (
                <option value="">{android ? "Create workspace emulator" : "Create workspace simulator"}</option>
              )}
            </select>
          </label>
        )}
        <button
          className="button primary small"
          disabled={stopped || build.isPending || native.build.status === "running" || !project || !scheme}
          onClick={() =>
            build.mutate({
              workspaceId: w.id,
              expectedRevision: revisionOf(w.id),
              project: project?.path,
              scheme,
              platform,
              ...(device && !macos ? { device: device.udid } : {}),
            })
          }
        >
          <Icon name="play" size={12} />
          {build.isPending || native.build.status === "running" ? "Building…" : "Build and run"}
        </button>
      </div>
      <div className="native-live-status" role="status" aria-label="Native build status">
        <span className={`dot ${native.build.status}`} />
        <span>
          {native.build.summary ||
            (android
              ? "Build output appears in the Android build terminal."
              : "Build output appears in the iOS build terminal.")}
        </span>
      </div>
      <div ref={stage} className="native-live-stage">
        {stopped ? (
          <div className="preview-empty">
            <Icon name="stop" size={26} />
            <h2>Workspace stopped</h2>
            <p>Start the workspace to build and run its app.</p>
          </div>
        ) : streamUrl ? (
          <>
            {/* The scoped viewer runs on the workspace's separate preview origin. */}
            {/* oxlint-disable react/iframe-missing-sandbox */}
            <iframe
              ref={frame}
              className="native-live-frame"
              title="Live iOS simulator"
              src={streamUrl}
              sandbox="allow-scripts allow-same-origin"
              onError={() => setScreenshots(true)}
            />
            {/* oxlint-enable react/iframe-missing-sandbox */}
            <div
              className="native-live-touchsurface"
              aria-label="Simulator touch screen"
              onPointerDown={(e) => pointerDown(e, true)}
              onPointerUp={(e) => pointerUp(e, true)}
              onPointerCancel={() => {
                pointer.current = null;
              }}
            />
          </>
        ) : shot?.image ? (
          <img
            className={`native-live-shot ${macos ? "macos" : ""}`}
            alt={
              macos ? "Live macOS app window" : android ? "Live Android emulator screen" : "Live iOS simulator screen"
            }
            src={`data:${shot.mimeType ?? "image/jpeg"};base64,${shot.image}`}
            draggable={false}
            onPointerDown={pointerDown}
            onPointerUp={pointerUp}
            onPointerCancel={() => {
              pointer.current = null;
            }}
          />
        ) : (
          <div className="preview-empty">
            <Icon name={macos ? "monitor" : "phone"} size={26} />
            <h2>
              {macos
                ? "Run the macOS app"
                : android
                  ? "Build an app for this emulator"
                  : "Build an app for this simulator"}
            </h2>
            <p>
              {captureError ||
                (android
                  ? "Select a project and app module, then build and run its app."
                  : "Select a project and scheme, then build and run its app.")}
            </p>
            {!macos && device && !activeDevice && (
              <button className="button small" disabled={inputPending} onClick={() => action({ action: "boot" })}>
                {android ? "Boot emulator" : "Boot simulator"}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="native-live-input">
        <span className="meta">{mode}</span>
        {!macos && (
          <>
            <button
              className="button ghost small"
              disabled={!activeDevice || inputPending}
              onClick={() => action({ action: "button", button: "home" })}
            >
              Home
            </button>
            {android && (
              <button
                className="button ghost small"
                disabled={!activeDevice || inputPending}
                onClick={() => action({ action: "button", button: "back" })}
              >
                Back
              </button>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!text) return;
                action({ action: "type", text });
                setText("");
              }}
            >
              <input
                aria-label={android ? "Type in emulator" : "Type in simulator"}
                placeholder="Type into the focused field"
                value={text}
                disabled={!activeDevice || inputPending}
                maxLength={5000}
                onChange={(e) => setText(e.target.value)}
              />
              <button className="button small" disabled={!text || !activeDevice || inputPending}>
                Type text
              </button>
            </form>
            {(streamUrl || screenshots) && (
              <button className="button ghost small" onClick={() => setScreenshots((value) => !value)}>
                {screenshots ? "Use live stream" : "Use screenshots"}
              </button>
            )}
          </>
        )}
      </div>
      {(captureError || native.message || macos) && (
        <div className="native-disclaimer">
          <Icon name="info" size={13} />
          <span>
            {captureError ||
              native.message ||
              "Window capture requires Screen Recording permission for Veltic Host. Use the app on your Mac to interact with it."}
          </span>
        </div>
      )}
    </>
  );
}
