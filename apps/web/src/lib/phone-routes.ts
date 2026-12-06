/* Keep notification links and desktop handoffs on the same phone destinations. */
export function phoneRouteFor(path: string): string | null {
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  const url = new URL(path, "https://veltic.invalid");
  const pathname = url.pathname.replace(/\/$/, "") || "/";
  if (/^\/m(?:\/|$)/.test(pathname)) return pathname + url.search + url.hash;
  const search = new URLSearchParams();
  for (const key of ["ask", "start", "project", "task"])
    if (url.searchParams.has(key)) search.set(key, url.searchParams.get(key)!);
  let target: string;
  const agent = /^\/agents\/([^/]+)(?:\/(preview|changes))?$/.exec(pathname);
  const projectAgents = /^\/projects\/([^/]+)\/agents$/.exec(pathname);
  const project = /^\/projects\/([^/]+)$/.exec(pathname);
  if (agent) {
    target = `/m/agents/${agent[1]}`;
    const tab =
      agent[2] ?? url.searchParams.get("tab") ?? url.searchParams.get("pane") ?? url.searchParams.get("panel");
    if (tab === "preview" || tab === "changes" || tab === "progress") search.set("tab", tab);
    if (url.searchParams.has("question")) search.set("question", url.searchParams.get("question")!);
  } else if (projectAgents) {
    target = "/m/agents";
    search.set("project", projectAgents[1]!);
  } else if (project) target = `/m/projects/${project[1]}`;
  else if (pathname === "/agents") target = "/m/agents";
  else if (pathname === "/") target = "/m";
  else return null;
  return target + (search.size ? `?${search}` : "") + url.hash;
}

export function phoneRedirect(path: string, phoneOnly: boolean, standalone: boolean, narrow: boolean) {
  const url = new URL(path, "https://veltic.invalid");
  const launch = url.searchParams.get("source") === "pwa";
  url.searchParams.delete("source");
  const clean = url.pathname + url.search + url.hash;
  if (/^\/m(?:\/|$)/.test(url.pathname)) return launch ? clean : null;
  if (phoneOnly || (narrow && (standalone || launch))) {
    const mapped = phoneRouteFor(clean);
    if (mapped) return mapped;
    if (phoneOnly || launch) return "/m";
  }
  return launch ? clean : null;
}

export const isStandalone = () =>
  matchMedia("(display-mode: standalone)").matches ||
  Boolean((navigator as Navigator & { standalone?: boolean }).standalone) ||
  (import.meta.env.DEV && new URLSearchParams(location.search).get("standalone") === "1");
