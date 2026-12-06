import { useMutation, useQuery } from "@tanstack/react-query";
import { sandboxEgressPolicy } from "@veltic/shared";
import { useRef, useState } from "react";
import { queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { money } from "../../lib/format.ts";
import { useLiveMode } from "../../lib/runtime.ts";
import { useMe, useProjects } from "../../lib/session.ts";
import { Segmented, StField } from "../settings/parts.tsx";
import { DESKS_LABEL } from "../desks/presentation.ts";
import {
  useMemberSpend,
  useOrganizationMembers,
  useSpendVisibility,
  useTeamMutation,
  useOrganizationAudit,
} from "./data.ts";
import { ActionStatus, PersonAvatar, QueryState, usePeopleAction } from "./ui.tsx";

export function MemberSpend() {
  const me = useMe().data;
  const allowed = me?.role === "owner" || me?.role === "admin" || me?.role === "billing";
  const visibility = useSpendVisibility();
  const spend = useMemberSpend(allowed && visibility.data?.showMemberSpend === true);
  const update = useTeamMutation("setSpendVisibility");
  const [group, setGroup] = useState<"members" | "projects" | "teams" | "desks">("members");
  const action = usePeopleAction();
  const live = useLiveMode();
  if (!allowed) return <p className="st-help">The organization Owner and Billing role manage billing.</p>;
  const rows = spend.data?.[group] ?? [];
  return (
    <section className="people-subsection" aria-label="Organization spend">
      {me?.role === "owner" && (
        <QueryState pending={visibility.isPending} error={visibility.isError} retry={visibility.refetch}>
          <label className="hs-switch people-spend-visibility">
            <span className="people-switch-copy">
              <strong>Billing admins can see each member's total spend</strong>
              <small id="spend-visibility-help">Members see a note saying so. Never what it was spent on.</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="Billing admins can see each member's total spend"
              aria-describedby="spend-visibility-help"
              checked={visibility.data?.showMemberSpend ?? true}
              disabled={action.pending}
              onChange={(event) => {
                const showMemberSpend = event.target.checked;
                void action.run(`${showMemberSpend}`, (key) =>
                  update.mutateAsync({
                    showMemberSpend,
                    expectedRevision: visibility.data!.revision,
                    idempotencyKey: key,
                  }),
                );
              }}
            />
            <span className="hs-switch-track" aria-hidden="true" />
          </label>
        </QueryState>
      )}
      <div className="people-spend-heading">
        <h3>This month</h3>
        <Segmented
          compact
          name="spend-by"
          legend="Spend by"
          value={group}
          options={{ members: "Members", projects: "Projects", teams: "Teams", desks: DESKS_LABEL }}
          onChange={setGroup}
        />
      </div>
      <p className="st-help people-spend-subtitle">
        By {group === "members" ? "member" : group === "projects" ? "project" : group === "teams" ? "team" : "desk"} ·
        totals only
      </p>
      <QueryState
        pending={visibility.isPending || (visibility.data?.showMemberSpend === true && spend.isPending)}
        error={visibility.isError || (visibility.data?.showMemberSpend === true && spend.isError)}
        retry={visibility.isError ? visibility.refetch : spend.refetch}
      >
        {visibility.data?.showMemberSpend === false ? (
          <p className="st-help">Spend totals are hidden by your organization.</p>
        ) : !rows.length ? (
          <p className="st-help">No {group} to show this month. Only totals appear here.</p>
        ) : (
          <div className="people-spend-list">
            {rows.map((row) => (
              <div className="people-spend-row" key={row.id}>
                {group === "members" && <PersonAvatar id={row.id} name={row.name} />}
                <strong>
                  {row.name}
                  {"scopeName" in row && typeof row.scopeName === "string" && (
                    <span className="meta"> · {row.scopeName}</span>
                  )}
                </strong>
                <span className="people-spend-amount">
                  {money(row.total)} <small>{row.limit === null ? "No limit" : `of ${money(row.limit)}`}</small>
                </span>
                <div
                  className="people-spend-track"
                  role="meter"
                  aria-label={`${row.name} spend`}
                  aria-valuenow={row.total}
                  aria-valuemin={0}
                  aria-valuemax={Math.max(row.limit ?? spend.data?.total ?? row.total, row.total, 1)}
                  aria-valuetext={`${money(row.total)}${row.limit === null ? " spent" : ` of ${money(row.limit)}`}`}
                >
                  <span
                    style={{
                      width: `${Math.min(100, (row.total / Math.max(row.limit ?? spend.data?.total ?? 1, 1)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="st-help">
          {group === "desks"
            ? "Organization and project desks. Personal desks count in their owner's total and are never named."
            : "Totals only. Private agent names, prompts and activity stay private."}
          {spend.data?.includesHistoricalEstimate ? " Includes historical estimates." : ""}
          {live
            ? " Scripted demo agents are simulated and not counted."
            : " Mock mode: illustrative figures from scripted agents."}
        </p>
      </QueryState>
      <ActionStatus action={action} />
    </section>
  );
}
export function SpendNotice() {
  const visibility = useSpendVisibility();
  return (
    <QueryState pending={visibility.isPending} error={visibility.isError} retry={visibility.refetch}>
      <p className="st-help">
        {visibility.data?.showMemberSpend
          ? "Your organization's billing admins can see your monthly total, not what it was spent on."
          : "Your organization's billing admins cannot see your monthly total."}
      </p>
    </QueryState>
  );
}
export function OrganizationNetwork() {
  const me = useMe().data;
  const editable = me?.role === "owner" || me?.role === "admin";
  const policy = useQuery({ ...trpc.sandboxes.policy.queryOptions({}), refetchInterval: false });
  const mutation = useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.sandboxes.setPolicy.mutate>[0]) =>
      trpcClient.sandboxes.setPolicy.mutate(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.sandboxes.pathKey() }),
  });
  const action = usePeopleAction();
  const [adding, setAdding] = useState(false);
  const [host, setHost] = useState("");
  const [validation, setValidation] = useState("");
  const save = (allowedHosts: string[]) =>
    action.run(
      JSON.stringify([allowedHosts]),
      (key) =>
        mutation.mutateAsync({
          policy: { allowedHosts, allowWorkspaceExtensions: policy.data!.allowWorkspaceExtensions },
          expectedRevision: policy.data!.revision,
          idempotencyKey: key,
        }),
      "Network policy saved.",
    );
  const addHost = async () => {
    const parsed = sandboxEgressPolicy.shape.allowedHosts.safeParse([host]);
    if (!parsed.success) {
      setValidation(parsed.error.issues[0]?.message ?? "Enter a hostname.");
      return;
    }
    if (policy.data!.allowedHosts.includes(parsed.data[0]!)) {
      setValidation("This host is already allowed.");
      return;
    }
    setValidation("");
    if (await save([...policy.data!.allowedHosts, parsed.data[0]!])) {
      setHost("");
      setAdding(false);
    }
  };
  return (
    <section data-scope="organization" data-section="network" aria-label="Organization network">
      <p className="st-intro">
        Agents can reach only these hosts and Veltic.
        {policy.data?.allowWorkspaceExtensions === false
          ? " People cannot allow more for their own agents."
          : " People can allow more for their own agents."}
      </p>
      <QueryState pending={policy.isPending} error={policy.isError} retry={policy.refetch}>
        <p className="st-help">Hosts from secrets are allowed only in workspaces that get those secrets.</p>
        <h3>Always allowed</h3>
        {Object.entries(policy.data?.alwaysAllowed ?? {}).map(([kind, hosts]) => (
          <div className="people-host-group" key={kind}>
            <h4>{kind === "registries" ? "Package registries" : "Model providers"}</h4>
            <div className="people-chips">
              {hosts.map((allowed) => (
                <span className="md-tag" key={allowed}>
                  {allowed}
                </span>
              ))}
            </div>
          </div>
        ))}
        <div className="people-subsection">
          <h3>Also allowed</h3>
        </div>
        <div className="people-heading people-host-empty">
          {!policy.data?.allowedHosts.length && <span className="st-help">No additional hosts allowed.</span>}
          {editable && (
            <button className="button small" aria-expanded={adding} onClick={() => setAdding(!adding)}>
              Add host
            </button>
          )}
        </div>
        {policy.data?.allowedHosts.map((allowed) => (
          <div className="people-host-row" key={allowed}>
            <code>{allowed}</code>
            {editable && (
              <button
                className="button small ghost"
                aria-label={`Remove ${allowed}`}
                disabled={action.pending}
                onClick={() => void save(policy.data!.allowedHosts.filter((item) => item !== allowed))}
              >
                Remove
              </button>
            )}
          </div>
        ))}
        {adding && (
          <form
            className="people-inline"
            onSubmit={(event) => {
              event.preventDefault();
              void addHost();
            }}
          >
            <fieldset disabled={action.pending}>
              <StField label="Hostname">
                <input
                  autoFocus
                  required
                  placeholder="api.example.com"
                  value={host}
                  onChange={(event) => setHost(event.target.value)}
                />
              </StField>
              {validation && (
                <p role="alert" className="form-error">
                  {validation}
                </p>
              )}
              <div className="actions">
                <button type="submit" className="button primary small">
                  {action.pending ? "Saving…" : "Allow host"}
                </button>
                <button type="button" className="button ghost small" onClick={() => setAdding(false)}>
                  Cancel
                </button>
              </div>
            </fieldset>
          </form>
        )}
        {!editable && <p className="st-help">Owners and Admins manage the network policy.</p>}
        <ActionStatus action={action} />
      </QueryState>
    </section>
  );
}
const AUDIT_ACTIONS: Record<string, string> = {
  "teams.create": "created a team",
  "teams.update": "updated a team",
  "teams.delete": "deleted a team",
  "teams.setMember": "changed team membership",
  "teams.setProject": "changed a team's project access",
  "teams.updateMember": "updated a member's role or limit",
  "teams.removeMember": "removed a member",
  "teams.setProjectMember": "changed a project role",
  "teams.setSpendVisibility": "changed member spend visibility",
  "invitations.create": "sent an invitation",
  "invitations.resend": "resent an invitation",
  "invitations.revoke": "revoked an invitation",
  "settings.updateOrgSettings": "updated organization settings",
  "sandboxes.setPolicy": "changed the network policy",
  "board.merge": "merged shared changes",
  "board.createTask": "created a task",
  "board.updateTask": "updated a task",
  "projects.create": "created a project",
  "product.acceptSuggestion": "accepted a suggestion",
  "invitations.accept": "accepted an invitation",
  "invitations.decline": "declined an invitation",
  "settings.inviteMember": "invited a member",
  "settings.cancelInvitation": "cancelled an invitation",
  "settings.saveInstructions": "updated shared instructions",
  "settings.saveRole": "updated a shared agent role",
  "settings.updateProjectSettings": "updated project settings",
  "settings.updateRepoSettings": "updated repository settings",
  "projects.startBuilding": "started building a project",
  "board.moveTask": "moved a task",
  "board.commentOnTask": "commented on a task",
  "board.inviteMember": "invited a project member",
  "board.revokeInvitation": "revoked a project invitation",
  "board.respondToInvitation": "responded to a project invitation",
  "board.removeMember": "removed a project member",
  "board.shareChanges": "shared changes for review",
  "board.commentOnReview": "commented on a review",
  "board.resolveThread": "resolved a review thread",
  "board.runChecks": "ran review checks",
  "board.interruptMerge": "interrupted a merge",
  "board.sendFeedback": "sent review feedback",
  "repos.create": "added a repository",
  "repos.update": "updated a repository",
  "repos.syncGithub": "synced published code with GitHub",
  "repos.disconnectGithub": "disconnected GitHub",
  "repos.restoreGithub": "restored a GitHub connection",
  "repos.simulateGithubPush": "simulated a GitHub update",
  "repos.importIssue": "imported an issue",
  "integrations.connect": "connected an integration",
  "integrations.disconnect": "disconnected an integration",
  "integrations.mapChannel": "updated an integration channel",
  "integrations.simulate": "simulated an integration event",
  "integrations.importNotionPage": "imported a Notion page",
  "product.create": "created a project agent",
  "product.update": "updated a project agent",
  "product.delete": "deleted a project agent",
  "product.run": "ran a project agent",
  "product.accept": "accepted a suggestion",
  "product.reject": "rejected a suggestion",
  "product.snooze": "snoozed a suggestion",
  "product.prototype": "prototyped a suggestion",
  "product.forget": "forgot a rejected idea",
  "product.proposeJourneys": "proposed product journeys",
  "agents.shareApp": "shared an app",
  "agents.revokeAppLink": "revoked an app link",
  "agents.pinAppLink": "kept a tester version",
  "agents.setAppLinkOptions": "changed an app link's keep running and wake settings",
};
type AuditDates = "7" | "30" | "month" | "custom";
function auditRange(dates: AuditDates, from: string, to: string, now: Date) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (dates === "custom")
    return {
      ...(from ? { from: new Date(`${from}T00:00:00`).toISOString() } : {}),
      ...(to ? { to: new Date(`${to}T23:59:59.999`).toISOString() } : {}),
    };
  if (dates === "month") start.setDate(1);
  else start.setDate(start.getDate() - (dates === "7" ? 6 : 29));
  return { from: start.toISOString() };
}
function auditDay(at: string, now: Date) {
  const date = new Date(at);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}
export function OrganizationAudit() {
  const me = useMe().data;
  const allowed = me?.role === "owner" || me?.role === "admin";
  const members = useOrganizationMembers(allowed);
  const projects = useProjects();
  const [actor, setActor] = useState("");
  const [projectId, setProjectId] = useState("");
  const [kind, setKind] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [dates, setDates] = useState<AuditDates>("7");
  const [now] = useState(() => new Date());
  const [cursor, setCursor] = useState<string>();
  const sheet = useRef<HTMLDialogElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const filtersButton = useRef<HTMLButtonElement>(null);
  const range = auditRange(dates, from, to, now);
  const audit = useOrganizationAudit(
    {
      ...(actor ? { actor } : {}),
      ...(projectId ? { projectId } : {}),
      ...(kind ? { kind } : {}),
      ...range,
      ...(cursor ? { cursor } : {}),
    },
    allowed,
  );
  const filterCount = [actor, projectId, kind, dates !== "7"].filter(Boolean).length;
  const closeFilters = () => {
    sheet.current?.close();
    filtersButton.current?.focus();
  };
  const filters = () => (
    <>
      <div className="people-audit-filters">
        <StField label="Person">
          <select
            value={actor}
            onChange={(event) => {
              setActor(event.target.value);
              setCursor(undefined);
            }}
          >
            <option value="">Everyone</option>
            {members.data?.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.name}
              </option>
            ))}
          </select>
        </StField>
        <StField label="Project">
          <select
            value={projectId}
            onChange={(event) => {
              setProjectId(event.target.value);
              setCursor(undefined);
            }}
          >
            <option value="">All projects</option>
            {projects.data?.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </StField>
        <StField label="Kind">
          <select
            value={kind}
            onChange={(event) => {
              setKind(event.target.value);
              setCursor(undefined);
            }}
          >
            <option value="">All actions</option>
            {Object.entries(AUDIT_ACTIONS).map(([id, label]) => (
              <option value={id} key={id}>
                {label[0]!.toUpperCase() + label.slice(1)}
              </option>
            ))}
          </select>
        </StField>
        <StField label="Dates">
          <select
            value={dates}
            onChange={(event) => {
              setDates(event.target.value as AuditDates);
              setCursor(undefined);
            }}
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="month">This month</option>
            <option value="custom">Custom…</option>
          </select>
        </StField>
      </div>
      {dates === "custom" && (
        <div className="people-audit-dates">
          <StField label="From">
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(event) => {
                setFrom(event.target.value);
                setCursor(undefined);
              }}
            />
          </StField>
          <StField label="To">
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(event) => {
                setTo(event.target.value);
                setCursor(undefined);
              }}
            />
          </StField>
        </div>
      )}
    </>
  );
  if (!allowed) return <p className="st-intro">The audit log is available to Owners and Admins.</p>;
  const days = new Map<string, NonNullable<typeof audit.data>["items"]>();
  for (const entry of audit.data?.items ?? []) {
    const day = new Date(entry.createdAt).toDateString();
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  return (
    <section data-scope="organization" data-section="audit" aria-label="Organization audit log">
      <p className="st-intro">Shared organization and project changes. Private agent activity never appears here.</p>
      <div className="people-audit-desktop">{filters()}</div>
      <button
        ref={filtersButton}
        className="button small people-audit-filter-button"
        aria-haspopup="dialog"
        onClick={() => {
          setSheetOpen(true);
          sheet.current?.showModal();
        }}
      >
        <Icon name="filter" size={13} />
        Filter{filterCount ? ` (${filterCount})` : ""}
      </button>
      <dialog
        ref={sheet}
        className="people-filter-sheet"
        aria-labelledby="audit-filters-title"
        onClose={() => {
          setSheetOpen(false);
          filtersButton.current?.focus();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < box.left ||
            event.clientX > box.right ||
            event.clientY < box.top ||
            event.clientY > box.bottom
          )
            closeFilters();
        }}
      >
        <div className="dialog-head">
          <h2 id="audit-filters-title">Filter audit log</h2>
          <button className="icon-button" aria-label="Close filters" onClick={closeFilters}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="dialog-body">{sheetOpen && filters()}</div>
        <div className="dialog-foot">
          <button className="button primary" onClick={closeFilters}>
            Show results
          </button>
        </div>
      </dialog>
      <QueryState pending={audit.isPending} error={audit.isError} retry={audit.refetch}>
        {!audit.data?.items.length ? (
          <div className="people-empty">
            <h3>No shared activity in this view</h3>
            <p>Private agent activity never appears in the audit log.</p>
          </div>
        ) : (
          Array.from(days, ([day, entries]) => (
            <section className="people-audit-day" key={day} aria-label={auditDay(entries[0]!.createdAt, now)}>
              <h3>{auditDay(entries[0]!.createdAt, now)}</h3>
              <ol className="people-audit-list">
                {entries.map((entry) => {
                  const person = members.data?.find((member) => member.userId === entry.actorId);
                  return (
                    <li key={entry.id}>
                      <time dateTime={entry.createdAt} title={new Date(entry.createdAt).toLocaleString()}>
                        {new Date(entry.createdAt).toLocaleTimeString(undefined, {
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })}
                      </time>
                      <PersonAvatar id={entry.actorId} name={person?.name ?? "Former member"} />
                      <div>
                        <strong>{person?.name ?? "Former member"}</strong>
                        <span>{AUDIT_ACTIONS[entry.kind] ?? "updated shared settings"}</span>
                      </div>
                      {entry.projectId && (
                        <span className="md-tag">
                          {projects.data?.find((project) => project.id === entry.projectId)?.name ?? "Project"}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </section>
          ))
        )}
        {(cursor || audit.data?.nextCursor) && (
          <div className="actions">
            {cursor && (
              <button className="button small" onClick={() => setCursor(undefined)}>
                Newest
              </button>
            )}
            {audit.data?.nextCursor && (
              <button className="button small" onClick={() => setCursor(audit.data!.nextCursor!)}>
                Older activity
              </button>
            )}
          </div>
        )}
      </QueryState>
    </section>
  );
}
