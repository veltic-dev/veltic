/* cleanup area: the native state hook and toolbars, split from the preview views so
   those views can load lazily only for workspaces with native targets. */
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Workspace } from "@veltic/shared";
import { trpc } from "../../../lib/api.ts";
import { Icon } from "../../../lib/icons.tsx";
import { body } from "../hooks.ts";

export function useNativeState(w: Workspace) {
  return useQuery({
    ...trpc.agents.nativeState.queryOptions({ workspaceId: w.id }),
    enabled: body(w).engine === "live" && w.status !== "stopped",
    refetchInterval: 60_000,
  });
}

const LIVE_LABELS: Record<string, string> = {
  ios: "iOS · Simulator",
  macos: "macOS app",
  android: "Android · Emulator",
  web: "Web app",
};

export function NativeLiveToolbar({
  targets,
  hasWeb,
  target,
  onTarget,
  toolbarContent,
}: {
  targets: string[];
  hasWeb: boolean;
  target: string;
  onTarget: (target: string) => void;
  toolbarContent?: ReactNode;
}) {
  return (
    <div className="native-toolbar">
      <label>
        <span className="sr-only">App target</span>
        <select aria-label="App target" value={target} onChange={(e) => onTarget(e.target.value)}>
          {[...targets, ...(hasWeb ? ["web"] : [])].map((option) => (
            <option key={option} value={option}>
              {LIVE_LABELS[option] ?? option}
            </option>
          ))}
        </select>
      </label>
      <span className="native-mode">
        {target === "web" ? "Live preview" : target === "android" ? "Android SDK host" : "Mac with Xcode"}
      </span>
      {toolbarContent}
    </div>
  );
}

const LABELS: Record<string, string> = { ios: "iOS · SwiftUI", android: "Android · Kotlin Compose", web: "Web app" };

export function NativeToolbar({
  targets,
  hasWeb,
  target,
  onTarget,
  onReset,
  toolbarContent,
}: {
  targets: string[];
  hasWeb: boolean;
  target: string | null;
  onTarget: (target: string) => void;
  onReset?: () => void;
  toolbarContent?: ReactNode;
}) {
  const options = [...targets, ...(hasWeb ? ["web"] : [])];
  const chosen = target && options.includes(target) ? target : options[0]!;
  return (
    <div className="native-toolbar">
      <label>
        <span className="sr-only">App target</span>
        <select id="native-target" aria-label="App target" value={chosen} onChange={(e) => onTarget(e.target.value)}>
          {options.map((t) => (
            <option key={t} value={t}>
              {LABELS[t]}
            </option>
          ))}
        </select>
      </label>
      <span className={`native-mode${chosen === "web" ? "" : " native-concept"}`}>
        {chosen === "web" ? "Demo preview" : "Interactive concept"}
      </span>
      {chosen !== "web" && (
        <button className="icon-button" aria-label="Restart app preview" onClick={onReset}>
          <Icon name="refresh" size={14} />
        </button>
      )}
      {toolbarContent}
    </div>
  );
}
