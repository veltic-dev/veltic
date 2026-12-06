import { useQuery } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";
import { ID_COLORS, type Prefs, type Project } from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { trpc } from "../../lib/api.ts";
import { ThemeOffer } from "./appearance.tsx";
import { apDecode, apEncode, apValid, applyLook, lookOf, mirrorLook, type Look } from "./look.ts";
import { setRouter } from "./routing.ts";
import { useInstallPrompt } from "../companion/install.ts";

/* App-wide behaviour of this area, mounted once beside the router (main.tsx): your look on
   <html> (appearance.js apApply), shared theme links and each project's favicon (identity.js).
   Where Veltic opens and G-then-a-letter keys belong to the launcher and the shell. */
const escapeXml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c] ?? c);
function faviconFor(project: Project) {
  const image = (project.settings as { image?: unknown }).image;
  if (typeof image === "string" && image.startsWith("data:image/")) return image;
  const fill = (ID_COLORS[project.color as keyof typeof ID_COLORS] ?? ID_COLORS.violet).solid;
  const glyph = project.icon
    ? `<text x='16' y='23' font-size='19' text-anchor='middle'>${project.icon}</text>`
    : `<text x='16' y='22.5' font-family='Arial, Helvetica, sans-serif' font-size='18' font-weight='700' text-anchor='middle' fill='white'>${escapeXml(project.mark || project.name.slice(0, 1).toUpperCase())}</text>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='${fill}'/>${glyph}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
function readParams(router: AnyRouter) {
  const params = Object.assign({}, ...router.state.matches.map((m) => m.params ?? {})) as Record<string, string>;
  return {
    path: router.state.location.pathname,
    projectId: params.projectId,
    agentId: params.agentId,
    repoId: params.repoId,
  };
}
function useRouteParams(router: AnyRouter) {
  const [state, setState] = useState(() => readParams(router));
  useEffect(() => router.subscribe("onResolved", () => setState(readParams(router))), [router]);
  return state;
}

export function SettingsEffects({ router }: { router: AnyRouter }) {
  useInstallPrompt();
  setRouter(router);
  const route = useRouteParams(router);
  /* While a sign-in or sample key is connecting (a server job), keep your preferences fresh. */
  const me = useQuery({
    ...trpc.account.me.queryOptions({}),
    retry: false,
    enabled: route.path !== "/sign-in",
  });
  const agent = useQuery({
    ...trpc.agents.get.queryOptions({ workspaceId: route.agentId ?? "" }),
    enabled: Boolean(route.agentId && me.data),
  });
  const repo = useQuery({
    ...trpc.repos.get.queryOptions({ repoId: route.repoId ?? "" }),
    enabled: Boolean(route.repoId && me.data),
  });
  const projects = useQuery({ ...trpc.projects.list.queryOptions({}), enabled: Boolean(me.data) });
  const projectId = route.projectId ?? agent.data?.projectId ?? repo.data?.projectId;
  const project = projects.data?.find((p) => p.id === projectId);
  const projectColor = project?.color;
  const prefs = me.data?.prefs as Prefs | undefined;
  const look = prefs ? lookOf(prefs) : null;
  const lookKey = look ? JSON.stringify(look) : "";

  /* Your look, applied to the whole page and mirrored for the pre-paint script. */
  useEffect(() => {
    if (!look) return;
    applyLook(look, projectColor);
    mirrorLook(look, projectId ? { last: projectId } : {});
    const system = matchMedia("(prefers-color-scheme: light)");
    const onChange = () => look.theme === "system" && applyLook(look, projectColor);
    system.addEventListener("change", onChange);
    return () => system.removeEventListener("change", onChange);
    // lookKey stands for look.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [lookKey, projectColor, projectId]);

  /* Each project's browser tab shows its glyph (identity.js idApplyFavicon). */
  const favicon = project ? faviconFor(project) : "/favicon.svg";
  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.append(link);
    }
    if (link.getAttribute("href") === favicon) return;
    link.setAttribute("href", favicon);
    link.type = favicon.startsWith("data:image/svg") || favicon === "/favicon.svg" ? "image/svg+xml" : "";
  }, [favicon]);

  /* A shared theme link offers its look once; the parameter leaves the URL. */
  const [offer, setOffer] = useState<Partial<Look> | null>(null);
  const checkedTheme = useRef(false);
  useEffect(() => {
    if (checkedTheme.current || !prefs) return;
    checkedTheme.current = true;
    const url = new URL(location.href);
    if (!url.searchParams.has("theme")) return;
    const shared = apDecode(url.searchParams.get("theme"));
    url.searchParams.delete("theme");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
    const current = lookOf(prefs);
    if (shared && apEncode(current) !== apEncode(apValid({ ...current, ...shared }))) setOffer(shared);
  }, [prefs]);
  useEffect(() => {
    if (!offer) return;
    const announcer = document.getElementById("announcer");
    if (announcer) announcer.textContent = "A shared theme is available. Use theme or Not now.";
  }, [offer]);

  return offer ? createPortal(<ThemeOffer offer={offer} onDone={() => setOffer(null)} />, document.body) : null;
}
