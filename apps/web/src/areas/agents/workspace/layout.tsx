import { useCallback, useRef, useState, type RefObject } from "react";

/* Pane sizes, a collapsed conversation, a full-width conversation and expanded terminals,
   saved per developer and workspace in veltic.mvp.layouts.v1 (mockups-mvp/workspace.js).
   Presentation only: resizing never touches services or reloads the preview. */
const LAYOUT_KEY = "veltic.mvp.layouts.v1";
export interface Layout {
  progressWidth: number;
  terminalHeight: number;
  collapsed: boolean;
  /* The conversation fills the workspace, like a chat app; the preview stays loaded, hidden. */
  chatOnly: boolean;
  expanded: boolean;
  closedPreviewServices: string[];
}
export const CHAT_WIDTH = { initial: 420, min: 280, max: 760 };
/* The width layouts were saved with before the conversation got wider. */
const OLD_DEFAULT_WIDTH = 320;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const defaultLayout = (native: boolean): Layout => ({
  progressWidth: CHAT_WIDTH.initial,
  terminalHeight: native ? 160 : 250,
  collapsed: false,
  chatOnly: false,
  expanded: false,
  closedPreviewServices: [],
});

function read(key: string, native: boolean): Layout {
  let saved: Partial<Layout> = {};
  try {
    saved = (JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Record<string, Partial<Layout>>)[key] ?? {};
  } catch {
    saved = {};
  }
  const layout = { ...defaultLayout(native), ...saved };
  const width = Number(layout.progressWidth);
  return {
    ...layout,
    progressWidth: clamp(
      !width || width === OLD_DEFAULT_WIDTH ? CHAT_WIDTH.initial : width,
      CHAT_WIDTH.min,
      CHAT_WIDTH.max,
    ),
    terminalHeight: clamp(Number(layout.terminalHeight) || 250, 140, 520),
    collapsed: Boolean(layout.collapsed) && !layout.chatOnly,
    chatOnly: Boolean(layout.chatOnly),
    expanded: Boolean(layout.expanded),
    closedPreviewServices: Array.isArray(layout.closedPreviewServices)
      ? layout.closedPreviewServices.filter((id): id is string => typeof id === "string")
      : [],
  };
}
function persist(key: string, layout: Layout) {
  let all: Record<string, Layout> = {};
  try {
    all = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Record<string, Layout>;
  } catch {
    all = {};
  }
  all[key] = layout;
  localStorage.setItem(LAYOUT_KEY, JSON.stringify(all));
}

export function useLayout(key: string, native: boolean) {
  const [layout, setLayout] = useState(() => read(key, native));
  const update = useCallback(
    (patch: Partial<Layout>, save = true) =>
      setLayout((current) => {
        const next = { ...current, ...patch };
        if (save) persist(key, next);
        return next;
      }),
    [key],
  );
  const reset = useCallback(() => update(defaultLayout(native)), [native, update]);
  return { layout, update, reset, save: () => persist(key, layout) };
}

/* A separator that resizes by pointer drag or arrow keys; Home or double-click resets it. */
export function Divider({
  axis,
  layout,
  update,
  native,
  grid,
}: {
  axis: "progress" | "terminal";
  layout: Layout;
  update: (patch: Partial<Layout>, save?: boolean) => void;
  native: boolean;
  grid: RefObject<HTMLDivElement | null>;
}) {
  const vertical = axis === "progress";
  const prop = vertical ? "progressWidth" : "terminalHeight";
  const [min, max] = vertical ? [CHAT_WIDTH.min, CHAT_WIDTH.max] : [140, 520];
  const drag = useRef<{ id: number; start: number; initial: number } | null>(null);
  const value = layout[prop];
  return (
    <div
      className={`pane-divider ${vertical ? "vertical" : "horizontal"}`}
      role="separator"
      tabIndex={0}
      aria-label={vertical ? "Resize conversation pane" : "Resize terminal pane"}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      data-resize={axis}
      title="Drag to resize. Arrow keys adjust. Double-click to reset."
      onPointerDown={(e) => {
        if (e.button !== 0 || innerWidth <= 760) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, start: vertical ? e.clientX : e.clientY, initial: value };
        document.body.classList.add("resizing");
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const box = grid.current?.getBoundingClientRect();
        const limit = box ? (vertical ? Math.min(max, box.width - 360) : Math.min(max, box.height - 170)) : max;
        const delta = vertical ? e.clientX - d.start : d.start - e.clientY;
        update({ [prop]: clamp(d.initial + delta, min, Math.max(min, limit)) }, false);
      }}
      onPointerUp={() => {
        if (!drag.current) return;
        drag.current = null;
        document.body.classList.remove("resizing");
        update({}, true);
      }}
      onPointerCancel={() => {
        drag.current = null;
        document.body.classList.remove("resizing");
      }}
      onDoubleClick={() => update({ [prop]: defaultLayout(native)[prop] })}
      onKeyDown={(e) => {
        const keys = vertical ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
        if (![...keys, "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const next =
          e.key === "Home"
            ? defaultLayout(native)[prop]
            : e.key === "End"
              ? max
              : value + (["ArrowRight", "ArrowUp"].includes(e.key) ? 20 : -20);
        update({ [prop]: clamp(next, min, max) });
      }}
    />
  );
}
