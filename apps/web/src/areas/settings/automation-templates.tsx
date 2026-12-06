import { StatusLine } from "../../components/actions.tsx";
import { useQuery } from "@tanstack/react-query";
import { AU_EVENTS, AU_STARTERS } from "@veltic/shared";
import { useState } from "react";
import { trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { money } from "../../lib/format.ts";
import { useStartAgent } from "../agents/open.tsx";
import { openAutomation, openEditor, whenText } from "./automations.tsx";
import { StField, StRow } from "./parts.tsx";
import "./automation-templates.css";

export function ProjectAutomations({ projectId }: { projectId: string }) {
  const definitions = useQuery(trpc.settings.listAutomations.queryOptions({}));
  const agents = useQuery(trpc.agents.listMine.queryOptions({ projectId }));
  const dialog = useDialog();
  const start = useStartAgent();
  const [picker, setPicker] = useState(false);
  const [workspaceId, setWorkspaceId] = useState("");
  const own = (definitions.data ?? []).filter((au) => au.projectId === projectId);
  const available = (agents.data ?? []).filter((agent) => !own.some((au) => au.workspaceId === agent.id));
  const chosen = available.find((agent) => agent.id === workspaceId) ?? available[0];
  if (definitions.isError || agents.isError)
    return <p role="alert">Automations couldn't load. Reopen this section to try again.</p>;
  return (
    <section aria-label="Your project automations" className="automation-templates">
      <p className="st-intro">
        Your automations run as you, with your private agents and spending limits. Templates are created only when you
        choose and save one.
      </p>
      {definitions.isPending || agents.isPending ? (
        <p className="meta" role="status">
          Loading automations...
        </p>
      ) : (
        <>
          {own.length ? (
            own.map((au) => (
              <StRow
                key={au.id}
                title={au.agentName}
                description={
                  <>
                    {whenText(au.when)} ·{" "}
                    <StatusLine
                      label={au.status === "active" ? "Active" : au.status.charAt(0).toUpperCase() + au.status.slice(1)}
                      status={au.status === "active" ? "running" : "stopped"}
                    />
                  </>
                }
                action={
                  <button type="button" className="button small" onClick={() => openAutomation(dialog, au.workspaceId)}>
                    Manage
                  </button>
                }
              />
            ))
          ) : (
            <p className="st-help">No automations yet. Choose a template to prepare your first one.</p>
          )}
          <button type="button" className="button small" aria-expanded={picker} onClick={() => setPicker(!picker)}>
            Add from a template
          </button>
          {picker && (
            <div className="automation-picker" role="region" aria-label="Automation templates">
              <p className="st-help">
                Choose one of your agents. Its existing workspace stays private. Edit the prompt and limits before
                creating the automation.
              </p>
              {chosen ? (
                <StField label="Your agent">
                  <select value={chosen.id} onChange={(e) => setWorkspaceId(e.target.value)}>
                    {available.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                </StField>
              ) : (
                <p className="st-help">
                  Each agent has one automation.{" "}
                  <button type="button" className="link-button" onClick={() => start({ projectId })}>
                    Start an agent
                  </button>{" "}
                  to use another template.
                </p>
              )}
              {AU_STARTERS.map((starter) => (
                <article key={starter.id} className="automation-starter" aria-label={starter.name}>
                  <h3>
                    {
                      {
                        "sentry-fix": "Sentry investigation",
                        "ci-fix": "CI repair",
                        "issue-task": "GitHub issue to task",
                      }[starter.id]
                    }
                  </h3>
                  <p>{starter.name}</p>
                  <dl>
                    <div>
                      <dt>Trigger</dt>
                      <dd>
                        {AU_EVENTS[starter.event].label}
                        {starter.branch === "default"
                          ? " · default branch"
                          : starter.label
                            ? ` · label ${starter.label}`
                            : ""}
                      </dd>
                    </div>
                    <div>
                      <dt>Action</dt>
                      <dd>{starter.action === "task" ? "Create a task assigned to me" : "Run my agent"}</dd>
                    </div>
                    <div>
                      <dt>Limit</dt>
                      <dd>
                        {starter.action === "task"
                          ? "One task per delivery · no model spend"
                          : `${money(starter.perRun)} per run · ${money(starter.cap)} per month`}
                      </dd>
                    </div>
                  </dl>
                  <p className="meta">
                    {starter.prompt.split(/(\{\{[^}]+\}\})/).map((part, i) =>
                      part.startsWith("{{") ? (
                        <code className="automation-variable" key={i}>
                          {part}
                        </code>
                      ) : (
                        part
                      ),
                    )}
                  </p>
                  <button
                    type="button"
                    className="button small"
                    disabled={!chosen}
                    onClick={() =>
                      chosen &&
                      openEditor(dialog, chosen.id, null, {
                        mode: "trigger",
                        event: starter.event,
                        action: starter.action,
                        label: starter.label,
                        branch: starter.branch,
                        prompt: starter.prompt,
                        promptIsTemplate: false,
                        perRun: starter.perRun,
                        cap: starter.cap,
                      })
                    }
                  >
                    Use template
                  </button>
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
