import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useOpenSettings } from "../areas/settings/open.tsx";
import { useDialog } from "../lib/dialog.tsx";
import { usePrefs } from "../lib/prefs.ts";
import { useProjects } from "../lib/session.ts";
import { MAC } from "./palette-trigger.tsx";

/* G then a letter (mockups-mvp/customise.js CU_GOTO), when Shortcuts → Navigation keys is
   "G then a letter", and ? for the list of every shortcut. */
export const GOTO: Record<string, string> = {
  h: "Home",
  a: "All my agents",
  b: "Board",
  r: "Repositories",
  s: "Make it yours",
};
const typing = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest("input, textarea, select, [contenteditable]"));

export function useShortcutsDialog() {
  const dialog = useDialog();
  const prefs = usePrefs();
  return () => {
    const mod = MAC ? "⌘" : "Ctrl";
    const keys = (...k: string[]) => k.map((key) => <kbd key={key}>{key}</kbd>);
    const goto = prefs.layout?.keys === "goto";
    const groups: Array<[string, Array<[React.ReactNode, string]>]> = [
      [
        "Everywhere",
        [
          [keys(mod, "K"), "Open the command palette"],
          [keys("Esc"), "Close a dialog, menu or picker"],
        ],
      ],
      ["Board", [[keys("/"), "Search the board"]]],
      [
        "Writing",
        [
          [keys("Enter"), "Send a message to an agent"],
          [keys("Shift", "Enter"), "Add a line"],
          [keys(mod, "Enter"), "Create a project or start an agent"],
        ],
      ],
      [
        "Lists, menus and pickers",
        [
          [keys("↑", "↓"), "Move between items"],
          [keys("Enter"), "Choose"],
          [keys("Home", "End"), "First or last menu item"],
        ],
      ],
      [
        "Agent workspace",
        [
          [keys("←", "→"), "Resize a focused divider"],
          [keys("Home"), "Reset a focused divider"],
        ],
      ],
      [
        "Go to",
        goto
          ? Object.entries(GOTO).map(([key, label]): [React.ReactNode, string] => [keys("G", key.toUpperCase()), label])
          : [[keys("G", "…"), "Turn on G then a letter in Shortcuts"]],
      ],
    ];
    dialog.open({
      title: "Keyboard shortcuts",
      body: (
        <div className="ap-keys">
          {groups.map(([title, rows]) => (
            <section key={title}>
              <h3>{title}</h3>
              <dl>
                {rows.map(([k, what]) => (
                  <div key={what}>
                    <dt>{k}</dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      ),
      footer: (
        <button className="button primary" onClick={dialog.close}>
          Done
        </button>
      ),
    });
  };
}

export function useGotoKeys(projectId: string | undefined, paletteOpen: boolean) {
  const prefs = usePrefs();
  const projects = useProjects();
  const navigate = useNavigate();
  const openSettings = useOpenSettings();
  const shortcuts = useShortcutsDialog();
  const pending = useRef(0);
  const enabled = prefs.layout?.keys === "goto";
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || typing(e.target) || paletteOpen) return;
      if (document.querySelector("dialog[open]")) return;
      const key = e.key.toLowerCase();
      if (key === "?") {
        e.preventDefault();
        shortcuts();
        return;
      }
      if (pending.current && Date.now() - pending.current < 1200 && GOTO[key]) {
        e.preventDefault();
        pending.current = 0;
        const project =
          projects.data?.find((p) => p.id === projectId) ??
          projects.data?.find((p) => p.id === prefs.lastProject) ??
          projects.data?.[0];
        if (key === "h") void navigate({ to: "/" });
        if (key === "a") void navigate({ to: "/agents" });
        if (key === "s") openSettings({ scope: "personal", section: "yours" });
        if (key === "b" && project) void navigate({ to: "/projects/$projectId", params: { projectId: project.id } });
        if (key === "r" && project)
          void navigate({ to: "/projects/$projectId/repositories", params: { projectId: project.id } });
        return;
      }
      pending.current = key === "g" ? Date.now() : 0;
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [enabled, paletteOpen, projectId, projects.data, prefs.lastProject, navigate, openSettings, shortcuts]);
}
