import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProject } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Avatar, Field } from "../../lib/ui.tsx";
import { errorText, useBoardDialog, useRefresh } from "./shared.tsx";

/* Project members (mockups-mvp/reviews.js rvMembersDialog): invite by email, revoke a
   pending invitation, remove a member after confirming. Membership is enforced on the
   server; a removed member loses project and workspace access at once. */
export function useMembersDialog() {
  const dialog = useBoardDialog();
  const open = (projectId: string, name: string) =>
    dialog.open({
      title: `${name} members`,
      body: <MembersBody projectId={projectId} onRemove={confirmRemove} />,
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Done
          </button>
          <button className="button primary" type="submit" form="invite-form">
            Send invite
          </button>
        </>
      ),
    });
  const confirmRemove = (projectId: string, projectName: string, member: { userId: string; name: string }) =>
    dialog.open({
      title: "Remove project member",
      body: (
        <p>
          Remove {member.name} from {projectName}? Their project, repository, preview and workspace access is revoked.
          Existing published snapshots stay on shared tasks.
        </p>
      ),
      footer: (
        <RemoveFooter
          projectId={projectId}
          userId={member.userId}
          onCancel={dialog.close}
          onDone={() => open(projectId, projectName)}
        />
      ),
    });
  return open;
}

function RemoveFooter({
  projectId,
  userId,
  onCancel,
  onDone,
}: {
  projectId: string;
  userId: string;
  onCancel: () => void;
  onDone: () => void;
}) {
  const notify = useNotify();
  const refresh = useRefresh();
  const remove = useMutation({
    mutationFn: () => trpcClient.board.removeMember.mutate({ projectId, userId, idempotencyKey: idempotencyKey() }),
    onSuccess: () => {
      refresh("projects", "agents");
      onDone();
      notify("Member removed. Shared snapshots are retained.");
    },
    onError: (error) => notify(errorText(error, "The member wasn’t removed. Try again."), { tone: "warn" }),
  });
  return (
    <>
      <button className="button" onClick={onCancel}>
        Cancel
      </button>
      <button className="button danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
        Remove member
      </button>
    </>
  );
}

function MembersBody({
  projectId,
  onRemove,
}: {
  projectId: string;
  onRemove: (projectId: string, projectName: string, member: { userId: string; name: string }) => void;
}) {
  const me = useMe();
  const project = useProject(projectId);
  const members = useQuery(trpc.board.listMembers.queryOptions({ projectId }));
  const notify = useNotify();
  const refresh = useRefresh();
  const [email, setEmail] = useState("");
  const invite = useMutation({
    mutationFn: (address: string) =>
      trpcClient.board.inviteMember.mutate({ projectId, email: address, idempotencyKey: idempotencyKey() }),
    onSuccess: (_data, address) => {
      setEmail("");
      refresh();
      notify(`Invitation sent to ${address.trim().toLowerCase()}.`);
    },
    onError: (error) => notify(errorText(error, "The invitation wasn’t sent. Try again."), { tone: "warn" }),
  });
  const revoke = useMutation({
    mutationFn: (invitationId: string) =>
      trpcClient.board.revokeInvitation.mutate({ invitationId, idempotencyKey: idempotencyKey() }),
    onSuccess: () => {
      refresh();
      notify("Invitation revoked.");
    },
    onError: (error) => notify(errorText(error, "The invitation wasn’t revoked. Try again."), { tone: "warn" }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (email.trim()) invite.mutate(email);
  };
  return (
    <>
      <div className="member-list">
        {members.data?.members.map((m) => (
          <div key={m.userId} className="check-option">
            <Avatar person={{ id: m.userId, name: m.name, email: m.email, initials: m.initials }} />
            <span>
              {m.name}
              <small>
                {m.email} · {m.userId === me.data?.userId ? "You" : "Project member"}
              </small>
            </span>
            {m.userId !== me.data?.userId && (
              <button
                className="button small ghost"
                onClick={() => onRemove(projectId, project?.name ?? "this project", m)}
              >
                Remove
              </button>
            )}
          </div>
        ))}
        {members.data?.invitations.map((i) => (
          <div key={i.id} className="check-option invited">
            <span className="avatar pending" aria-hidden="true">
              ?
            </span>
            <span>
              {i.email}
              <small>Invited · not yet accepted</small>
            </span>
            <button className="button small ghost" onClick={() => revoke.mutate(i.id)}>
              Revoke
            </button>
          </div>
        ))}
      </div>
      <form id="invite-form" className="invite-form" onSubmit={submit}>
        <Field label="Invite by email">
          <input
            name="email"
            type="email"
            required
            placeholder="teammate@company.com"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
      </form>
      <div className="notice">
        <Icon name="users" size={13} />
        <span>
          Members share tasks, repository main and published snapshots. Removing a member revokes their project and
          workspace access.
        </span>
      </div>
    </>
  );
}

/* Invitations addressed to you, for the launcher (mockups-mvp/reviews.js rvRender). */
export function ProjectInvitations() {
  const invitations = useQuery(trpc.board.myInvitations.queryOptions({}));
  const notify = useNotify();
  const refresh = useRefresh();
  const respond = useMutation({
    mutationFn: (v: { id: string; accept: boolean }) =>
      trpcClient.board.respondToInvitation.mutate({
        invitationId: v.id,
        accept: v.accept,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (result) => {
      refresh("projects", "agents");
      notify(
        result.accepted
          ? `Joined ${result.projectName}. Your teammates' workspaces remain private.`
          : "Invitation declined.",
      );
    },
    onError: (error) => notify(errorText(error, "That invitation is no longer available."), { tone: "warn" }),
  });
  if (!invitations.data?.length) return null;
  return (
    <section className="rv-invitations" aria-label="Project invitations">
      {invitations.data.map((p) => (
        <div key={p.id} className="notice">
          <span>
            You're invited to <strong>{p.projectName}</strong>
          </span>
          <button className="button small" onClick={() => respond.mutate({ id: p.id, accept: true })}>
            Accept invitation
          </button>
          <button className="button small ghost" onClick={() => respond.mutate({ id: p.id, accept: false })}>
            Decline
          </button>
        </div>
      ))}
    </section>
  );
}
