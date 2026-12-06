import { runningNow, type AgentEvent, type Workspace } from "@veltic/shared";
import { Markdown } from "../../../lib/markdown.tsx";
import { previewServices } from "./preview-services.tsx";
import { RedactedText } from "../../secrets/redaction.tsx";
import { useSecrets } from "../../secrets/data.ts";
import { latestKeysQuestion } from "../../secrets/keys-panel.tsx";
import { secretRequests } from "../../secrets/question.tsx";
import { useEvents } from "../hooks.ts";

export function openService(workspaceId: string, service: string) {
  window.dispatchEvent(new CustomEvent("veltic:preview-service", { detail: { workspaceId, service } }));
}

interface ServiceReceipt {
  repo: string;
  name: string | null;
  port: number | null;
  status: string;
}

/* Parse the saved report separately from its current-state rendering. */
export function runningNowSection(text: string, receipt?: unknown) {
  const heading = /(?:^|\n)(?:#{1,4}\s*)?(?:\*\*)?Running now(?:\*\*)?\s*:?\s*(?:\n|$)/i.exec(text);
  const structured = runningNow.safeParse(receipt);
  if (!heading)
    return structured.success && structured.data.services.length
      ? { before: text, after: "", services: structured.data.services }
      : null;
  const lines = text.slice(heading.index + heading[0].length).split("\n");
  let consumed = 0;
  const parsed: ServiceReceipt[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      consumed++;
      continue;
    }
    const clean = line
      .replace(/^\s*(?:[-*]|\d+[.)])\s*/, "")
      .replace(/[`*]/g, "")
      .trim();
    const columns = clean.includes("|")
      ? clean.replace(/^\|\s*|\s*\|$/g, "").split(/\s*\|\s*/)
      : clean.split(/\s+·\s+/);
    if (
      /^[|\s:-]+$/.test(clean) ||
      (columns[0]?.toLowerCase() === "repository" && columns[1]?.toLowerCase() === "service")
    ) {
      consumed++;
      continue;
    }
    const port = columns[2]?.replace(/^:/, "");
    if (
      !columns[0] ||
      (!port && !["nothing running", "unknown"].includes(columns[3] ?? "")) ||
      (port && !/^\d{1,5}$/.test(port))
    )
      break;
    parsed.push({
      repo: columns[0],
      name: columns[1] || null,
      port: port ? Number(port) : null,
      status: columns[3]?.toLowerCase() ?? "running",
    });
    consumed++;
  }
  const services = structured.success ? structured.data.services : parsed;
  if (!services.length) return null;
  return { before: text.slice(0, heading.index), after: lines.slice(consumed).join("\n"), services };
}

export function currentServices(w: Workspace, services: ServiceReceipt[]) {
  const current = previewServices(w);
  return services.map((service) => {
    const process = current.find(
      (terminal) =>
        terminal.repo === service.repo && (terminal.name === service.name || terminal.id === `app-${service.name}`),
    );
    const status =
      w.status === "stopped"
        ? "stopped"
        : w.status === "starting"
          ? "starting"
          : (process?.status ?? (service.name ? "stopped" : "nothing running"));
    return {
      ...service,
      port: process?.port ?? service.port,
      status,
      available: status === "running" ? process : undefined,
    };
  });
}

/* Saved prose stays intact; generated service and key facts follow the workspace now. */
export function RunningNowMessage({ w, text, event }: { w: Workspace; text: string; event: AgentEvent }) {
  const metadata = useSecrets(undefined, w.id);
  const events = useEvents(w.id);
  const section = runningNowSection(text, event.data.runningNow);
  if (!section) return <Markdown text={text} />;
  const report = runningNow.safeParse(event.data.runningNow);
  const services = currentServices(w, section.services);
  const requested = [
    ...new Set([
      ...(report.success ? report.data.missingKeys.map((key) => key.name) : []),
      ...secretRequests(latestKeysQuestion(events.data)).map((key) => key.name),
    ]),
  ];
  const missing = requested.filter(
    (name) => !metadata.data?.some((secret) => secret.name === name && secret.effective),
  );
  const keysChanged =
    metadata.isSuccess &&
    report.success &&
    (report.data.missingKeys.length !== missing.length ||
      report.data.missingKeys.some((key) => !missing.includes(key.name)));
  const changed =
    services.some(
      (service, i) => service.status !== section.services[i]!.status || service.port !== section.services[i]!.port,
    ) || keysChanged;
  const checkedAt = report.success ? report.data.checkedAt : event.createdAt;
  const time = new Date(checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const after =
    requested.length && metadata.isSuccess
      ? section.after.replace(/(?:^|\n)(?:\*\*)?Missing keys(?:\*\*)?:[^\n]*(?:\n|$)/gi, "\n")
      : section.after;
  return (
    <>
      <Markdown text={section.before} />
      <div className="running-now" role="region" aria-label="Running now" tabIndex={0}>
        {changed && (
          <p className="muted">
            As of {time} · now {w.status === "stopped" ? "stopped" : w.status === "starting" ? "starting" : "updated"}
          </p>
        )}
        <table>
          <caption>Running now</caption>
          <thead>
            <tr>
              <th scope="col">Repository</th>
              <th scope="col">Service</th>
              <th scope="col">Port</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Preview</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {services.map((service) => (
              <tr key={`${service.repo}:${service.name}:${service.port}`}>
                <th scope="row">
                  <RedactedText text={service.repo} />
                </th>
                <td>
                  <RedactedText text={service.name ?? "None"} />
                </td>
                <td className="mono">{service.port ?? "None"}</td>
                <td>
                  <span className={`dot ${service.status === "running" ? "running" : "stopped"}`} aria-hidden="true" />
                  <RedactedText text={service.status.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())} />
                </td>
                <td>
                  {service.available ? (
                    <button
                      className="text-button"
                      onClick={() => openService(w.id, service.available!.id)}
                      aria-label={`Open preview for ${service.repo} · ${service.name}`}
                    >
                      Open preview
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Markdown text={after} />
      {requested.length > 0 && metadata.isSuccess && (
        <p className="muted">
          {missing.length ? (
            <>
              Missing keys:{" "}
              {missing.map((name, i) => (
                <span key={name}>
                  {i > 0 && (i === missing.length - 1 ? " and " : ", ")}
                  <code className="mono">
                    <RedactedText text={name} />
                  </code>
                </span>
              ))}
              .
            </>
          ) : (
            "All requested keys added"
          )}
        </p>
      )}
    </>
  );
}
