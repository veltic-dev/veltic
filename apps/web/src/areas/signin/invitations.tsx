import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { usePendingSigninInvitations, useRespondSigninInvitation } from "./data.ts";
import { ActionStatus, ORGANIZATION_ROLES, usePeopleAction } from "../teams/ui.tsx";
import { OrgMark } from "../settings/identity.tsx";

export function OrganizationInvitations() {
  const invitations = usePendingSigninInvitations();
  const respond = useRespondSigninInvitation();
  const navigate = useNavigate();
  const action = usePeopleAction();
  const [active, setActive] = useState<NonNullable<typeof invitations.data>[number]>();
  if (invitations.isPending && !active)
    return (
      <p role="status" className="st-help">
        Checking invitations…
      </p>
    );
  if (invitations.isError && !active)
    return (
      <div className="notice warn">
        <span>Invitations could not be loaded.</span>
        <button className="button small" onClick={() => void invitations.refetch()}>
          Try again
        </button>
      </div>
    );
  const rows = invitations.data ?? [];
  const visible = active && !rows.some((invitation) => invitation.id === active.id) ? [...rows, active] : rows;
  if (!visible.length) return null;
  return (
    <section className="needs-list" aria-label="Organization invitations">
      {visible.map((invitation) => (
        <div className="needs-row people-pending-invitation" key={invitation.id}>
          <OrgMark org={{ ...invitation.accountMark, name: invitation.accountName }} size="small" />
          <div className="people-invitation-copy">
            <strong>
              {invitation.accountName} invited you as {ORGANIZATION_ROLES[invitation.role].replace(" (free)", "")}
            </strong>
            <p>{invitation.projects.map((project) => project.name).join(", ") || "Organization invitation"}</p>
          </div>
          <div className="actions people-invitation-actions">
            {(["accept", "decline"] as const).map((response) => (
              <button
                className={`button small${response === "decline" ? " ghost" : " primary"}`}
                key={response}
                disabled={
                  action.pending ||
                  (Boolean(action.error) &&
                    active !== undefined &&
                    (active.id !== invitation.id || respond.variables?.response !== response))
                }
                onClick={() => {
                  setActive(invitation);
                  void action
                    .run(
                      `${invitation.id}:${response}`,
                      async (key) => {
                        await respond.mutateAsync({
                          invitationId: invitation.id,
                          response,
                          expectedRevision: invitation.revision,
                          idempotencyKey: key,
                        });
                        if (response === "accept") await navigate({ to: "/" });
                      },
                      response === "accept" ? `Joined ${invitation.accountName}.` : "Invitation declined.",
                    )
                    .then((confirmed) => {
                      if (confirmed) setActive(undefined);
                    });
                }}
              >
                {action.pending &&
                respond.variables?.invitationId === invitation.id &&
                respond.variables.response === response
                  ? response === "accept"
                    ? "Joining…"
                    : "Declining…"
                  : response === "accept"
                    ? "Join"
                    : "Decline"}
              </button>
            ))}
          </div>
        </div>
      ))}
      <ActionStatus action={action} />
    </section>
  );
}
