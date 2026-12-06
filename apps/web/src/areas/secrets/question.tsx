import {
  networkRequestsOf,
  requestSecretInput,
  secretQuestionText,
  type AgentEvent,
  type Workspace,
} from "@veltic/shared";
import { Icon } from "../../lib/icons.tsx";
import { body } from "../agents/hooks.ts";
import "./agent-secrets.css";

export function secretRequests(event: AgentEvent | undefined) {
  if (event?.data.kind !== "secret") return [];
  const candidates = Array.isArray(event.data.secrets) ? event.data.secrets : [event.data.secret];
  return candidates.flatMap((candidate) => {
    const parsed = requestSecretInput.safeParse(candidate);
    return parsed.success ? [parsed.data] : [];
  });
}
export const secretRequest = (event: AgentEvent | undefined) => secretRequests(event)[0] ?? null;
export const isKeysQuestion = (event: AgentEvent | undefined) =>
  Boolean(secretRequest(event) || networkRequestsOf(event?.data).length);

export function openWorkspaceKeys(workspaceId: string) {
  window.dispatchEvent(new CustomEvent("veltic:open-keys", { detail: workspaceId }));
}

export function SecretQuestion({
  w,
  event,
  active,
  fresh,
  answerEvent,
}: {
  w: Workspace;
  event: AgentEvent;
  active: boolean;
  fresh: string;
  answerEvent?: AgentEvent | undefined;
}) {
  const requests = secretRequests(event);
  const answered = body(w).answered?.[String(event.seq)];
  const saved = answerEvent?.data.secretAnswers;
  const added = requests.filter((request) =>
    Array.isArray(saved)
      ? saved.some((secret) => secret?.name === request.name)
      : answered?.split("\n").some((line) => line.startsWith(`Added ${request.name} ·`)),
  ).length;
  const missing = requests.length - added;
  const skipped = answered?.startsWith("Skipped") ?? false;
  const complete = answered !== undefined && missing === 0 && !skipped;
  const count = (n: number) => `${n} ${n === 1 ? "key" : "keys"}`;
  const network = networkRequestsOf(event.data);
  const receipt =
    answered === undefined
      ? network.length
        ? secretQuestionText(requests, network)
        : `Asked for ${count(requests.length)}`
      : added > 0
        ? `Added ${count(added)}${missing ? ` · ${missing} skipped` : ""}`
        : requests.length
          ? `${count(missing)} skipped`
          : answered.startsWith("Skipped")
            ? "Skipped network access"
            : "Network access saved";
  return (
    <article
      id={`question-${event.seq}`}
      tabIndex={-1}
      className={`${fresh}chat-event keys-question`}
      aria-label={`Keys request from ${w.name}`}
    >
      <Icon name={complete ? "check" : "key"} size={14} />
      <span>{receipt}</span>
      {(active || isKeysQuestion(event)) && (
        <button type="button" className="text-button" onClick={() => openWorkspaceKeys(w.id)}>
          {answered === undefined ? "Open" : complete ? "Details" : "Add"}
        </button>
      )}
    </article>
  );
}
