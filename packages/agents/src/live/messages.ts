import { egressHostname, type WorkMode } from "@veltic/shared";
import { randomUUID } from "node:crypto";
import { openQuestion, refreshQuestion } from "../engine.ts";
import type { Draft } from "../store.ts";

/* How the composer, answers and terminals reach a live agent: everything is recorded on the
   workspace and the runner acts on it (live/runner.ts). */
export const liveMode = (env = process.env) => env.MODEL_MODE === "live";
export const isLive = (d: Draft) => d.body.engine === "live";

/* An owner message as the agent reads it: their words, then any instructions Veltic added
   (a new project's setup) as a labelled Veltic note, never as the owner's. */
export function ownerText(e: { text: string; data: unknown }, answerPrefix = "My answer: ") {
  const data = (e.data ?? {}) as { answers?: number; instructions?: string; egress?: boolean; host?: unknown };
  const blocked = data.egress === true ? egressHostname.safeParse(data.host) : null;
  if (blocked?.success)
    return `[Veltic: An app request to ${blocked.data} was blocked by network policy. Say in one sentence which service was blocked, then call request_secrets with secrets: [] and network: [{ host: "${blocked.data}", why: "The app needs to call this service." }]. Never ask for network access in a free-text question. Continue independent work while the owner responds.]`;
  return [
    e.text ? `${data.answers ? answerPrefix : ""}${e.text}` : "",
    data.instructions ? `[Veltic: ${data.instructions}]` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function liveMessage(
  d: Draft,
  text: string,
  mode: WorkMode,
  answers?: number,
  extra: Record<string, unknown> = {},
) {
  const open = openQuestion(d);
  const seq = answers ?? (open?.data.kind === "secret" ? undefined : open?.seq);
  d.body.workMode = mode;
  if (seq !== undefined && open?.seq === seq) {
    d.body.answered = { ...d.body.answered, [String(seq)]: text };
    d.event(text, "user", { ...extra, answers: seq });
    refreshQuestion(d);
  } else d.event(text, "user", extra);
  d.body.live = { ...(d.body.live ?? { turn: "idle", steps: 0 }), turn: "pending", steps: 0 };
  if (d.status === "waiting" || d.status === "done") {
    d.status = "running";
    d.body.progress = "Reading your message";
    const t = d.terminal("agent");
    if (t) t.status = "running";
  } else if (d.status === "paused") d.event("Your message is waiting until you resume this agent.", "system");
}

export function liveCommand(d: Draft, terminalId: string, command: string) {
  const live = d.body.live ?? { turn: "idle", steps: 0 };
  live.queue = [...(live.queue ?? []), { id: randomUUID(), type: "command", terminalId, command }];
  d.body.live = live;
}
export function liveProcess(d: Draft, terminalId: string, action: "start" | "stop") {
  const live = d.body.live ?? { turn: "idle", steps: 0 };
  live.queue = [...(live.queue ?? []), { id: randomUUID(), type: "process", terminalId, action }];
  d.body.live = live;
}
