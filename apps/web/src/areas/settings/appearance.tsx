import type { Prefs } from "@veltic/shared";
import { useState, type CSSProperties } from "react";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { usePrefs } from "../../lib/prefs.ts";
import { usePrefsSaver } from "./data.ts";
import { useNotify } from "../../lib/toast.tsx";
import { cuTrack } from "./customise.ts";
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
  apAccentPair,
  apCustomVars,
  apDescribe,
  apHex,
  apResolve,
  apValid,
  dataAttributes,
  lookOf,
  themeLink,
  type Look,
} from "./look.ts";
import { Segmented, useStForm } from "./parts.tsx";

/* Personal preferences → Appearance (mockups-mvp/appearance.js apSettings): a live preview
   that follows every change before saving, then the look for the whole app on Save. */
export const Sun = () => (
  <svg
    className="ico"
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);
export const Moon = () => (
  <svg
    className="ico"
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" />
  </svg>
);
export const ThemeIcon = ({ theme }: { theme: string }) =>
  theme === "light" ? <Sun /> : theme === "dark" ? <Moon /> : <Icon name="monitor" size={15} />;

/* A tiny app drawn with the theme's own tokens: sidebar, a card and a primary button. */
export function Mini({ look, theme }: { look: Look; theme?: "light" | "dark" | undefined }) {
  return (
    <span
      className="ap-mini"
      aria-hidden="true"
      data-theme={theme ?? apResolve(look.theme)}
      data-accent={look.accent}
      data-contrast={look.contrast}
      data-surface={look.surface}
      data-radius={look.radius}
      {...(look.font !== "geist" ? { "data-font": look.font } : {})}
      style={apCustomVars(look) as CSSProperties}
    >
      <span className="ap-mini-side">
        <i className="on" />
        <i />
        <i />
      </span>
      <span className="ap-mini-main">
        <b />
        <span className="ap-mini-card">
          <i />
          <i />
        </span>
        <span className="ap-mini-button" />
      </span>
    </span>
  );
}
function Preview({ look }: { look: Look }) {
  return (
    <div
      className="ap-preview"
      id="ap-preview"
      {...dataAttributes(look)}
      style={apCustomVars(look) as CSSProperties}
      aria-hidden="true"
    >
      <div className="ap-preview-side">
        <span className="ap-preview-brand">
          <img src="/favicon.svg" alt="" />
          Veltic
        </span>
        <span className="ap-preview-nav on">
          <Icon name="board" size={13} />
          Board
        </span>
        <span className="ap-preview-nav">
          <Icon name="git" size={13} />
          Repositories
        </span>
        <span className="ap-preview-nav">
          <Icon name="terminal" size={13} />
          My agents
        </span>
      </div>
      <div className="ap-preview-main">
        <div className="ap-preview-head">
          <strong>Lumen</strong>
          <span className="ap-preview-chip">
            <Icon name="eye" size={11} />
            Review waiting
          </span>
          <span className="ap-preview-primary">Start agent</span>
        </div>
        <div className="ap-preview-rows">
          <span className="ap-preview-row selected">
            <i className="dot running" />
            Email sign-in<small>Working · 3 changes</small>
          </span>
          <span className="ap-preview-row">
            <i className="dot waiting" />
            CSV import<small>Needs your answer</small>
          </span>
          <span className="ap-preview-row">
            <i className="dot stopped" />
            Saved filters<small>Stopped</small>
          </span>
        </div>
        <div className="ap-preview-code">
          <span>
            <em>const</em> limit = <u>10</u>;
          </span>
          <span>
            <em>export</em> <b>start</b>(<s>"lumen"</s>);
          </span>
        </div>
      </div>
    </div>
  );
}

interface Form extends Look {
  customText: string;
}
export function AppearanceSettings({ formKey, onSaved }: { formKey: string; onSaved: () => void }) {
  const prefs = usePrefs();
  const savePrefs = usePrefsSaver();
  const notify = useNotify();
  const saved = lookOf(prefs);
  const form = useStForm<Form>(formKey, { ...saved, customText: saved.custom || "#ff5a1f" });
  const [link, setLink] = useState("");
  if (!form.values) return null;
  const v = form.values;
  const look = apValid({ ...v, custom: apHex(v.customText) || v.custom });
  const set = (patch: Partial<Form>) => form.update(patch);
  const submit = async () => {
    let next = apValid({ ...v, custom: apHex(v.customText) });
    if (v.accent === "custom" && !next.custom) {
      next = { ...next, accent: saved.accent === "custom" ? "violet" : saved.accent };
      notify("That colour isn’t a hex value like #ff5a1f, so the accent stayed as it was.", { tone: "info" });
    }
    try {
      await savePrefs((current) => {
        const { prefs: patched } = cuTrack(current, "Changed Appearance", (p) => ({ ...p, appearance: next }));
        return { appearance: patched.appearance, history: patched.history } as Prefs;
      });
      form.saved({ ...next, customText: next.custom || "#ff5a1f" });
      onSaved();
    } catch {
      notify("Your preferences changed elsewhere. Refresh and try again.", { tone: "warn" });
    }
  };
  const customPair = apAccentPair(apHex(v.customText) || "#ff5a1f");
  return (
    <form
      id="st-form"
      data-scope="personal"
      data-section="appearance"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset>
        <p className="st-intro">How Veltic looks for you in this browser. Teammates keep their own.</p>
        <Preview look={look} />
        <fieldset className="ap-group">
          <legend>Theme</legend>
          <div className="ap-themes">
            {(Object.keys(AP_THEMES) as Array<Look["theme"]>).map((id) => (
              <label key={id} className="ap-theme">
                <input
                  type="radio"
                  name="theme"
                  value={id}
                  checked={v.theme === id}
                  onChange={() => set({ theme: id })}
                />
                {id === "system" ? (
                  <span className="ap-mini-split">
                    <Mini look={look} theme="light" />
                    <Mini look={look} theme="dark" />
                  </span>
                ) : (
                  <Mini look={look} theme={id} />
                )}
                <span className="ap-theme-name">
                  <ThemeIcon theme={id} />
                  {AP_THEMES[id]}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="ap-group">
          <legend>Accent</legend>
          <div className="ap-accents">
            {Object.entries(AP_ACCENTS).map(([id, c]) => (
              <label key={id} className="ap-accent" title={c.name}>
                <input
                  type="radio"
                  name="accent"
                  value={id}
                  checked={v.accent === id}
                  onChange={() => set({ accent: id })}
                />
                <span
                  className="ap-swatch"
                  style={{ "--sw-dark": c.dark, "--sw-light": c.light } as CSSProperties}
                  aria-hidden="true"
                />
                <span className="ap-accent-name">{c.name}</span>
              </label>
            ))}
            <label className="ap-accent ap-accent-custom" title="Your colour">
              <input
                type="radio"
                name="accent"
                value="custom"
                checked={v.accent === "custom"}
                onChange={() => set({ accent: "custom" })}
              />
              <span
                className="ap-swatch"
                style={{ "--sw-dark": customPair.dark, "--sw-light": customPair.light } as CSSProperties}
                aria-hidden="true"
              />
              <span className="ap-accent-name">Yours</span>
            </label>
          </div>
          <div className="ap-custom-row">
            <label className="ap-colour">
              <span className="sr-only">Pick your colour</span>
              <input
                type="color"
                name="customPick"
                value={apHex(v.customText) || "#ff5a1f"}
                aria-label="Pick your colour"
                onChange={(e) => {
                  const hex = apHex(e.target.value);
                  if (hex) set({ customText: hex, custom: hex, accent: "custom" });
                }}
              />
            </label>
            <label className="field ap-hex">
              <span>Your colour</span>
              <input
                name="custom"
                value={v.customText}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                pattern="#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?"
                aria-describedby="ap-custom-help"
                onChange={(e) => {
                  const hex = apHex(e.target.value);
                  set(
                    hex
                      ? { customText: e.target.value, custom: hex, accent: "custom" }
                      : { customText: e.target.value },
                  );
                }}
              />
            </label>
            <p className="st-help" id="ap-custom-help">
              Any brand colour. Veltic adjusts its lightness for each theme, so text and focus rings stay readable.
            </p>
          </div>
          <p className="st-help">
            Marks selection, focus and review. Primary buttons stay neutral, and state colours keep their meaning.
          </p>
        </fieldset>
        <Segmented
          name="surface"
          legend="Background"
          options={AP_SURFACES}
          value={v.surface}
          onChange={(surface) => set({ surface })}
        />
        <p className="st-help">
          Warm and cool tint every surface slightly. Pure goes to near black in the dark theme and to white in the light
          one.
        </p>
        <div className="ap-pair">
          <Segmented
            name="contrast"
            legend="Contrast"
            options={AP_CONTRAST}
            value={v.contrast}
            onChange={(contrast) => set({ contrast })}
          />
          <Segmented
            name="density"
            legend="Density"
            options={AP_DENSITY}
            value={v.density}
            onChange={(density) => set({ density })}
          />
        </div>
        <div className="ap-pair">
          <Segmented
            name="font"
            legend="Interface font"
            options={AP_FONTS}
            value={v.font}
            onChange={(font) => set({ font })}
          />
          <Segmented
            name="radius"
            legend="Corners"
            options={AP_RADII}
            value={v.radius}
            onChange={(radius) => set({ radius })}
          />
        </div>
        <div className="ap-pair">
          <Segmented
            name="scale"
            legend="Text size"
            options={AP_SCALES}
            value={v.scale}
            onChange={(scale) => set({ scale })}
          />
          <Segmented
            name="codeFont"
            legend="Code font"
            options={AP_CODE_FONTS}
            value={v.codeFont}
            onChange={(codeFont) => set({ codeFont })}
          />
        </div>
        <label className="check-option ap-check">
          <input type="checkbox" name="tint" checked={v.tint} onChange={(e) => set({ tint: e.target.checked })} />
          <span>
            Tint each project with its colour
            <small>
              Inside a project, its identity colour becomes the accent, so its browser tabs are easy to tell apart.
            </small>
          </span>
        </label>
        <div className="ap-pair">
          <Segmented
            name="codeSize"
            legend="Code text size"
            options={AP_CODE_SIZES}
            value={v.codeSize}
            onChange={(codeSize) => set({ codeSize })}
          />
          <Segmented
            name="motion"
            legend="Motion"
            options={AP_MOTION}
            value={v.reduceMotion ? "reduced" : "full"}
            onChange={(motion) => set({ reduceMotion: motion === "reduced" })}
          />
        </div>
        <p className="st-help">
          Larger text scales the page; the sidebar and dialogs keep their size. Reduced motion removes transitions and
          live shimmer, and your system setting is respected either way. Compact density applies on larger screens;
          phones keep full-size touch targets.
        </p>
        <div className="ap-share">
          <div>
            <strong>Share your theme</strong>
            <p>A link that offers this look to someone else. Nothing changes until they choose to use it.</p>
          </div>
          <button
            type="button"
            className="button small"
            onClick={() => {
              const url = themeLink(look);
              setLink(url);
              const select = () => (document.getElementById("ap-link") as HTMLInputElement | null)?.select();
              if (!navigator.clipboard) {
                requestAnimationFrame(select);
                return;
              }
              navigator.clipboard.writeText(url).then(
                () => notify("Theme link copied. It offers your look; nothing changes until they choose it."),
                () => {
                  select();
                  notify("Copy the theme link from the field below.", { tone: "info" });
                },
              );
            }}
          >
            <Icon name="link" size={13} />
            Copy theme link
          </button>
        </div>
        <label className="field ap-link-field" hidden={!link}>
          <span>Theme link</span>
          <input type="text" id="ap-link" readOnly value={link} />
        </label>
      </fieldset>
    </form>
  );
}

/* Dark / Light / System at the top of the account menu (appearance.js apMenuSwitch). Switching
   keeps the menu open. */
export function ThemeMenuSwitch() {
  const prefs = usePrefs();
  const savePrefs = usePrefsSaver();
  const theme = lookOf(prefs).theme;
  return (
    <div className="ap-menu-theme" role="group" aria-label="Theme">
      {(Object.entries(AP_THEMES) as Array<[Look["theme"], string]>).map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="menuitemradio"
          aria-checked={theme === id}
          onClick={() => {
            void savePrefs((current) => ({ appearance: { ...lookOf(current), theme: id } })).catch(() => undefined);
            const announcer = document.getElementById("announcer");
            if (announcer) announcer.textContent = `${label} theme`;
          }}
        >
          <ThemeIcon theme={id} />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

/* "Use this theme?" for a shared theme link: nothing changes until chosen. */
export function ThemeOffer({ offer, onDone }: { offer: Partial<Look>; onDone: () => void }) {
  const prefs = usePrefs();
  const savePrefs = usePrefsSaver();
  const notify = useNotify();
  const look = apValid({ ...lookOf(prefs), ...offer });
  return (
    <aside id="ap-offer" className="ap-offer" aria-labelledby="ap-offer-title">
      <Mini look={look} />
      <div>
        <strong id="ap-offer-title">Use this theme?</strong>
        <p>{apDescribe(look)}</p>
      </div>
      <div className="ap-offer-actions">
        <button type="button" className="button small ghost" onClick={onDone}>
          Not now
        </button>
        <button
          type="button"
          className="button small primary"
          onClick={() => {
            void savePrefs((current) => {
              const { prefs: next } = cuTrack(current, "Used a shared theme", (p) => ({ ...p, appearance: look }));
              return { appearance: next.appearance, history: next.history } as Prefs;
            }).catch(() => notify("Your preferences changed elsewhere. Refresh and try again.", { tone: "warn" }));
            onDone();
            notify(`Theme applied: ${apDescribe(look)}. Change it any time in Appearance.`);
          }}
        >
          Use theme
        </button>
      </div>
    </aside>
  );
}
export const useDialogApi = () => useDialog();
