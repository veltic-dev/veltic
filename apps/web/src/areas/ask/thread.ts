import type { AskPlan, AskReply } from "@veltic/shared";
import { useCallback, useSyncExternalStore } from "react";

/* The Ask Veltic conversation lasts for the browser session, per developer
   (mockups-mvp/ask.js askThread), and keeps its last eight turns. */
export type PlanState =
  | { status: "pending" }
  | { status: "done"; note: string; workspaceId?: string; taskId?: string; projectId?: string }
  | { status: "failed"; note: string }
  | { status: "cancelled" };
export interface Turn {
  id: string;
  q: string;
  scope: string | null;
  status: "thinking" | "streaming" | "done";
  text?: string;
  reply?: AskReply;
  error?: string;
  secretHandoff?: boolean;
  /* What happened to the turn's plan once approved or cancelled. */
  plan?: PlanState;
  /* The plan as the developer edited it before approving. */
  edited?: Partial<Extract<AskPlan, { kind: "instruct" | "answer" }>>;
}

const KEY = "veltic.ask.v1";
const TURNS = 8;
const listeners = new Set<() => void>();
interface Conversation {
  threadId: string;
  turns: Turn[];
}
const cache = new Map<string, Conversation>();

function read(userId: string): Conversation {
  const cached = cache.get(userId);
  if (cached) return cached;
  let turns: Turn[] = [];
  try {
    turns = JSON.parse(sessionStorage.getItem(`${KEY}.${userId}`) ?? "[]") as Turn[];
  } catch {
    turns = [];
  }
  /* A turn still thinking when the page went away was interrupted. */
  turns = turns.map((t) =>
    t.status === "done" ? t : { ...t, status: "done", error: "This answer was interrupted. Ask again." },
  );
  const threadId = sessionStorage.getItem(`${KEY}.${userId}.thread`) ?? crypto.randomUUID();
  sessionStorage.setItem(`${KEY}.${userId}.thread`, threadId);
  const conversation = { threadId, turns };
  cache.set(userId, conversation);
  return conversation;
}
function write(userId: string, turns: Turn[], threadId = read(userId).threadId) {
  const kept = turns.slice(-TURNS);
  cache.set(userId, { threadId, turns: kept });
  sessionStorage.setItem(`${KEY}.${userId}`, JSON.stringify(kept));
  sessionStorage.setItem(`${KEY}.${userId}.thread`, threadId);
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useThread(userId: string) {
  const conversation = useSyncExternalStore(subscribe, () => read(userId));
  const update = useCallback(
    (id: string, patch: Partial<Turn> | ((turn: Turn) => Partial<Turn>)) =>
      write(
        userId,
        read(userId).turns.map((t) => (t.id === id ? { ...t, ...(typeof patch === "function" ? patch(t) : patch) } : t)),
      ),
    [userId],
  );
  const add = useCallback((turn: Turn) => write(userId, [...read(userId).turns, turn]), [userId]);
  const clear = useCallback(() => write(userId, [], crypto.randomUUID()), [userId]);
  return { ...conversation, add, update, clear };
}
