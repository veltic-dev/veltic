import { timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { createEgressProxy } from "./egressproxy.mjs";
import { compilePolicy, organizationDefaults } from "./egressrules.mjs";

/* The root-owned side of a sandbox's egress: the proxy, its persisted policy and event buffers,
   and the administrative server the control plane calls with its separate egress token. Every
   other request on that server goes on to agentd. Brokered secret values are held only by the
   proxy in memory; nothing here writes them anywhere. */
const LIMITS = { "/egress/secrets": 65_536 };
const DEFAULT_LIMIT = 32_768;

const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined);
const persist = (path, data) => {
  writeFileSync(`${path}.tmp`, JSON.stringify(data), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
};
const reply = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
class TooLarge extends Error {}
const readBody = async (req, limit) => {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new TooLarge("Egress request is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};

export function createEgressService({ stateDir, adminToken, initialPolicy = {}, ca = null, agentd, ...proxyOptions }) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
  const policyPath = `${stateDir}/policy.json`;
  const eventsPath = `${stateDir}/events.json`;
  let defaults = organizationDefaults(initialPolicy);
  let storedPolicy;
  try {
    storedPolicy = readJson(policyPath) ?? initialPolicy;
    compilePolicy(storedPolicy);
    defaults = organizationDefaults(storedPolicy);
  } catch {
    storedPolicy = defaults;
    persist(policyPath, defaults);
  }
  const proxy = createEgressProxy(storedPolicy, {
    ...proxyOptions,
    ca,
    previous: readJson(eventsPath),
    onDenied: () => persist(eventsPath, proxy.events()),
    onNetworkError: () => persist(eventsPath, proxy.events()),
    onSecretUse: () => persist(eventsPath, proxy.events()),
  });
  const requireControlPlaneCa = (policy) => {
    if (
      !ca &&
      [...compilePolicy(policy).values()].some((target) => target.privateNetwork && target.protocol === "https:")
    )
      throw new Error("Control-plane HTTPS requires the sandbox egress certificate authority");
  };
  requireControlPlaneCa(storedPolicy);
  const authorized = (req) => {
    const given = Buffer.from(String(req.headers["x-veltic-egress-token"] ?? ""));
    const wanted = Buffer.from(adminToken);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  };
  const resetPolicy = () => {
    proxy.updatePolicy(defaults);
    persist(policyPath, defaults);
    proxy.recordPolicyFailure();
  };
  const route = async (path, req, res) => {
    if (!authorized(req)) {
      res.writeHead(403);
      return res.end("Forbidden");
    }
    /* The CA's public certificate, for the driver to install in the workspace. */
    if (path === "/egress/ca" && (req.method === "GET" || req.method === "POST")) {
      req.resume();
      if (!proxy.caCert) return reply(res, 404, { error: "This egress proxy has no certificate authority" });
      return reply(res, 200, { pem: proxy.caCert, intercepting: proxy.intercepting });
    }
    if (req.method !== "POST") {
      res.writeHead(405);
      return res.end();
    }
    let input;
    try {
      const text = await readBody(req, LIMITS[path] ?? DEFAULT_LIMIT);
      input = JSON.parse(text || "{}");
    } catch (error) {
      if (path === "/egress/policy") resetPolicy();
      /* JSON errors quote their input, which may hold secret values. */
      if (error instanceof TooLarge) return reply(res, 413, { error: error.message });
      return reply(res, 400, { error: "Egress requests must be JSON" });
    }
    try {
      if (path === "/egress/policy") {
        requireControlPlaneCa(input);
        defaults = organizationDefaults(input);
        compilePolicy(input);
        persist(policyPath, input);
        proxy.updatePolicy(input);
        return reply(res, 200, { ok: true });
      }
      if (path === "/egress/events") return reply(res, 200, proxy.events(Number(input.after) || 0));
      if (path === "/egress/secrets") return reply(res, 200, { ok: true, ...proxy.setSecrets(input.secrets) });
      if (path === "/egress/secret-events") return reply(res, 200, proxy.secretEvents(Number(input.after) || 0));
      res.writeHead(404);
      return res.end();
    } catch (error) {
      if (path === "/egress/policy") resetPolicy();
      return reply(res, 400, { error: error.message });
    }
  };
  const admin = http.createServer(async (req, res) => {
    const path = req.url?.split("?")[0];
    if (path?.startsWith("/egress/")) return route(path, req, res);
    const headers = { ...req.headers };
    delete headers["x-veltic-egress-token"];
    const upstream = http.request(
      { hostname: agentd.host, port: agentd.port, method: req.method, path: req.url, headers },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end("agentd unavailable");
    });
    req.on("aborted", () => upstream.destroy());
    req.pipe(upstream);
  });
  admin.on("upgrade", (req, socket, head) => {
    delete req.headers["x-veltic-egress-token"];
    const upstream = net.connect({ host: agentd.host, port: agentd.port }, () => {
      upstream.write(
        `${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers)
          .map(([key, value]) => `${key}: ${value}`)
          .join("\r\n")}\r\n\r\n`,
      );
      upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
  });
  admin.requestTimeout = 0;
  return { proxy, admin };
}
