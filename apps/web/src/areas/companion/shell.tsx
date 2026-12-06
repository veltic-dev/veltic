import { Link, Outlet, useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { queryClient } from "../../lib/api.ts";
import { Icon, type IconName } from "../../lib/icons.tsx";
import { useMe } from "../../lib/session.ts";
import { useRealtimeScopes } from "../realtime/data.ts";
import { AskSheet, AskOrStart } from "./ask.tsx";
import { StartSheet } from "./start.tsx";
import type { PhoneSearch } from "./routes.tsx";
import { PhoneTitleContext } from "./ui.tsx";
import "./companion.css";

const tabs: Array<{ to: "/m" | "/m/agents" | "/m/projects" | "/m/you"; title: string; icon: IconName }> = [
  { to: "/m", title: "Home", icon: "home" },
  { to: "/m/agents", title: "Agents", icon: "sparkles" },
  { to: "/m/projects", title: "Projects", icon: "layers" },
  { to: "/m/you", title: "You", icon: "user" },
];
export const fullSession = (me: ReturnType<typeof useMe>["data"]) =>
  !(me as { phoneOnly?: boolean } | undefined)?.phoneOnly;
export function usePhoneSearch() {
  const search = useSearch({ strict: false }) as PhoneSearch;
  const navigate = useNavigate();
  const update = useCallback(
    (patch: Partial<PhoneSearch>, replace = false) => {
      void navigate({ to: ".", search: (old: PhoneSearch) => ({ ...old, ...patch }), replace } as never);
    },
    [navigate],
  );
  return { search, update };
}
export function CompanionShell() {
  const location = useLocation();
  const params = useParams({ strict: false }) as { projectId?: string; workspaceId?: string };
  useRealtimeScopes(params.projectId, params.workspaceId);
  const { search, update } = usePhoneSearch();
  const scroll = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const [scrolled, setScrolled] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const pull = useRef<number | null>(null);
  const [distance, setDistance] = useState(0);
  const [keyboard, setKeyboard] = useState(0);
  const [heading, setHeading] = useState<{ path: string; title: string } | null>(null);
  const changeTitle = useCallback(
    (title: string) => setHeading({ path: location.pathname, title }),
    [location.pathname],
  );
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const changed = () => {
      const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      setKeyboard(covered > 100 ? covered : 0);
    };
    changed();
    viewport.addEventListener("resize", changed);
    viewport.addEventListener("scroll", changed);
    return () => {
      viewport.removeEventListener("resize", changed);
      viewport.removeEventListener("scroll", changed);
    };
  }, []);
  const title = location.pathname.startsWith("/m/agents/")
    ? "Agent"
    : location.pathname.startsWith("/m/projects/")
      ? "Board"
      : (tabs.find((tab) => tab.to === location.pathname.replace(/\/$/, ""))?.title ?? "Home");
  useLayoutEffect(() => {
    const element = scroll.current!;
    const savedPositions = positions.current;
    element.scrollTop = savedPositions.get(location.pathname) ?? 0;
    setScrolled(element.scrollTop > 4);
    return () => {
      savedPositions.set(location.pathname, element.scrollTop);
    };
  }, [location.pathname]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (window.location.pathname !== location.pathname || document.querySelector("dialog[open]")) return;
      (document.getElementById("companion-title") ?? document.getElementById("main"))?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [location.pathname]);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await queryClient.refetchQueries({ type: "active" });
    } finally {
      setRefreshing(false);
    }
  };
  const detail = Boolean(params.workspaceId || params.projectId);
  const close = () => update({ ask: undefined, start: undefined, compose: undefined, q: undefined }, true);
  return (
    <PhoneTitleContext.Provider value={changeTitle}>
      <div
        className={`cp-shell${detail ? " cp-pushed" : ""}${params.workspaceId ? " cp-agent-page" : ""}${scrolled ? " is-scrolled" : ""}${keyboard ? " has-keyboard" : ""}`}
        style={
          {
            "--cp-keyboard": `${keyboard}px`,
            ...(search.insets ? { "--cp-safe-top": "59px", "--cp-safe-bottom": "34px" } : {}),
          } as React.CSSProperties
        }
        data-testid="companion-shell"
      >
        <div
          className="cp-scroll"
          data-testid="companion-scroll"
          ref={scroll}
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 4)}
          onTouchStart={(event) => {
            if (scroll.current?.scrollTop === 0) pull.current = event.touches[0]?.clientY ?? null;
          }}
          onTouchMove={(event) => {
            if (pull.current !== null)
              setDistance(Math.min(90, Math.max(0, (event.touches[0]?.clientY ?? 0) - pull.current)));
          }}
          onTouchEnd={() => {
            if (distance > 65) void refresh();
            pull.current = null;
            setDistance(0);
          }}
        >
          {!params.workspaceId && detail && (
            <header className="cp-topbar">
              <Link className="cp-topbar-back" aria-label="Back" to="/m/projects" search={{ insets: search.insets }}>
                <Icon name="chevronL" size={24} />
              </Link>
              <h1 className="cp-topbar-title" id="companion-title" tabIndex={-1}>
                {heading?.path === location.pathname ? heading.title : title}
              </h1>
              <span />
            </header>
          )}
          {(refreshing || distance > 30) && (
            <p className="cp-refresh" role="status">
              {refreshing ? "Refreshing" : distance > 65 ? "Release to refresh" : "Pull to refresh"}
            </p>
          )}
          <main className="cp-main" id="main" tabIndex={-1}>
            <Outlet />
          </main>
        </div>
        {!detail && (
          <nav className="cp-tabbar" aria-label="Phone navigation">
            {tabs.map((tab, index) => (
              <Fragment key={tab.to}>
                {index === 2 && (
                  <button className="cp-centre" aria-label="Ask or start" onClick={() => update({ compose: 1 })}>
                    <Icon name="plus" size={25} />
                  </button>
                )}
                <div style={{ gridColumn: index >= 2 ? index + 2 : index + 1 }}>
                  <Link
                    to={tab.to}
                    search={{ insets: search.insets }}
                    activeOptions={{ exact: tab.to === "/m" }}
                    aria-current={
                      (
                        tab.to === "/m"
                          ? location.pathname === "/m" || location.pathname === "/m/"
                          : location.pathname.startsWith(tab.to)
                      )
                        ? "page"
                        : undefined
                    }
                  >
                    <Icon name={tab.icon} size={24} />
                    <span>{tab.title}</span>
                  </Link>
                </div>
              </Fragment>
            ))}
          </nav>
        )}
        {search.compose && <AskOrStart close={close} />}
        {search.start && <StartSheet key={`${search.project ?? ""}:${search.task ?? ""}`} close={close} />}
        {search.ask && <AskSheet key={search.project ?? "all"} close={close} />}
      </div>
    </PhoneTitleContext.Provider>
  );
}
