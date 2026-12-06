/* Make it yours: theme, accent, contrast, density and project tints per demo user, plus
   where Veltic opens and pinned projects in the sidebar. Each page's <head> applies the
   copy kept in AP_KEY before first paint; this file keeps that copy in sync. */
const AP_KEY = "veltic.mvp.appearance.v1";
const AP_THEMES = { dark: "Dark", light: "Light", system: "System" };
/* Accents match the project identity colours, so a project can tint its own tab. */
const AP_ACCENTS = {
  violet: { name: "Lavender", dark: "#b5baf5", light: "#5a5fd0" },
  sky: { name: "Sky", dark: "#9cc6f2", light: "#276db3" },
  teal: { name: "Teal", dark: "#8fd4cc", light: "#137870" },
  sage: { name: "Sage", dark: "#9fd0b0", light: "#2b7850" },
  amber: { name: "Amber", dark: "#e6c47c", light: "#8a610a" },
  clay: { name: "Clay", dark: "#e5b392", light: "#9f5832" },
  rose: { name: "Rose", dark: "#eeaac0", light: "#b2426a" },
  slate: { name: "Slate", dark: "#c3c7d2", light: "#565d6e" },
};
const AP_CONTRAST = { standard: "Standard", more: "Higher" };
const AP_DENSITY = { comfortable: "Comfortable", compact: "Compact" };
const AP_SURFACES = { neutral: "Neutral", warm: "Warm", cool: "Cool", pure: "Pure" };
const AP_FONTS = { geist: "Geist", system: "System", mono: "Mono" };
const AP_CODE_FONTS = { jetbrains: "JetBrains Mono", system: "System mono" };
const AP_RADII = { sharp: "Sharp", default: "Default", round: "Round" };
const AP_SCALES = { default: "Default", large: "Larger" };
const AP_OPEN = { home: "Home: Needs you and Today", last: "The last project you used", agents: "All my agents" };
const AP_DEFAULT = { theme: "dark", accent: "violet", custom: "", contrast: "standard", density: "comfortable", surface: "neutral", font: "geist", codeFont: "jetbrains", radius: "default", scale: "default", tint: false };
const AP_LOOK = ["surface", "font", "codeFont", "radius", "scale"];
const apSystemLight = matchMedia("(prefers-color-scheme: light)");
let apLeaving = false;

function apHex(value) {
  const hex = String(value || "").trim().toLowerCase().replace(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/, "#$1$1$2$2$3$3");
  return /^#?[0-9a-f]{6}$/.test(hex) ? (hex.startsWith("#") ? hex : `#${hex}`) : "";
}
function apValid(a = {}) {
  const custom = apHex(a.custom);
  const pick = (options, key) => (options[a[key]] ? a[key] : AP_DEFAULT[key]);
  return {
    theme: pick(AP_THEMES, "theme"),
    accent: AP_ACCENTS[a.accent] || (a.accent === "custom" && custom) ? a.accent : AP_DEFAULT.accent,
    custom,
    contrast: pick(AP_CONTRAST, "contrast"),
    density: pick(AP_DENSITY, "density"),
    surface: pick(AP_SURFACES, "surface"),
    font: pick(AP_FONTS, "font"),
    codeFont: pick(AP_CODE_FONTS, "codeFont"),
    radius: pick(AP_RADII, "radius"),
    scale: pick(AP_SCALES, "scale"),
    tint: a.tint === true,
  };
}
/* A brand colour becomes two accents: light enough to read on dark surfaces, deep enough
   for white ones. Lightness is pinned in OKLCH so any hue keeps the built-in contrast. */
function apOklab([r, g, b]) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  [r, g, b] = [r, g, b].map((c) => lin(c / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function apRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const gamma = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(gamma);
}
function apTone(hex, lightness, maxChroma) {
  const [, a, b] = apOklab(hex.match(/[0-9a-f]{2}/g).map((h) => parseInt(h, 16)));
  const hue = Math.atan2(b, a);
  for (let chroma = Math.min(maxChroma, Math.hypot(a, b)); chroma >= 0; chroma -= 0.005) {
    const rgb = apRgb([lightness, chroma * Math.cos(hue), chroma * Math.sin(hue)]);
    if (rgb.every((c) => c >= -0.001 && c <= 1.001)) return `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("")}`;
  }
  return lightness > 0.5 ? "#c3c7d2" : "#565d6e";
}
function apAccentPair(hex) {
  return { dark: apTone(hex, 0.82, 0.13), light: apTone(hex, 0.5, 0.17) };
}
function apAccentStyle(el, a) {
  const pair = a.accent === "custom" && a.custom ? apAccentPair(a.custom) : null;
  for (const [key, value] of Object.entries({ "--custom-dark": pair?.dark, "--custom-light": pair?.light }))
    if (value) el.style.setProperty(key, value);
    else el.style.removeProperty(key);
}
function apPrefs() {
  if (typeof stPerson === "function") return stPerson();
  state.preferences ||= {};
  return (state.preferences[state.viewer] ||= {});
}
function apGet() {
  return apValid(apPrefs().appearance);
}
function apResolve(theme) {
  return theme === "system" ? (apSystemLight.matches ? "light" : "dark") : theme;
}
function apAttributes(a) {
  return { theme: apResolve(a.theme), themePref: a.theme, accent: a.accent, contrast: a.contrast, density: a.density, ...Object.fromEntries(AP_LOOK.map((k) => [k, a[k] || AP_DEFAULT[k]])) };
}
function apSetAttributes(el, a) {
  for (const [key, value] of Object.entries(apAttributes(a))) el.dataset[key] = value;
  apAccentStyle(el, a);
}
/* Inside a project with tints on, its identity colour becomes the accent. */
function apProjectAccent(a) {
  const project = a.tint && typeof currentProject === "function" ? currentProject() : null;
  return project && AP_ACCENTS[project.color] ? project.color : a.accent;
}
/* A theme change lands at once: transitions would fade some surfaces while others snap. */
function apInstant(change) {
  const root = document.documentElement;
  root.classList.add("ap-switching");
  change();
  void root.offsetHeight;
  const done = () => root.classList.remove("ap-switching");
  requestAnimationFrame(() => requestAnimationFrame(done));
  setTimeout(done, 100);
}
function apApply() {
  const a = apGet();
  const root = document.documentElement;
  apInstant(() => apSetAttributes(root, { ...a, accent: apProjectAccent(a) }));
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", root.dataset.theme);
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg").trim() || "#191a1d");
  apMirror(a);
}
/* The small copy the page heads read: the current viewer's look, plus the last project
   they opened. It lives outside the shared demo state so tabs don't re-render each other. */
function apStored() {
  try {
    return JSON.parse(localStorage.getItem(AP_KEY) || "{}") || {};
  } catch {
    return {};
  }
}
function apMirror(a = apGet(), extra = {}) {
  const all = apStored();
  const mine = all[state.viewer] || {};
  const pair = a.accent === "custom" && a.custom ? apAccentPair(a.custom) : {};
  const next = { ...mine, theme: a.theme, accent: a.accent, contrast: a.contrast, density: a.density, ...Object.fromEntries(AP_LOOK.map((k) => [k, a[k]])), customDark: pair.dark || "", customLight: pair.light || "", ...extra };
  if (all.current === state.viewer && JSON.stringify(mine) === JSON.stringify(next)) return;
  all.current = state.viewer;
  all[state.viewer] = next;
  try {
    localStorage.setItem(AP_KEY, JSON.stringify(all));
  } catch {}
}
function apSetTheme(theme) {
  if (!AP_THEMES[theme]) return;
  apPrefs().appearance = { ...apGet(), theme };
  save();
  apApply();
}

/* ---------- Settings: Appearance ---------- */
function apSun() {
  return '<svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
}
function apMoon() {
  return '<svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/></svg>';
}
function apThemeIcon(theme) {
  return theme === "light" ? apSun() : theme === "dark" ? apMoon() : ico("monitor", 15);
}
/* A tiny app drawn with the theme's own tokens: sidebar, a card and a primary button. */
function apMini(extra = "") {
  return `<span class="ap-mini" aria-hidden="true"${extra}><span class="ap-mini-side"><i class="on"></i><i></i><i></i></span><span class="ap-mini-main"><b></b><span class="ap-mini-card"><i></i><i></i></span><span class="ap-mini-button"></span></span></span>`;
}
function apCustomStyle(a) {
  const pair = a.accent === "custom" && a.custom ? apAccentPair(a.custom) : null;
  return pair ? ` style="--custom-dark: ${pair.dark}; --custom-light: ${pair.light}"` : "";
}
function apThemeCard(id, a) {
  const attrs = (theme) => ` data-theme="${theme}" data-accent="${a.accent}" data-contrast="${a.contrast}" data-surface="${a.surface}" data-radius="${a.radius}"${apCustomStyle(a)}`;
  const preview = id === "system" ? `<span class="ap-mini-split">${apMini(attrs("light"))}${apMini(attrs("dark"))}</span>` : apMini(attrs(id));
  return `<label class="ap-theme"><input type="radio" name="theme" value="${id}" ${a.theme === id ? "checked" : ""}>${preview}<span class="ap-theme-name">${apThemeIcon(id)}${AP_THEMES[id]}</span></label>`;
}
function apPreview(a) {
  const attrs = Object.entries(apAttributes(a)).map(([k, v]) => `data-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}="${v}"`).join(" ");
  return `<div class="ap-preview" id="ap-preview" ${attrs}${apCustomStyle(a)} aria-hidden="true"><div class="ap-preview-side"><span class="ap-preview-brand"><img src="favicon.svg" alt="">Veltic</span><span class="ap-preview-nav on">${ico("board", 13)}Board</span><span class="ap-preview-nav">${ico("git", 13)}Repositories</span><span class="ap-preview-nav">${ico("terminal", 13)}My agents</span></div><div class="ap-preview-main"><div class="ap-preview-head"><strong>Lumen</strong><span class="ap-preview-chip">${ico("eye", 11)}Review waiting</span><span class="ap-preview-primary">Start agent</span></div><div class="ap-preview-rows"><span class="ap-preview-row selected"><i class="dot running"></i>Email sign-in<small>Working · 3 changes</small></span><span class="ap-preview-row"><i class="dot waiting"></i>CSV import<small>Needs your answer</small></span><span class="ap-preview-row"><i class="dot stopped"></i>Saved filters<small>Stopped</small></span></div><div class="ap-preview-code"><span><em>const</em> limit = <u>10</u>;</span><span><em>export</em> <b>start</b>(<s>"lumen"</s>);</span></div></div></div>`;
}
function apSegmented(name, options, value, label) {
  return `<fieldset class="ap-field"><legend>${label}</legend><div class="segmented" role="radiogroup" aria-label="${label}">${Object.entries(options).map(([id, text]) => `<label><input type="radio" name="${name}" value="${id}" ${String(value) === id ? "checked" : ""}><span>${esc(text)}</span></label>`).join("")}</div></fieldset>`;
}
function apSettings() {
  const a = apGet(), person = stPerson();
  const custom = a.custom || "#ff5a1f";
  return `<p class="st-intro">How Veltic looks for you in this browser. Teammates keep their own. <button type="button" class="cu-link" data-action="cu-describe">${ico("sparkles", 12)}Describe it to Ask Veltic instead</button></p>${apPreview(a)}<fieldset class="ap-group"><legend>Theme</legend><div class="ap-themes">${Object.keys(AP_THEMES).map((id) => apThemeCard(id, a)).join("")}</div></fieldset><fieldset class="ap-group"><legend>Accent</legend><div class="ap-accents">${Object.entries(AP_ACCENTS).map(([id, c]) => `<label class="ap-accent" title="${c.name}"><input type="radio" name="accent" value="${id}" ${a.accent === id ? "checked" : ""}><span class="ap-swatch" style="--sw-dark: ${c.dark}; --sw-light: ${c.light}" aria-hidden="true"></span><span class="ap-accent-name">${c.name}</span></label>`).join("")}<label class="ap-accent ap-accent-custom" title="Your colour"><input type="radio" name="accent" value="custom" ${a.accent === "custom" ? "checked" : ""}><span class="ap-swatch" style="--sw-dark: ${apAccentPair(custom).dark}; --sw-light: ${apAccentPair(custom).light}" aria-hidden="true"></span><span class="ap-accent-name">Yours</span></label></div><div class="ap-custom-row"><label class="ap-colour"><span class="sr-only">Pick your colour</span><input type="color" name="customPick" value="${esc(custom)}" aria-label="Pick your colour"></label><label class="field ap-hex"><span>Your colour</span><input name="custom" value="${esc(custom)}" maxlength="7" spellcheck="false" autocomplete="off" pattern="#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?" aria-describedby="ap-custom-help"></label><p class="st-help" id="ap-custom-help">Any brand colour. Veltic adjusts its lightness for each theme, so text and focus rings stay readable.</p></div><p class="st-help">Marks selection, focus and review. Primary buttons stay neutral, and state colours keep their meaning.</p></fieldset>${apSegmented("surface", AP_SURFACES, a.surface, "Background")}<p class="st-help">Warm and cool tint every surface slightly. Pure goes to near black in the dark theme and to white in the light one.</p><div class="ap-pair">${apSegmented("contrast", AP_CONTRAST, a.contrast, "Contrast")}${apSegmented("density", AP_DENSITY, a.density, "Density")}</div><div class="ap-pair">${apSegmented("font", AP_FONTS, a.font, "Interface font")}${apSegmented("radius", AP_RADII, a.radius, "Corners")}</div><div class="ap-pair">${apSegmented("scale", AP_SCALES, a.scale, "Text size")}${apSegmented("codeFont", AP_CODE_FONTS, a.codeFont, "Code font")}</div><label class="check-option ap-check"><input type="checkbox" name="tint" ${a.tint ? "checked" : ""}><span>Tint each project with its colour<small>Inside a project, its identity colour becomes the accent, so its browser tabs are easy to tell apart.</small></span></label><div class="ap-pair">${apSegmented("codeSize", { 12: "12 px", 14: "14 px", 16: "16 px" }, person.codeSize || "12", "Code text size")}${apSegmented("motion", { full: "Full", reduced: "Reduced" }, person.reduceMotion ? "reduced" : "full", "Motion")}</div><p class="st-help">Larger text scales the page; the sidebar and dialogs keep their size. Reduced motion removes transitions and live shimmer, and your system setting is respected either way. Compact density applies on larger screens; phones keep full-size touch targets.</p><div class="ap-share"><div><strong>Share your theme</strong><p>A link that offers this look to someone else. Nothing changes until they choose to use it.</p></div><button type="button" class="button small" data-action="ap-copy-link">${ico("link", 13)}Copy theme link</button></div><label class="field ap-link-field" hidden><span>Theme link</span><input type="text" id="ap-link" readonly></label>`;
}
function apRead(data) {
  return apValid({ theme: data.get("theme"), accent: data.get("accent"), custom: data.get("custom"), contrast: data.get("contrast"), density: data.get("density"), surface: data.get("surface"), font: data.get("font"), codeFont: data.get("codeFont"), radius: data.get("radius"), scale: data.get("scale"), tint: data.has("tint") });
}
function apFromForm(form) {
  return apRead(new FormData(form));
}
function apRefreshPreview(form) {
  const a = apFromForm(form);
  const preview = form.querySelector("#ap-preview");
  if (preview) apSetAttributes(preview, a);
  form.querySelectorAll(".ap-theme .ap-mini").forEach((mini) => {
    for (const key of ["accent", "contrast", "surface", "radius"]) mini.dataset[key] = a[key];
    apAccentStyle(mini, a);
  });
  const swatch = form.querySelector(".ap-accent-custom .ap-swatch");
  const hex = apHex(form.elements.custom?.value);
  if (swatch && hex) {
    const pair = apAccentPair(hex);
    swatch.style.setProperty("--sw-dark", pair.dark);
    swatch.style.setProperty("--sw-light", pair.light);
  }
}
function apSave(data) {
  const next = apRead(data);
  if (data.get("accent") === "custom" && !next.custom) {
    next.accent = apGet().accent === "custom" ? AP_DEFAULT.accent : apGet().accent;
    notify("That colour isn’t a hex value like #ff5a1f, so the accent stayed as it was.", { tone: "info" });
  }
  apPrefs().appearance = next;
  const person = stPerson();
  if (["12", "14", "16"].includes(String(data.get("codeSize")))) person.codeSize = String(data.get("codeSize"));
  person.reduceMotion = data.get("motion") === "reduced";
  return true;
}

/* ---------- Keyboard shortcuts ---------- */
function apShortcuts() {
  const mod = typeof CMDK_MAC !== "undefined" && CMDK_MAC ? "⌘" : "Ctrl";
  const keys = (...k) => k.map((key) => `<kbd>${esc(key)}</kbd>`).join("");
  const groups = [
    ["Everywhere", [[keys(mod, "K"), "Open the command palette and Ask Veltic"], [keys("Esc"), "Close a dialog, menu or picker"], [keys("Tab"), "In the palette, ask Veltic about what you typed"]]],
    ["Board", [[keys("/"), "Search the board"]]],
    ["Writing", [[keys("Enter"), "Send a message to an agent"], [keys("Shift", "Enter"), "Add a line"], [keys(mod, "Enter"), "Create a project or start an agent"]]],
    ["Lists, menus and pickers", [[keys("↑", "↓"), "Move between items"], [keys("Enter"), "Choose"], [keys("Home", "End"), "First or last menu item"]]],
    ["Agent workspace", [[keys("←", "→"), "Resize a focused divider"], [keys("Home"), "Reset a focused divider"]]],
    ...(typeof cuShortcutGroup === "function" ? [cuShortcutGroup()] : []),
  ];
  openDialog(
    "Keyboard shortcuts",
    `<div class="ap-keys">${groups.map(([title, rows]) => `<section><h3>${title}</h3><dl>${rows.map(([k, what]) => `<div><dt>${k}</dt><dd>${what}</dd></div>`).join("")}</dl></section>`).join("")}</div>`,
    '<button class="button primary" data-action="close">Done</button>',
  );
}

/* ---------- Account menu ---------- */
function apMenuSwitch() {
  const theme = apGet().theme;
  return `<div class="ap-menu-theme" role="group" aria-label="Theme">${Object.entries(AP_THEMES).map(([id, label]) => `<button type="button" role="menuitemradio" aria-checked="${theme === id}" data-action="ap-theme" data-choice="${id}">${apThemeIcon(id)}<span>${label}</span></button>`).join("")}</div>`;
}

/* ---------- Theme links ---------- */
function apEncode(a) {
  const accent = a.accent === "custom" && a.custom ? `x${a.custom.slice(1)}` : a.accent;
  const look = AP_LOOK.map((k) => a[k] || AP_DEFAULT[k]);
  const plain = AP_LOOK.every((k, i) => look[i] === AP_DEFAULT[k]);
  return [a.theme, accent, a.contrast, a.density, ...(plain ? [] : look)].join(".");
}
function apDecode(text) {
  const [theme, accentPart, contrast, density, ...look] = String(text || "").split(".");
  const custom = /^x[0-9a-f]{6}$/i.test(accentPart || "") ? `#${accentPart.slice(1).toLowerCase()}` : "";
  const accent = custom ? "custom" : accentPart;
  if (!AP_THEMES[theme] || !(AP_ACCENTS[accent] || custom) || !AP_CONTRAST[contrast] || !AP_DENSITY[density]) return null;
  const options = { surface: AP_SURFACES, font: AP_FONTS, codeFont: AP_CODE_FONTS, radius: AP_RADII, scale: AP_SCALES };
  const extra = Object.fromEntries(AP_LOOK.map((k, i) => [k, options[k][look[i]] ? look[i] : AP_DEFAULT[k]]));
  return { theme, accent, ...(custom ? { custom } : {}), contrast, density, ...extra };
}
function apDescribe(a) {
  const look = [a.surface !== "neutral" && `${AP_SURFACES[a.surface]} background`, a.font !== "geist" && `${AP_FONTS[a.font]} font`, a.radius !== "default" && `${AP_RADII[a.radius]} corners`, a.scale === "large" && "Larger text"];
  return [AP_THEMES[a.theme], a.accent === "custom" ? `Your colour ${a.custom}` : AP_ACCENTS[a.accent].name, a.contrast === "more" ? "Higher contrast" : "", AP_DENSITY[a.density], ...look].filter(Boolean).join(" · ");
}
function apLink(a = apGet()) {
  return new URL(`index.html?theme=${encodeURIComponent(apEncode(a))}`, location.href).href;
}
function apOffer(offer) {
  document.getElementById("ap-offer")?.remove();
  const a = { ...apGet(), ...offer };
  const card = document.createElement("aside");
  card.id = "ap-offer";
  card.className = "ap-offer";
  card.setAttribute("aria-labelledby", "ap-offer-title");
  card.innerHTML = `${apMini(` data-theme="${apResolve(a.theme)}" data-accent="${a.accent}" data-contrast="${a.contrast}" data-surface="${a.surface || "neutral"}" data-radius="${a.radius || "default"}"${apCustomStyle(apValid(a))}`)}<div><strong id="ap-offer-title">Use this theme?</strong><p>${esc(apDescribe(a))}</p></div><div class="ap-offer-actions"><button type="button" class="button small ghost" data-action="ap-offer-dismiss">Not now</button><button type="button" class="button small primary" data-action="ap-offer-use" data-theme-link="${esc(apEncode(a))}">Use theme</button></div>`;
  document.body.append(card);
  document.getElementById("announcer").textContent = `A shared theme is available: ${apDescribe(a)}. Use theme or Not now.`;
}

/* ---------- Where Veltic opens ---------- */
function apFreshOpen() {
  const nav = performance.getEntriesByType?.("navigation")?.[0];
  const fromVeltic = document.referrer && new URL(document.referrer).origin === location.origin;
  return !location.search && (!nav || nav.type === "navigate") && !fromVeltic;
}
function apOpenTarget() {
  const open = apPrefs().open;
  if (open === "agents") return "agents.html";
  const last = apStored()[state.viewer]?.last;
  if (open === "last" && projects().some((p) => p.id === last)) return href("project", { project: last });
  return "";
}

/* ---------- Hooks ---------- */
function apInit() {
  apApply();
  apSystemLight.addEventListener("change", () => apGet().theme === "system" && apApply());
  if (route === "index" && apFreshOpen()) {
    const target = apOpenTarget();
    if (target) {
      sessionStorage.setItem("veltic.ap.opened", apPrefs().open);
      apLeaving = true;
      document.documentElement.style.visibility = "hidden";
      location.replace(target);
      return;
    }
  }
  const shared = apDecode(params.get("theme"));
  if (params.has("theme")) {
    const url = new URL(location.href);
    url.searchParams.delete("theme");
    history.replaceState(history.state, "", url.pathname.split("/").pop() + url.search + url.hash);
  }
  const current = apGet();
  if (shared && apEncode(current) !== apEncode({ ...current, ...shared })) queueMicrotask(() => apOffer(shared));
  const sync = (e) => {
    const form = e.target.closest?.('#st-form[data-section="appearance"]');
    if (!form) return;
    if (e.target.name === "customPick" || e.target.name === "custom") {
      const hex = apHex(e.target.value);
      if (hex && e.target.name === "customPick") form.elements.custom.value = hex;
      if (hex && e.target.name === "custom") form.elements.customPick.value = hex;
      if (hex) form.querySelector('input[name="accent"][value="custom"]').checked = true;
    }
    apRefreshPreview(form);
  };
  document.addEventListener("change", sync);
  document.addEventListener("input", sync);
}
function apRender() {
  if (apLeaving) return;
  const project = typeof currentProject === "function" ? currentProject() : null;
  const prefs = apPrefs();
  if (project) apMirror(apGet(), { last: project.id });
  const opened = sessionStorage.getItem("veltic.ap.opened");
  if (opened) {
    sessionStorage.removeItem("veltic.ap.opened");
    queueMicrotask(() => {
      notify(opened === "agents" ? "Opened All my agents, as set in your preferences." : `Opened ${project?.name || "your last project"}, the last project you used.`, { tone: "info" });
      document.getElementById("toast")?.insertAdjacentHTML("beforeend", '<a class="toast-action" href="index.html?home">Go to Home</a>');
    });
  }
  if (prefs.sidebarPins && !project && typeof todayPins === "function" && ["index", "agents"].includes(route)) {
    const pins = todayPins().map((id) => projects().find((p) => p.id === id)).filter(Boolean);
    if (pins.length)
      document.querySelector(".side-nav .launcher-note")?.insertAdjacentHTML("beforebegin", `<div class="side-label ap-side-label"><span>Pinned</span></div>${pins.map((p) => `<a class="ap-side-pin" href="${href("project", { project: p.id })}">${glyph(p, "small")}<span>${esc(p.name)}</span></a>`).join("")}`);
  }
}
function apAction(el) {
  const action = el.dataset.action;
  if (action === "reset" && el.dataset.confirm === "yes") localStorage.removeItem(AP_KEY);
  if (!action?.startsWith("ap-")) return false;
  if (action === "ap-theme") {
    apSetTheme(el.dataset.choice);
    el.closest(".ap-menu-theme")?.querySelectorAll("[role=menuitemradio]").forEach((b) => b.setAttribute("aria-checked", String(b === el)));
    document.getElementById("announcer").textContent = `${AP_THEMES[el.dataset.choice]} theme`;
  }
  if (action === "ap-shortcuts") {
    if (typeof stRemember === "function") stRemember();
    apShortcuts();
  }
  if (action === "ap-copy-link") {
    const form = el.closest("form");
    const link = apLink(form ? apFromForm(form) : apGet());
    const input = document.getElementById("ap-link");
    input.value = link;
    input.closest(".ap-link-field").hidden = false;
    navigator.clipboard?.writeText(link).then(
      () => notify("Theme link copied. It offers your look; nothing changes until they choose it."),
      () => (input.select(), notify("Copy the theme link from the field below.", { tone: "info" })),
    );
    if (!navigator.clipboard) input.select();
  }
  if (action === "ap-offer-dismiss") {
    document.getElementById("ap-offer")?.remove();
  }
  if (action === "ap-offer-use") {
    const shared = apDecode(el.dataset.themeLink);
    document.getElementById("ap-offer")?.remove();
    if (shared) {
      apPrefs().appearance = { ...apGet(), ...shared };
      save();
      apApply();
      notify(`Theme applied: ${apDescribe(apGet())}. Change it any time in Appearance.`);
    }
  }
  return true;
}
(window.MVP_FEATURES ||= []).unshift({ init: apInit, render: apRender, action: apAction });
