import {
  createRootRoute,
  createRoute,
  Link,
  Outlet,
  redirect,
  useRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { isCode, queryClient, trpc } from "../lib/api.ts";
import { Layout } from "./layout.tsx";
import { SignIn } from "./sign-in.tsx";
import { isStandalone, phoneRedirect } from "../lib/phone-routes.ts";

/* The route tree's trunk. Areas hang their routes off appRoute, which requires a session:
   the server decides, the client only redirects. */
export const rootRoute = createRootRoute({
  component: Outlet,
  errorComponent: ServerError,
  notFoundComponent: NotFound,
  pendingComponent: AppLoading,
  beforeLoad: async ({ location }) => {
    const setup = await queryClient
      .fetchQuery({ ...trpc.setup.status.queryOptions({}), retry: false })
      .catch(() => null);
    if (setup?.required && setup.step === "owner" && location.pathname !== "/setup")
      throw redirect({ to: "/setup", replace: true });
    if (location.pathname === "/setup") return;
    let phoneOnly = false;
    let unauthorized = false;
    try {
      const me = await queryClient.ensureQueryData(trpc.account.me.queryOptions({}));
      phoneOnly = me.phoneOnly;
    } catch (error) {
      unauthorized = isCode(error, "UNAUTHORIZED");
      // Public sign-in stays available when the server is unreachable.
      if (!unauthorized && !["/sign-in", "/join"].includes(location.pathname)) throw error;
    }
    if (/^\/m(?:\/|$)/.test(location.pathname) && unauthorized) throw redirect({ to: "/sign-in", replace: true });
    const target = phoneRedirect(location.href, phoneOnly, isStandalone(), innerWidth < 700);
    if (target) throw redirect({ href: target, replace: true });
  },
});

/* A slow first session check shows the mark instead of a blank page. */
function AppLoading() {
  return (
    <main className="sign-in app-loading" id="main" aria-busy="true">
      <img src="/favicon.svg" alt="" />
      <span className="sr-only" role="status">
        Loading Veltic
      </span>
    </main>
  );
}

/* Unknown addresses get a page in Veltic's own layout rather than the router's bare text. */
function NotFound() {
  useEffect(() => {
    document.title = "Page not found · Veltic";
  }, []);
  return (
    <main className="sign-in" id="main">
      <div className="sign-in-card not-found">
        <div className="brand">
          <a href="/">
            <img src="/favicon.svg" alt="" />
            Veltic
          </a>
        </div>
        <h1>Page not found</h1>
        <p className="meta">
          This link doesn't match a page in Veltic. Check the address, or start from your projects.
        </p>
        <Link className="button primary" to="/">
          Open your projects
        </Link>
      </div>
    </main>
  );
}

function ServerError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const unreachable = !isCode(error, "INTERNAL_SERVER_ERROR", "BAD_REQUEST", "FORBIDDEN", "NOT_FOUND");
  return (
    <main className="sign-in" id="main">
      <div className="sign-in-card" role="alert">
        <div className="brand">
          <a href="/">
            <img src="/favicon.svg" alt="" />
            Veltic
          </a>
        </div>
        <h1>{unreachable ? "Veltic's server isn't reachable" : "Veltic couldn't load this page"}</h1>
        <p className="meta">{unreachable ? "Check your connection, then try again." : "Try loading the page again."}</p>
        <button
          className="button primary"
          onClick={() => {
            void queryClient.resetQueries({ queryKey: trpc.account.me.queryKey({}) });
            reset();
            void router.invalidate();
          }}
        >
          Try again
        </button>
      </div>
    </main>
  );
}
export const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-in",
  validateSearch: (input: Record<string, unknown>): { returnTo?: string } =>
    typeof input.returnTo === "string" && /^(?:\/device(?:\?|$)|\/setup$)/.test(input.returnTo)
      ? { returnTo: input.returnTo }
      : {},
  component: SignIn,
});
export const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async () => {
    try {
      await queryClient.ensureQueryData(trpc.account.me.queryOptions({}));
    } catch (error) {
      if (isCode(error, "UNAUTHORIZED")) throw redirect({ to: "/sign-in" });
      throw error;
    }
  },
  component: Layout,
});
