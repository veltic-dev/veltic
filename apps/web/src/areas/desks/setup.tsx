import { useQueries } from "@tanstack/react-query";
import { AU_CAPS, AU_PER_RUN, lintInstruction, type DeskDefinition } from "@veltic/shared";
import { useState, type ReactNode } from "react";
import { trpc } from "../../lib/api.ts";
import { money, plural } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { GitHubRepositories } from "./repositories.tsx";
import { ModelPicker } from "../agents/start/model-picker.tsx";
import { useChoiceData } from "../agents/start/choices.ts";
import { useOrg } from "../settings/data.ts";
import { StField, Segmented, useNow } from "../settings/parts.tsx";
import { idempotencyKey, useDeskMemory, useDeskRuns, useForgetDeskMemory, type Desk } from "./data.ts";
import {
  cadence,
  choiceSeverities,
  DAYS,
  GUARDRAIL,
  routingText,
  severityChoice,
  TOOL_NAMES,
  TEMPLATES,
  WEB_TOOLS,
} from "./presentation.ts";

function Group({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  return (
    <section className="desk-setup-section">
      <h3>{title}</h3>
      {help && <p className="st-intro">{help}</p>}
      {children}
    </section>
  );
}
export function Switch({
  title,
  help,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  help?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="st-row desk-switch-row hs-switch">
      <span>
        <strong>{title}</strong>
        {help && <small>{help}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={title}
      />
      <span className="hs-switch-track" aria-hidden="true" />
    </label>
  );
}
export function DeskMemory({ desk }: { desk: Desk }) {
  const memory = useDeskMemory(desk.id);
  const forget = useForgetDeskMemory();
  const [error, setError] = useState("");
  return (
    <details className="rv-disclosure desk-memory">
      <summary>Memory{memory.data?.length ? ` · ${memory.data.length}` : ""}</summary>
      {memory.isPending ? (
        <p className="meta" role="status">
          Loading memory…
        </p>
      ) : memory.isError ? (
        <p role="alert">
          Memory could not load.{" "}
          <button className="link-button" onClick={() => void memory.refetch()}>
            Try again
          </button>
        </p>
      ) : (
        <div role="list" aria-label="Desk memory">
          {!memory.data.length && (
            <p className="meta">Nothing remembered yet. Reported findings and dismissed ideas appear here.</p>
          )}
          {desk.template === "security" && (
            <p className="meta">
              Reported once:{" "}
              {plural(
                new Set(
                  memory.data
                    .filter((m) => m.key.includes("finding:"))
                    .map((m) => (m.value as { fingerprint?: string } | null)?.fingerprint ?? m.key),
                ).size,
                "advisory",
                "advisories",
              )}
              . They come back when severity rises.
            </p>
          )}
          {memory.data.map((item) => {
            const value = item.value as {
              title?: string;
              reason?: string;
              product?: { name?: string };
              fingerprint?: string;
              kind?: string;
            };
            return (
              <div className="st-row" key={item.id} role="listitem">
                <div>
                  <strong>
                    {value.title ??
                      value.product?.name ??
                      value.fingerprint ??
                      item.key.replace(/^(?:product:[^:]+:)?rejected:/, "")}
                  </strong>
                  <p>
                    {value.reason ??
                      (value.kind === "dismissed"
                        ? "Dismissed"
                        : value.kind === "resolved"
                          ? "Resolved"
                          : item.key.includes("finding:")
                            ? "Already reported"
                            : "Remembered from a previous run")}
                  </p>
                </div>
                {desk.canManage && (
                  <button
                    className="button small ghost"
                    disabled={forget.isPending}
                    onClick={() =>
                      forget.mutate(
                        {
                          deskId: desk.id,
                          memoryId: item.id,
                          expectedRevision: desk.revision,
                          idempotencyKey: idempotencyKey(),
                        },
                        { onError: () => setError("Memory wasn't forgotten. Try again.") },
                      )
                    }
                  >
                    Forget
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
function RoutingPreview({ deskId, definition }: { deskId: string; definition: DeskDefinition }) {
  const now = useNow();
  const runs = useDeskRuns(deskId);
  const recent = (runs.data ?? []).filter(
    (r) => !r.draft && r.completedAt && new Date(r.completedAt).getTime() > now - 7 * 86400000,
  );
  const briefs = useQueries({
    queries: recent.map((run) => ({
      ...trpc.desks.brief.queryOptions({ deskId, runId: run.id }),
      refetchInterval: false,
    })),
  });
  if (!recent.length || briefs.some((b) => b.isPending || b.isError)) return null;
  let board = 0;
  let suggested = 0;
  for (const brief of briefs)
    for (const item of brief.data?.items ?? []) {
      if (!item.product.projectId || definition.tools.includes("private_activity")) continue;
      const route =
        definition.routing.rules.find(
          (r) =>
            (!r.when.engine || r.when.engine === definition.engine) &&
            (!r.when.severityAtLeast || item.finding.severity <= r.when.severityAtLeast),
        )?.to ?? definition.routing.to;
      if (route === "tasks") board++;
      if (route === "suggestions") suggested++;
    }
  return (
    <p className="meta desk-routing-preview" aria-live="polite">
      Last week this would have sent {board} to the board and {suggested} to Suggested.
    </p>
  );
}
export function DeskAbout({ desk }: { desk: Desk }) {
  return (
    <div className="desk-about">
      <h3>About this desk</h3>
      <dl>
        <dt>Template</dt>
        <dd>{TEMPLATES[desk.template]?.sentence ?? desk.template}</dd>
        <dt>When it runs</dt>
        <dd>
          {cadence(desk.about.settings)}
          {desk.about.triggers.includes("main_merge") && " and on merges to main"}
          {desk.about.triggers.includes("lockfile_change") && " and when a lockfile changes"}
          {desk.about.triggers.includes("release_tag") && " and on each release tag"}
        </dd>
        <dt>Reads</dt>
        <dd>{desk.about.tools.map((t) => TOOL_NAMES[t]).join(", ") || "No sources"}</dd>
        <dt>Where findings go</dt>
        <dd>{routingText[desk.about.routing.to]}</dd>
      </dl>
    </div>
  );
}
export function DeskSetup({
  definition: d,
  name,
  scope,
  projectId,
  desk,
  nextVersion,
  onName,
  onChange,
}: {
  definition: DeskDefinition;
  name: string;
  scope: Desk["scope"];
  projectId?: string;
  desk?: Desk;
  nextVersion?: number;
  onName: (name: string) => void;
  onChange: (d: DeskDefinition) => void;
}) {
  const projects = useProjects().data ?? [];
  const org = useOrg().data;
  const me = useMe().data;
  const project = projects.find((p) => p.id === projectId);
  const readonly = Boolean(desk && !desk.canManage);
  const [why, setWhy] = useState(false);
  useChoiceData(projectId);
  const change = (patch: Partial<DeskDefinition>) => onChange({ ...d, ...patch });
  const settings = (patch: Partial<DeskDefinition["settings"]>) => change({ settings: { ...d.settings, ...patch } });
  const covers = (patch: Partial<DeskDefinition["coverage"]>) => change({ coverage: { ...d.coverage, ...patch } });
  const web = d.tools.some((t) => WEB_TOOLS.includes(t));
  const privateActivity = d.tools.includes("private_activity");
  const whoPays =
    scope === "organization"
      ? `${org?.name ?? "Your organization"}'s account`
      : scope === "project"
        ? `${project?.name ?? "Project"}'s budget`
        : "your monthly limit";
  const credential = lintInstruction(d.instructions).some((i) => i.kind === "secret");
  const urgentRule = d.routing.rules.find((r) => r.to === "tasks" && r.when.severityAtLeast);
  const routing = (patch: Partial<DeskDefinition["routing"]>) => change({ routing: { ...d.routing, ...patch } });
  const toggleTool = (tool: DeskDefinition["tools"][number], checked: boolean) =>
    change({ tools: checked ? [...d.tools, tool] : d.tools.filter((t) => t !== tool) });
  return (
    <div className="desk-setup-grid">
      <fieldset className="desk-setup-form" disabled={readonly}>
        <Group title="Name and instructions">
          <StField label="Name">
            <input name="deskName" value={name} maxLength={100} required onChange={(e) => onName(e.target.value)} />
          </StField>
          <StField
            label="Instructions"
            after={
              <>
                <span className="meta">What should it watch for?</span>
                <span className="meta desk-counter">{d.instructions.length.toLocaleString("en")} of 8,000</span>
              </>
            }
          >
            <textarea
              name="instructions"
              className="desk-instructions"
              value={d.instructions}
              maxLength={8000}
              rows={6}
              required
              onChange={(e) => change({ instructions: e.target.value })}
            />
          </StField>
          {credential && (
            <p className="notice warn" role="alert">
              Looks like a credential. Desks don't need keys in their instructions.
            </p>
          )}
        </Group>
        <Group title="Covers">
          {scope === "organization" && (
            <Switch
              title={`All projects in ${org?.name ?? "your organization"}`}
              help="New projects are included as they're created"
              checked={d.coverage.allProjects}
              onChange={(allProjects) => covers({ allProjects })}
            />
          )}
          {scope === "project" ? (
            <p className="desk-fixed">
              <Icon name="layers" size={14} />
              {project?.name}
            </p>
          ) : (
            !d.coverage.allProjects && (
              <div className="desk-projects" role="group" aria-label="Covered projects">
                {projects.map((p) => (
                  <button
                    type="button"
                    className="chip-toggle"
                    key={p.id}
                    aria-pressed={d.coverage.projectIds.includes(p.id)}
                    onClick={() =>
                      covers({
                        projectIds: d.coverage.projectIds.includes(p.id)
                          ? d.coverage.projectIds.filter((id) => id !== p.id)
                          : [...d.coverage.projectIds, p.id],
                      })
                    }
                  >
                    {d.coverage.projectIds.includes(p.id) && <Icon name="check" size={12} />}
                    {p.name}
                  </button>
                ))}
              </div>
            )
          )}
          <h4>External products</h4>
          <p className="meta">Products whose code isn't in Veltic, such as a competitor or your marketing site</p>
          {d.coverage.externalProducts.map((product, index) => {
            const edit = (patch: Partial<typeof product>) =>
              covers({
                externalProducts: d.coverage.externalProducts.map((p, i) => (i === index ? { ...p, ...patch } : p)),
              });
            return (
              <div className="desk-external" key={index}>
                <div className="desk-field-pair">
                  <StField label={`Product ${index + 1} name`}>
                    <input
                      value={product.name}
                      maxLength={100}
                      required
                      onChange={(e) => edit({ name: e.target.value })}
                    />
                  </StField>
                  <StField label={`Product ${index + 1} URL`}>
                    <input
                      className="mono"
                      type="url"
                      value={product.url}
                      placeholder="https://example.com"
                      required
                      onChange={(e) => edit({ url: e.target.value })}
                    />
                  </StField>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove product ${index + 1}`}
                    onClick={() =>
                      covers({ externalProducts: d.coverage.externalProducts.filter((_, i) => i !== index) })
                    }
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
                <StField label={`Product ${index + 1} notes`}>
                  <input
                    value={product.notes}
                    maxLength={2000}
                    placeholder="What should it know? For example: our main competitor in Poland."
                    onChange={(e) => edit({ notes: e.target.value })}
                  />
                </StField>
              </div>
            );
          })}
          <button
            type="button"
            className="link-button"
            disabled={d.coverage.externalProducts.length >= 10}
            onClick={() =>
              covers({ externalProducts: [...d.coverage.externalProducts, { name: "", url: "", notes: "" }] })
            }
          >
            + Add product
          </button>
          {d.engine === "security" && <p className="meta">External products are skipped: there's no code to check.</p>}
        </Group>
        <Group title="Reads">
          {d.engine === "security" && (
            <div className="desk-fixed-checks">
              {[
                "Lockfiles on main",
                "Advisories from OSV, including malicious packages",
                "New and changed dependencies",
                "Leaked keys in published code: path and line, never the value",
              ].map((line) => (
                <p key={line}>
                  <Icon name="check" size={13} />
                  {line}
                </p>
              ))}
            </div>
          )}
          {(Object.entries(TOOL_NAMES) as Array<[DeskDefinition["tools"][number], string]>)
            .filter(([tool]) => scope === "personal" || tool !== "private_activity")
            .map(([tool, title]) => {
              const blocked = tool === "private_activity" ? web : WEB_TOOLS.includes(tool) && privateActivity;
              const help = {
                web_search: "Brave Search · about $0.005 a search",
                fetch: "Opens pages it finds or you list. Honours robots.txt.",
                hn_search: undefined,
                github_public: "Public issues and discussions in the repositories you list",
                code_read: "The main branch of the projects it covers, read-only.",
                board_read: "Tasks and suggestions, so it doesn't repeat them.",
                private_activity: "Your own agents' runs, questions and spend.",
              }[tool];
              return (
                <div key={tool}>
                  <Switch
                    title={title}
                    help={help}
                    checked={d.tools.includes(tool)}
                    disabled={blocked}
                    onChange={(v) => toggleTool(tool, v)}
                  />
                  {blocked && (
                    <p className="meta">
                      {tool === "private_activity" ? "Not with web sources." : "Not with your agents' activity."}{" "}
                      <button type="button" className="link-button" onClick={() => setWhy(!why)}>
                        Why?
                      </button>
                    </p>
                  )}
                </div>
              );
            })}
          {why && (
            <div className="notice desk-guardrail">
              <p>{GUARDRAIL}</p>
              <button
                type="button"
                className="button small"
                onClick={() => {
                  change({
                    tools: d.tools.filter((t) => (privateActivity ? t !== "private_activity" : !WEB_TOOLS.includes(t))),
                  });
                  setWhy(false);
                }}
              >
                {privateActivity ? "Turn off your agents' activity" : "Turn off web sources"}
              </button>
            </div>
          )}
          {d.tools.includes("github_public") && (
            <GitHubRepositories
              values={d.sources.githubRepositories}
              onChange={(githubRepositories) => change({ sources: { ...d.sources, githubRepositories } })}
            />
          )}
          {d.tools.includes("fetch") && (
            <StField label="Pages to read" after={<span className="meta">One HTTP or HTTPS address per line.</span>}>
              <textarea
                className="mono"
                rows={3}
                value={d.sources.urls.join("\n")}
                placeholder="https://example.com/updates"
                onChange={(e) =>
                  change({ sources: { ...d.sources, urls: e.target.value.split("\n").filter(Boolean) } })
                }
              />
            </StField>
          )}
          {d.tools.includes("web_search") && (
            <StField label="Topics to search" after={<span className="meta">One topic per line. Optional.</span>}>
              <textarea
                rows={3}
                value={d.sources.queries.join("\n")}
                onChange={(e) =>
                  change({ sources: { ...d.sources, queries: e.target.value.split("\n").filter(Boolean) } })
                }
              />
            </StField>
          )}
        </Group>
        <Group title="When it runs">
          <div className="desk-field-pair">
            <StField label="Repeat">
              <select
                value={d.settings.cadence}
                onChange={(e) => settings({ cadence: e.target.value as DeskDefinition["settings"]["cadence"] })}
              >
                <option value="hourly">Hourly</option>
                <option value="daily">Daily</option>
                <option value="weekdays">Weekdays</option>
                <option value="weekly">Weekly</option>
              </select>
            </StField>
            {d.settings.cadence === "weekly" && (
              <StField label="Day">
                <select
                  value={d.settings.dayOfWeek ?? 1}
                  onChange={(e) => settings({ dayOfWeek: Number(e.target.value) })}
                >
                  {DAYS.map((day, i) => (
                    <option key={day} value={i}>
                      {day}
                    </option>
                  ))}
                </select>
              </StField>
            )}
            {d.settings.cadence !== "hourly" && (
              <StField label="At">
                <input
                  type="time"
                  value={d.settings.time ?? "07:00"}
                  onChange={(e) => settings({ time: e.target.value })}
                />
              </StField>
            )}
          </div>
          <p className="meta">Times in {d.settings.timezone}</p>
          {(
            [
              "schedule",
              "main_merge",
              ...(d.engine === "security" ? ["lockfile_change"] : []),
              "release_tag",
            ] as DeskDefinition["triggers"]
          ).map((trigger) => (
            <label className="desk-checkbox" key={trigger}>
              <input
                type="checkbox"
                checked={d.triggers.includes(trigger)}
                onChange={(e) =>
                  change({
                    triggers: e.target.checked ? [...d.triggers, trigger] : d.triggers.filter((t) => t !== trigger),
                  })
                }
              />
              {trigger === "schedule"
                ? "Run on this schedule"
                : trigger === "main_merge"
                  ? "A merge to main in a project it covers"
                  : trigger === "lockfile_change"
                    ? "A lockfile changes on main"
                    : "A release tag"}
            </label>
          ))}
          <p className="meta">Runs from events wait at least 10 minutes apart.</p>
          {desk?.status === "throttled" && (
            <p className="desk-warning">
              Few findings were used, so it runs every {plural(desk.cadenceMultiplier, "day")}.
            </p>
          )}
        </Group>
        <Group title="Where findings go">
          <Segmented
            name="desk-findings"
            legend="Findings go to"
            value={d.routing.to}
            options={{ suggestions: "Suggested lane", tasks: "Board", brief: "Brief only" }}
            onChange={(to) => routing({ to })}
          />
          <p className="meta">{routingText[d.routing.to].replace("Market desk", name)}</p>
          <Switch
            title="Urgent ones go straight to the board"
            checked={Boolean(urgentRule)}
            onChange={(on) => routing({ rules: on ? [{ when: { severityAtLeast: "p1" }, to: "tasks" }] : [] })}
          />
          {urgentRule && (
            <StField label="Send straight to the board">
              <select
                value={urgentRule.when.severityAtLeast}
                onChange={(e) =>
                  routing({ rules: [{ when: { severityAtLeast: e.target.value as "p0" | "p1" }, to: "tasks" }] })
                }
              >
                <option value="p0">Urgent only</option>
                <option value="p1">Urgent and high</option>
              </select>
            </StField>
          )}
          <StField label="Items per brief" after={<span className="meta">The rest are summarized at the end.</span>}>
            <input
              type="number"
              min={1}
              max={50}
              value={d.routing.maxItems}
              onChange={(e) => routing({ maxItems: Number(e.target.value) })}
            />
          </StField>
          <p className="meta">Findings about external products stay in the brief; they have no board.</p>
          {desk && <RoutingPreview deskId={desk.id} definition={d} />}
        </Group>
        <Group title="Model and budget" help="Desks run on Veltic AI.">
          <ModelPicker
            value={{ source: "veltic", model: d.model }}
            allowedSources={["veltic"]}
            onChange={(c) => change({ model: c.model })}
          />
          <div className="desk-field-pair">
            <StField label="Each run stops at">
              <select value={d.settings.perRun} onChange={(e) => settings({ perRun: Number(e.target.value) })}>
                {[...new Set([...AU_PER_RUN, d.settings.perRun])]
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n} value={n}>
                      {money(n)}
                    </option>
                  ))}
              </select>
            </StField>
            <StField label="Each month pauses at">
              <select value={d.settings.monthlyCap} onChange={(e) => settings({ monthlyCap: Number(e.target.value) })}>
                {[...new Set([...AU_CAPS, d.settings.monthlyCap])]
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n} value={n}>
                      {money(n)}
                    </option>
                  ))}
              </select>
            </StField>
          </div>
          <p className="meta">Spends from {whoPays}</p>
        </Group>
        <Group title="Notifies">
          <StField
            label={scope === "personal" ? "Notify me about" : "Notify members about"}
            after={<span className="meta">Each person can change this for themselves.</span>}
          >
            <select
              value={severityChoice(d.delivery.severities)}
              onChange={(e) => change({ delivery: { severities: choiceSeverities(e.target.value) } })}
            >
              <option value="urgent">Urgent only</option>
              <option value="high">Urgent and high</option>
              <option value="all">Every finding</option>
              <option value="none">Nothing</option>
            </select>
          </StField>
        </Group>
        {desk && <DeskMemory desk={desk} />}
      </fieldset>
      <aside className="desk-summary" aria-label="This desk">
        <h3>This desk</h3>
        <dl>
          <dt>Reads</dt>
          <dd>{d.tools.map((t) => TOOL_NAMES[t]).join(", ") || "Nothing yet"}</dd>
          <dt>Never reads</dt>
          <dd>{privateActivity ? "The web" : "Private workspaces"}</dd>
          <dt>Runs</dt>
          <dd>
            {d.triggers.includes("schedule") ? cadence(d.settings) : "On demand"}
            {d.triggers.includes("main_merge") && " and on merges to main"}
            {d.triggers.includes("lockfile_change") && " and when a lockfile changes"}
            {d.triggers.includes("release_tag") && " and on each release tag"}
          </dd>
          <dt>Findings</dt>
          <dd>
            {d.routing.to === "brief" ? "Brief only" : d.routing.to === "tasks" ? "Board" : "Suggested lane"}
            {urgentRule && ` · ${urgentRule.when.severityAtLeast === "p0" ? "urgent" : "urgent and high"} to the board`}
          </dd>
          <dt>Each run</dt>
          <dd>{money(d.settings.perRun)}</dd>
          <dt>Each month</dt>
          <dd>
            {money(d.settings.monthlyCap)} · {whoPays}
          </dd>
        </dl>
        <p className="meta">
          {desk?.stats?.spentUsd
            ? `About ${money(desk.stats.spentUsd)} a month`
            : (TEMPLATES[d.template]?.estimate ?? "Cost depends on its setup")}
        </p>
        <p className="meta">
          {desk
            ? `v${desk.activeVersionNumber} in use · saving makes v${nextVersion ?? desk.activeVersionNumber + 1}`
            : `v1 · only ${scope === "personal" ? (me?.name ?? "you") : scope === "project" ? `${project?.name}'s members` : `${org?.name}'s members`} see it`}
        </p>
      </aside>
    </div>
  );
}
