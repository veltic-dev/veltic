import { createRoute, notFound, redirect } from "@tanstack/react-router";
import { isCode, queryClient, trpc } from "../../lib/api.ts";
import { rootRoute } from "../../shell/routes.tsx";
import { Setup } from "./setup.tsx";

export const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  beforeLoad: async () => {
    const state = await queryClient.fetchQuery({ ...trpc.setup.status.queryOptions({}), retry: false });
    if (!state.required) throw notFound();
    if (state.step === "owner") return;
    try {
      await queryClient.fetchQuery(trpc.account.me.queryOptions({}));
    } catch (error) {
      if (isCode(error, "UNAUTHORIZED")) throw redirect({ to: "/sign-in", search: { returnTo: "/setup" } });
      throw error;
    }
  },
  component: Setup,
  notFoundComponent: () => (
    <main className="sign-in">
      <div className="sign-in-card">
        <h1>Page not found</h1>
        <a href="/">Open Veltic</a>
      </div>
    </main>
  ),
});
