import type { Prefs } from "@veltic/shared";
import { syncThemeColor } from "../../lib/theme-color.ts";

/* How Veltic looks for you (mockups-mvp/appearance.js): theme, accent or your own colour,
   contrast, density, background, fonts, corners, text size, project tints, code size and
   motion. Applied as data attributes on <html>, and mirrored to localStorage for the pre-paint
   script in index.html so nothing flashes on load. */
export const AP_KEY = "veltic.appearance.v1";
export const AP_THEMES = { dark: "Dark", light: "Light", system: "System" } as const;
export const AP_ACCENTS = {
  violet: { name: "Lavender", dark: "#b5baf5", light: "#5a5fd0" },
  sky: { name: "Sky", dark: "#9cc6f2", light: "#276db3" },
  teal: { name: "Teal", dark: "#8fd4cc", light: "#137870" },
  sage: { name: "Sage", dark: "#9fd0b0", light: "#2b7850" },
  amber: { name: "Amber", dark: "#e6c47c", light: "#8a610a" },
  clay: { name: "Clay", dark: "#e5b392", light: "#9f5832" },
  rose: { name: "Rose", dark: "#eeaac0", light: "#b2426a" },
  slate: { name: "Slate", dark: "#c3c7d2", light: "#565d6e" },
} as const;
export const AP_CONTRAST = { standard: "Standard", more: "Higher" } as const;
export const AP_DENSITY = { comfortable: "Comfortable", compact: "Compact" } as const;
export const AP_SURFACES = { neutral: "Neutral", warm: "Warm", cool: "Cool", pure: "Pure" } as const;
export const AP_FONTS = { geist: "Geist", system: "System", mono: "Mono" } as const;
export const AP_CODE_FONTS = { jetbrains: "JetBrains Mono", system: "System mono" } as const;
export const AP_RADII = { sharp: "Sharp", default: "Default", round: "Round" } as const;
export const AP_SCALES = { default: "Default", large: "Larger" } as const;
export const AP_CODE_SIZES = { "12": "12 px", "14": "14 px", "16": "16 px" } as const;
export const AP_MOTION = { full: "Full", reduced: "Reduced" } as const;
export const AP_OPEN = {
  home: "Home: Needs you and Today",
  last: "The last project you used",
  agents: "All my agents",
} as const;

export interface Look {
  theme: keyof typeof AP_THEMES;
  accent: string;
  custom: string;
  contrast: keyof typeof AP_CONTRAST;
  density: keyof typeof AP_DENSITY;
  surface: keyof typeof AP_SURFACES;
  font: keyof typeof AP_FONTS;
  codeFont: keyof typeof AP_CODE_FONTS;
  radius: keyof typeof AP_RADII;
  scale: keyof typeof AP_SCALES;
  tint: boolean;
  codeSize: keyof typeof AP_CODE_SIZES;
  reduceMotion: boolean;
}
export const AP_DEFAULT: Look = {
  theme: "dark",
  accent: "violet",
  custom: "",
  contrast: "standard",
  density: "comfortable",
  surface: "neutral",
  font: "geist",
  codeFont: "jetbrains",
  radius: "default",
  scale: "default",
  tint: false,
  codeSize: "12",
  reduceMotion: false,
};
export const AP_LOOK = ["surface", "font", "codeFont", "radius", "scale"] as const;

export function apHex(value: unknown) {
  const hex = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/, "#$1$1$2$2$3$3");
  return /^#?[0-9a-f]{6}$/.test(hex) ? (hex.startsWith("#") ? hex : `#${hex}`) : "";
}
const pick = <T extends object>(options: T, value: unknown, fallback: keyof T) =>
  (typeof value === "string" && value in options ? value : fallback) as keyof T;
export function apValid(a: Partial<Record<keyof Look, unknown>> = {}): Look {
  const custom = apHex(a.custom);
  return {
    theme: pick(AP_THEMES, a.theme, AP_DEFAULT.theme),
    accent:
      (typeof a.accent === "string" && a.accent in AP_ACCENTS) || (a.accent === "custom" && custom)
        ? String(a.accent)
        : AP_DEFAULT.accent,
    custom,
    contrast: pick(AP_CONTRAST, a.contrast, AP_DEFAULT.contrast),
    density: pick(AP_DENSITY, a.density, AP_DEFAULT.density),
    surface: pick(AP_SURFACES, a.surface, AP_DEFAULT.surface),
    font: pick(AP_FONTS, a.font, AP_DEFAULT.font),
    codeFont: pick(AP_CODE_FONTS, a.codeFont, AP_DEFAULT.codeFont),
    radius: pick(AP_RADII, a.radius, AP_DEFAULT.radius),
    scale: pick(AP_SCALES, a.scale, AP_DEFAULT.scale),
    tint: a.tint === true,
    codeSize: pick(AP_CODE_SIZES, String(a.codeSize ?? ""), AP_DEFAULT.codeSize),
    reduceMotion: a.reduceMotion === true,
  };
}
export const lookOf = (prefs: Prefs | undefined) => apValid(prefs?.appearance ?? {});

/* A brand colour becomes two accents: light enough to read on dark surfaces, deep enough for
   white ones. Lightness is pinned in OKLCH so any hue keeps the built-in contrast. */
export function apOklab([r, g, b]: number[]) {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [lr, lg, lb] = [r ?? 0, g ?? 0, b ?? 0].map((c) => lin(c / 255)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ] as [number, number, number];
}
function apRgb([L, a, b]: [number, number, number]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const gamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(gamma);
}
const channels = (hex: string) => (hex.match(/[0-9a-f]{2}/g) ?? ["00", "00", "00"]).map((h) => parseInt(h, 16));
function apTone(hex: string, lightness: number, maxChroma: number) {
  const [, a, b] = apOklab(channels(hex));
  const hue = Math.atan2(b, a);
  for (let chroma = Math.min(maxChroma, Math.hypot(a, b)); chroma >= 0; chroma -= 0.005) {
    const rgb = apRgb([lightness, chroma * Math.cos(hue), chroma * Math.sin(hue)]);
    if (rgb.every((c) => c >= -0.001 && c <= 1.001))
      return `#${rgb
        .map((c) =>
          Math.round(Math.min(1, Math.max(0, c)) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`;
  }
  return lightness > 0.5 ? "#c3c7d2" : "#565d6e";
}
export const apAccentPair = (hex: string) => ({ dark: apTone(hex, 0.82, 0.13), light: apTone(hex, 0.5, 0.17) });
export const apCustomVars = (a: Pick<Look, "accent" | "custom">) => {
  const pair = a.accent === "custom" && a.custom ? apAccentPair(a.custom) : null;
  return pair ? ({ "--custom-dark": pair.dark, "--custom-light": pair.light } as Record<string, string>) : {};
};

const systemLight = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches;
export const apResolve = (theme: Look["theme"]) => (theme === "system" ? (systemLight() ? "light" : "dark") : theme);
export function apAttributes(a: Look) {
  return {
    theme: apResolve(a.theme),
    themePref: a.theme,
    accent: a.accent,
    contrast: a.contrast,
    density: a.density,
    ...Object.fromEntries(AP_LOOK.map((k) => [k, a[k] || AP_DEFAULT[k]])),
  } as Record<string, string>;
}
/* data-* attributes for a preview element, as the mockup's apPreview writes them. */
export const dataAttributes = (a: Look) =>
  Object.fromEntries(
    Object.entries(apAttributes(a)).map(([k, v]) => [`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, v]),
  );
export function apSetAttributes(el: HTMLElement, a: Look) {
  for (const [key, value] of Object.entries(apAttributes(a))) el.dataset[key] = value;
  const vars = apCustomVars(a);
  for (const key of ["--custom-dark", "--custom-light"])
    if (vars[key]) el.style.setProperty(key, vars[key]);
    else el.style.removeProperty(key);
}
/* A theme change lands at once: transitions would fade some surfaces while others snap. */
function apInstant(change: () => void) {
  const root = document.documentElement;
  root.classList.add("ap-switching");
  change();
  void root.offsetHeight;
  const done = () => root.classList.remove("ap-switching");
  requestAnimationFrame(() => requestAnimationFrame(done));
  setTimeout(done, 100);
}
/* Applies a look to the whole page. Inside a project with tints on, its identity colour is
   the accent there. */
export function applyLook(look: Look, projectColor?: string) {
  const root = document.documentElement;
  const accent = look.tint && projectColor && projectColor in AP_ACCENTS ? projectColor : look.accent;
  apInstant(() => apSetAttributes(root, { ...look, accent }));
  root.style.setProperty("--code-size", `${look.codeSize}px`);
  root.classList.toggle("st-reduce-motion", look.reduceMotion);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", root.dataset.theme ?? "dark");
  syncThemeColor();
}
export function readMirror(): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem(AP_KEY) || "{}") || {};
  } catch {
    return {};
  }
}
/* The small copy index.html reads before first paint, plus the last project you opened. */
export function mirrorLook(look: Look, extra: Record<string, unknown> = {}) {
  const pair = look.accent === "custom" && look.custom ? apAccentPair(look.custom) : null;
  const next = {
    ...readMirror(),
    theme: look.theme,
    accent: look.accent,
    contrast: look.contrast,
    density: look.density,
    ...Object.fromEntries(AP_LOOK.map((k) => [k, look[k]])),
    customDark: pair?.dark ?? "",
    customLight: pair?.light ?? "",
    codeSize: look.codeSize,
    reduceMotion: look.reduceMotion,
    ...extra,
  };
  try {
    localStorage.setItem(AP_KEY, JSON.stringify(next));
  } catch {
    /* Storage can be full or blocked; the look still applies for this page. */
  }
}

/* ---------- Theme links ---------- */
export function apEncode(a: Look) {
  const accent = a.accent === "custom" && a.custom ? `x${a.custom.slice(1)}` : a.accent;
  const look = AP_LOOK.map((k) => a[k] || AP_DEFAULT[k]);
  const plain = AP_LOOK.every((k, i) => look[i] === AP_DEFAULT[k]);
  return [a.theme, accent, a.contrast, a.density, ...(plain ? [] : look)].join(".");
}
export function apDecode(text: string | null): Partial<Look> | null {
  const [theme = "", accentPart = "", contrast = "", density = "", ...look] = String(text || "").split(".");
  const custom = /^x[0-9a-f]{6}$/i.test(accentPart) ? `#${accentPart.slice(1).toLowerCase()}` : "";
  const accent = custom ? "custom" : accentPart;
  if (
    !(theme in AP_THEMES) ||
    !(accent in AP_ACCENTS || custom) ||
    !(contrast in AP_CONTRAST) ||
    !(density in AP_DENSITY)
  )
    return null;
  const options: Record<string, object> = {
    surface: AP_SURFACES,
    font: AP_FONTS,
    codeFont: AP_CODE_FONTS,
    radius: AP_RADII,
    scale: AP_SCALES,
  };
  const extra = Object.fromEntries(
    AP_LOOK.map((k, i) => [k, look[i] && look[i] in (options[k] ?? {}) ? look[i] : AP_DEFAULT[k]]),
  );
  return { theme, accent, ...(custom ? { custom } : {}), contrast, density, ...extra } as Partial<Look>;
}
export function apDescribe(a: Look) {
  const look = [
    a.surface !== "neutral" && `${AP_SURFACES[a.surface]} background`,
    a.font !== "geist" && `${AP_FONTS[a.font]} font`,
    a.radius !== "default" && `${AP_RADII[a.radius]} corners`,
    a.scale === "large" && "Larger text",
  ];
  return [
    AP_THEMES[a.theme],
    a.accent === "custom"
      ? `Your colour ${a.custom}`
      : (AP_ACCENTS[a.accent as keyof typeof AP_ACCENTS]?.name ?? a.accent),
    a.contrast === "more" ? "Higher contrast" : "",
    AP_DENSITY[a.density],
    ...look,
  ]
    .filter(Boolean)
    .join(" · ");
}
export const themeLink = (a: Look) => new URL(`/?theme=${encodeURIComponent(apEncode(a))}`, location.href).href;
