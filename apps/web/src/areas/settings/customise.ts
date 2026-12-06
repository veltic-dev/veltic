import type { Prefs } from "@veltic/shared";
import { relativeTime } from "../../lib/format.ts";
import {
  AP_ACCENTS,
  AP_CODE_FONTS,
  AP_CODE_SIZES,
  AP_CONTRAST,
  AP_DENSITY,
  AP_FONTS,
  AP_MOTION,
  AP_RADII,
  AP_SCALES,
  AP_SURFACES,
  AP_THEMES,
  apHex,
  apValid,
  lookOf,
} from "./look.ts";

/* Make it yours (mockups-mvp/customise.js): one typed list of everything a developer can
   change about their own Veltic, shared by Settings, setups and the change history. Every
   change lands in the history with Undo; nothing here reaches a teammate or the organization. */
export const CU_HOME = {
  ask: "Ask box",
  needs: "Needs you",
  brief: "Morning brief",
  today: "Today",
  resume: "Pick up where you left off",
} as const;
export const CU_SIDE = {
  agents: "All my agents",
  companion: "Mobile companion",
  repositories: "Repositories",
} as const;
export const CU_KEYS = { standard: "Standard", goto: "G then a letter" } as const;
export const CU_RECAP = { off: "Off", friday: "Fridays at 16:00" } as const;
export const CU_OPEN = { home: "Home", last: "Last project", agents: "All my agents" } as const;
/* G then a letter. The phone companion is out of this app, so C isn't offered. */
export const CU_GOTO = { h: "Home", a: "All my agents", b: "Board", r: "Repositories", s: "Make it yours" } as const;
export const CU_SHOWCASE = [
  "Make Veltic calmer at night",
  "Make a theme from my brand colour #FF5A1F",
  "Make it feel like Linear",
  "Only buzz my phone for blockers",
  "Every Friday, send me a recap of my agents",
  "Hide the things I never use",
  "Create a reviewer role that’s strict about tests",
  "Add a command called Morning check",
];
export const NOTIFY_DEFAULTS = {
  answers: true,
  blockers: true,
  reviews: true,
  completion: false,
  quiet: false,
  from: "22:00",
  until: "08:00",
  privatePreview: true,
  brief: "off",
  recap: "off",
};
export const notificationsOf = (prefs: Prefs) => ({ ...NOTIFY_DEFAULTS, ...prefs.notifications });
export function layoutOf(prefs: Prefs) {
  const layout = prefs.layout ?? {};
  return {
    open: layout.open && layout.open in CU_OPEN ? layout.open : "home",
    sidebarPins: Boolean(layout.sidebarPins),
    home: homeOrder(layout.home),
    hidden: layout.hidden ?? [],
    side: layout.side ?? [],
    keys: layout.keys && layout.keys in CU_KEYS ? layout.keys : "standard",
  };
}
export function homeOrder(saved?: string[]) {
  const order = [...new Set([...(saved ?? []).filter((id) => id in CU_HOME), ...Object.keys(CU_HOME)])];
  if (!saved?.includes("brief")) {
    order.splice(order.indexOf("brief"), 1);
    order.splice(order.indexOf("needs") + 1, 0, "brief");
  }
  return order;
}

type Kind = "options" | "bool" | "shown" | "time" | "colour";
interface Setting {
  area: "Appearance" | "Layout" | "Home" | "Sidebar" | "Shortcuts" | "Notifications";
  label: string;
  kind: Kind;
  options?: Record<string, string>;
  get: (prefs: Prefs) => unknown;
  set: (prefs: Prefs, value: unknown) => Prefs;
}
const look = (
  key: keyof ReturnType<typeof apValid>,
  label: string,
  kind: Kind,
  options?: Record<string, string>,
): Setting => ({
  area: "Appearance",
  label,
  kind,
  ...(options ? { options } : {}),
  get: (prefs) => lookOf(prefs)[key],
  set: (prefs, value) => ({ ...prefs, appearance: { ...lookOf(prefs), [key]: value } }),
});
const layoutKey = (
  key: "open" | "sidebarPins" | "keys",
  area: Setting["area"],
  label: string,
  kind: Kind,
  options?: Record<string, string>,
): Setting => ({
  area,
  label,
  kind,
  ...(options ? { options } : {}),
  get: (prefs) => layoutOf(prefs)[key],
  set: (prefs, value) => ({ ...prefs, layout: { ...prefs.layout, [key]: value } }),
});
const flag = (list: "hidden" | "side", id: string, area: Setting["area"], label: string): Setting => ({
  area,
  label,
  kind: "shown",
  get: (prefs) => !layoutOf(prefs)[list].includes(id),
  set: (prefs, shown) => {
    const current = layoutOf(prefs)[list];
    return {
      ...prefs,
      layout: { ...prefs.layout, [list]: shown ? current.filter((x) => x !== id) : [...new Set([...current, id])] },
    };
  },
});
const note = (
  key: keyof typeof NOTIFY_DEFAULTS,
  label: string,
  kind: Kind = "bool",
  options?: Record<string, string>,
): Setting => ({
  area: "Notifications",
  label,
  kind,
  ...(options ? { options } : {}),
  get: (prefs) => notificationsOf(prefs)[key],
  set: (prefs, value) => ({ ...prefs, notifications: { ...notificationsOf(prefs), [key]: value } }),
});
const names = (options: Record<string, string | { name: string }>) =>
  Object.fromEntries(Object.entries(options).map(([id, v]) => [id, typeof v === "string" ? v : v.name]));
export const CU_SETTINGS: Record<string, Setting> = {
  theme: look("theme", "Theme", "options", AP_THEMES),
  custom: look("custom", "Your colour", "colour"),
  accent: look("accent", "Accent", "options", { ...names(AP_ACCENTS), custom: "Your colour" }),
  surface: look("surface", "Background", "options", AP_SURFACES),
  contrast: look("contrast", "Contrast", "options", AP_CONTRAST),
  density: look("density", "Density", "options", AP_DENSITY),
  font: look("font", "Interface font", "options", AP_FONTS),
  codeFont: look("codeFont", "Code font", "options", AP_CODE_FONTS),
  radius: look("radius", "Corners", "options", AP_RADII),
  scale: look("scale", "Text size", "options", AP_SCALES),
  tint: look("tint", "Project tints", "bool"),
  codeSize: look("codeSize", "Code text size", "options", AP_CODE_SIZES),
  motion: {
    area: "Appearance",
    label: "Motion",
    kind: "options",
    options: AP_MOTION,
    get: (prefs) => (lookOf(prefs).reduceMotion ? "reduced" : "full"),
    set: (prefs, value) => ({ ...prefs, appearance: { ...lookOf(prefs), reduceMotion: value === "reduced" } }),
  },
  open: layoutKey("open", "Layout", "Open Veltic to", "options", CU_OPEN),
  sidebarPins: layoutKey("sidebarPins", "Layout", "Pinned projects in the sidebar", "bool"),
  homeAsk: flag("hidden", "ask", "Home", "Ask box"),
  homeBrief: flag("hidden", "brief", "Home", "Morning brief"),
  homeToday: flag("hidden", "today", "Home", "Today"),
  homeResume: flag("hidden", "resume", "Home", "Pick up where you left off"),
  sideAgents: flag("side", "agents", "Sidebar", "All my agents"),
  sideCompanion: flag("side", "companion", "Sidebar", "Mobile companion"),
  sideRepositories: flag("side", "repositories", "Sidebar", "Repositories"),
  keys: layoutKey("keys", "Shortcuts", "Navigation keys", "options", CU_KEYS),
  notifyAnswers: note("answers", "Agent needs an answer"),
  notifyBlockers: note("blockers", "Work is blocked"),
  notifyReviews: note("reviews", "Shared review is ready"),
  notifyCompletion: note("completion", "Work completes"),
  lockPrivate: note("privatePreview", "Hide details on the lock screen"),
  quiet: note("quiet", "Quiet hours"),
  quietFrom: note("from", "Quiet from", "time"),
  quietUntil: note("until", "Quiet until", "time"),
  recap: note("recap", "Weekly recap", "options", CU_RECAP),
};

export function cuCoerce(key: string, value: unknown) {
  const s = CU_SETTINGS[key];
  if (!s) return undefined;
  if (s.kind === "bool" || s.kind === "shown") return typeof value === "boolean" ? value : undefined;
  if (s.kind === "time") return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value)) ? String(value) : undefined;
  if (s.kind === "colour") return apHex(value) || undefined;
  return s.options && String(value) in s.options ? String(value) : undefined;
}
export const cuSnapshot = (prefs: Prefs) =>
  Object.fromEntries(Object.entries(CU_SETTINGS).map(([key, s]) => [key, s.get(prefs)])) as Record<string, unknown>;
export function cuShow(key: string, value: unknown, custom = "") {
  const s = CU_SETTINGS[key];
  if (!s) return String(value);
  if (key === "accent" && value === "custom") return `Your colour ${custom}`.trim();
  if (s.kind === "shown") return value ? "Shown" : "Hidden";
  if (s.kind === "bool") return value ? "On" : "Off";
  if (s.kind === "colour") return String(value || "None");
  if (s.kind === "time") return String(value);
  return s.options?.[String(value)] ?? String(value);
}

/* ---------- History ---------- */
export interface Change {
  key: string;
  from: unknown;
  to: unknown;
}
export interface Extra {
  type: "command";
  id: string;
  name: string;
}
export interface HistoryEntry {
  id: string;
  at: number;
  by: "you" | "ask";
  title: string;
  changes: Change[];
  extras: Extra[];
  undone?: number;
}
export const historyOf = (prefs: Prefs) => (prefs.history ?? []) as unknown as HistoryEntry[];
/* Applies a change to the document and records what moved, newest first, keeping 20. */
export function cuTrack(
  prefs: Prefs,
  title: string,
  change: (prefs: Prefs) => Prefs,
  extras: Extra[] = [],
): { prefs: Prefs; entry: HistoryEntry | null } {
  const before = cuSnapshot(prefs);
  const next = change(prefs);
  const after = cuSnapshot(next);
  const changes = Object.keys(CU_SETTINGS)
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map((key) => ({ key, from: before[key], to: after[key] }));
  if (!changes.length && !extras.length) return { prefs: next, entry: null };
  const entry: HistoryEntry = { id: crypto.randomUUID(), at: Date.now(), by: "you", title, changes, extras };
  return {
    prefs: { ...next, history: [entry, ...historyOf(next)].slice(0, 20) as unknown as Prefs["history"] },
    entry,
  };
}
const ordered = <T extends { key: string }>(changes: T[]) =>
  [...changes].sort((a, b) => (a.key === "custom" ? -1 : b.key === "custom" ? 1 : 0));
export function cuApply(prefs: Prefs, changes: Array<{ key: string; value: unknown }>) {
  let next = prefs;
  for (const c of ordered(changes)) {
    const value = cuCoerce(c.key, c.value);
    if (value !== undefined) next = CU_SETTINGS[c.key]!.set(next, value);
  }
  return next;
}
/* Undo restores only the settings that haven't changed since. */
export function cuUndo(prefs: Prefs, id: string): { prefs: Prefs; kept: string[] } | null {
  const history = historyOf(prefs);
  const entry = history.find((e) => e.id === id);
  if (!entry || entry.undone) return null;
  const now = cuSnapshot(prefs);
  const revert = entry.changes.filter((c) => JSON.stringify(now[c.key]) === JSON.stringify(c.to));
  const kept = entry.changes.filter((c) => !revert.includes(c)).map((c) => CU_SETTINGS[c.key]?.label ?? c.key);
  let next = cuApply(
    prefs,
    revert.map((c) => ({ key: c.key, value: c.from })),
  );
  for (const extra of entry.extras ?? [])
    if (extra.type === "command") next = { ...next, commands: (next.commands ?? []).filter((c) => c.id !== extra.id) };
  next = {
    ...next,
    history: history.map((e) => (e.id === id ? { ...e, undone: Date.now() } : e)) as unknown as Prefs["history"],
  };
  return { prefs: next, kept };
}
export const cuUndoNote = (kept: string[]) =>
  kept.length ? `Undone, except ${kept.join(", ")}, which changed since.` : "Undone. Your previous setup is back.";
export function cuSummary(entry: HistoryEntry) {
  const parts = entry.changes.map((c) => `${CU_SETTINGS[c.key]?.label ?? c.key}: ${cuShow(c.key, c.to)}`);
  for (const extra of entry.extras ?? []) parts.push(`Command “${extra.name}”`);
  return parts.length > 3 ? `${parts.slice(0, 3).join(" · ")} and ${parts.length - 3} more` : parts.join(" · ");
}
export function cuWhen(at: number) {
  return relativeTime(new Date(at).toISOString());
}

/* ---------- Setups ---------- */
export const CU_SETUPS: Record<string, { name: string; note: string; changes: Record<string, unknown> }> = {
  calm: {
    name: "Calm evening",
    note: "Follows your system into dark at night, warmer surfaces, less motion and quiet hours.",
    changes: {
      theme: "system",
      accent: "sage",
      surface: "warm",
      motion: "reduced",
      quiet: true,
      quietFrom: "22:00",
      quietUntil: "08:00",
      notifyCompletion: false,
    },
  },
  focus: {
    name: "Focus",
    note: "Only what needs you on Home, and only questions and blockers on your phone.",
    changes: {
      density: "compact",
      accent: "slate",
      homeToday: false,
      homeResume: false,
      sideCompanion: false,
      notifyReviews: false,
      notifyCompletion: false,
    },
  },
  crisp: {
    name: "Crisp",
    note: "Compact rows, cool greys, sharp corners and G-then-a-letter jumps.",
    changes: { theme: "dark", accent: "violet", surface: "cool", density: "compact", radius: "sharp", keys: "goto" },
  },
  terminal: {
    name: "Terminal",
    note: "Mono everywhere, near-black surfaces and a teal accent.",
    changes: { theme: "dark", surface: "pure", accent: "teal", font: "mono", radius: "sharp", codeSize: "14" },
  },
  paper: {
    name: "Paper",
    note: "Light and warm, rounder corners and larger text.",
    changes: {
      theme: "light",
      surface: "warm",
      accent: "clay",
      radius: "round",
      scale: "large",
      density: "comfortable",
    },
  },
  clear: {
    name: "High legibility",
    note: "Higher contrast, larger text and code, and less motion.",
    changes: { contrast: "more", scale: "large", motion: "reduced", codeSize: "16" },
  },
};
export const setupChanges = (id: string) =>
  Object.entries(CU_SETUPS[id]?.changes ?? {}).map(([key, value]) => ({ key, value }));
export function setupLook(prefs: Prefs, id: string) {
  return apValid({ ...lookOf(prefs), ...(CU_SETUPS[id]?.changes ?? {}) });
}
