import { useQuery } from "@tanstack/react-query";
import { hostIdOf, type BuiltInCompute, type PreviewGrant, type Workspace } from "@veltic/shared";
import { useState } from "react";
import { queryClient, trpc } from "../../../lib/api.ts";
import { useDialog } from "../../../lib/dialog.tsx";
import { relativeTime } from "../../../lib/format.ts";
import { Icon } from "../../../lib/icons.tsx";
import { useNotify } from "../../../lib/toast.tsx";
import { StatePill } from "../../../lib/ui.tsx";
import { useNewTask } from "../../board/open.tsx";
import { computeName, useComputeProfile } from "../../settings/compute-data.ts";
import { body, isFrontend, refreshWorkspace, useAgentMutation, useWorkspace } from "../hooks.ts";

/* Share app (mockups-mvp/workspace.js shareAppDialog): the frontend and its API services,
   an audience and an expiry, then Copy link, Open app and Revoke. In a live workspace the
   link opens the running frontend itself; in a scripted (demo) one it opens Veltic's
   sample app, and a kept tester version freezes it with its own data. Live workspaces have
   no separate tester hosting, so they only offer live links. App access only; never code
   or terminals. */
const cachedWorkspace = (id: string) => queryClient.getQueryData(trpc.agents.get.queryKey({ workspaceId: id }));
const active = (g: PreviewGrant) => !g.revokedAt && new Date(g.expiresAt).getTime() > Date.now();
const absolute = (path: string) => new URL(path, location.origin).href;
const onlyThisComputer = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const expiryLabel = (iso: string) =>
  new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

const ago = (value: string) => {
  const r = relativeTime(value);
  return r === "now" ? "just now" : /(min|h)$/.test(r) ? `${r} ago` : `on ${r}`;
};

/* What running longer costs, from where this workspace really runs. */
function runningCost(w: Workspace, compute: BuiltInCompute | undefined) {
  const b = body(w);
  if (hostIdOf(b)) return `While it runs, it uses ${b.hostName ?? "your device"}'s memory and power.`;
  if (compute?.cost.basis === "none") return "While it runs, it uses this server's memory.";
  if (compute?.cost.basis === "simulated")
    return `While it runs, ${computeName(compute)} would charge for its compute (simulated in this demo).`;
  if (compute) return `While it runs, ${computeName(compute)} may charge for its compute.`;
  return "While it runs, it uses this workspace's compute.";
}

/* The owner's two choices for a live link: visits count as use for the idle policy, and a visit
   may start the app again after an idle stop. Neither ever starts the agent's work. */
function LinkOptions({ w, grant }: { w: Workspace; grant: PreviewGrant }) {
  const compute = useComputeProfile().data;
  const set = useAgentMutation("setAppLinkOptions");
  /* The choice shows at once and settles to the saved link once the server answers. */
  const [pending, setPending] = useState<{ keepAlive?: boolean; wakeOnVisit?: boolean }>({});
  const choose = (change: { keepAlive?: boolean; wakeOnVisit?: boolean }) => {
    setPending((current) => ({ ...current, ...change }));
    set.mutate(
      { grantId: grant.id, ...change },
      {
        onSettled: async () => {
          await queryClient.invalidateQueries({ queryKey: trpc.agents.previewGrants.queryKey({ workspaceId: w.id }) });
          setPending({});
        },
      },
    );
  };
  const keepAlive = pending.keepAlive ?? grant.keepAlive;
  const wakeOnVisit = pending.wakeOnVisit ?? grant.wakeOnVisit;
  const cost = runningCost(w, compute);
  const wake = body(w).live?.wake;
  return (
    <fieldset className="share-link-options">
      <legend>While the link is active</legend>
      <label className="check-option">
        <input type="checkbox" checked={keepAlive} onChange={(e) => choose({ keepAlive: e.target.checked })} />
        <span>
          Visits keep this app running
          <small>
            Opening a page through the link counts as use, so the idle policy stops compute only after nobody has
            visited for its idle time. {cost}
          </small>
        </span>
      </label>
      <label className="check-option">
        <input type="checkbox" checked={wakeOnVisit} onChange={(e) => choose({ wakeOnVisit: e.target.checked })} />
        <span>
          Wake when someone opens the link
          <small>
            If the idle policy stopped this workspace, opening the link starts it again within your limits; visitors see
            a starting page meanwhile. Your agent stays idle, and a workspace you stop yourself stays stopped.{" "}
            {grant.audience === "public" ? "Anyone with the link can start it. " : ""}
            {cost}
          </small>
        </span>
      </label>
      <p className="meta">
        {grant.lastOpenedAt ? `Last opened ${ago(grant.lastOpenedAt)}` : "Not opened yet"}
        {wake?.grantId === grant.id && !wake.result
          ? ` · started by a visit ${ago(new Date(wake.at).toISOString())}`
          : ""}
      </p>
    </fieldset>
  );
}

export function appServices(w: Workspace) {
  const b = body(w);
  const web = b.terminals.find(isFrontend);
  return web ? [web, ...b.terminals.filter((t) => t.service === "api" || t.port === 4000)] : [];
}

function Reports({ w }: { w: Workspace }) {
  const send = useAgentMutation("sendFeedback", { done: "Feedback sent to your agent." });
  const newTask = useNewTask();
  const reports = body(w).previewReports ?? [];
  return (
    <details className="preview-reports">
      <summary>Preview feedback{reports.length ? ` · ${reports.length}` : ""}</summary>
      {reports.length ? (
        reports.map((r) => (
          <article key={r.id} className="preview-report">
            <strong>
              {r.author === "tester" ? "Tester feedback" : "Your feedback"} · revision {r.revision}
            </strong>
            <p>{r.body}</p>
            <small>
              {r.target || "Whole screen"}
              {r.screenshot ? ` · Screenshot: ${r.screenshot.name}` : ""}
            </small>
            {r.screenshot?.data?.startsWith("data:image/") && (
              <details>
                <summary>View screenshot</summary>
                <img className="feedback-screenshot" src={r.screenshot.data} alt={r.screenshot.name} />
              </details>
            )}
            <div className="share-open-actions">
              <button className="button small" onClick={() => newTask(w.projectId)}>
                Create shared task
              </button>
              {r.sent ? (
                <span className="meta">Sent to agent</span>
              ) : (
                <button className="button small" onClick={() => send.mutate({ workspaceId: w.id, reportId: r.id })}>
                  Send to {w.name}
                </button>
              )}
            </div>
          </article>
        ))
      ) : (
        <p className="meta">
          Testers can select an element or attach a screenshot from the app preview. Reports arrive here with the
          version they saw.
        </p>
      )}
    </details>
  );
}

function ShareBody({ id, onPin }: { id: string; onPin: (grant: PreviewGrant) => void }) {
  const w = useWorkspace(id).data;
  const grants = useQuery({ ...trpc.agents.previewGrants.queryOptions({ workspaceId: id }), refetchInterval: 60_000 });
  const projects = useQuery(trpc.projects.list.queryOptions({}));
  const notify = useNotify();
  const [copied, setCopied] = useState(false);
  const share = useAgentMutation("shareApp", { onDone: () => refreshWorkspace(id) });
  if (!w) return null;
  const services = appServices(w);
  const web = services[0];
  if (!web) return <p>This workspace has no web app to share.</p>;
  /* A live link is pinned to the port it was shared on; once the app moves it has ended. */
  const current = (g: PreviewGrant) => g.mode !== "live" || (g.snapshot as { port?: number } | null)?.port === web.port;
  const grant = (grants.data ?? []).find((g) => active(g) && g.service === web.id && current(g));
  const sourceReady =
    w.status !== "starting" && w.status !== "stopped" && services.every((t) => t.status === "running");
  const pinned = grant?.mode === "pinned";
  const snapshot = (grant?.snapshot ?? null) as {
    revision?: number;
    services?: Array<{ name: string; port?: number; status: string }>;
  } | null;
  const ready = pinned || sourceReady;
  const p = body(w).product;
  const revision = pinned
    ? (snapshot?.revision ?? 1)
    : ((p && ["plan", "building"].includes(p.phase) ? p.previewBefore?.revision : p?.revision) ?? 1);
  const link = grant ? absolute(grant.link) : "";
  const project = projects.data?.find((x) => x.id === w.projectId);
  const defaults = (project?.settings as { previewDefaults?: { audience?: string; expiry?: string } } | undefined)
    ?.previewDefaults;
  const shown = pinned && snapshot?.services ? snapshot.services : services;
  const live = body(w).engine === "live";
  return (
    <>
      <div className="share-app-intro">
        <span className="app-share-mark">
          <Icon name="globe" size={21} />
        </span>
        <div>
          <h3>{web.repo}</h3>
          <p>{pinned ? `Tester version · revision ${revision}` : "Live preview · updates as you work"}</p>
        </div>
        <span className="share-ready">
          <StatePill status={ready ? "running" : "stopped"} label={ready ? "Ready" : "Offline"} />
        </span>
      </div>
      <div className="share-services" aria-label="Included app services">
        {shown.map((t) => (
          <span key={t.name}>
            <StatePill status={t.status} label={`${t.name} :${t.port ?? ""}`} />
          </span>
        ))}
      </div>
      {grant ? (
        <>
          <div className="share-link-details">
            <span>
              <Icon name={grant.audience === "public" ? "globe" : "users"} size={14} />{" "}
              {grant.audience === "public" ? "Anyone with the link" : "Project members only"}
            </span>
            <span>Expires {expiryLabel(grant.expiresAt)}</span>
          </div>
          {live && grant.mode === "live" && <LinkOptions w={w} grant={grant} />}
          <label className="field">
            <span>App link</span>
            <div className="copy-link">
              <input id="app-link" value={link} readOnly aria-label="App link" />
              <button
                type="button"
                className="button"
                aria-label="Copy link"
                onClick={(e) => {
                  const input = (e.currentTarget.previousElementSibling as HTMLInputElement | null) ?? undefined;
                  if (!navigator.clipboard?.writeText) {
                    input?.select();
                    return notify("Select and copy the app link.");
                  }
                  navigator.clipboard.writeText(link).then(
                    () => {
                      setCopied(true);
                      notify("App link copied.");
                      setTimeout(() => setCopied(false), 2000);
                    },
                    () => {
                      input?.select();
                      notify("Select and copy the app link.");
                    },
                  );
                }}
              >
                <Icon name={copied ? "check" : "copy"} size={14} />
                {copied ? "Copied" : "Copy link"}
              </button>
            </div>
          </label>
          <div className="share-open-actions">
            <a className="button" href={link} target="_blank" rel="noopener">
              Open app <Icon name="external" size={13} />
            </a>
            {grant.audience === "public" && (
              <a className="button ghost" href={`${link}?guest=1`} target="_blank" rel="noopener">
                Try as a tester <Icon name="arrowR" size={13} />
              </a>
            )}
          </div>
          {live ? null : pinned ? (
            <>
              <div className="notice">
                This version stays available when your workspace stops. It has its own demo data.
                <br />
                Scripted demo: its hosting is simulated, with no cost or billing.
              </div>
              <button className="button small" disabled={!sourceReady} onClick={() => onPin(grant)}>
                Update tester version…
              </button>
            </>
          ) : !live ? (
            <button className="text-button" disabled={!sourceReady} onClick={() => onPin(grant)}>
              Keep this version for testers…
            </button>
          ) : null}
        </>
      ) : (
        <form
          id="app-share-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready || share.isPending) return;
            const data = new FormData(e.currentTarget);
            share.mutate({
              workspaceId: id,
              audience: data.get("audience") === "public" ? "public" : "project",
              hours: Number(data.get("expiry")) as 24 | 168 | 720,
              mode: data.get("mode") === "pinned" ? "pinned" : "live",
            });
          }}
        >
          <div className="field-pair">
            <label className="field">
              <span>Who can open it?</span>
              <select name="audience" defaultValue={defaults?.audience === "public" ? "public" : "project"}>
                <option value="project">Project members</option>
                <option value="public">Anyone with the link</option>
              </select>
            </label>
            <label className="field">
              <span>Link expires</span>
              <select
                name="expiry"
                defaultValue={
                  ["24", "168", "720"].includes(String(defaults?.expiry)) ? String(defaults?.expiry) : "168"
                }
              >
                <option value="24">After 24 hours</option>
                <option value="168">After 7 days</option>
                <option value="720">After 30 days</option>
              </select>
            </label>
          </div>
          {live ? (
            <p className="meta">
              Testers see your running app as it changes. Kept tester versions need separate hosting, which live
              workspaces don’t have yet.
            </p>
          ) : (
            <>
              <label className="field">
                <span>What will testers see?</span>
                <select name="mode" defaultValue="live">
                  <option value="live">Follow my live changes</option>
                  <option value="pinned">Keep this version for testers</option>
                </select>
              </label>
              <p className="meta">
                Scripted demo: a kept version has independent demo data and keeps running when your workspace stops. Its
                hosting is simulated, with no cost or billing.
              </p>
            </>
          )}
        </form>
      )}
      {!ready && (
        <div className="notice">
          Start the stopped app services in Terminals before sharing. Existing live links show the app as offline.
        </div>
      )}
      {(!live || (body(w).previewReports ?? []).length > 0) && <Reports w={w} />}
      <p className="share-boundary">
        <Icon name="lock" size={13} />
        App access only. Your code, agents and terminals stay private.
      </p>
      <p className="share-demo">
        {live
          ? `The link opens the app running in this workspace. While it is stopped the link shows it offline, unless the link may wake it.${onlyThisComputer() ? " Veltic runs on this computer, so the link opens only here." : ""}`
          : "Demo workspace: the link opens Veltic’s sample app, not your code."}
      </p>
    </>
  );
}

function ShareFooter({ id }: { id: string }) {
  const w = useWorkspace(id).data;
  const dialog = useDialog();
  const grants = useQuery(trpc.agents.previewGrants.queryOptions({ workspaceId: id }));
  const revoke = useAgentMutation("revokeAppLink", { done: "Preview link revoked." });
  if (!w) return null;
  const services = appServices(w);
  const web = services[0];
  const grant = (grants.data ?? []).find((g) => active(g) && g.service === web?.id);
  const ready = w.status !== "starting" && w.status !== "stopped" && services.every((t) => t.status === "running");
  if (grant)
    return (
      <>
        <button className="button ghost danger" onClick={() => revoke.mutate({ grantId: grant.id })}>
          Revoke link
        </button>
        <button className="button primary" onClick={dialog.close}>
          Done
        </button>
      </>
    );
  return (
    <>
      <button className="button" onClick={dialog.close}>
        Cancel
      </button>
      <button className="button primary" type="submit" form="app-share-form" disabled={!ready || !web}>
        <Icon name="link" size={14} />
        Create app link
      </button>
    </>
  );
}

export function useShareApp(id: string) {
  const dialog = useDialog();
  const pin = useAgentMutation("pinAppLink", {
    done: "Tester version published. Later edits stay in your workspace.",
    onDone: () => open(),
  });
  const confirmPin = (grant: PreviewGrant) => {
    const w = cachedWorkspace(id);
    const p = w ? body(w).product : undefined;
    const revision = (p && ["plan", "building"].includes(p.phase) ? p.previewBefore?.revision : p?.revision) ?? 1;
    const updating = grant.mode === "pinned";
    dialog.open({
      title: updating ? "Update tester version" : "Keep this version for testers",
      body: (
        <>
          <p>
            Publish revision {revision} to this app link. Testers keep seeing it while you continue editing or stop your
            workspace.
          </p>
          <p>
            {updating
              ? "Updating replaces the previous tester version and resets its demo data to a copy of your current app data."
              : "Tester data starts as a separate copy of your current app data."}{" "}
            Your workspace data stays unchanged.
          </p>
          <div className="notice">Scripted demo: separate hosting is simulated, with no cost or billing.</div>
        </>
      ),
      footer: (
        <>
          <button className="button" onClick={() => open()}>
            Cancel
          </button>
          <button className="button primary" onClick={() => pin.mutate({ grantId: grant.id })}>
            Publish tester version
          </button>
        </>
      ),
    });
  };
  const open = () =>
    dialog.open({
      title: "Share app",
      body: <ShareBody id={id} onPin={confirmPin} />,
      footer: <ShareFooter id={id} />,
    });
  return open;
}
