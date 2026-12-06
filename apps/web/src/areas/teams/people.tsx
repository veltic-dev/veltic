import { useRef, useState } from "react";
import { relativeTime } from "../../lib/format.ts";
import { contracts, type OrganizationSettings, type Project } from "@veltic/shared";
import { useMe, useProjects } from "../../lib/session.ts";
import { queryClient, trpc } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { Options, StField } from "../settings/parts.tsx";
import {
  useInvitationMutation,
  useInvitations,
  useOrganizationMembers,
  useTeamMutation,
  useTeams,
  useProjectPeople,
} from "./data.ts";
import {
  ActionStatus,
  ChipToggle,
  ORGANIZATION_ROLES,
  PROJECT_ROLES,
  PersonAvatar,
  QueryState,
  usePeopleAction,
} from "./ui.tsx";
import { Teams, TeamEditor } from "./team-editor.tsx";

export function OrganizationPeople({ org }: { org: OrganizationSettings }) {
  const me = useMe().data;
  const manages = me?.role === "owner" || me?.role === "admin";
  const canRead = manages || me?.role === "billing";
  const members = useOrganizationMembers(canRead);
  const teams = useTeams(manages);
  const update = useTeamMutation("updateMember");
  const action = usePeopleAction();
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<string>();
  const inviteTrigger = useRef<HTMLButtonElement>(null);
  const team = teams.data?.find((item) => item.id === editing);
  if (manages && team)
    return (
      <TeamEditor
        key={team.id}
        team={team}
        members={members.data ?? []}
        onBack={() => {
          setEditing(undefined);
          requestAnimationFrame(() =>
            (document.getElementById(`team-${team.id}`) ?? document.getElementById("people-create-team"))?.focus(),
          );
        }}
      />
    );
  return (
    <section data-scope="organization" data-section="people" aria-label="Organization people">
      <div className="people-heading">
        <p className="st-intro">
          Organization membership and project access are separate. Private agents remain visible only to their owners.
        </p>
        {manages && (
          <button
            className="button small"
            ref={inviteTrigger}
            aria-expanded={inviting}
            onClick={() => setInviting(!inviting)}
          >
            <Icon name="plus" size={13} />
            Invite
          </button>
        )}
      </div>
      {inviting && (
        <InviteRow
          org={org}
          onClose={() => {
            setInviting(false);
            inviteTrigger.current?.focus();
          }}
        />
      )}
      {canRead ? (
        <QueryState pending={members.isPending} error={members.isError} retry={members.refetch}>
          <div className="st-members">
            {members.data?.map((member) => (
              <div key={member.userId} className="st-member people-member">
                <PersonAvatar id={member.userId} name={member.name} email={member.email} />
                <div>
                  <strong>{member.name}</strong>
                  <small>{member.email}</small>
                </div>
                {member.role === "owner" ? (
                  <span className="md-tag">Owner</span>
                ) : (
                  <select
                    aria-label={`Role for ${member.name}`}
                    value={member.role}
                    disabled={
                      !manages || action.pending || (me?.role === "admin" && member.role === "billing") || member.guest
                    }
                    onChange={(event) => {
                      const role = event.target.value as keyof typeof ORGANIZATION_ROLES;
                      void action.run(JSON.stringify([member.userId, role]), (key) =>
                        update.mutateAsync({
                          userId: member.userId,
                          role,
                          expectedRevision: member.revision,
                          idempotencyKey: key,
                        }),
                      );
                    }}
                  >
                    <Options
                      options={
                        me?.role === "admin"
                          ? Object.fromEntries(
                              Object.entries(ORGANIZATION_ROLES).filter(
                                ([role]) => role !== "billing" || member.role === "billing",
                              ),
                            )
                          : ORGANIZATION_ROLES
                      }
                    />
                  </select>
                )}
              </div>
            ))}
          </div>
        </QueryState>
      ) : (
        <div className="st-members">
          {org.members.map((member) => (
            <div key={member.id} className="st-member">
              <PersonAvatar id={member.id} name={member.name} email={member.email} />
              <div>
                <strong>{member.name}</strong>
                <small>{member.email}</small>
              </div>
              <span className="md-tag">
                {ORGANIZATION_ROLES[member.role as keyof typeof ORGANIZATION_ROLES] ?? "Owner"}
              </span>
            </div>
          ))}
        </div>
      )}
      <ActionStatus action={action} />
      {!manages && <p className="st-help">Owners and Admins manage people, invitations and teams.</p>}
      {manages && (
        <>
          <PendingInvitations />
          <QueryState pending={teams.isPending} error={teams.isError} retry={teams.refetch}>
            <Teams teams={teams.data ?? []} org={org} members={members.data ?? []} onEdit={setEditing} />
          </QueryState>
        </>
      )}
    </section>
  );
}
function InviteRow({ org, onClose }: { org: OrganizationSettings; onClose: () => void }) {
  const projects = useProjects();
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<keyof typeof ORGANIZATION_ROLES>("member");
  const [selected, setSelected] = useState<string[]>([]);
  const [validation, setValidation] = useState("");
  const create = useInvitationMutation("create");
  const action = usePeopleAction();
  const submit = async () => {
    const addresses = [
      ...new Set(
        emails
          .split(",")
          .map((address) => address.trim())
          .filter(Boolean),
      ),
    ];
    if (
      !addresses.length ||
      addresses.some((email) => !contracts.createInvitation.input.shape.email.safeParse(email).success)
    ) {
      setValidation("Enter valid email addresses, separated by commas.");
      return;
    }
    setValidation("");
    let revision = org.revision;
    for (const email of addresses) {
      const input = {
        email,
        role,
        projects: selected.map((projectId) => ({
          projectId,
          role: role === "viewer" ? ("viewer" as const) : ("member" as const),
        })),
        expectedRevision: revision,
      };
      if (
        !(await action.run(
          JSON.stringify({ email: input.email, role: input.role, projects: input.projects }),
          async (key) => {
            await create.mutateAsync({ ...input, idempotencyKey: key });
          },
          "Invitation sent.",
        ))
      )
        return;
      revision = queryClient.getQueryData(trpc.settings.orgSettings.queryKey({}))?.revision ?? revision + 1;
      setEmails((current) =>
        current
          .split(",")
          .filter((value) => value.trim() !== email)
          .join(", "),
      );
    }
    onClose();
  };
  return (
    <form
      className="people-inline"
      aria-label="Invite people"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <fieldset disabled={action.pending}>
        <div className="form-grid">
          <StField label="Emails">
            <input
              required
              value={emails}
              autoFocus
              placeholder="alex@company.com, jo@company.com"
              onChange={(event) => setEmails(event.target.value)}
            />
          </StField>
          <StField label="Role">
            <select value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
              <Options
                options={Object.fromEntries(
                  Object.entries(ORGANIZATION_ROLES).filter(([id]) => id !== "billing" || org.isOwner),
                )}
              />
            </select>
          </StField>
        </div>
        <fieldset className="people-choices">
          <legend>Projects (optional)</legend>
          {projects.data?.map((project) => (
            <ChipToggle
              key={project.id}
              selected={selected.includes(project.id)}
              onChange={(present) =>
                setSelected(present ? [...selected, project.id] : selected.filter((id) => id !== project.id))
              }
            >
              {project.name}
            </ChipToggle>
          ))}
          {projects.isError && <span className="st-help">Projects could not be loaded.</span>}
        </fieldset>
        {validation && (
          <p role="alert" className="form-error">
            {validation}
          </p>
        )}
        <ActionStatus action={action} />
        <div className="actions">
          <button className="button primary small" type="submit">
            {action.pending ? "Sending…" : "Send invitations"}
          </button>
          <button className="button ghost small" type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}
function PendingInvitations() {
  const invitations = useInvitations();
  const resend = useInvitationMutation("resend");
  const revoke = useInvitationMutation("revoke");
  const action = usePeopleAction();
  const pending = invitations.data?.filter((invitation) => invitation.status === "pending") ?? [];
  return (
    <QueryState pending={invitations.isPending} error={invitations.isError} retry={invitations.refetch}>
      {pending.length > 0 && (
        <div className="people-subsection">
          <h3>Pending invitations</h3>
          {pending.map((invitation) => (
            <div className="st-member people-invitation" key={invitation.id}>
              <span className="avatar pending" aria-hidden="true">
                <Icon name="mail" size={13} />
              </span>
              <div>
                <strong>{invitation.email}</strong>
                <small>
                  Sent {relativeTime(invitation.createdAt)} · {ORGANIZATION_ROLES[invitation.role]}
                </small>
              </div>
              <div className="people-row-actions">
                {(["Resend", "Revoke"] as const).map((label) => (
                  <button
                    className="button small ghost"
                    key={label}
                    disabled={action.pending}
                    aria-label={`${label} invitation for ${invitation.email}`}
                    onClick={() =>
                      void action.run(
                        `${label}:${invitation.id}`,
                        (key) =>
                          (label === "Resend" ? resend : revoke).mutateAsync({
                            invitationId: invitation.id,
                            expectedRevision: invitation.revision,
                            idempotencyKey: key,
                          }),
                        label === "Resend" ? "Invitation resent." : "Invitation revoked.",
                      )
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      <ActionStatus action={action} />
    </QueryState>
  );
}
export function ProjectPeople({ project }: { project: Project }) {
  const roster = useProjectPeople(project.id);
  const update = useTeamMutation("setProjectMember");
  const action = usePeopleAction();
  return (
    <section data-scope="project" data-section="people" aria-label="Project people">
      <p className="st-intro">Members share this project's tasks, published repositories and reviews.</p>
      <QueryState pending={roster.isPending} error={roster.isError} retry={roster.refetch}>
        <div className="st-members">
          {roster.data?.members.map((member) => (
            <div className="st-member people-member" key={member.userId}>
              <PersonAvatar id={member.userId} name={member.name} email={member.email} />
              <div>
                <strong>{member.name}</strong>
                <small>{member.email}</small>
                {member.viaTeams.map((team) => (
                  <small key={team.id}>via {team.name} team</small>
                ))}
                {member.role === "guest" && <small>Only sees this project</small>}
              </div>
              <select
                aria-label={`Role for ${member.name}`}
                value={member.role}
                disabled={!roster.data?.canManage || member.viaTeams.length > 0 || action.pending}
                onChange={(event) => {
                  const role = event.target.value as keyof typeof PROJECT_ROLES;
                  void action.run(`${member.userId}:${role}`, (key) =>
                    update.mutateAsync({
                      projectId: project.id,
                      userId: member.userId,
                      role,
                      present: true,
                      expectedRevision: roster.data!.revision,
                      idempotencyKey: key,
                    }),
                  );
                }}
              >
                <Options options={PROJECT_ROLES} />
              </select>
            </div>
          ))}
        </div>
        {!roster.data?.canManage && <p className="st-help">Project Admins manage project roles.</p>}
      </QueryState>
      <ActionStatus action={action} />
    </section>
  );
}
