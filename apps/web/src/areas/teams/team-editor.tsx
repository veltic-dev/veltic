import { useState } from "react";
import type { OrganizationSettings } from "@veltic/shared";
import { Icon } from "../../lib/icons.tsx";
import { money } from "../../lib/format.ts";
import { useProjects } from "../../lib/session.ts";
import { Options, StField } from "../settings/parts.tsx";
import { useTeamMutation, type useTeams, type useOrganizationMembers } from "./data.ts";
import { ActionStatus, ChipToggle, MonthlyBudget, PROJECT_ROLES, PersonAvatar, usePeopleAction } from "./ui.tsx";

type Team = NonNullable<ReturnType<typeof useTeams>["data"]>[number];
type Member = NonNullable<ReturnType<typeof useOrganizationMembers>["data"]>[number];
export function Teams({
  teams,
  org,
  members,
  onEdit,
}: {
  teams: Team[];
  org: OrganizationSettings;
  members: Member[];
  onEdit: (id: string) => void;
}) {
  const projects = useProjects().data ?? [];
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [budget, setBudget] = useState("");
  const create = useTeamMutation("create");
  const action = usePeopleAction();
  const createTeam = async () => {
    if (
      await action.run(
        JSON.stringify([name, budget]),
        async (key) => {
          const team = await create.mutateAsync({
            name: name.trim(),
            settings: { monthlyBudget: budget === "" ? null : Number(budget) },
            expectedRevision: org.revision,
            idempotencyKey: key,
          });
          onEdit(team.id);
        },
        "Team created.",
      )
    ) {
      setCreating(false);
      setName("");
      setBudget("");
    }
  };
  return (
    <div className="people-subsection">
      <div className="people-heading">
        {teams.length > 0 ? (
          <h3>Teams</h3>
        ) : (
          <span className="st-help">Group people and project access when you need to.</span>
        )}
        <button
          id="people-create-team"
          className="button small"
          aria-expanded={creating}
          onClick={() => setCreating(!creating)}
        >
          Create a team
        </button>
      </div>
      {creating && (
        <form
          className="people-inline"
          aria-label="Create a team"
          onSubmit={(event) => {
            event.preventDefault();
            void createTeam();
          }}
        >
          <fieldset disabled={action.pending}>
            <StField label="Name">
              <input autoFocus required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
            </StField>
            <MonthlyBudget value={budget} onChange={setBudget} />
            <div className="actions">
              <button className="button primary small" type="submit">
                {action.pending ? "Creating…" : "Create team"}
              </button>
              <button type="button" className="button ghost small" onClick={() => setCreating(false)}>
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
      <ActionStatus action={action} />
      {teams.map((team) => (
        <div key={team.id} className="people-team">
          <button className="people-team-trigger" id={`team-${team.id}`} onClick={() => onEdit(team.id)}>
            <strong>{team.name}</strong>
            <span className="people-avatar-stack">
              {team.members.map((id) => {
                const person = members.find((member) => member.userId === id);
                return person ? <PersonAvatar key={id} id={id} name={person.name} email={person.email} /> : null;
              })}
              {!team.members.length && <span className="meta">No members</span>}
            </span>
            <span className="people-chips">
              {team.projects.map((grant) => (
                <span className="md-tag" key={grant.projectId}>
                  {projects.find((project) => project.id === grant.projectId)?.name ?? "Project"}
                </span>
              ))}
            </span>
            {team.settings.monthlyBudget != null && (
              <span className="meta">{money(team.settings.monthlyBudget)}/month</span>
            )}
          </button>
        </div>
      ))}
    </div>
  );
}
export function TeamEditor({ team, members, onBack }: { team: Team; members: Member[]; onBack: () => void }) {
  const projects = useProjects().data ?? [];
  const [nameDraft, setNameDraft] = useState<{ base: string; value: string }>();
  const savedBudget = team.settings.monthlyBudget == null ? "" : String(team.settings.monthlyBudget);
  const [budgetDraft, setBudgetDraft] = useState<{ base: string; value: string }>();
  const name = nameDraft?.base === team.name ? nameDraft.value : team.name;
  const budget = budgetDraft?.base === savedBudget ? budgetDraft.value : savedBudget;
  const setName = (value: string) => setNameDraft({ base: team.name, value });
  const setBudget = (value: string) => setBudgetDraft({ base: savedBudget, value });
  const [confirming, setConfirming] = useState(false);
  const update = useTeamMutation("update");
  const remove = useTeamMutation("delete");
  const setMember = useTeamMutation("setMember");
  const setProject = useTeamMutation("setProject");
  const action = usePeopleAction();
  const saveDetails = () => {
    if (name.trim() === team.name && (budget === "" ? null : Number(budget)) === (team.settings.monthlyBudget ?? null))
      return;
    void action.run(JSON.stringify([team.id, name.trim(), budget]), (key) =>
      update.mutateAsync({
        teamId: team.id,
        name: name.trim(),
        settings: { ...team.settings, monthlyBudget: budget === "" ? null : Number(budget) },
        expectedRevision: team.revision,
        idempotencyKey: key,
      }),
    );
  };
  const changeProject = (projectId: string, present: boolean, role: keyof typeof PROJECT_ROLES) =>
    void action.run(JSON.stringify([team.id, projectId, present, role]), (key) =>
      setProject.mutateAsync({
        teamId: team.id,
        projectId,
        present,
        role,
        expectedRevision: team.revision,
        idempotencyKey: key,
      }),
    );
  return (
    <section data-scope="organization" data-section="people" aria-label={`${team.name} team settings`}>
      <header className="people-team-heading">
        <button
          type="button"
          className="button ghost small"
          aria-label="Back to People"
          autoFocus
          disabled={action.pending}
          onClick={onBack}
        >
          <Icon name="arrowL" size={13} />
          People
        </button>
        <h3>{team.name}</h3>
        <button
          type="button"
          className="button ghost small danger"
          disabled={action.pending}
          aria-expanded={confirming}
          onClick={() => setConfirming(!confirming)}
        >
          Delete team
        </button>
      </header>
      {confirming && (
        <div className="notice warn people-delete-confirm" role="group" aria-label="Delete team confirmation">
          <p>Delete {team.name}? Members lose access granted by this team. Direct project access stays.</p>
          <div className="actions">
            <button
              className="button danger small"
              disabled={action.pending}
              onClick={() =>
                void action
                  .run(
                    `delete:${team.id}`,
                    (key) =>
                      remove.mutateAsync({ teamId: team.id, expectedRevision: team.revision, idempotencyKey: key }),
                    "Team deleted.",
                  )
                  .then((saved) => {
                    if (saved) onBack();
                  })
              }
            >
              {action.pending ? "Deleting…" : "Delete team"}
            </button>
            <button className="button ghost small" disabled={action.pending} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <p className="st-intro">Changes save as you go.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          saveDetails();
        }}
      >
        <fieldset disabled={action.pending}>
          <StField label="Team name">
            <input
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onBlur={(event) => {
                if (event.currentTarget.reportValidity()) saveDetails();
              }}
            />
          </StField>
          <MonthlyBudget value={budget} onChange={setBudget} onBlur={saveDetails} />
        </fieldset>
      </form>
      <fieldset className="people-choices" disabled={action.pending}>
        <legend>Members</legend>
        {members
          .filter((member) => !member.guest)
          .map((member) => (
            <ChipToggle
              key={member.userId}
              label={`Team member ${member.name}`}
              selected={team.members.includes(member.userId)}
              onChange={(present) => {
                void action.run(`${team.id}:${member.userId}:${present}`, (key) =>
                  setMember.mutateAsync({
                    teamId: team.id,
                    userId: member.userId,
                    present,
                    expectedRevision: team.revision,
                    idempotencyKey: key,
                  }),
                );
              }}
            >
              {member.name}
            </ChipToggle>
          ))}
      </fieldset>
      <fieldset className="people-team-projects" disabled={action.pending}>
        <legend>Projects</legend>
        <p className="st-help">Members of this team get this access to each project.</p>
        {projects.map((project) => {
          const grant = team.projects.find((item) => item.projectId === project.id);
          return (
            <div className="people-project-grant" key={project.id}>
              <label>
                <input
                  type="checkbox"
                  aria-label={`Team project ${project.name}`}
                  checked={Boolean(grant)}
                  onChange={(event) => changeProject(project.id, event.target.checked, grant?.role ?? "member")}
                />
                {project.name}
              </label>
              <select
                aria-label={`Team role for ${project.name}`}
                disabled={!grant}
                aria-disabled={!grant}
                value={grant?.role ?? "member"}
                onChange={(event) => changeProject(project.id, true, event.target.value as keyof typeof PROJECT_ROLES)}
              >
                <Options options={PROJECT_ROLES} />
              </select>
            </div>
          );
        })}
        {!projects.length && <p className="st-help">Create a project to give this team access.</p>}
      </fieldset>
      <ActionStatus action={action} />
    </section>
  );
}
