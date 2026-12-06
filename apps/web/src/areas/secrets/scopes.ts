import type { SecretScope } from "@veltic/shared";
import { useMe, useProjects } from "../../lib/session.ts";
import { useOrg } from "../settings/data.ts";
import { useProjectPeople } from "../teams/data.ts";

export type SecretTarget = { scope: SecretScope; projectId?: string };
export const secretTargetKey = (target: SecretTarget) => `${target.scope}:${target.projectId ?? ""}`;

export function useSecretScopes(projectId?: string) {
  const me = useMe().data;
  const org = useOrg().data;
  const projects = useProjects().data ?? [];
  const project = projects.find((p) => p.id === projectId);
  const roster = useProjectPeople(projectId).data;
  const options = [
    { key: "personal:", label: "Only you · every project", target: { scope: "personal" } as SecretTarget },
    ...projects.map((p) => ({
      key: `personal:${p.id}`,
      label: `Only you · ${p.name}`,
      target: { scope: "personal", projectId: p.id } as SecretTarget,
    })),
    ...projects
      .filter((p) => p.currentRole === "admin")
      .map((p) => ({
        key: `project:${p.id}`,
        label: `${p.name} · members' agents and desks`,
        target: { scope: "project", projectId: p.id } as SecretTarget,
      })),
    ...(["owner", "admin"].includes(me?.role ?? "")
      ? [
          {
            key: "organization:",
            label: `${org?.name ?? "Organization"} · every project`,
            target: { scope: "organization" } as SecretTarget,
          },
        ]
      : []),
  ];
  const soloAdmin = project?.currentRole === "admin" && roster?.members.length === 1;
  const defaultTarget: SecretTarget = projectId
    ? { scope: soloAdmin ? "project" : "personal", projectId }
    : { scope: "personal" };
  return {
    options,
    defaultTarget,
    key: secretTargetKey,
    label: (target: SecretTarget) => options.find((o) => o.key === secretTargetKey(target))?.label ?? "Only you",
  };
}
