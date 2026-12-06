import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { preserveRevision } from "./cache.ts";

it("keeps acknowledged setup state when an older query or mutation response arrives later", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const pending = Promise.withResolvers<{ revision: number; stage: string }>();
  const queryKey = ["setup", "repository"];
  const request = client.fetchQuery({ queryKey, queryFn: () => pending.promise, structuralSharing: preserveRevision });
  client.setQueryData(queryKey, { revision: 2, stage: "ready" });
  pending.resolve({ revision: 1, stage: "checking" });
  await request;
  expect(client.getQueryData(queryKey)).toEqual({ revision: 2, stage: "ready" });
  client.setQueryData(queryKey, { revision: 1, stage: "checking" });
  expect(client.getQueryData(queryKey)).toEqual({ revision: 2, stage: "ready" });
  client.clear();
});
