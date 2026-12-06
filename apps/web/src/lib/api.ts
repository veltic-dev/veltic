import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, createWSClient, httpBatchLink, splitLink, wsLink, TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import type { AppRouter } from "@veltic/api";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchInterval: 60_000,
      staleTime: 2_000,
      retry: (count, error) => !isCode(error, "UNAUTHORIZED", "NOT_FOUND") && count < 2,
    },
  },
});
/* A batch's procedure names travel as one route parameter (the API allows 5000 characters)
   and its inputs in the query string, so long batches split by URL length. */
// Realtime
let connected = true;
const connectionListeners = new Set<() => void>();
const updateConnection = (value: boolean) => {
  connected = value;
  connectionListeners.forEach((listener) => listener());
};
export const watchConnection = (listener: () => void) => {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
};
export const connectionState = () => connected;
const wsClient = createWSClient({
  url: () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/trpc`,
  lazy: { enabled: true, closeMs: 1000 },
  onOpen: () => updateConnection(true),
  onClose: (cause) => {
    updateConnection(false);
    if (cause?.code === 1008) window.dispatchEvent(new Event("veltic:session-ended"));
  },
  onError: () => updateConnection(false),
});
export const reconnectRealtime = () => {
  wsClient.connection?.ws?.close();
  return queryClient.invalidateQueries({ refetchType: "all" });
};
const client = createTRPCClient<AppRouter>({
  links: [
    splitLink({
      condition: (op) => op.type === "subscription",
      true: wsLink({ client: wsClient }),
      false: httpBatchLink({ url: "/trpc", maxURLLength: 4000 }),
    }),
  ],
});
export const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient });
export { client as trpcClient };

export function isCode(error: unknown, ...codes: string[]) {
  return error instanceof TRPCClientError && codes.includes(error.data?.code);
}
/* Every user action gets its own key, so a retried request can't apply twice. */
export const idempotencyKey = () => crypto.randomUUID();

// Sign-in
export async function resetSessionCache() {
  await wsClient.close();
  queryClient.clear();
}

export async function signIn(email: string, password: string) {
  const res = await fetch("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok)
    throw new Error(res.status === 401 ? "That email and password don’t match." : "Sign-in failed. Try again.");
  await resetSessionCache();
}
export async function signOut() {
  await fetch("/api/auth/sign-out", { method: "POST" });
  await wsClient.close();
  queryClient.clear();
}
