import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCa, createIssuer, loadOrCreateCa } from "../agentd/egressca.mjs";
import { createEgressService } from "../agentd/egressadmin.mjs";
import { createEgressProxy, type EgressProxy } from "../agentd/egressproxy.mjs";
import {
  NEVER_BROKERED_HOSTS,
  compileSecrets,
  createScrubber,
  createUseLog,
  scrubPairs,
} from "../agentd/egresssecrets.mjs";

/* Fake values only: nothing here is a real credential. */
const VALUE = "sk_test_fake-stripe-value-0123456789";
const OTHER_VALUE = "ghp_fake_github_value_0123456789";
const PLACEHOLDER = "veltic_secret_stripe_aaaaaaaaaaaaaaaa";
const OTHER_PLACEHOLDER = "veltic_secret_github_bbbbbbbbbbbbbbbb";
const stripe = { id: "stripe", name: "STRIPE_KEY", placeholder: PLACEHOLDER, value: VALUE, hosts: ["api.bound.test"] };
const github = {
  id: "github",
  name: "GITHUB_TOKEN",
  placeholder: OTHER_PLACEHOLDER,
  value: OTHER_VALUE,
  hosts: ["other.bound.test"],
};
const upstreamCa = createCa();
const upstreamCerts = createIssuer(upstreamCa);
const proxyCa = createCa();
const lookup = async () => [{ address: "127.0.0.1", family: 4 }];

interface Seen {
  host: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
let seen: Seen[] = [];
const closers: Array<() => void> = [];
const listen = async <T extends http.Server>(server: T) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
};
const record = async (req: http.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const entry = {
    host: String(req.headers.host),
    url: req.url ?? "",
    headers: req.headers,
    body: Buffer.concat(chunks).toString(),
  };
  seen.push(entry);
  return entry;
};
const echo = async (req: http.IncomingMessage, res: http.ServerResponse) => {
  const entry = await record(req);
  if (req.url?.startsWith("/stream")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${entry.headers.authorization}\n\n`);
    return setTimeout(() => res.end(`data: ${VALUE.slice(0, 10)}`), 20);
  }
  res.writeHead(200, { "content-type": "application/json", "x-echo": String(entry.headers.authorization ?? "") });
  res.end(JSON.stringify({ authorization: entry.headers.authorization, url: entry.url, body: entry.body }));
};

let upstreamPort = 0;
let plainPort = 0;
let proxy: EgressProxy;
let proxyPort = 0;
const policy = () => ({
  allowedHosts: [],
  controlPlaneOrigins: [
    `https://api.bound.test:${upstreamPort}`,
    `https://other.bound.test:${upstreamPort}`,
    `https://free.test:${upstreamPort}`,
    `http://api.bound.test:${plainPort}`,
  ],
});
beforeEach(async () => {
  seen = [];
  const upstream = https.createServer(
    { SNICallback: (name, done) => done(null, upstreamCerts.contextFor(name)) },
    echo,
  );
  upstream.on("upgrade", async (req, socket: Socket) => {
    await record(req);
    socket.write("HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: websocket\r\n\r\n");
    socket.pipe(socket);
  });
  upstreamPort = await listen(upstream);
  plainPort = await listen(http.createServer(echo));
  proxy = createEgressProxy(policy(), { ca: proxyCa, upstreamCa: upstreamCa.cert, lookup });
  proxyPort = await listen(proxy.server);
  closers.push(() => proxy.close());
});
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});

const agent = (options: https.AgentOptions = {}) => {
  const created = new https.Agent({
    proxyEnv: { HTTPS_PROXY: `http://127.0.0.1:${proxyPort}` },
    ca: proxyCa.cert,
    ...options,
  });
  closers.push(() => created.destroy());
  return created;
};
interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  socket: Socket;
}
const send = (
  url: string,
  init: { agent?: http.Agent; method?: string; headers?: Record<string, string>; body?: string | Buffer[] } = {},
) =>
  new Promise<Reply>((resolve, reject) => {
    const client = url.startsWith("https:") ? https : http;
    const req = client.request(
      url,
      { agent: init.agent ?? agent(), method: init.method ?? "GET", headers: init.headers ?? {} },
      (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body, socket: req.socket! }));
      },
    );
    req.on("error", reject);
    if (Array.isArray(init.body)) for (const chunk of init.body) req.write(chunk);
    else if (init.body) req.write(init.body);
    req.end();
  });
const plainAgent = () => new http.Agent({ proxyEnv: { HTTP_PROXY: `http://127.0.0.1:${proxyPort}` } });
/* A raw TLS stream through CONNECT, for pipelining and hand-written requests. */
const tunnel = (host: string, ca = proxyCa.cert) =>
  new Promise<tls.TLSSocket>((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port: proxyPort,
      method: "CONNECT",
      path: `${host}:${upstreamPort}`,
    });
    req.on("connect", (res, raw: Socket) => {
      if (res.statusCode !== 200) return reject(new Error(`CONNECT ${res.statusCode}`));
      const socket = tls.connect({ socket: raw, servername: host, ca, ALPNProtocols: ["http/1.1"] });
      socket.once("secureConnect", () => resolve(socket));
      socket.once("error", (error) => {
        raw.destroy();
        reject(error);
      });
    });
    req.on("error", reject);
    req.end();
  });
const readAll = async (socket: tls.TLSSocket) => {
  let text = "";
  socket.setEncoding("utf8").on("data", (chunk) => (text += chunk));
  await once(socket, "close");
  return text;
};
const secretUses = () => proxy.secretEvents().events;

describe("brokered secrets over HTTPS", () => {
  it("substitutes a bound value into headers and the query, and scrubs it from the response", async () => {
    expect(proxy.setSecrets([stripe, github])).toEqual({ intercepting: true, rejected: [] });
    const reply = await send(`https://api.bound.test:${upstreamPort}/echo?key=${PLACEHOLDER}&x=1`, {
      headers: {
        authorization: `Bearer ${PLACEHOLDER}`,
        "x-api-key": PLACEHOLDER,
        "accept-encoding": "gzip, br",
        "proxy-authorization": "Basic private",
      },
    });
    expect(reply.status).toBe(200);
    const [upstream] = seen;
    expect(upstream?.headers.authorization).toBe(`Bearer ${VALUE}`);
    expect(upstream?.headers["x-api-key"]).toBe(VALUE);
    expect(upstream?.url).toBe(`/echo?key=${encodeURIComponent(VALUE)}&x=1`);
    expect(upstream?.headers["accept-encoding"]).toBe("identity");
    expect(upstream?.headers["proxy-authorization"]).toBeUndefined();
    expect(reply.headers["x-echo"]).toBe(`Bearer ${PLACEHOLDER}`);
    expect(reply.body).not.toContain(VALUE);
    expect(JSON.parse(reply.body)).toMatchObject({ authorization: `Bearer ${PLACEHOLDER}` });
    expect(secretUses()).toEqual([
      expect.objectContaining({ secretId: "stripe", host: "api.bound.test", outcome: "injected", count: 1 }),
    ]);
    expect(JSON.stringify(proxy.secretEvents())).not.toContain(VALUE);
  });

  it("substitutes inside Basic credentials and never into bodies", async () => {
    proxy.setSecrets([stripe]);
    const basic = Buffer.from(`user:${PLACEHOLDER}`).toString("base64");
    const reply = await send(`https://api.bound.test:${upstreamPort}/echo`, {
      method: "POST",
      headers: { authorization: `Basic ${basic}`, "content-type": "application/json" },
      body: JSON.stringify({ key: PLACEHOLDER }),
    });
    const sent = Buffer.from(`user:${VALUE}`).toString("base64");
    expect(seen[0]?.headers.authorization).toBe(`Basic ${sent}`);
    expect(seen[0]?.body).toBe(JSON.stringify({ key: PLACEHOLDER }));
    /* The echo of the credentials this request sent comes back as the ones the client wrote. */
    expect(reply.headers["x-echo"]).toBe(`Basic ${basic}`);
    expect(reply.body).not.toContain(sent);
  });

  it("substitutes bound webhook tokens in paths and scrubs the echoed URL", async () => {
    const value = "fake/webhook+token?part=two";
    proxy.setSecrets([{ ...stripe, value }]);
    const reply = await send(`https://api.bound.test:${upstreamPort}/hooks/${PLACEHOLDER}/send?key=${PLACEHOLDER}`);
    expect(reply.status).toBe(200);
    expect(seen[0]?.url).toBe(`/hooks/${encodeURIComponent(value)}/send?key=${encodeURIComponent(value)}`);
    expect(JSON.parse(reply.body).url).toBe(`/hooks/${PLACEHOLDER}/send?key=${PLACEHOLDER}`);
    expect(reply.body).not.toContain(value);
    expect(reply.body).not.toContain(encodeURIComponent(value));
    expect(secretUses()).toEqual([
      expect.objectContaining({ secretId: "stripe", host: "api.bound.test", outcome: "injected" }),
    ]);
  });

  it("brokers sandbox app calls to Fireworks while excluding official coding CLI hosts", async () => {
    const host = "api.fireworks.ai";
    const current = policy();
    proxy.updatePolicy({
      ...current,
      controlPlaneOrigins: [...current.controlPlaneOrigins, `https://${host}:${upstreamPort}`],
    });
    expect(proxy.setSecrets([{ ...stripe, hosts: [host] }])).toEqual({ intercepting: true, rejected: [] });
    const reply = await send(`https://${host}:${upstreamPort}/echo`, {
      headers: { authorization: `Bearer ${PLACEHOLDER}` },
    });
    expect(reply.status).toBe(200);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${VALUE}`);
    expect(reply.body).not.toContain(VALUE);
    expect(NEVER_BROKERED_HOSTS).not.toContain(host);
    expect(proxy.setSecrets([{ ...stripe, hosts: ["api.anthropic.com"] }]).rejected).toHaveLength(1);
  });

  it("scrubs values an API echoes percent-encoded or JSON-escaped", async () => {
    const awkward = 'sk_test/fake+value="quoted"\\end';
    proxy.setSecrets([{ ...stripe, value: awkward }]);
    const reply = await send(`https://api.bound.test:${upstreamPort}/echo?key=${PLACEHOLDER}`, {
      headers: { authorization: `Bearer ${PLACEHOLDER}` },
    });
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${awkward}`);
    expect(seen[0]?.url).toBe(`/echo?key=${encodeURIComponent(awkward)}`);
    expect(JSON.parse(reply.body)).toEqual({
      authorization: `Bearer ${PLACEHOLDER}`,
      url: `/echo?key=${PLACEHOLDER}`,
      body: "",
    });
  });

  it("blocks a placeholder sent to a host it isn't bound to, in headers, the URL or the body", async () => {
    proxy.setSecrets([stripe, github]);
    const base = `https://api.bound.test:${upstreamPort}`;
    const padded = (offset: number) => `${"x".repeat(offset)}${OTHER_PLACEHOLDER}`;
    const attempts = [
      send(`${base}/echo`, { headers: { authorization: `token ${OTHER_PLACEHOLDER}` } }),
      send(`${base}/echo/${OTHER_PLACEHOLDER}`),
      send(`${base}/echo?other=${OTHER_PLACEHOLDER}`),
      send(`${base}/echo`, { method: "POST", body: padded(60_000) }),
      send(`${base}/echo`, { method: "POST", body: [Buffer.from(padded(40_000)), Buffer.from("tail")] }),
    ];
    for (const reply of await Promise.all(attempts)) {
      expect(reply.status).toBe(403);
      expect(reply.body).toBe("blocked: GITHUB_TOKEN is not bound to api.bound.test\n");
    }
    expect(seen).toEqual([]);
    expect(secretUses()).toEqual([
      expect.objectContaining({
        secretId: "github",
        host: "api.bound.test",
        outcome: "blocked",
        reason: "secret is not bound to this host",
      }),
    ]);
    /* Past the inspected 64 KB the placeholder goes out as the inert text it is. */
    const late = await send(`${base}/echo`, { method: "POST", body: [Buffer.from(padded(70_000))] });
    expect(late.status).toBe(200);
    expect(seen[0]?.body.endsWith(OTHER_PLACEHOLDER)).toBe(true);
  });

  it("never substitutes over plain HTTP and blocks any placeholder there", async () => {
    proxy.setSecrets([stripe, github]);
    const url = `http://api.bound.test:${plainPort}/echo`;
    const plain = plainAgent();
    closers.push(() => plain.destroy());
    const header = await send(url, { agent: plain, headers: { authorization: `Bearer ${PLACEHOLDER}` } });
    expect(header).toMatchObject({ status: 403, body: "blocked: STRIPE_KEY is only sent over HTTPS\n" });
    const body = await send(url, { agent: plain, method: "POST", body: `{"k":"${OTHER_PLACEHOLDER}"}` });
    expect(body.status).toBe(403);
    const pathReply = await send(`${url}/${PLACEHOLDER}`, { agent: plain });
    expect(pathReply).toMatchObject({ status: 403, body: "blocked: STRIPE_KEY is only sent over HTTPS\n" });
    expect(seen).toEqual([]);
    const clean = await send(url, { agent: plain, headers: { authorization: "Bearer public" } });
    expect(clean.status).toBe(200);
    expect(seen[0]?.headers.authorization).toBe("Bearer public");
    expect(secretUses()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ secretId: "stripe", outcome: "blocked", reason: "secrets are only sent over HTTPS" }),
        expect.objectContaining({ secretId: "github", outcome: "blocked", reason: "secrets are only sent over HTTPS" }),
      ]),
    );
  });

  it("inspects unbound control-plane HTTPS and strips forged client IP headers", async () => {
    proxy.setSecrets([stripe, github]);
    const reply = await send(`https://free.test:${upstreamPort}/echo`, {
      headers: {
        authorization: "Bearer public-test",
        "x-forwarded-for": "198.51.100.9",
        forwarded: "for=198.51.100.9",
        "x-real-ip": "198.51.100.9",
      },
    });
    expect(reply.status).toBe(200);
    expect(seen[0]?.headers.authorization).toBe("Bearer public-test");
    for (const name of ["x-forwarded-for", "forwarded", "x-real-ip"]) expect(seen[0]?.headers[name]).toBeUndefined();
    expect(secretUses()).toEqual([]);
  });

  it("refuses the official coding tools' model and sign-in hosts, including through wildcards", () => {
    for (const host of [
      ...NEVER_BROKERED_HOSTS,
      "API.Anthropic.com.",
      "*.openai.com",
      "*.x.ai",
      "console.anthropic.com",
    ])
      expect(proxy.setSecrets([{ ...stripe, hosts: [host] }]).rejected, host).toEqual([
        { index: 0, id: "stripe", error: expect.stringMatching(/never intercepted/) },
      ]);
    expect(proxy.setSecrets([{ ...stripe, hosts: ["*.example.com", "api.stripe.com"] }]).rejected).toEqual([]);
  });

  it("leaves out only the invalid secrets of a set", async () => {
    const { rejected } = proxy.setSecrets([
      { ...github, value: `${OTHER_VALUE}\n` },
      stripe,
      { ...stripe, id: "copy" },
    ]);
    expect(rejected).toEqual([
      { index: 0, id: "github", error: "Secret 1 needs a value of 8 to 16384 printable ASCII characters" },
      { index: 2, id: "copy", error: "Secret 3 has a placeholder that overlaps another secret's" },
    ]);
    await send(`https://api.bound.test:${upstreamPort}/echo`, { headers: { authorization: `Bearer ${PLACEHOLDER}` } });
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${VALUE}`);
    expect(() => proxy.setSecrets("nope" as never)).toThrow("secrets must be an array");
  });

  it("validates the whole set without ever echoing a value", () => {
    const invalid = [
      [{ ...stripe, placeholder: "short" }],
      [stripe, { ...github, placeholder: PLACEHOLDER }],
      [stripe, { ...github, placeholder: `${PLACEHOLDER}x` }],
      [{ ...stripe, value: `${VALUE}\r\nx-injected: 1` }],
      [{ ...stripe, value: "tiny" }],
      [{ ...stripe, hosts: [] }],
      [{ ...stripe, hosts: ["127.0.0.1"] }],
      [{ ...stripe, hosts: ["*.com"] }],
      [{ ...stripe, hosts: ["https://api.stripe.com"] }],
      [stripe, { ...github, id: "stripe" }],
      [{ ...github, value: `${OTHER_VALUE}${PLACEHOLDER}` }, stripe],
    ];
    for (const set of invalid) {
      let message = "";
      try {
        compileSecrets(set);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, JSON.stringify(set.map((s) => s.id))).not.toBe("");
      expect(message).not.toContain(VALUE.slice(8));
      expect(message).not.toContain(OTHER_VALUE.slice(8));
    }
    expect(() => compileSecrets("nope")).toThrow("secrets must be an array");
  });

  it("closes intercepted connections that lose their binding and tunnels to newly bound hosts", async () => {
    proxy.setSecrets([stripe]);
    const keepAlive = agent({ keepAlive: true });
    const intercepted = await send(`https://api.bound.test:${upstreamPort}/echo`, { agent: keepAlive });
    expect(intercepted.status).toBe(200);
    const closed = once(intercepted.socket, "close");
    proxy.setSecrets([github]);
    await closed;

    const blind = agent({ keepAlive: true });
    const tunnelled = await send(`https://free.test:${upstreamPort}/echo`, { agent: blind });
    const tunnelClosed = once(tunnelled.socket, "close");
    proxy.setSecrets([github, { ...stripe, hosts: ["free.test"] }]);
    await tunnelClosed;

    const again = await send(`https://other.bound.test:${upstreamPort}/echo`, { agent: keepAlive });
    const revoked = once(again.socket, "close");
    proxy.updatePolicy({ allowedHosts: [], controlPlaneOrigins: [] });
    await revoked;
    expect(seen.map((entry) => entry.host)).toEqual([
      `api.bound.test:${upstreamPort}`,
      `free.test:${upstreamPort}`,
      `other.bound.test:${upstreamPort}`,
    ]);
  });

  it("closes a CONNECT whose binding is removed before its TLS handshake", async () => {
    proxy.setSecrets([stripe]);
    const raw = await new Promise<Socket>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: proxyPort,
        method: "CONNECT",
        path: `api.bound.test:${upstreamPort}`,
      });
      req.once("connect", (_res, socket) => resolve(socket));
      req.once("error", reject);
      req.end();
    });
    proxy.setSecrets([]);
    const socket = tls.connect({ socket: raw, servername: "api.bound.test", ca: proxyCa.cert });
    await expect(once(socket, "secureConnect")).rejects.toThrow(/disconnected|ECONNRESET/);
    expect(seen).toEqual([]);
  });

  it("decides a request whose body is still arriving with the set current when it is sent", async () => {
    proxy.setSecrets([stripe, github]);
    const rotated = "sk_test_fake-rotated-value-987654321";
    const reply = new Promise<number>((resolve, reject) => {
      const req = https.request(
        `https://api.bound.test:${upstreamPort}/echo`,
        { agent: agent(), method: "POST", headers: { authorization: `Bearer ${PLACEHOLDER}` } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.write("first part;");
      setTimeout(() => {
        proxy.setSecrets([{ ...stripe, value: rotated }, github]);
        req.end("second part");
      }, 50);
    });
    expect(await reply).toBe(200);
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${rotated}`);
    expect(seen[0]?.body).toBe("first part;second part");
  });

  it("serves keep-alive, chunked and fixed-length bodies and pipelined requests", async () => {
    proxy.setSecrets([stripe]);
    const keepAlive = agent({ keepAlive: true, maxSockets: 1 });
    const first = await send(`https://api.bound.test:${upstreamPort}/echo`, {
      agent: keepAlive,
      method: "POST",
      headers: { authorization: `Bearer ${PLACEHOLDER}` },
      body: [Buffer.from("chunk-one;"), Buffer.from("chunk-two")],
    });
    const second = await send(`https://api.bound.test:${upstreamPort}/echo`, {
      agent: keepAlive,
      method: "PUT",
      headers: { authorization: `Bearer ${PLACEHOLDER}`, "content-length": "5" },
      body: "fixed",
    });
    expect(second.socket).toBe(first.socket);
    expect(seen.map((entry) => [entry.headers.authorization, entry.body])).toEqual([
      [`Bearer ${VALUE}`, "chunk-one;chunk-two"],
      [`Bearer ${VALUE}`, "fixed"],
    ]);

    const socket = await tunnel("api.bound.test");
    const host = `api.bound.test:${upstreamPort}`;
    socket.write(
      `GET /echo?n=1 HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer ${PLACEHOLDER}\r\n\r\n` +
        `GET /echo?n=2 HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer ${PLACEHOLDER}\r\nConnection: close\r\n\r\n`,
    );
    const text = await readAll(socket);
    expect(text.match(/HTTP\/1\.1 200 OK/g)).toHaveLength(2);
    expect(text.indexOf('"url":"/echo?n=1"')).toBeLessThan(text.indexOf('"url":"/echo?n=2"'));
    expect(seen.slice(2).map((entry) => entry.headers.authorization)).toEqual([`Bearer ${VALUE}`, `Bearer ${VALUE}`]);
    expect(text).not.toContain(VALUE);
  });

  it("streams event bodies without holding back complete events, scrubbing values on the way", async () => {
    proxy.setSecrets([stripe]);
    const reply = await send(`https://api.bound.test:${upstreamPort}/stream`, {
      headers: { authorization: `Bearer ${PLACEHOLDER}` },
    });
    expect(reply.body).toBe(`data: Bearer ${PLACEHOLDER}\n\ndata: ${VALUE.slice(0, 10)}`);
  });

  it("passes WebSocket upgrades through after substituting the handshake", async () => {
    proxy.setSecrets([stripe]);
    const socket = await tunnel("api.bound.test");
    socket.write(
      `GET /socket HTTP/1.1\r\nHost: api.bound.test:${upstreamPort}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        `Authorization: Bearer ${PLACEHOLDER}\r\n\r\n`,
    );
    let text = "";
    socket.setEncoding("utf8").on("data", (chunk) => (text += chunk));
    while (!text.includes("\r\n\r\n")) await once(socket, "data");
    expect(text).toContain("101 Switching Protocols");
    socket.write("ping-frame");
    while (!text.includes("ping-frame")) await once(socket, "data");
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${VALUE}`);
    socket.destroy();
  });

  it("refuses a Host header that names another site, so a CDN can't route a value elsewhere", async () => {
    proxy.setSecrets([stripe]);
    const socket = await tunnel("api.bound.test");
    socket.write(`GET /echo HTTP/1.1\r\nHost: evil.test\r\nAuthorization: Bearer ${PLACEHOLDER}\r\n\r\n`);
    expect(await readAll(socket)).toContain("403 Forbidden");
    expect(seen).toEqual([]);
    expect(proxy.events().events).toEqual([
      expect.objectContaining({ host: "api.bound.test", reason: "HTTP Host does not match the TLS destination" }),
    ]);
  });

  it("reports a client that doesn't trust the sandbox CA", async () => {
    proxy.setSecrets([stripe]);
    await expect(tunnel("api.bound.test", upstreamCa.cert)).rejects.toThrow("unable to verify");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(proxy.events().events).toEqual([
      expect.objectContaining({
        reason: "the client closed the connection without a request; it may not trust the sandbox egress CA",
      }),
    ]);
  });

  it("without a CA it brokers nothing and says so", async () => {
    const plain = createEgressProxy(policy(), { lookup });
    expect(plain.setSecrets([stripe])).toEqual({ intercepting: false, rejected: [] });
    expect(plain.intercepting).toBe(false);
    plain.close();
  });
});

describe("secret use events and scrubbing", () => {
  it("folds a chatty client's uses into bounded events", async () => {
    const log = createUseLog({ windowMs: 30 });
    for (let i = 0; i < 100; i++) log.record("stripe", "api.bound.test", "injected");
    expect(log.list()).toEqual([expect.objectContaining({ seq: 1, count: 1 })]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(log.list(1)).toEqual([expect.objectContaining({ seq: 2, count: 99, outcome: "injected" })]);
    for (let i = 0; i < 1500; i++)
      log.record(`secret-${i}`, "api.bound.test", "blocked", "secret is not bound to this host");
    log.flush();
    expect(log.list()).toHaveLength(1000);
    expect(log.list().at(-1)?.seq).toBe(1502);
  });

  it("shares one cursor and generation with denial events, across restarts", async () => {
    proxy.setSecrets([stripe]);
    proxy.recordDirectDenial({ protocol: "UDP", port: 53 });
    const plain = plainAgent();
    closers.push(() => plain.destroy());
    await send(`http://api.bound.test:${plainPort}/echo`, { agent: plain, headers: { "x-key": PLACEHOLDER } });
    const all = proxy.events();
    expect(all).toMatchObject({
      cursor: 2,
      events: [{ seq: 1, host: "direct UDP 53" }],
      uses: [{ seq: 2, secretId: "stripe", outcome: "blocked" }],
    });
    expect(proxy.events(1)).toMatchObject({ events: [], uses: [{ seq: 2 }] });
    expect(proxy.secretEvents()).toEqual({ events: all.uses, cursor: 2, generation: all.generation });
    const resumed = createEgressProxy(policy(), { previous: all, lookup });
    expect(resumed.events()).toEqual(all);
    resumed.close();
  });

  it("scrubs values split across chunks and stops after its limit", () => {
    const [secret] = compileSecrets([stripe]);
    const scrubber = createScrubber(scrubPairs([secret!]), 200);
    const input = `{"a":"${VALUE}","b":"${VALUE}"}`;
    const pieces = [input.slice(0, 12), input.slice(12, 20), input.slice(20)];
    const scrubbed = Buffer.concat([...pieces.map((piece) => scrubber.push(Buffer.from(piece))), scrubber.end()]);
    expect(scrubbed.toString()).toBe(`{"a":"${PLACEHOLDER}","b":"${PLACEHOLDER}"}`);
    expect(scrubber.push(Buffer.from("data: done\n\n")).toString()).toBe("data: done\n\n");
    const late = createScrubber(scrubPairs([secret!]), 10);
    expect(late.push(Buffer.from("0123456789")).toString()).toBe("0123456789");
    expect(late.push(Buffer.from(VALUE)).toString()).toBe(VALUE);
  });
});

describe("the egress certificate authority", () => {
  it("issues short-lived leaves for one host that verify against a persistent CA", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "veltic-egress-ca-"));
    try {
      const ca = loadOrCreateCa(directory);
      expect(loadOrCreateCa(directory)).toEqual(ca);
      expect((await stat(directory)).mode & 0o777).toBe(0o700);
      expect((await stat(path.join(directory, "ca-key.pem"))).mode & 0o777).toBe(0o600);
      const root = new X509Certificate(ca.cert);
      expect(root.ca).toBe(true);
      const leaf = new X509Certificate(createIssuer(ca).certFor("api.bound.test"));
      expect(leaf.ca).toBe(false);
      expect(leaf.verify(root.publicKey)).toBe(true);
      expect(leaf.subjectAltName).toBe("DNS:api.bound.test");
      expect(leaf.checkHost("other.bound.test")).toBeUndefined();
      expect(Date.parse(leaf.validTo) - Date.now()).toBeLessThanOrEqual(2 * 86_400_000);
      await writeFile(path.join(directory, "ca.pem"), "corrupt");
      expect(loadOrCreateCa(directory).cert).not.toBe(ca.cert);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("the egress admin service", () => {
  const files = async (directory: string): Promise<string[]> =>
    (await readdir(directory, { withFileTypes: true, recursive: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));
  const call = async (port: number, route: string, body: unknown, token: string | null = "admin-token") => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: "POST",
      headers: token ? { "x-veltic-egress-token": token } : {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  };

  it("holds values in memory only and never writes or echoes them", async () => {
    const stateDir = await mkdtemp(path.join(tmpdir(), "veltic-egress-state-"));
    try {
      const service = createEgressService({
        stateDir,
        adminToken: "admin-token",
        initialPolicy: policy(),
        ca: loadOrCreateCa(stateDir),
        agentd: { host: "127.0.0.1", port: 1 },
        upstreamCa: upstreamCa.cert,
        lookup,
      });
      closers.push(() => service.proxy.close());
      const admin = await listen(service.admin);
      proxyPort = await listen(service.proxy.server);
      expect((await call(admin, "/egress/secrets", { secrets: [stripe] }, null)).status).toBe(403);
      const tooLarge = await call(admin, "/egress/secrets", { secrets: [stripe], pad: "x".repeat(70_000) });
      expect(tooLarge.status).toBe(413);
      const broken = await call(admin, "/egress/secrets", `{"secrets":[{"value":"${VALUE}"`);
      expect(broken).toEqual({ status: 400, text: JSON.stringify({ error: "Egress requests must be JSON" }) });
      const invalid = await call(admin, "/egress/secrets", { secrets: [{ ...stripe, value: `${VALUE}\n` }] });
      expect(invalid.status).toBe(200);
      expect(JSON.parse(invalid.text).rejected).toEqual([expect.objectContaining({ id: "stripe" })]);
      expect(invalid.text).not.toContain(VALUE);
      expect((await call(admin, "/egress/secrets", { secrets: "all" })).status).toBe(400);
      expect(await call(admin, "/egress/secrets", { secrets: [stripe, github] })).toEqual({
        status: 200,
        text: JSON.stringify({ ok: true, intercepting: true, rejected: [] }),
      });
      const ca = await fetch(`http://127.0.0.1:${admin}/egress/ca`, {
        headers: { "x-veltic-egress-token": "admin-token" },
      });
      expect((await ca.json()) as unknown).toEqual({ pem: service.proxy.caCert, intercepting: true });

      const trusted = agent({ ca: service.proxy.caCert! });
      const bound = `https://api.bound.test:${upstreamPort}/echo`;
      await send(bound, { agent: trusted, headers: { authorization: `Bearer ${PLACEHOLDER}` } });
      await send(bound, { agent: trusted, headers: { authorization: OTHER_PLACEHOLDER } });
      await send(`https://free.test:${upstreamPort}/echo`, { agent: trusted });
      expect(seen[0]?.headers.authorization).toBe(`Bearer ${VALUE}`);
      const uses = await call(admin, "/egress/secret-events", { after: 0 });
      expect(JSON.parse((await call(admin, "/egress/events", { after: 0 })).text).uses).toEqual(
        JSON.parse(uses.text).events,
      );
      expect(JSON.parse(uses.text).events).toEqual([
        expect.objectContaining({ secretId: "stripe", outcome: "injected" }),
        expect.objectContaining({ secretId: "github", outcome: "blocked" }),
      ]);
      expect(uses.text).not.toContain(VALUE);

      const written = await files(stateDir);
      expect(written.map((file) => path.basename(file)).sort()).toEqual(["ca-key.pem", "ca.pem", "events.json"]);
      for (const file of written) {
        const content = await readFile(file, "utf8");
        expect(content, file).not.toContain(VALUE);
        expect(content, file).not.toContain(OTHER_VALUE);
      }
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("answers for sandboxes whose workspace can't trust a CA", async () => {
    const stateDir = await mkdtemp(path.join(tmpdir(), "veltic-egress-state-"));
    try {
      const service = createEgressService({
        stateDir,
        adminToken: "admin-token",
        agentd: { host: "127.0.0.1", port: 1 },
      });
      const admin = await listen(service.admin);
      expect(await call(admin, "/egress/secrets", { secrets: [stripe] })).toEqual({
        status: 200,
        text: JSON.stringify({ ok: true, intercepting: false, rejected: [] }),
      });
      expect((await call(admin, "/egress/ca", {})).status).toBe(404);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});

describe("never-brokered hosts", () => {
  it("match the list the secrets store enforces", async () => {
    const { NEVER_BROKERED_HOSTS: store } = await import("@veltic/shared");
    const { NEVER_BROKERED_HOSTS: proxyHosts } = await import("../agentd/egresssecrets.mjs");
    expect([...proxyHosts].sort()).toEqual([...store].sort());
  });
});
