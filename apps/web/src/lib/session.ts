import { useQuery } from "@tanstack/react-query";
import { trpc } from "./api.ts";

/* The signed-in developer, their account and the people in it. */
export function useMe() {
  return useQuery(trpc.account.me.queryOptions({}));
}
export function usePeople() {
  const me = useMe();
  const people = me.data?.people ?? [];
  return { people, person: (id: string | null | undefined) => people.find((p) => p.id === id), me: me.data };
}
export function useProjects() {
  return useQuery(trpc.projects.list.queryOptions({}));
}
export function useProject(projectId: string | undefined) {
  const projects = useProjects();
  return projects.data?.find((p) => p.id === projectId);
}
