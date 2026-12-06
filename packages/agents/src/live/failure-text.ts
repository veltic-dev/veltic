/* What a failed start, step, stop, backup or restore says to the owner. Driver, runner and
   agentd errors carry internal addresses, URLs, status codes and tool output; those stay in the
   server log, and the owner reads what happened in plain words. Messages Veltic wrote for the
   owner (a sentence without such detail) pass through unchanged. */
export type FailureContext = "start" | "step" | "stop" | "backup" | "restore";

const RAW_DETAIL = [
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/, // IPv4 address
  /\[[0-9a-f:]*:[0-9a-f:]*\]|\b[0-9a-f]{0,4}::[0-9a-f:]*\b|\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/i, // IPv6
  /\b[a-z][a-z0-9+.-]*:\/\//i, // URL
  /\b(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):\d{2,5}\b/i, // host:port
  /\bE[A-Z]{4,}\b/, // errno code such as ECONNREFUSED
  /\b(?:agentd|docker|dockerd|containerd|runc|runsc|oci|nft|nftables|getaddrinfo|syscall|errno|stderr)\b/i,
  /\(\d{3}\)|\bstatus(?: code)? \d{3}\b|\bexit (?:code|status) \d+/i,
  /\b(?:fatal|error|warning|caused by):/i,
  /^[a-z][a-z_]*: /, // a runner or Veltic Host protocol code such as "failed: "
  /\b[A-Z][A-Za-z]*Error\b/,
  /\bfetch failed\b|\bsocket hang up\b|\bFailed query:|\bsaving failed:/i,
  /[{}<>`|]/,
  /(?:^|\s)\/[\w.-]+\/[\w./-]*/, // absolute path
];

export const hasRawDetail = (text: string) => text.length > 240 || RAW_DETAIL.some((pattern) => pattern.test(text));

const CAUSES: Array<[RegExp, (context: FailureContext) => string]> = [
  [/no space left|ENOSPC|disk quota/i, () => "this server ran out of disk space"],
  [/out of memory|\bOOM|cannot allocate memory|exit (?:code|status) 137/i, () => "this server ran out of memory"],
  [
    /pull access denied|manifest unknown|no such image|failed to pull|image .*not found/i,
    () => "the workspace image isn't available on this server",
  ],
  [
    /tunnel isn't connected|runner has not been registered|runner (?:is )?not connected/i,
    () => "this server's runner isn't connected",
  ],
  /* Git inside the workspace could not reach Veltic Git (git and curl wording). */
  [
    /unable to access|could not resolve host|failed to connect to|couldn't connect to server|connection timed out after/i,
    () => "the workspace couldn't reach Veltic Git on this server",
  ],
  [/timed? ?out|didn't come up in time|deadline|ETIMEDOUT|AbortError/i, () => "the workspace didn't respond in time"],
  /* The control plane could not reach the workspace. */
  [
    /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|connection refused|network is unreachable/i,
    () => "Veltic couldn't reach the workspace",
  ],
  [/\bgit\b|fatal:/i, () => "saving the code to Veltic Git failed"],
  [/Failed query:|saving failed:/i, () => "Veltic couldn't save the workspace's progress"],
];

const FALLBACK: Record<FailureContext, string> = {
  start: "this server couldn't start the workspace",
  step: "an internal error interrupted the agent",
  stop: "the server hasn't confirmed that compute stopped",
  backup: "the backup couldn't be completed",
  restore: "the restore couldn't be completed",
};

/* The owner-facing reason, already free of secrets (callers redact first). */
export function failureText(context: FailureContext, detail: string) {
  const text = detail.trim();
  if (text && !hasRawDetail(text)) return text;
  return CAUSES.find(([pattern]) => pattern.test(text))?.[1](context) ?? FALLBACK[context];
}

/* Where the hidden detail went, for failures whose reason was rewritten. */
export const failureLogHint = (detail: string) =>
  hasRawDetail(detail.trim())
    ? " If it keeps happening, whoever runs this Veltic server can find the details in its logs."
    : "";
