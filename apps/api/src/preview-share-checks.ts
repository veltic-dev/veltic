/* Live app link checks, cached briefly per grant and viewer so a busy app, or many open
   sockets, don't repeat the grant, workspace and membership queries on every request.
   Revoking a link clears its entries at once; other changes (membership, project
   deletion, a stopped app) take effect within SHARE_CHECK_TTL_MS. */
export const SHARE_CHECK_TTL_MS = 3000;
const MAX_ENTRIES = 5000;

type Entry = { until: number; grantId: string; result: Promise<unknown> };
const entries = new Map<string, Entry>();

export function cachedShareCheck<T>(grantId: string, viewer: string, load: () => Promise<T>, now = Date.now()) {
  const key = `${grantId}\u0000${viewer}`;
  const hit = entries.get(key);
  if (hit && hit.until > now) return hit.result as Promise<T>;
  if (entries.size >= MAX_ENTRIES)
    for (const [k, v] of entries) if (v.until <= now || entries.size >= MAX_ENTRIES) entries.delete(k);
  const entry: Entry = { until: now + SHARE_CHECK_TTL_MS, grantId, result: load() };
  entries.set(key, entry);
  entry.result.catch(() => {
    if (entries.get(key) === entry) entries.delete(key);
  });
  return entry.result as Promise<T>;
}

export function forgetShareChecks(grantId: string) {
  for (const [key, entry] of entries) if (entry.grantId === grantId) entries.delete(key);
}
