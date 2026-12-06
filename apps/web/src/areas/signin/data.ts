import { useMutation, useQuery } from "@tanstack/react-query";
import {
  invitationPublicContracts,
  invitationSessionContracts,
  signinPublicContracts,
  type RequestSigninInput,
  type VerifySigninInput,
  type InvitationCredentials,
} from "@veltic/shared";
import { useRef } from "react";
import { queryClient, resetSessionCache, trpc, trpcClient } from "../../lib/api.ts";

// Authentication uses Better Auth's HTTP transport, like password sign-in.
export function useRequestSignin() {
  const contract = signinPublicContracts.request;
  return useMutation({
    mutationFn: async (input: RequestSigninInput) => {
      const response = await fetch(`/api/auth${contract.authPath}`, {
        method: contract.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(contract.input.parse(input)),
      });
      if (!response.ok) throw new Error("Could not send the email. Try again shortly.");
      return contract.output.parse(await response.json());
    },
  });
}

export function useVerifySignin() {
  const contract = signinPublicContracts.verify;
  return useMutation({
    mutationFn: async (input: VerifySigninInput) => {
      const response = await fetch(`/api/auth${contract.authPath}`, {
        method: contract.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(contract.input.parse(input)),
      });
      if (!response.ok) throw new Error("This sign-in link or code is invalid or expired. Request a new email.");
      const result = contract.output.parse(await response.json());
      await resetSessionCache();
      return result;
    },
  });
}

export const usePendingSigninInvitations = () =>
  useQuery({ ...trpc.signin.pendingInvitations.queryOptions({}), refetchInterval: false });

export type { InvitationCredentials } from "@veltic/shared";
export const useInvitationPreview = (credentials: string | InvitationCredentials | undefined) =>
  useQuery({
    queryKey: ["invitations", "preview", credentials],
    enabled: Boolean(credentials),
    retry: false,
    refetchInterval: false,
    queryFn: async () => {
      const contract = invitationPublicContracts.preview;
      const response = await fetch(contract.path, {
        method: contract.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          contract.input.parse(typeof credentials === "string" ? { token: credentials } : credentials),
        ),
      });
      if (!response.ok) throw new Error("This invitation is invalid or expired. Ask for a new invitation.");
      return contract.output.parse(await response.json());
    },
  });

export function useAcceptInvitation() {
  const contract = invitationPublicContracts.accept;
  return useMutation({
    mutationFn: async (input: InvitationCredentials) => {
      const response = await fetch(contract.path, {
        method: contract.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(contract.input.parse(input)),
      });
      if (!response.ok) throw new Error("This invitation or code is invalid or expired. Ask for a new invitation.");
      const result = contract.output.parse(await response.json());
      await resetSessionCache();
      return result;
    },
  });
}

async function selectInvitationAccount(accountId: string) {
  const contract = invitationSessionContracts.selectAccount;
  const response = await fetch(contract.path, {
    method: contract.method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(contract.input.parse({ accountId })),
  });
  if (!response.ok) throw new Error("You joined the organization. Try again to open it.");
  contract.output.parse(await response.json());
}

export function useRespondSigninInvitation() {
  type Result = Awaited<ReturnType<typeof trpcClient.signin.respondInvitation.mutate>>;
  const confirmed = useRef(new Map<string, { fingerprint: string; result: Result }>());
  return useMutation({
    mutationFn: async (input: Parameters<typeof trpcClient.signin.respondInvitation.mutate>[0]) => {
      const fingerprint = JSON.stringify(input);
      const previous = confirmed.current.get(input.idempotencyKey);
      if (previous && previous.fingerprint !== fingerprint) throw new Error("This request changed. Try again.");
      const result = previous?.result ?? (await trpcClient.signin.respondInvitation.mutate(input));
      confirmed.current.set(input.idempotencyKey, { fingerprint, result });
      if (result.response === "accept") {
        await selectInvitationAccount(result.accountId);
        await resetSessionCache();
      }
      return result;
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.signin.pathKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.account.pathKey() }),
      ]);
    },
  });
}
