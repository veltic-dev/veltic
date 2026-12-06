import { normalizeHost } from "./egressrules.mjs";

/* The secrets broker's rules. Workspace processes hold placeholders; the egress proxy swaps in a
   real value only on HTTPS requests to the hosts that value is bound to, in header values and
   the URL path and query. Values live only in the proxy's memory: never on disk, in logs, events or env.

   Bodies never get substitution: APIs echo, log and store request bodies far more often than
   credentials headers, so a value placed there would leak back into the workspace or into a
   third party's records. */

/* Official coding CLIs keep their own model and sign-in path (invariant 6), so their hosts are
   never intercepted and never accept a binding, including through a wildcard. */
export const NEVER_BROKERED_HOSTS = Object.freeze([
  "api.anthropic.com",
  "*.anthropic.com",
  "claude.ai",
  "*.claude.ai",
  "claude.com",
  "*.claude.com",
  "chatgpt.com",
  "*.chatgpt.com",
  "auth.openai.com",
  "api.openai.com",
  "api.x.ai",
  "accounts.x.ai",
  "auth.x.ai",
  "api.meta.ai",
  "auth.meta.com",
]);

export const BODY_INSPECTION_BYTES = 65_536;
export const RESPONSE_SCRUB_BYTES = 1_048_576;
const PLACEHOLDER = /^[A-Za-z0-9._~-]{24,256}$/;
const VALUE = /^[\x20-\x7e]{8,16384}$/;
const LABEL = /^[\x20-\x7e]{1,128}$/;

const wildcard = (pattern) => pattern.startsWith("*.");
/* How an echoing API may print a value back: as sent, percent-encoded or JSON-escaped. */
const forms = (value) => [...new Set([value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)])];
/* `*.example.com` covers every subdomain at any depth, never example.com itself. */
export function hostMatches(pattern, host) {
  return wildcard(pattern) ? host.endsWith(pattern.slice(1)) : host === pattern;
}
const overlaps = (a, b) => {
  if (!wildcard(a) && !wildcard(b)) return a === b;
  if (!wildcard(a)) return hostMatches(b, a);
  if (!wildcard(b)) return hostMatches(a, b);
  return a.endsWith(b.slice(1)) || b.endsWith(a.slice(1));
};
export const neverBrokered = (host) => NEVER_BROKERED_HOSTS.some((pattern) => overlaps(pattern, host));

export function normalizeBinding(raw) {
  if (typeof raw !== "string") throw new Error("Secret hosts must be hostnames");
  const lower = raw.toLowerCase();
  let host;
  try {
    host = wildcard(lower) ? `*.${normalizeHost(lower.slice(2))}` : normalizeHost(lower);
  } catch {
    throw new Error(
      `Secret host ${JSON.stringify(raw.slice(0, 253))} must be a hostname, optionally with a leading *.`,
    );
  }
  if (neverBrokered(host))
    throw new Error(
      `Secrets can't be bound to ${host}: official coding tools' model and sign-in traffic is never intercepted`,
    );
  return host;
}

const compileOne = (raw, at) => {
  if (!raw || typeof raw !== "object") throw new Error(`${at} must be an object`);
  if (typeof raw.id !== "string" || !LABEL.test(raw.id)) throw new Error(`${at} needs an id`);
  if (typeof raw.name !== "string" || !LABEL.test(raw.name)) throw new Error(`${at} needs a name`);
  if (typeof raw.placeholder !== "string" || !PLACEHOLDER.test(raw.placeholder))
    throw new Error(`${at} needs a placeholder of 24 to 256 letters, digits, '.', '_', '~' or '-'`);
  if (typeof raw.value !== "string" || !VALUE.test(raw.value))
    throw new Error(`${at} needs a value of 8 to 16384 printable ASCII characters`);
  if (!Array.isArray(raw.hosts) || raw.hosts.length < 1 || raw.hosts.length > 32)
    throw new Error(`${at} needs 1 to 32 hosts`);
  return {
    id: raw.id,
    name: raw.name,
    placeholder: raw.placeholder,
    value: raw.value,
    hosts: [...new Set(raw.hosts.map(normalizeBinding))],
    placeholderBytes: Buffer.from(raw.placeholder, "ascii"),
    scrubs: forms(raw.value).map((form) => ({
      from: Buffer.from(form, "ascii"),
      to: Buffer.from(raw.placeholder, "ascii"),
    })),
  };
};
const clash = (secret, peer) => {
  if (peer.id === secret.id) return `repeats id ${secret.id}`;
  if (peer.placeholder.includes(secret.placeholder) || secret.placeholder.includes(peer.placeholder))
    return "has a placeholder that overlaps another secret's";
  if (peer.value.includes(secret.placeholder) || secret.value.includes(peer.placeholder))
    return "has a placeholder inside another secret's value, or the other way round";
  return null;
};

/* Validates a replacement set one secret at a time: an invalid secret is left out and listed,
   so one bad value doesn't stop the rest. Only a malformed set as a whole is refused. Messages
   name the secret's position, ID or host, never a value, because callers may log them. */
export function partitionSecrets(input) {
  if (!Array.isArray(input)) throw new Error("secrets must be an array");
  if (input.length > 256) throw new Error("At most 256 secrets can be brokered");
  const secrets = [];
  const rejected = [];
  for (const [index, raw] of input.entries()) {
    const at = `Secret ${index + 1}`;
    try {
      const secret = compileOne(raw, at);
      const problem = secrets.map((peer) => clash(secret, peer)).find(Boolean);
      if (problem) throw new Error(`${at} ${problem}`);
      secrets.push(secret);
    } catch (error) {
      const id = typeof raw?.id === "string" && LABEL.test(raw.id) ? raw.id : null;
      rejected.push({ index, id, error: error.message });
    }
  }
  return { secrets, rejected };
}
/* The strict form, for the control plane to check a set before sending it. */
export function compileSecrets(input) {
  const { secrets, rejected } = partitionSecrets(input);
  if (rejected.length) throw new Error(rejected[0].error);
  return secrets;
}

export const boundTo = (secrets, host) => secrets.filter((secret) => secret.hosts.some((p) => hostMatches(p, host)));
export const anyBound = (secrets, host) => secrets.some((secret) => secret.hosts.some((p) => hostMatches(p, host)));

const BASIC = /^(\s*basic\s+)([A-Za-z0-9+/=]+)\s*$/i;
const basicCredentials = (value) => {
  const match = BASIC.exec(value);
  return match ? Buffer.from(match[2], "base64").toString("latin1") : null;
};
const safeDecode = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/* The first secret, in set order, whose placeholder appears anywhere in the given text or
   bytes, restricted to secrets the predicate accepts. */
const findIn = (secrets, accept, texts, buffers) =>
  secrets.find(
    (secret) =>
      accept(secret) &&
      (texts.some((text) => text.includes(secret.placeholder)) ||
        buffers.some((buffer) => buffer.includes(secret.placeholderBytes))),
  );

/* Where a request could carry a placeholder: header names and values (with Basic credentials
   decoded), the URL raw and percent-decoded, and the inspected body prefix. */
export function requestTexts(rawHeaders, url) {
  const texts = [url, safeDecode(url)];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    texts.push(rawHeaders[i], rawHeaders[i + 1]);
    const basic = basicCredentials(rawHeaders[i + 1]);
    if (basic !== null) texts.push(basic);
  }
  return texts;
}
export function findPlaceholder(secrets, texts, body = Buffer.alloc(0), accept = () => true) {
  return findIn(secrets, accept, texts, [body]);
}

const replaceAll = (text, secrets, encode = (value) => value) =>
  secrets.reduce((result, secret) => result.split(secret.placeholder).join(encode(secret.value)), text);

/* Swaps bound placeholders for values in header values and the URL path and query, returning
   which secrets were used and the re-encoded Basic credentials to scrub from the response. */
export function substitute(bound, rawHeaders, url) {
  const used = new Set();
  const echoes = [];
  const mark = (text) => {
    for (const secret of bound) if (text.includes(secret.placeholder)) used.add(secret);
  };
  const headers = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    let value = rawHeaders[i + 1];
    const basic = basicCredentials(value);
    if (basic !== null && bound.some((secret) => basic.includes(secret.placeholder))) {
      mark(basic);
      const [, prefix, original] = BASIC.exec(value);
      const encoded = Buffer.from(replaceAll(basic, bound), "latin1").toString("base64");
      echoes.push({ from: Buffer.from(encoded, "ascii"), to: Buffer.from(original, "ascii") });
      value = `${prefix}${encoded}`;
    } else {
      mark(value);
      value = replaceAll(value, bound);
    }
    headers.push(name, value);
  }
  mark(url);
  return {
    headers,
    url: replaceAll(url, bound, encodeURIComponent),
    used: [...used],
    echoes,
  };
}

/* What to replace in a response: every form of every value, longest first, plus a request's own
   re-encoded credentials. */
export const scrubPairs = (secrets, extra = []) =>
  [...secrets.flatMap((secret) => secret.scrubs), ...extra].sort((a, b) => b.from.length - a.from.length);
export const scrubText = (pairs, text) =>
  pairs.reduce((result, pair) => result.split(pair.from.toString("latin1")).join(pair.to.toString("latin1")), text);

/* Replaces real values in a streamed body with their placeholders, for the first `limit` bytes.
   It holds back only a tail that could still grow into a value, so streamed events (SSE,
   chunked JSON) are not delayed by it. */
export function createScrubber(pairs, limit = RESPONSE_SCRUB_BYTES) {
  const values = pairs.map((pair) => ({ value: pair.from, placeholder: pair.to }));
  let carry = Buffer.alloc(0);
  let seen = 0;
  /* The longest end of `data` that is a proper prefix of some value. */
  const heldTail = (data) => {
    let hold = 0;
    for (const { value } of values) {
      const from = Math.max(0, data.length - value.length + 1);
      for (let i = data.indexOf(value[0], from); i >= 0 && data.length - i > hold; i = data.indexOf(value[0], i + 1))
        if (value.subarray(0, data.length - i).equals(data.subarray(i))) {
          hold = data.length - i;
          break;
        }
    }
    return hold;
  };
  const replace = (data) => {
    const out = [];
    let position = 0;
    for (;;) {
      let best = null;
      for (const entry of values) {
        const index = data.indexOf(entry.value, position);
        if (
          index >= 0 &&
          (!best || index < best.index || (index === best.index && entry.value.length > best.entry.value.length))
        )
          best = { index, entry };
      }
      if (!best) break;
      out.push(data.subarray(position, best.index), best.entry.placeholder);
      position = best.index + best.entry.value.length;
    }
    return { out, rest: data.subarray(position) };
  };
  return {
    push(chunk) {
      if (seen >= limit) {
        const passed = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        carry = Buffer.alloc(0);
        return passed;
      }
      seen += chunk.length;
      const { out, rest } = replace(carry.length ? Buffer.concat([carry, chunk]) : chunk);
      const hold = seen >= limit ? 0 : heldTail(rest);
      carry = Buffer.from(rest.subarray(rest.length - hold));
      out.push(rest.subarray(0, rest.length - hold));
      return Buffer.concat(out);
    },
    end() {
      const rest = carry;
      carry = Buffer.alloc(0);
      return rest;
    },
  };
}

/* Secret use events: rate-limited per secret, host and outcome. Sequence numbers come from the
   proxy, shared with denial events, so one cursor covers both. The first use in a window is
   reported at once; later ones in the same window are folded into one event with a count when
   the window closes, so a chatty client can't grow memory. */
export function createUseLog(options = {}) {
  const windowMs = options.windowMs ?? 10_000;
  let cursor = 0;
  const next = options.next ?? (() => ++cursor);
  const events = (options.previous ?? []).slice(-1000);
  const windows = new Map();
  const emit = (secretId, host, outcome, reason, count) => {
    const event = { seq: next(), at: new Date().toISOString(), secretId, host, outcome, count };
    if (reason) event.reason = reason;
    events.push(event);
    if (events.length > 1000) events.shift();
    options.onRecord?.(event);
  };
  const close = (key) => {
    const open = windows.get(key);
    if (!open) return;
    windows.delete(key);
    clearTimeout(open.timer);
    if (open.pending) emit(open.secretId, open.host, open.outcome, open.reason, open.pending);
  };
  return {
    record(secretId, host, outcome, reason) {
      const key = `${secretId}\n${host}\n${outcome}\n${reason ?? ""}`;
      const open = windows.get(key);
      if (open) {
        open.pending++;
        return;
      }
      if (windows.size >= 1000) for (const pending of [...windows.keys()]) close(pending);
      emit(secretId, host.slice(0, 253), outcome, reason, 1);
      const timer = setTimeout(() => close(key), windowMs);
      timer.unref?.();
      windows.set(key, { secretId, host: host.slice(0, 253), outcome, reason, pending: 0, timer });
    },
    flush() {
      for (const key of [...windows.keys()]) close(key);
    },
    list(after = 0) {
      return events.filter((event) => event.seq > after);
    },
  };
}
