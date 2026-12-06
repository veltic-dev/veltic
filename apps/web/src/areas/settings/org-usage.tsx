import { useQuery } from "@tanstack/react-query";
import type { ComputePlacement, OrganizationUsage } from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import { money } from "../../lib/format.ts";

/* Organization usage for the Owner and Billing role (usage.organization): this month's
   gateway-metered spend, tokens official CLIs reported and compute by placement. Totals only;
   per-member totals follow in MemberSpend. Nothing here is a Veltic charge. */
const tokens = (n: number) => Math.round(n).toLocaleString("en-US");
const PLACEMENT: Record<string, string> = {
  fly: "Fly Machines",
  docker: "Local Docker",
  runner: "Self-hosted runner",
  host: "Veltic Host devices",
};
const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

function placementCost(p: ComputePlacement) {
  if (p.hourly !== null) return p.running ? `${money(p.hourly)}/hour at Fly list prices` : "No running Machines";
  return p.driver === "fly" ? "No list price" : "Not measured; runs on your own hardware or cloud";
}

function Limits({ usage }: { usage: OrganizationUsage }) {
  const { members, teams } = usage.limits;
  if (!members && !teams)
    return (
      <p className="st-help" data-testid="org-usage-limits">
        No spending limit is set. Member monthly limits and team budgets pause model work when reached; set them in
        Members and Teams.
      </p>
    );
  return (
    <p className="st-help" data-testid="org-usage-limits">
      Enforced limits: {members} member monthly {members === 1 ? "limit" : "limits"} and {teams} team{" "}
      {teams === 1 ? "budget" : "budgets"}. Reaching one pauses model work; app processes keep running.
    </p>
  );
}

function Live({ usage }: { usage: OrganizationUsage }) {
  const m = usage.metered;
  const h = usage.harness;
  return (
    <>
      <div className="st-billing-summary">
        <span>
          Metered model spend · {monthName(usage.month)}
          <strong data-testid="org-usage-total">{money(m.total)}</strong>
        </span>
        <span>
          Official CLI tokens reported<strong>{tokens(h.tokens.input + h.tokens.output)}</strong>
        </span>
      </div>
      <div className="usage-rows" aria-label="Metered spend this month">
        <div className="usage-row">
          <span>Agents on Veltic&apos;s gateway</span>
          <strong>{money(m.agents)}</strong>
        </div>
        {m.agentsOwnKeys > 0 && (
          <div className="usage-row">
            <span>Of that, on members&apos; own provider keys</span>
            <span>{money(m.agentsOwnKeys)}</span>
          </div>
        )}
        <div className="usage-row">
          <span>Desks</span>
          <strong>{money(m.desks)}</strong>
        </div>
        <div className="usage-row">
          <span>Ask Veltic, rubric checks and deleted agents</span>
          <strong>{money(m.other)}</strong>
        </div>
        {usage.simulated > 0 && (
          <div className="usage-row">
            <span>Scripted demo agents · simulated, not counted</span>
            <span>{money(usage.simulated)}</span>
          </div>
        )}
      </div>
      <p className="st-help">
        {h.agents
          ? `${h.agents} official CLI ${h.agents === 1 ? "agent" : "agents"} reported ${tokens(h.tokens.input)} input, ${tokens(h.tokens.output)} output and ${tokens(h.tokens.cacheRead)} cached tokens in total. Each member's own plan pays for them, so they have no dollar figure here.${h.unmetered ? ` ${h.unmetered} reported no usage at all.` : ""}`
          : "No official CLI agent has reported usage."}
      </p>
      <div className="usage-rows" aria-label="Compute by placement">
        {usage.compute.length ? (
          usage.compute.map((p) => (
            <div className="usage-row" key={p.driver}>
              <span>
                {PLACEMENT[p.driver] ?? p.driver} · {p.running} running, {p.stopped} stopped
              </span>
              <span>{placementCost(p)}</span>
            </div>
          ))
        ) : (
          <div className="usage-row">
            <span>Compute</span>
            <span>No sandboxes</span>
          </div>
        )}
      </div>
      <p className="st-help">
        Sandbox run time isn&apos;t recorded, so compute shows current state, not a monthly total.
        {m.includesHistoricalEstimate ? " This month includes historical estimates from before metering." : ""}
      </p>
      <Limits usage={usage} />
      <p className="st-help" data-testid="org-usage-billing">
        {usage.selfHost
          ? "This instance is self-hosted. Veltic does not bill it: model costs go to the provider whose key served each call, and compute to whoever runs it."
          : "Paid Veltic billing isn't connected, so there is no invoice. Amounts are provider costs the gateway metered at list prices."}
      </p>
    </>
  );
}

export function OrganizationUsageSummary() {
  const query = useQuery(trpc.usage.organization.queryOptions({}));
  const usage = query.data;
  if (query.isError) return <p className="st-help">Usage is unavailable right now.</p>;
  if (!usage) return null;
  if (usage.mode === "live") return <Live usage={usage} />;
  return (
    <>
      <div className="st-billing-summary">
        <span>
          Simulated usage · {monthName(usage.month)}
          <strong data-testid="org-usage-total">{money(usage.simulated)}</strong>
        </span>
      </div>
      <p className="st-help" data-testid="org-usage-billing">
        Mock mode: scripted agents simulate these amounts. No model is called, nothing is metered and nothing is billed.
      </p>
      <Limits usage={usage} />
    </>
  );
}
