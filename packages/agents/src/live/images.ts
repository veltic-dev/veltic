/* Screenshots are large and old ones are rarely useful, so the model sees only the most recent
   few. Older ones become a short note, dropped in groups so the cached prompt prefix changes
   only every few screenshots rather than on each one. */
export const KEEP_IMAGES = 3;
export const IMAGE_REMOVED =
  "[An earlier screenshot was removed to save space. Take a new one if you need to see the page.]";

interface Block {
  type: string;
}
interface Message {
  role?: string;
  content?: unknown;
}

export function pruneImages<T extends Message>(messages: T[], keep = KEEP_IMAGES): T[] {
  const images: Array<[number, number]> = [];
  messages.forEach((message, i) => {
    if (message.role !== "toolResult" || !Array.isArray(message.content)) return;
    (message.content as Block[]).forEach((block, j) => {
      if (block?.type === "image") images.push([i, j]);
    });
  });
  const remove = Math.max(0, Math.floor((images.length - keep) / keep) * keep);
  if (!remove) return messages;
  const removed = new Map<number, Set<number>>();
  for (const [i, j] of images.slice(0, remove)) removed.set(i, (removed.get(i) ?? new Set()).add(j));
  return messages.map((message, i) => {
    const blocks = removed.get(i);
    if (!blocks) return message;
    return {
      ...message,
      content: (message.content as Block[]).map((block, j) =>
        blocks.has(j) ? { type: "text", text: IMAGE_REMOVED } : block,
      ),
    };
  });
}

/* The same for stored session entries, which wrap each message. */
export function pruneEntryImages<T extends { type: string; message?: Message }>(entries: T[], keep = KEEP_IMAGES) {
  const indexes = entries.flatMap((entry, i) => (entry.type === "message" && entry.message ? [i] : []));
  const pruned = pruneImages(
    indexes.map((i) => entries[i]!.message!),
    keep,
  );
  const out = [...entries];
  indexes.forEach((i, k) => {
    if (pruned[k] !== entries[i]!.message) out[i] = { ...entries[i]!, message: pruned[k] };
  });
  return out;
}
