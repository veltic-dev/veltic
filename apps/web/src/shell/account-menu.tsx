import { useNavigate } from "@tanstack/react-router";
import { useCallback, useRef } from "react";
import { DESKS_LABEL } from "../areas/desks/presentation.ts";
import { useUsage } from "../areas/repos/open.tsx";
import { useOpenSettings, type SettingsTarget } from "../areas/settings/open.tsx";
import { signOut } from "../lib/api.ts";
import { Icon } from "../lib/icons.tsx";
import { usePrefs, useUpdatePrefs } from "../lib/prefs.ts";
import { useMe } from "../lib/session.ts";
import { moveFocus, usePopover } from "./popover.ts";

/* The account menu (mockups-mvp/account.js), opened from the sidebar profile row or the
   top bar's profile button: the theme switch, settings, usage and sign out. Demo identity
   switching and Reset belong to the prototype only. */
const THEMES = { dark: "Dark", light: "Light", system: "System" } as const;
type Theme = keyof typeof THEMES;
const ITEMS = '[role="menuitem"], [role="menuitemradio"]';

const Moon = () => (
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
const Sun = () => (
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

export function ThemeIcon({ theme }: { theme: Theme }) {
  return theme === "dark" ? <Moon /> : theme === "light" ? <Sun /> : <Icon name="monitor" size={15} />;
}

/* Applies a theme at once, as appearance.js does, and keeps the copy index.html reads before
   first paint in step. Settings → Appearance owns the rest of the look. */
export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  const light = theme === "light" || (theme === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  root.classList.add("ap-switching");
  root.dataset.theme = light ? "light" : "dark";
  root.dataset.themePref = theme;
  void root.offsetHeight;
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("ap-switching")));
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", root.dataset.theme);
  syncThemeColor();
  try {
    const saved = JSON.parse(localStorage.getItem("veltic.appearance.v1") || "{}");
    localStorage.setItem("veltic.appearance.v1", JSON.stringify({ ...saved, theme }));
  } catch {
    /* Storage can be unavailable; the server copy still applies on the next load. */
  }
}

function place(menu: HTMLElement, trigger: HTMLElement) {
  const box = trigger.getBoundingClientRect();
  const size = menu.getBoundingClientRect();
  const above = Boolean(trigger.closest(".sidebar-bottom"));
  const left = above ? box.left : box.right - size.width;
  const top = above ? box.top - size.height - 8 : box.bottom + 8;
  menu.style.left = `${Math.max(8, Math.min(left, innerWidth - size.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(top, innerHeight - size.height - 8))}px`;
}

export function AccountMenu({ trigger, onClosed }: { trigger: HTMLElement | null; onClosed: () => void }) {
  const me = useMe().data;
  const prefs = usePrefs();
  const update = useUpdatePrefs();
  const navigate = useNavigate();
  const openSettings = useOpenSettings();
  const usage = useUsage();
  const menu = useRef<HTMLDivElement>(null);
  const announce = useRef<HTMLSpanElement>(null);
  usePopover(menu, trigger, { place, onClosed, focus: '[role="menuitem"]' });
  const close = useCallback(() => menu.current?.hidePopover(), []);
  const theme = (prefs.appearance?.theme ?? "dark") as Theme;
  const choose = (next: Theme) => {
    applyTheme(next);
    update.mutate({ appearance: { ...prefs.appearance, theme: next } });
    if (announce.current) announce.current.textContent = `${THEMES[next]} theme`;
  };
  const item = (icon: Parameters<typeof Icon>[0]["name"], label: string, run: () => void) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        const opener = trigger;
        close();
        opener?.focus();
        run();
      }}
    >
      <Icon name={icon} size={15} />
      <span>{label}</span>
    </button>
  );
  const settings = (target: SettingsTarget) => () => openSettings(target);
  return (
    <div
      ref={menu}
      id="account-menu"
      className="account-popover"
      popover="auto"
      role="menu"
      aria-label="Account menu"
      onKeyDown={(e) => {
        if (moveFocus(e, ITEMS)) return;
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
        if (e.key === "Tab") close();
      }}
    >
      {trigger && me && (
        <>
          <div className="account-menu-heading">
            <strong>{me.name}</strong>
            <span>{me.email}</span>
          </div>
          <div className="ap-menu-theme" role="group" aria-label="Theme">
            {(Object.keys(THEMES) as Theme[]).map((id) => (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={theme === id}
                onClick={() => choose(id)}
              >
                <ThemeIcon theme={id} />
                <span>{THEMES[id]}</span>
              </button>
            ))}
          </div>
          {item("settings", "Organization settings", settings({ scope: "organization" }))}
          {item("user", "Personal preferences", settings({ scope: "personal" }))}
          {item("sliders", "Make it yours", settings({ scope: "personal", section: "yours" }))}
          {item("book", "Your instructions", settings({ scope: "personal", section: "instructions" }))}
          {item("sparkles", "Models and subscriptions", settings({ scope: "personal", section: "subscriptions" }))}
          {item("eye", DESKS_LABEL, settings({ scope: "personal", section: "desks" }))}
          {item("cpu", "Your usage", () => usage())}
          {item("phone", "Phone app", () => {
            void navigate({ to: "/m" });
          })}
          <div className="account-menu-divider" role="separator" />
          {item("logout", "Sign out", async () => {
            await signOut();
            await navigate({ to: "/sign-in" });
          })}
          <span ref={announce} className="sr-only" role="status" />
        </>
      )}
    </div>
  );
}
import { syncThemeColor } from "../lib/theme-color.ts";
