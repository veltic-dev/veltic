import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { Resolver } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createIssuer } from "./egressca.mjs";
import { allowedTarget, compilePolicy, publicAddress } from "./egressrules.mjs";
import {
  BODY_INSPECTION_BYTES,
  anyBound,
  boundTo,
  createScrubber,
  createUseLog,
  findPlaceholder,
  neverBrokered,
  partitionSecrets,
  requestTexts,
  scrubPairs,
  scrubText,
  substitute,
} from "./egresssecrets.mjs";

/* CONNECT tunnels retain provider TLS end to end. The first ClientHello must name the
   allowed host; shared-CDN HTTP Host policies still belong to the destination provider. */
export function clientHelloServerName(buffer) {
  if (buffer.length < 6) return undefined;
  const size = buffer.readUInt16BE(3) + 5;
  if (size > 16_384 || buffer[0] !== 22 || buffer[5] !== 1) return null;
  if (buffer.length < size) return undefined;
  try {
    let offset = 43;
    offset += 1 + buffer[offset];
    offset += 2 + buffer.readUInt16BE(offset);
    offset += 1 + buffer[offset];
    const end = offset + 2 + buffer.readUInt16BE(offset);
    offset += 2;
    while (offset + 4 <= end && offset + 4 <= size) {
      const kind = buffer.readUInt16BE(offset);
      const length = buffer.readUInt16BE(offset + 2);
      offset += 4;
      if (offset + length > size) return null;
      if (kind === 0) {
        if (length < 5 || buffer[offset + 2] !== 0) return null;
        const nameLength = buffer.readUInt16BE(offset + 3);
        if (nameLength + 5 > length) return null;
        return buffer
          .subarray(offset + 5, offset + 5 + nameLength)
          .toString("ascii")
          .toLowerCase();
      }
      offset += length;
    }
  } catch {}
  return null;
}

const REQUEST_HOP = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "x-veltic-egress-token",
  "x-veltic-report-token",
]);
const RESPONSE_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "transfer-encoding",
  "trailer",
  "upgrade",
]);
const TEXTUAL = /^text\/|json|xml|javascript|x-www-form-urlencoded|event-stream|graphql|yaml/i;
const INSPECTED = BODY_INSPECTION_BYTES + 256;

const connectionTokens = (rawHeaders) => {
  const tokens = new Set();
  for (let i = 0; i < rawHeaders.length; i += 2)
    if (rawHeaders[i].toLowerCase() === "connection")
      for (const token of rawHeaders[i + 1].split(",")) tokens.add(token.trim().toLowerCase());
  return tokens;
};
const filterHeaders = (rawHeaders, drop, rewrite = (_name, value) => value) => {
  const named = connectionTokens(rawHeaders);
  const out = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const lower = rawHeaders[i].toLowerCase();
    if (drop.has(lower) || (named.has(lower) && lower !== "upgrade")) continue;
    out.push(rawHeaders[i], rewrite(lower, rawHeaders[i + 1]));
  }
  return out;
};

/* Reads up to `limit` body bytes before anything is sent upstream, so a placeholder in the body
   can stop the request. The rest, if any, is still unread and paused. */
const readPrefix = (req, limit) =>
  new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    const finish = (state) => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("close", onClose);
      if (state === "more") req.pause();
      resolve({ prefix: Buffer.concat(chunks), state });
    };
    const onData = (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= limit) finish("more");
    };
    const onEnd = () => finish("ended");
    const onClose = () => finish("aborted");
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("close", onClose);
  });
const sendBody = (req, upstream, body) => {
  if (!body) return req.pipe(upstream);
  upstream.write(body.prefix);
  if (body.state === "ended") upstream.end();
  else req.pipe(upstream);
};
const tlsVerification = (error) => /CERT|SIGNATURE|ALTNAME|ISSUER/.test(String(error?.code ?? ""));

/* One c-ares lookup per host at a time; package managers open hundreds of tunnels together. */
export function createDnsCache(options = {}) {
  const cache = new Map();
  const inflight = new Map();
  const local = new Map();
  let hosts = options.hostsText;
  if (hosts === undefined) {
    try {
      hosts = readFileSync("/etc/hosts", "utf8");
    } catch {
      hosts = "";
    }
  }
  for (const line of hosts.split(/\r?\n/)) {
    const [address, ...aliases] = line.split("#", 1)[0].trim().split(/\s+/);
    if (!net.isIP(address)) continue;
    for (const alias of aliases) {
      const host = alias.toLowerCase().replace(/\.$/, "");
      const addresses = local.get(host) ?? [];
      if (!addresses.some((item) => item.address === address)) addresses.push({ address });
      local.set(host, addresses);
    }
  }
  const now = options.now ?? Date.now;
  const lookup = async (host) => {
    if (net.isIP(host)) return [{ address: host }];
    if (local.has(host)) return local.get(host);
    const cached = cache.get(host);
    if (cached && cached.expires > now()) return cached.addresses;
    if (inflight.has(host)) return inflight.get(host);
    const resolver = new Resolver({ timeout: 1000, tries: 2 });
    let timer;
    const pending = Promise.race([
      options.lookup
        ? options.lookup(host, { all: true })
        : Promise.allSettled([
            (options.resolve4 ?? resolver.resolve4.bind(resolver))(host, { ttl: true }),
            (options.resolve6 ?? resolver.resolve6.bind(resolver))(host, { ttl: true }),
          ]).then((results) => {
            const addresses = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
            if (addresses.length) return addresses;
            const failure = results.find((result) => result.status === "rejected");
            if (["ETIMEOUT", "ETIMEDOUT"].includes(failure?.reason?.code))
              throw new Error(`DNS lookup for ${host} timed out`);
            throw new Error(`DNS lookup for ${host} failed: ${failure?.reason?.code ?? "no addresses returned"}`);
          }),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
          resolver.cancel();
          reject(new Error(`DNS lookup for ${host} timed out`));
        }, options.dnsTimeoutMs ?? 5000);
      }),
    ])
      .then((addresses) => {
        if (!addresses.length) throw new Error(`DNS lookup for ${host} failed: no addresses returned`);
        const ttl = Math.min(...addresses.map((item) => (Number.isFinite(item.ttl) ? item.ttl : 60)));
        cache.set(host, { addresses, expires: now() + Math.max(30, Math.min(600, ttl)) * 1000 });
        if (cache.size > 1024) cache.delete(cache.keys().next().value);
        return addresses;
      })
      .catch((error) => {
        if (error.message.startsWith(`DNS lookup for ${host} `)) throw error;
        throw new Error(`DNS lookup for ${host} failed: ${error.code ?? error.message}`);
      })
      .finally(() => {
        clearTimeout(timer);
        inflight.delete(host);
      });
    inflight.set(host, pending);
    return pending;
  };
  return lookup;
}

export function createEgressProxy(initialPolicy = {}, options = {}) {
  let targets = compilePolicy(initialPolicy);
  let secrets = [];
  let cursor = options.previous?.cursor ?? 0;
  const generation = options.previous?.generation ?? randomUUID();
  const active = new Map();
  const clients = new Set();
  const pendingClients = new Map();
  const tunnels = new Map();
  const sessions = new Map();
  const issuer = options.ca ? createIssuer(options.ca) : null;
  /* Network events and secret uses share one sequence, cursor and generation. */
  const uses = createUseLog({
    previous: options.previous?.uses,
    next: () => ++cursor,
    windowMs: options.useWindowMs,
    onRecord: options.onSecretUse,
  });
  const events = (options.previous?.events ?? []).slice(-1000);
  const record = (host, reason, kind, details = {}) => {
    const event = {
      seq: ++cursor,
      at: new Date().toISOString(),
      host: String(host).slice(0, 253),
      reason,
      count: 1,
      ...(kind ? { kind } : {}),
      ...details,
    };
    events.push(event);
    if (events.length > 1000) events.shift();
    if (kind === "network-error") options.onNetworkError?.(event);
    else options.onDenied?.(event);
    return event;
  };
  const denied = (host, reason) => {
    const event = record(host, reason);
    return `blocked: ${event.host}\n`;
  };
  const networkError = (host, reason) => {
    record(host, reason, "network-error");
    return `${reason}\n`;
  };
  const connectionReason = (target, error) =>
    `Connection to ${target.host}:${target.port} failed: ${error.code ?? error.message}`;
  const lookup = createDnsCache(options);
  const addressFor = async (target) => {
    const addresses = await lookup(target.host);
    if (!target.privateNetwork && addresses.some((item) => !publicAddress(item.address))) {
      const error = new Error("Destination resolved to a private or reserved address");
      error.denied = true;
      throw error;
    }
    return addresses[0].address;
  };
  const stillAllowed = (target) => {
    const current = allowedTarget(targets, target.host, target.port, target.protocol);
    return current && current.privateNetwork === target.privateNetwork;
  };
  /* Control-plane traffic is inspected too, so an agent cannot forge client-IP headers. */
  const interceptable = (target, set = secrets) =>
    Boolean(issuer) &&
    target.protocol === "https:" &&
    (target.privateNetwork || (!neverBrokered(target.host) && anyBound(set, target.host)));
  const forwardingHeader = (name) => name === "forwarded" || name === "x-real-ip" || name.startsWith("x-forwarded-");
  const requestHeaders = (raw, target) => {
    if (!target.privateNetwork) return raw;
    const headers = [];
    for (let i = 0; i < raw.length; i += 2)
      if (!forwardingHeader(raw[i].toLowerCase())) headers.push(raw[i], raw[i + 1]);
    return headers;
  };
  const fail = (res, host, reason) => {
    res.writeHead(403, { "content-type": "text/plain" });
    res.end(denied(host, reason));
  };
  const REASONS = { plain: "secrets are only sent over HTTPS", foreign: "secret is not bound to this host" };
  const recordDirectDenial = ({ protocol, port, address, count = 1 }) => {
    if (
      typeof protocol !== "string" ||
      !/^[A-Z0-9-]{1,24}$/.test(protocol) ||
      (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) ||
      (address !== undefined && !net.isIP(address)) ||
      !Number.isSafeInteger(count) ||
      count < 1
    )
      throw new Error("Invalid firewall destination");
    record(
      address ?? `direct ${protocol}${port === undefined ? "" : ` ${port}`}`,
      "default-deny firewall blocked direct traffic; use the egress proxy",
      undefined,
      {
        destination: { protocol, ...(port === undefined ? {} : { port }), ...(address ? { address } : {}) },
        count,
      },
    );
  };

  const server = http.createServer(async (req, res) => {
    if (req.url === "/_veltic/firewall-denied" && req.method === "POST") {
      const given = Buffer.from(String(req.headers["x-veltic-report-token"] ?? ""));
      const expected = Buffer.from(options.reportToken ?? "");
      if (!expected.length || given.length !== expected.length || !timingSafeEqual(given, expected)) {
        res.writeHead(403);
        return res.end("Forbidden");
      }
      try {
        const body = await readPrefix(req, 4096);
        if (body.state !== "ended") throw new Error("Invalid firewall report");
        recordDirectDenial(JSON.parse(body.prefix.toString("utf8")));
        res.writeHead(204);
      } catch {
        res.writeHead(400);
      }
      return res.end();
    }
    let url;
    try {
      url = new URL(req.url);
    } catch {
      return fail(res, req.headers.host ?? "unknown", "invalid proxy target");
    }
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    const target = allowedTarget(targets, url.hostname, port, url.protocol);
    if (!target || url.protocol !== "http:" || url.username || url.password)
      return fail(res, url.hostname, "destination is not allowed");
    /* Plain HTTP never carries a secret: any placeholder bound for this host stops the request. */
    let body;
    if (anyBound(secrets, target.host)) {
      const current = secrets;
      const texts = requestTexts(req.rawHeaders, req.url);
      let found = findPlaceholder(current, texts);
      if (!found) {
        body = await readPrefix(req, INSPECTED);
        if (body.state === "aborted") return;
        found = findPlaceholder(current, [], body.prefix.subarray(0, INSPECTED));
      }
      if (found) {
        uses.record(found.id, target.host, "blocked", REASONS.plain);
        res.writeHead(403, { "content-type": "text/plain", connection: "close" });
        return res.end(`blocked: ${found.name} is only sent over HTTPS\n`);
      }
    }
    try {
      const address = await addressFor(target);
      if (!stillAllowed(target)) return fail(res, url.hostname, "destination allowance was revoked");
      const headers = { ...req.headers, host: url.host };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      delete headers["x-veltic-egress-token"];
      delete headers["x-veltic-report-token"];
      if (target.privateNetwork)
        for (const name of Object.keys(headers)) if (forwardingHeader(name)) delete headers[name];
      const upstream = http.request(
        {
          host: address,
          port: target.port,
          method: req.method,
          path: url.pathname + url.search,
          headers,
          timeout: 30_000,
        },
        (response) => {
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(res);
        },
      );
      active.set(upstream, target);
      upstream.on("close", () => active.delete(upstream));
      upstream.on("timeout", () => upstream.destroy(new Error("Egress request timed out")));
      upstream.on("error", (error) => {
        if (!res.headersSent) res.writeHead(502);
        res.end(networkError(target.host, connectionReason(target, error)));
      });
      req.on("aborted", () => upstream.destroy());
      sendBody(req, upstream, body);
    } catch (error) {
      if (error.denied) return fail(res, url.hostname, error.message);
      res.writeHead(502);
      res.end(networkError(target.host, error.message));
    }
  });

  /* Decrypted HTTP/1.1 from intercepted connections. Node's parser handles keep-alive, chunked
     and fixed-length bodies and pipelining (responses stay in order). */
  const inner = http.createServer({ keepAliveTimeout: 60_000, requestTimeout: 0 });
  const routeOf = (req, target) => {
    const authorities = target.port === 443 ? [target.host, `${target.host}:443`] : [`${target.host}:${target.port}`];
    const host = String(req.headers.host ?? "").toLowerCase();
    /* Host must name the TLS destination, or a shared CDN could route a value elsewhere. */
    if (!authorities.includes(host)) return null;
    if (req.url.startsWith("/")) return req.url;
    if (req.url === "*" && req.method === "OPTIONS") return "*";
    try {
      const absolute = new URL(req.url);
      if (absolute.protocol === "https:" && authorities.includes(absolute.host.toLowerCase()))
        return `${absolute.pathname}${absolute.search}`;
    } catch {}
    return null;
  };
  /* Decides what an intercepted request may send: null when it was answered here. */
  const prepare = async (req, session, respond) => {
    const { target } = session;
    const path = routeOf(req, target);
    if (!path) {
      denied(target.host, "HTTP Host does not match the TLS destination");
      respond(403, `blocked: ${target.host}\n`);
      return null;
    }
    const texts = requestTexts(req.rawHeaders, req.url);
    const check = (current, prefix) => {
      const bound = boundTo(current, target.host);
      const foreign = (secret) => !bound.includes(secret);
      return { current, bound, found: findPlaceholder(current, texts, prefix, foreign) };
    };
    let decision = check(secrets);
    let body;
    if (!decision.found && req.headers.upgrade === undefined && decision.current.length > decision.bound.length) {
      body = await readPrefix(req, INSPECTED);
      if (body.state === "aborted" || !sessions.has(session.socket)) return null;
      /* The set may have changed while the body arrived: a revoked value must not go out. */
      decision = check(secrets, body.prefix.subarray(0, INSPECTED));
    }
    if (decision.found) {
      uses.record(decision.found.id, target.host, "blocked", REASONS.foreign);
      respond(403, `blocked: ${decision.found.name} is not bound to ${target.host}\n`);
      return null;
    }
    return { path, bound: decision.bound, body, current: decision.current };
  };
  inner.on("request", async (req, res) => {
    const session = sessions.get(req.socket);
    if (!session) return req.socket.destroy();
    session.requests++;
    const { target } = session;
    const prepared = await prepare(req, session, (status, text) => {
      res.writeHead(status, { "content-type": "text/plain", connection: "close" });
      res.end(text);
    });
    if (!prepared) return;
    const { headers, url, used, echoes } = substitute(
      prepared.bound,
      filterHeaders(requestHeaders(req.rawHeaders, target), REQUEST_HOP, (name, value) =>
        name === "accept-encoding" ? "identity" : value,
      ),
      prepared.path,
    );
    const upstream = https.request({
      host: session.address,
      port: target.port,
      servername: target.host,
      method: req.method,
      path: url,
      headers: ["Host", req.headers.host, ...headers],
      agent: session.agent,
      ...(options.upstreamCa ? { ca: options.upstreamCa } : {}),
      timeout: 300_000,
    });
    for (const secret of used) uses.record(secret.id, target.host, "injected");
    active.set(upstream, target);
    upstream.on("close", () => active.delete(upstream));
    upstream.on("timeout", () => upstream.destroy(new Error("Egress request timed out")));
    upstream.on("error", (error) => {
      if (tlsVerification(error)) denied(target.host, "upstream TLS certificate verification failed");
      else networkError(target.host, connectionReason(target, error));
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { "content-type": "text/plain" });
      res.end(`${connectionReason(target, error)}\n`);
    });
    upstream.on("response", (response) => relay(req, res, response, scrubPairs(prepared.current, echoes)));
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    sendBody(req, upstream, prepared.body);
  });
  /* Real values a response echoes go back to their placeholders: always in headers, and in the
     first megabyte of uncompressed text bodies. */
  const relay = (req, res, response, pairs) => {
    const status = response.statusCode ?? 502;
    const bodyless = req.method === "HEAD" || status === 204 || status === 304 || status < 200;
    const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase();
    const type = response.headers["content-type"];
    const scrubBody =
      !bodyless && pairs.length > 0 && encoding === "identity" && (type === undefined || TEXTUAL.test(type));
    const resized = scrubBody && pairs.some((pair) => pair.from.length !== pair.to.length);
    const drop = resized ? new Set([...RESPONSE_HOP, "content-length"]) : RESPONSE_HOP;
    res.writeHead(
      status,
      response.statusMessage,
      filterHeaders(response.rawHeaders, drop, (_name, value) => scrubText(pairs, value)),
    );
    if (!scrubBody) return response.pipe(res);
    const scrubber = createScrubber(pairs);
    response.on("data", (chunk) => {
      const out = scrubber.push(chunk);
      if (out.length && !res.write(out)) {
        response.pause();
        res.once("drain", () => response.resume());
      }
    });
    response.on("end", () => res.end(scrubber.end()));
    response.on("error", () => res.destroy());
  };
  /* WebSocket and other upgrades: the handshake gets the same checks and substitution, then
     bytes pass through untouched in both directions. */
  inner.on("upgrade", async (req, socket, head) => {
    const session = sessions.get(socket);
    if (!session) return socket.destroy();
    session.requests++;
    const { target } = session;
    const prepared = await prepare(req, session, (status, text) =>
      socket.end(
        `HTTP/1.1 ${status} Forbidden\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(text)}\r\nconnection: close\r\n\r\n${text}`,
      ),
    );
    if (!prepared) return;
    const { headers, url, used } = substitute(
      prepared.bound,
      filterHeaders(
        requestHeaders(req.rawHeaders, target),
        new Set([...REQUEST_HOP].filter((name) => name !== "connection" && name !== "upgrade")),
      ),
      prepared.path,
    );
    const upstream = tls.connect({
      host: session.address,
      port: target.port,
      servername: target.host,
      ALPNProtocols: ["http/1.1"],
      ...(options.upstreamCa ? { ca: options.upstreamCa } : {}),
    });
    for (const secret of used) uses.record(secret.id, target.host, "injected");
    active.set(upstream, target);
    upstream.once("secureConnect", () => {
      const lines = [`${req.method} ${url} HTTP/1.1`, `Host: ${req.headers.host}`];
      for (let i = 0; i < headers.length; i += 2) lines.push(`${headers[i]}: ${headers[i + 1]}`);
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on("error", (error) => {
      if (tlsVerification(error)) denied(target.host, "upstream TLS certificate verification failed");
      else networkError(target.host, connectionReason(target, error));
      socket.destroy();
    });
    upstream.on("close", () => {
      active.delete(upstream);
      socket.destroy();
    });
    socket.on("close", () => upstream.destroy());
  });
  inner.on("connect", (_req, socket) => socket.destroy());
  inner.on("clientError", (_error, socket) => socket.destroy());

  const intercept = (client, buffered, target, address) => {
    /* The ClientHello was already read to check SNI; TLSSocket takes buffered bytes first. */
    client.unshift(buffered);
    const socket = new tls.TLSSocket(client, {
      isServer: true,
      secureContext: issuer.contextFor(target.host),
      ALPNProtocols: ["http/1.1"],
    });
    const agent = new https.Agent({ keepAlive: true, maxSockets: 6 });
    const session = { socket, target, address, agent, requests: 0 };
    pendingClients.delete(client);
    sessions.set(socket, session);
    active.set(socket, target);
    /* CONNECT sockets allow half-open; until HTTP takes over, an ended handshake is over. */
    const early = () => socket.destroy();
    socket.once("end", early);
    socket.once("secure", () => {
      socket.off("end", early);
      inner.emit("connection", socket);
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      /* OpenSSL clients refuse an untrusted leaf inside the handshake, Node clients right after
         it; either way nothing was asked. Usually a tool with its own CA store (Java, rustls
         with bundled roots). */
      if (!session.requests && stillAllowed(target) && interceptable(target))
        denied(
          target.host,
          "the client closed the connection without a request; it may not trust the sandbox egress CA",
        );
      sessions.delete(socket);
      active.delete(socket);
      agent.destroy();
      client.destroy();
    });
    socket.setTimeout(300_000, () => socket.destroy());
  };

  server.on("connect", async (req, client, head) => {
    clients.add(client);
    client.once("close", () => clients.delete(client));
    client.on("error", () => {});
    let host = req.url ?? "unknown";
    let target;
    try {
      const url = new URL(`https://${req.url}`);
      host = url.hostname;
      if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
      target = allowedTarget(targets, host, Number(url.port || 443), "https:");
    } catch {}
    if (!target)
      return client.end(
        `HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n${denied(host, "destination is not allowed")}`,
      );
    let address;
    try {
      address = await addressFor(target);
    } catch (error) {
      return client.end(
        error.denied
          ? `HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n${denied(host, error.message)}`
          : `HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n${networkError(host, error.message)}`,
      );
    }
    if (!stillAllowed(target))
      return client.end(
        `HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n${denied(host, "destination allowance was revoked")}`,
      );
    pendingClients.set(client, target);
    client.once("close", () => pendingClients.delete(client));
    let upstream;
    if (!interceptable(target)) {
      try {
        upstream = await new Promise((resolve, reject) => {
          const connection = net.connect({ host: address, port: target.port });
          let connected = false;
          const timedOut = () => connection.destroy(new Error("connection timed out"));
          active.set(connection, target);
          tunnels.set(connection, target);
          connection.once("connect", () => {
            connected = true;
            connection.setTimeout(0);
            connection.off("timeout", timedOut);
            connection.off("error", reject);
            resolve(connection);
          });
          connection.once("error", reject);
          connection.setTimeout(options.connectTimeoutMs ?? 5000, timedOut);
          connection.on("close", () => {
            active.delete(connection);
            tunnels.delete(connection);
            if (!connected) reject(new Error("connection closed before connecting"));
          });
        });
      } catch (error) {
        if (!stillAllowed(target))
          return client.end(
            `HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n${denied(host, "destination allowance was revoked")}`,
          );
        return client.end(
          `HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n${networkError(host, connectionReason(target, error))}`,
        );
      }
    }
    if (client.destroyed) return upstream?.destroy();
    client.on("close", () => upstream?.destroy());
    if (upstream) {
      upstream.on("close", () => client.destroy());
      upstream.on("error", (error) => {
        if (!client.destroyed && !upstream.readableEnded && !["ECONNRESET", "EPIPE"].includes(error.code))
          networkError(host, connectionReason(target, error));
        client.destroy();
      });
    }
    /* A binding or policy can change while the upstream connects. */
    if (!stillAllowed(target) || (upstream && interceptable(target))) {
      upstream?.destroy();
      return client.end(
        `HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n${denied(host, "destination settings changed; retry the connection")}`,
      );
    }
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    let buffered = head;
    const timeout = setTimeout(() => client.destroy(), 15_000);
    const handshake = (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      const name = clientHelloServerName(buffered);
      if (name === undefined) return;
      clearTimeout(timeout);
      client.removeListener("data", handshake);
      if (name !== target.host) {
        denied(host, "TLS server name does not match the allowed destination");
        return client.destroy();
      }
      if (!stillAllowed(target)) {
        denied(host, "destination allowance was revoked");
        return client.destroy();
      }
      client.pause();
      if (interceptable(target)) return intercept(client, buffered, target, address);
      if (!upstream) return client.destroy();
      upstream.write(buffered);
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
      upstream.setTimeout(options.idleTimeoutMs ?? 300_000, () => upstream.destroy());
    };
    client.on("close", () => clearTimeout(timeout));
    client.on("data", handshake);
    if (head.length) handshake(Buffer.alloc(0));
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  return {
    server,
    /* Whether this proxy can decrypt bound hosts: it has a CA the workspace trusts. */
    get intercepting() {
      return Boolean(issuer);
    },
    caCert: issuer?.caCert ?? null,
    recordDirectDenial,
    recordPolicyFailure() {
      networkError(
        "egress policy",
        "Network policy update failed; organization defaults are active. Retry the update.",
      );
    },
    updatePolicy(policy) {
      const next = compilePolicy(policy);
      for (const [connection, target] of active) {
        const allowed = allowedTarget(next, target.host, target.port, target.protocol);
        if (!allowed || allowed.privateNetwork !== target.privateNetwork) connection.destroy();
      }
      targets = next;
    },
    /* Replaces the whole set. Intercepted connections to a host that lost its last binding
       close, and so do blind tunnels to a host that gained one, so the next request is checked. */
    setSecrets(list) {
      const { secrets: next, rejected } = partitionSecrets(list);
      const changed = (target) => anyBound(secrets, target.host) !== anyBound(next, target.host);
      for (const [socket, target] of pendingClients) if (changed(target)) socket.destroy();
      for (const [socket, session] of sessions)
        if (!interceptable(session.target, next) || changed(session.target)) socket.destroy();
      for (const [upstream, target] of tunnels) if (interceptable(target, next)) upstream.destroy();
      secrets = next;
      return { intercepting: Boolean(issuer), rejected };
    },
    events(after = 0) {
      return { events: events.filter((event) => event.seq > after), uses: uses.list(after), cursor, generation };
    },
    secretEvents(after = 0) {
      return { events: uses.list(after), cursor, generation };
    },
    close() {
      uses.flush();
      for (const connection of [...active.keys(), ...sessions.keys(), ...clients]) connection.destroy();
    },
  };
}
