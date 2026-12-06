import { QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import type { AppRouter } from "@veltic/api";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 5_000, retry: (count, error) => !isCode(error, "UNAUTHORIZED", "NOT_FOUND") && count < 2 },
  },
});
const client = createTRPCClient<AppRouter>({ links: [httpBatchLink({ url: "/trpc" })] });
export const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient });

export function isCode(error: unknown, ...codes: string[]) {
  return error instanceof TRPCClientError && codes.includes(error.data?.code);
}
/* Every user action gets its own key, so a retried request can't apply twice. */
export const idempotencyKey = () => crypto.randomUUID();

export async function signIn(email: string, password: string) {
  const res = await fetch("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok)
    throw new Error(res.status === 401 ? "That email and password don’t match." : "Sign-in failed. Try again.");
  queryClient.clear();
}
export async function signOut() {
  await fetch("/api/auth/sign-out", { method: "POST" });
  queryClient.clear();
}
