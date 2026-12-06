import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedTarget, compilePolicy, nftRules, normalizeHost, publicAddress } from "./egress.ts";
import { clientHelloServerName, createDnsCache, createEgressProxy, type DnsOptions } from "../agentd/egressproxy.mjs";
import { createFirewallCollector } from "../agentd/egressrules.mjs";
import { createEgressService } from "../agentd/egressadmin.mjs";
import { browse, browserBaseUrl, browserProxyArgs } from "../agentd/browser.mjs";

type Resolve = NonNullable<DnsOptions["resolve4"]>;

describe("sandbox egress rules", () => {
  it("permits exact registries, provider hosts and scoped origin ports", () => {
    const rules = compilePolicy({
      allowedHosts: ["API.Stripe.com"],
      controlPlaneOrigins: ["http://192.168.1.10:8787"],
    });
    expect(allowedTarget(rules, "registry.npmjs.org", 443, "https:")).toMatchObject({ privateNetwork: false });
    expect(allowedTarget(rules, "api.openai.com", 443, "https:")).not.toBeNull();
    expect(allowedTarget(rules, "api.stripe.com", 443, "https:")).not.toBeNull();
    expect(allowedTarget(rules, "api.stripe.com.attacker.test", 443, "https:")).toBeNull();
    expect(allowedTarget(rules, "api.stripe.com", 444, "https:")).toBeNull();
    expect(allowedTarget(rules, "192.168.1.10", 8787, "http:")).toMatchObject({ privateNetwork: true });
    expect(allowedTarget(rules, "192.168.1.10", 8788, "http:")).toBeNull();
    expect(allowedTarget(rules, "api.github.com", 443, "https:")).toBeNull();
    expect(allowedTarget(rules, "github.com", 443, "https:")).not.toBeNull();
    expect(allowedTarget(rules, "1.1.1.1", 443, "https:")).toBeNull();
  });

  it.each([
    "github.com",
    "codeload.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "nodejs.org",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "dl.google.com",
    "maven.google.com",
    "repo.maven.apache.org",
    "services.gradle.org",
    "plugins.gradle.org",
  ])("allows build downloads from %s without allowing suffix lookalikes", (host) => {
    const rules = compilePolicy();
    expect(allowedTarget(rules, host, 443, "https:")).toMatchObject({ privateNetwork: false });
    expect(allowedTarget(rules, `${host}.attacker.test`, 443, "https:")).toBeNull();
  });

  it("rejects wildcards, URLs, raw addresses and invalid origin scope", () => {
    for (const host of [
      "*.example.com",
      "https://example.com",
      "example.com:443",
      "1.1.1.1",
      "::1",
      "localhost",
      "bad_host.example",
    ])
      expect(() => normalizeHost(host)).toThrow("Egress allowances must be exact DNS hostnames");
    expect(normalizeHost("API.Example.com.")).toBe("api.example.com");
    for (const origin of ["https://user:secret@example.com", "https://example.com/path", "ftp://example.com"])
      expect(() => compilePolicy({ controlPlaneOrigins: [origin] })).toThrow(
        "Control-plane allowances must be HTTP origins",
      );
  });

  it.each(["api.meta.ai", "auth.meta.com", "lookaside.facebook.com"])(
    "allows Muse's exact provider and bootstrap host %s",
    (host) => {
      const rules = compilePolicy();
      expect(allowedTarget(rules, host, 443, "https:")).toMatchObject({ privateNetwork: false });
      expect(allowedTarget(rules, `${host}.attacker.test`, 443, "https:")).toBeNull();
    },
  );

  it("rejects private addresses and maps DNS only to pinned public addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.1",
      "169.254.169.254",
      "100.100.1.1",
      "172.18.0.1",
      "192.168.1.1",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "2001:db8::1",
    ])
      expect(publicAddress(ip), ip).toBe(false);
    expect(publicAddress("1.1.1.1")).toBe(true);
    for (const ip of ["192.0.2.1", "198.51.100.1", "203.0.113.1", "192.88.99.1"])
      expect(publicAddress(ip), ip).toBe(false);
    expect(publicAddress("2606:4700:4700::1111")).toBe(true);
  });

  it("covers IPv4 and IPv6, DNS, host services and capability boundaries", () => {
    const docker = nftRules(1000, "172.20.0.2");
    expect(docker).toContain("table inet veltic_egress");
    expect(docker).toContain("policy drop");
    expect(docker).toContain("priority -150");
    expect(docker).toContain("ip daddr 172.20.0.2 tcp dport 18080 accept");
    expect(docker).not.toContain("meta skuid 0 accept");
    expect(docker.indexOf("udp dport 53")).toBeLessThan(docker.indexOf('oifname "lo" accept'));
    expect(docker).toContain("ct state established,related accept");
    expect(nftRules()).toContain("meta skuid 0 accept");
    expect(() => nftRules(0)).toThrow("unprivileged workspace UID");
    expect(() => nftRules(1000, "not-an-ip")).toThrow("IPv4 address");
  });

  it("allows only scoped link housekeeping and retains Fly resolver neighbour discovery", () => {
    const scoped = [
      "ip6 daddr { ff02::/16, fe80::/10 } ip6 hoplimit 255 icmpv6 type { nd-router-solicit, nd-router-advert, nd-neighbor-solicit, nd-neighbor-advert } accept",
      "ip6 daddr { ff02::/16, fe80::/10 } ip6 hoplimit 1 icmpv6 type { 130, 131, 132, 143 } accept",
      "ip daddr 224.0.0.0/24 ip ttl 1 ip protocol igmp accept",
    ];
    for (const rules of [nftRules(), nftRules(1000, "172.20.0.2")]) {
      for (const rule of scoped) {
        expect(rules).toContain(rule);
        expect(rules.indexOf(rule)).toBeLessThan(rules.indexOf("meta skuid 1000"));
      }
      expect(rules).not.toContain("udp dport 5353 accept");
      expect(rules).toContain("goto denied");
    }
    expect(nftRules()).toContain("ip6 hoplimit 255 icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert } accept");
  });
});

const servers: Array<http.Server | net.Server> = [];
const listen = async (server: http.Server | net.Server) => {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
};
const request = (port: number, target: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: target, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 500, body }));
    });
    req.on("error", reject);
    req.end();
  });
const connect = (port: number, target: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "CONNECT", path: target });
    req.once("connect", (res, socket, head) => {
      socket.on("error", () => undefined);
      socket.destroy();
      resolve({ status: res.statusCode ?? 0, body: head.toString() });
    });
    req.on("error", reject);
    req.end();
  });
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    if ("closeAllConnections" in server) server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("refuses control-plane HTTPS without a CA instead of forwarding uninspected client IP headers", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "veltic-control-ca-"));
  try {
    expect(() =>
      createEgressService({
        stateDir,
        adminToken: "fake-admin",
        initialPolicy: {
          controlPlaneOrigins: ["https://control.example"],
        },
        agentd: { host: "127.0.0.1", port: 1 },
      }),
    ).toThrow("Control-plane HTTPS requires");
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

it.each(["wildcard", "oversized", "invalid JSON", "oversized body"])(
  "replaces a rejected %s policy with organization defaults and a visible notice",
  async (kind) => {
    const stateDir = await mkdtemp(join(tmpdir(), "veltic-policy-test-"));
    const origin = "http://127.0.0.1:12345";
    const service = createEgressService({
      stateDir,
      adminToken: "test-egress-token",
      initialPolicy: {
        allowedHosts: ["organization.example", "stale-workspace.example"],
        organizationAllowedHosts: ["organization.example"],
        controlPlaneOrigins: [origin],
      },
      agentd: { host: "127.0.0.1", port: 1 },
    });
    try {
      const adminPort = await listen(service.admin);
      const proxyPort = await listen(service.proxy.server);
      const payload = {
        allowedHosts:
          kind === "wildcard" ? ["*.supabase.co"] : Array.from({ length: 257 }, (_, i) => `host${i}.example`),
        organizationAllowedHosts: ["organization.example"],
        controlPlaneOrigins: [origin],
      };
      const response = await fetch(`http://127.0.0.1:${adminPort}/egress/policy`, {
        method: "POST",
        headers: { "x-veltic-egress-token": "test-egress-token" },
        body: kind === "invalid JSON" ? "{" : kind === "oversized body" ? "x".repeat(40_000) : JSON.stringify(payload),
      });
      expect(response.status).toBe(kind === "oversized body" ? 413 : 400);
      await response.text();
      const saved = JSON.parse(await readFile(join(stateDir, "policy.json"), "utf8"));
      expect(saved).toEqual({
        allowedHosts: ["organization.example"],
        organizationAllowedHosts: ["organization.example"],
        controlPlaneOrigins: [origin],
      });
      expect(allowedTarget(compilePolicy(saved), "organization.example", 443, "https:")).not.toBeNull();
      expect((await request(proxyPort, "http://stale-workspace.example/")).status).toBe(403);
      expect(service.proxy.events().events).toContainEqual(
        expect.objectContaining({
          kind: "network-error",
          reason: "Network policy update failed; organization defaults are active. Retry the update.",
        }),
      );
    } finally {
      service.proxy.close();
      await rm(stateDir, { recursive: true, force: true });
    }
  },
);

it("forwards only configured control origins, pins Host and strips private headers", async () => {
  let seen: http.IncomingHttpHeaders = {};
  const upstreamPort = await listen(
    http.createServer((req, res) => {
      seen = req.headers;
      res.end("allowed");
    }),
  );
  const origin = `http://127.0.0.1:${upstreamPort}`;
  const proxy = createEgressProxy({ controlPlaneOrigins: [origin] });
  const proxyPort = await listen(proxy.server);
  expect(
    await request(proxyPort, `${origin}/package`, {
      host: "attacker.test",
      "x-veltic-egress-token": "private",
      "proxy-authorization": "secret",
      "x-forwarded-for": "198.51.100.9",
      "x-forwarded-host": "attacker.test",
      forwarded: "for=198.51.100.9",
      "x-real-ip": "198.51.100.9",
    }),
  ).toEqual({ status: 200, body: "allowed" });
  expect(seen.host).toBe(`127.0.0.1:${upstreamPort}`);
  expect(seen["x-veltic-egress-token"]).toBeUndefined();
  expect(seen["proxy-authorization"]).toBeUndefined();
  for (const name of ["x-forwarded-for", "x-forwarded-host", "forwarded", "x-real-ip"])
    expect(seen[name]).toBeUndefined();
  expect(await request(proxyPort, "http://example.com/")).toEqual({ status: 403, body: "blocked: example.com\n" });
  expect(proxy.events()).toMatchObject({ cursor: 1, events: [{ seq: 1, host: "example.com" }] });
  expect(proxy.events(1).events).toEqual([]);
  expect(proxy.events().generation).toBeTruthy();
});

it("rejects DNS rebinding, including a mixed private and public DNS answer", async () => {
  const resolve4 = vi.fn<Resolve>(async () => [{ address: "1.1.1.1", ttl: 300 }]);
  const resolve6 = vi.fn<Resolve>(async () => [{ address: "::1", ttl: 300 }]);
  const proxy = createEgressProxy(
    { allowedHosts: ["rebound.example"] },
    {
      resolve4,
      resolve6,
    },
  );
  const port = await listen(proxy.server);
  expect((await request(port, "http://rebound.example/")).status).toBe(403);
  expect((await connect(port, "rebound.example:443")).status).toBe(403);
  expect(resolve4).toHaveBeenCalledOnce();
  expect(resolve6).toHaveBeenCalledOnce();
  expect(proxy.events().events[0]?.reason).toContain("private");
});

it("uses Docker's hosts alias only with the declared private control-plane origin", async () => {
  const upstreamPort = await listen(http.createServer((_req, res) => res.end("control plane")));
  const host = "host.docker.internal";
  const origin = `http://${host}:${upstreamPort}`;
  const resolve4 = vi.fn<Resolve>(async () => []);
  const resolve6 = vi.fn<Resolve>(async () => []);
  const proxy = createEgressProxy(
    { allowedHosts: [host], controlPlaneOrigins: [origin] },
    { hostsText: `127.0.0.1 ${host}\n::1 ${host}\n`, resolve4, resolve6 },
  );
  const port = await listen(proxy.server);
  expect(await request(port, `${origin}/gateway`)).toEqual({ status: 200, body: "control plane" });
  expect((await request(port, `http://${host}/`)).status).toBe(403);
  expect((await connect(port, `${host}:443`)).status).toBe(403);
  expect(resolve4).not.toHaveBeenCalled();
  expect(resolve6).not.toHaveBeenCalled();
  expect(proxy.events().events).toEqual([
    expect.objectContaining({ host, reason: "Destination resolved to a private or reserved address" }),
    expect.objectContaining({ host, reason: "Destination resolved to a private or reserved address" }),
  ]);
});

it("shares one DNS lookup across 200 simultaneous allowed CONNECTs", async () => {
  const upstreamPort = await listen(http.createServer());
  const lookup = vi.fn<NonNullable<DnsOptions["lookup"]>>(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    return [{ address: "127.0.0.1", family: 4 }];
  });
  const proxy = createEgressProxy({ controlPlaneOrigins: [`https://bulk.example:${upstreamPort}`] }, { lookup });
  const port = await listen(proxy.server);
  const replies = await Promise.all(Array.from({ length: 200 }, () => connect(port, `bulk.example:${upstreamPort}`)));
  expect(replies.every((reply) => reply.status === 200)).toBe(true);
  expect(lookup).toHaveBeenCalledExactlyOnceWith("bulk.example", { all: true });
  expect(proxy.events().events).toEqual([]);
  proxy.close();
});

it("reports allowed-host DNS failures as 502 network errors and retries the next lookup", async () => {
  const onDenied = vi.fn<() => void>();
  const onNetworkError = vi.fn<() => void>();
  const resolve4 = vi.fn<Resolve>(async () => {
    throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  });
  const resolve6 = vi.fn<Resolve>(async () => {
    throw Object.assign(new Error("no record"), { code: "ENODATA" });
  });
  const proxy = createEgressProxy({}, { resolve4, resolve6, onDenied, onNetworkError });
  const port = await listen(proxy.server);
  const reason = "DNS lookup for registry.npmjs.org failed: ENOTFOUND\n";
  expect(await connect(port, "registry.npmjs.org:443")).toEqual({ status: 502, body: reason });
  expect(await request(port, "http://registry.npmjs.org/")).toEqual({ status: 502, body: reason });
  expect(resolve4).toHaveBeenCalledTimes(2);
  expect(resolve6).toHaveBeenCalledTimes(2);
  expect(onDenied).not.toHaveBeenCalled();
  expect(onNetworkError).toHaveBeenCalledTimes(2);
  expect(proxy.events().events).toEqual([
    expect.objectContaining({ host: "registry.npmjs.org", kind: "network-error", reason: reason.trim(), count: 1 }),
    expect.objectContaining({ host: "registry.npmjs.org", kind: "network-error", reason: reason.trim(), count: 1 }),
  ]);
});

it("reports the host and DNS timeout without suggesting a host allowance", async () => {
  const pending = () => new Promise<Array<{ address: string; ttl: number }>>(() => undefined);
  const proxy = createEgressProxy({}, { resolve4: pending, resolve6: pending, dnsTimeoutMs: 20 });
  const port = await listen(proxy.server);
  expect(await connect(port, "registry.npmjs.org:443")).toEqual({
    status: 502,
    body: "DNS lookup for registry.npmjs.org timed out\n",
  });
  expect(proxy.events().events).toEqual([
    expect.objectContaining({ kind: "network-error", reason: "DNS lookup for registry.npmjs.org timed out" }),
  ]);
});

it("returns 502 and records a network error when an allowed CONNECT cannot connect", async () => {
  const stopped = http.createServer();
  const port = await listen(stopped);
  await new Promise<void>((resolve) => stopped.close(() => resolve()));
  const proxy = createEgressProxy({ controlPlaneOrigins: [`https://127.0.0.1:${port}`] });
  const proxyPort = await listen(proxy.server);
  expect(await connect(proxyPort, `127.0.0.1:${port}`)).toEqual({
    status: 502,
    body: `Connection to 127.0.0.1:${port} failed: ECONNREFUSED\n`,
  });
  expect(proxy.events().events[0]).toMatchObject({ kind: "network-error" });
});

it("preserves accurate denial counts during bursts", async () => {
  const proxy = createEgressProxy();
  const port = await listen(proxy.server);
  await Promise.all(Array.from({ length: 20 }, () => request(port, "http://denied.example/")));
  expect(proxy.events().events.reduce((count, event) => count + (event.count ?? 1), 0)).toBe(20);
});

describe("egress DNS cache", () => {
  it("loads every hosts-file address and alias without calling DNS", async () => {
    const resolve4 = vi.fn<Resolve>(async () => []);
    const resolve6 = vi.fn<Resolve>(async () => []);
    const lookup = createDnsCache({
      hostsText:
        "# Docker aliases\n127.0.0.1 host.docker.internal ALIAS.EXAMPLE. # gateway\n::1 host.docker.internal\nnot-an-ip ignored.example\n127.0.0.1 host.docker.internal\n",
      resolve4,
      resolve6,
    });
    expect(await lookup("host.docker.internal")).toEqual([{ address: "127.0.0.1" }, { address: "::1" }]);
    expect(await lookup("alias.example")).toEqual([{ address: "127.0.0.1" }]);
    expect(resolve4).not.toHaveBeenCalled();
    expect(resolve6).not.toHaveBeenCalled();
  });

  it.each([
    { ttl: 5, expires: 30_000 },
    { ttl: 75, expires: 75_000 },
    { ttl: 3600, expires: 600_000 },
    { ttl: undefined, expires: 60_000 },
  ])("caches TTL $ttl until $expires ms", async ({ ttl, expires }) => {
    let now = 0;
    const resolve4 = vi.fn<Resolve>(async () => [{ address: "1.1.1.1", ttl }]);
    const resolve6 = vi.fn<Resolve>(async () => []);
    const lookup = createDnsCache({ resolve4, resolve6, now: () => now });
    expect(await lookup("registry.npmjs.org")).toEqual([{ address: "1.1.1.1", ttl }]);
    now = expires - 1;
    await lookup("registry.npmjs.org");
    expect(resolve4).toHaveBeenCalledOnce();
    now = expires;
    await lookup("registry.npmjs.org");
    expect(resolve4).toHaveBeenCalledTimes(2);
    expect(resolve4).toHaveBeenCalledWith("registry.npmjs.org", { ttl: true });
    expect(resolve6).toHaveBeenCalledWith("registry.npmjs.org", { ttl: true });
  });

  it("uses the shortest TTL across both families and caches each host separately", async () => {
    let now = 0;
    const resolve4 = vi.fn<Resolve>(async () => [{ address: "1.1.1.1", ttl: 300 }]);
    const resolve6 = vi.fn<Resolve>(async () => [{ address: "2606:4700:4700::1111", ttl: 40 }]);
    const lookup = createDnsCache({ resolve4, resolve6, now: () => now });
    const addresses = await lookup("one.example");
    expect(addresses).toHaveLength(2);
    await lookup("two.example");
    now = 39_999;
    await lookup("one.example");
    expect(resolve4).toHaveBeenCalledTimes(2);
    now = 40_000;
    await lookup("one.example");
    expect(resolve4).toHaveBeenCalledTimes(3);
  });

  it("accepts a host with only one address family", async () => {
    const lookup = createDnsCache({
      resolve4: async () => [{ address: "1.1.1.1", ttl: 60 }],
      resolve6: async () => {
        throw Object.assign(new Error("no IPv6 record"), { code: "ENODATA" });
      },
    });
    expect(await lookup("registry.npmjs.org")).toEqual([{ address: "1.1.1.1", ttl: 60 }]);
  });
});

it("rechecks a revoked policy after asynchronous DNS resolution", async () => {
  let unblock!: (addresses: Array<{ address: string; family: number }>) => void;
  const resolved = new Promise<Array<{ address: string; family: number }>>((resolve) => {
    unblock = resolve;
  });
  let entered!: () => void;
  const enteredLookup = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const proxy = createEgressProxy(
    { allowedHosts: ["pending.example"] },
    {
      lookup: async () => {
        entered();
        return resolved;
      },
    },
  );
  const port = await listen(proxy.server);
  const pending = request(port, "http://pending.example/");
  await enteredLookup;
  proxy.updatePolicy({ allowedHosts: [], controlPlaneOrigins: [] });
  unblock([{ address: "1.1.1.1", family: 4 }]);
  expect((await pending).status).toBe(403);
  expect(proxy.events().events[0]?.reason).toContain("revoked");
});

it("closes active requests when an allowance is revoked", async () => {
  let started!: () => void;
  const sawRequest = new Promise<void>((resolve) => {
    started = resolve;
  });
  const upstreamPort = await listen(http.createServer(() => started()));
  const origin = `http://127.0.0.1:${upstreamPort}`;
  const proxy = createEgressProxy({ controlPlaneOrigins: [origin] });
  const port = await listen(proxy.server);
  const pending = request(port, origin);
  await sawRequest;
  proxy.updatePolicy({ allowedHosts: [], controlPlaneOrigins: [] });
  expect((await pending).status).toBe(502);
});

it("retains denial cursors and identity when root storage restores the event buffer", () => {
  const proxy = createEgressProxy();
  proxy.recordDirectDenial({ protocol: "UDP", port: 53, address: "1.1.1.1", count: 7 });
  const previous = proxy.events();
  const resumed = createEgressProxy({}, { previous });
  expect(resumed.events()).toEqual(previous);
  expect(resumed.events(previous.cursor).events).toEqual([]);
});

it.each(["proxy", "upstream", "client"])(
  "does not record a network error when %s closes an idle tunnel",
  async (side) => {
    let upstream: Socket | undefined;
    let received!: (data: Buffer) => void;
    const upstreamData = new Promise<Buffer>((resolve) => {
      received = resolve;
    });
    const upstreamPort = await listen(
      net.createServer((socket) => {
        upstream = socket;
        socket.once("data", received);
      }),
    );
    const host = "idle.example";
    const proxy = createEgressProxy(
      { controlPlaneOrigins: [`https://${host}:${upstreamPort}`] },
      { lookup: async () => [{ address: "127.0.0.1", family: 4 }], idleTimeoutMs: 50 },
    );
    const proxyPort = await listen(proxy.server);
    try {
      const socket = await new Promise<Socket>((resolve, reject) => {
        const req = http.request({
          host: "127.0.0.1",
          port: proxyPort,
          method: "CONNECT",
          path: `${host}:${upstreamPort}`,
        });
        req.on("error", reject);
        req.once("connect", (_res, connected) => resolve(connected));
        req.end();
      });
      const client = tls.connect({ socket, servername: host });
      client.on("error", () => {});
      const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
      const data = await Promise.race([
        upstreamData,
        closed.then(() => {
          throw new Error("Tunnel closed before the upstream received the TLS handshake");
        }),
      ]);
      expect(data.length).toBeGreaterThan(0);
      if (side === "client") client.destroy();
      if (side === "upstream") upstream!.end();
      await closed;
      expect(proxy.events().events).toEqual([]);
    } finally {
      upstream?.destroy();
      proxy.close();
    }
  },
);

describe("direct network destination counters", () => {
  const table = (packets: number, otherPackets = 0) => ({
    nftables: [
      {
        set: { name: "denied_v4", elem: [{ elem: { val: { concat: ["1.1.1.1", "udp", 53] }, counter: { packets } } }] },
      },
      {
        set: {
          name: "denied_v6",
          elem: [
            { elem: { val: { concat: ["2606:4700:4700::1111", "tcp", 443] }, counter: { packets: otherPackets } } },
          ],
        },
      },
      { rule: { expr: [{ counter: { packets: 1000 } }] } },
    ],
  });

  it("reports each destination once per poll with only its new packet count", () => {
    const collect = createFirewallCollector();
    expect(collect(table(7, 2))).toEqual([
      { address: "1.1.1.1", protocol: "UDP", port: 53, count: 7 },
      { address: "2606:4700:4700::1111", protocol: "TCP", port: 443, count: 2 },
    ]);
    expect(collect(table(7, 2))).toEqual([]);
    expect(collect(table(10, 3))).toEqual([
      { address: "1.1.1.1", protocol: "UDP", port: 53, count: 3 },
      { address: "2606:4700:4700::1111", protocol: "TCP", port: 443, count: 1 },
    ]);
    expect(collect(table(1))).toEqual([{ address: "1.1.1.1", protocol: "UDP", port: 53, count: 1 }]);
    collect({ nftables: [] });
    expect(collect(table(2))).toEqual([{ address: "1.1.1.1", protocol: "UDP", port: 53, count: 2 }]);
  });

  it("keeps housekeeping counters private without hiding local application traffic", () => {
    const collect = createFirewallCollector();
    const snapshot = (packets: number) => ({
      nftables: [
        {
          set: {
            name: "denied_v4",
            elem: [
              ["224.0.0.251", "udp", 5353],
              ["224.0.0.251", "udp", 443],
              ["224.0.0.252", "udp", 5353],
              ["1.1.1.1", "udp", 5353],
            ].map((concat) => ({ elem: { val: { concat }, counter: { packets } } })),
          },
        },
        {
          set: {
            name: "denied_v6",
            elem: [
              ["FF02:0:0:0:0:0:0:FB", "udp", 5353],
              ["ff02::fb", "tcp", 5353],
              ["ff05::fb", "udp", 5353],
              ["fe80::1", "tcp", 443],
            ].map((concat) => ({ elem: { val: { concat }, counter: { packets } } })),
          },
        },
        {
          set: {
            name: "denied_other_v4",
            elem: [
              ["224.0.0.22", "igmp"],
              ["224.0.1.22", "igmp"],
              ["224.0.0.22", "icmp"],
            ].map((concat) => ({ elem: { val: { concat }, counter: { packets } } })),
          },
        },
      ],
    });
    const reported = [
      { address: "224.0.0.251", protocol: "UDP", port: 443, count: 2 },
      { address: "224.0.0.252", protocol: "UDP", port: 5353, count: 2 },
      { address: "1.1.1.1", protocol: "UDP", port: 5353, count: 2 },
      { address: "ff02::fb", protocol: "TCP", port: 5353, count: 2 },
      { address: "ff05::fb", protocol: "UDP", port: 5353, count: 2 },
      { address: "fe80::1", protocol: "TCP", port: 443, count: 2 },
      { address: "224.0.1.22", protocol: "IGMP", count: 2 },
      { address: "224.0.0.22", protocol: "ICMP", count: 2 },
    ];
    expect(collect(snapshot(2))).toEqual(reported);
    expect(collect(snapshot(2))).toEqual([]);
    expect(collect(snapshot(4))).toEqual(reported);
  });

  it("keeps destination details and actual counts in persisted denial events", async () => {
    const proxy = createEgressProxy({}, { reportToken: "root-collector-only" });
    const port = await listen(proxy.server);
    const destination = { protocol: "UDP", port: 53, address: "1.1.1.1", count: 7 };
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/_veltic/firewall-denied`, {
          method: "POST",
          body: JSON.stringify(destination),
        })
      ).status,
    ).toBe(403);
    expect(proxy.events().events).toEqual([]);
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/_veltic/firewall-denied`, {
          method: "POST",
          headers: { "x-veltic-report-token": "root-collector-only" },
          body: JSON.stringify(destination),
        })
      ).status,
    ).toBe(204);
    expect(proxy.events().events).toEqual([
      expect.objectContaining({
        host: "1.1.1.1",
        count: 7,
        destination: { protocol: "UDP", port: 53, address: "1.1.1.1" },
      }),
    ]);
    expect(
      (
        await fetch(`http://127.0.0.1:${port}/_veltic/firewall-denied`, {
          method: "POST",
          headers: { "x-veltic-report-token": "root-collector-only" },
          body: JSON.stringify({ ...destination, port: -1 }),
        })
      ).status,
    ).toBe(400);
    expect(proxy.events().events).toHaveLength(1);
  });

  let namespaceAvailable = false;
  try {
    execFileSync("unshare", ["-Urn", "nft", "list", "ruleset"], { stdio: "ignore" });
    namespaceAvailable = true;
  } catch {}
  it.skipIf(!namespaceAvailable)("installs bounded destination counters with the host kernel", () => {
    const rules = nftRules(1000, "172.20.0.2");
    const output = execFileSync("unshare", ["-Urn", "sh", "-c", "nft -f - && nft -j list table inet veltic_egress"], {
      input: `${rules}add element inet veltic_egress denied_v4 { 1.1.1.1 . udp . 53 counter packets 7 bytes 400 }\nadd element inet veltic_egress denied_v6 { 2606:4700:4700::1111 . tcp . 443 counter packets 2 bytes 80 }\n`,
      encoding: "utf8",
    });
    expect(createFirewallCollector()(JSON.parse(output))).toEqual([
      { address: "1.1.1.1", protocol: "UDP", port: 53, count: 7 },
      { address: "2606:4700:4700::1111", protocol: "TCP", port: 443, count: 2 },
    ]);
  });
});

it("routes Veltic's Chromium through the proxy without direct DNS or QUIC", () => {
  expect(browserProxyArgs({ HTTPS_PROXY: "http://127.0.0.1:18080" })).toEqual([
    "--proxy-server=http://127.0.0.1:18080",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    "--disable-quic",
  ]);
  expect(browserProxyArgs({})).toEqual([]);
});
it("opens app pages at localhost so development resources use their expected origin", () => {
  expect(browserBaseUrl(4005)).toBe("http://localhost:4005");
  for (const value of [0, -1, 65536, 1.5, "not-a-port"])
    expect(() => browserBaseUrl(value)).toThrow("A valid port is required");
});
it.runIf(existsSync("/usr/bin/chromium"))(
  "uses localhost Host and normal browser Origin headers for app resources",
  { timeout: 30_000 },
  async () => {
    const requests: Array<{ method?: string; host?: string; origin?: string }> = [];
    const appPort = await listen(
      http.createServer((incoming, response) => {
        requests.push({ method: incoming.method, host: incoming.headers.host, origin: incoming.headers.origin });
        if (incoming.method === "POST") return response.end("Hydrated at localhost");
        response.writeHead(200, { "content-type": "text/html" });
        response.end(
          "<html><body><p id='result'>Loading</p><script>fetch('/hydrate',{method:'POST'}).then(r=>r.text()).then(t=>document.getElementById('result').textContent=t)</script></body></html>",
        );
      }),
    );
    vi.stubEnv("VELTIC_BROWSER", "/usr/bin/chromium");
    const result = await browse({ port: appPort });
    expect(result.text).toContain("Hydrated at localhost");
    expect(requests).toContainEqual({ method: "GET", host: `localhost:${appPort}`, origin: undefined });
    expect(requests).toContainEqual({
      method: "POST",
      host: `localhost:${appPort}`,
      origin: `http://localhost:${appPort}`,
    });
  },
);

it.runIf(existsSync("/usr/bin/chromium"))(
  "loads external browser resources through the proxy without local DNS resolution",
  { timeout: 30_000 },
  async () => {
    const seen: string[] = [];
    const proxyPort = await listen(
      http.createServer((req, res) => {
        seen.push(req.url ?? "");
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end("document.getElementById('result').textContent = 'External script reached through proxy'");
      }),
    );
    const appPort = await listen(
      http.createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          "<html><body><p id='result'>Waiting</p><script src='http://dns-must-not-resolve.invalid/script.js'></script></body></html>",
        );
      }),
    );
    vi.stubEnv("HTTPS_PROXY", `http://127.0.0.1:${proxyPort}`);
    vi.stubEnv("VELTIC_BROWSER", "/usr/bin/chromium");
    const result = await browse({ port: appPort });
    expect(result.text).toContain("External script reached through proxy");
    expect(seen).toContain("http://dns-must-not-resolve.invalid/script.js");
  },
);

it("parses fragmented TLS ClientHello and requires a DNS server name", () => {
  const name = Buffer.from("api.openai.com");
  const sni = Buffer.alloc(9 + name.length);
  sni.writeUInt16BE(0, 0);
  sni.writeUInt16BE(5 + name.length, 2);
  sni.writeUInt16BE(3 + name.length, 4);
  sni[6] = 0;
  sni.writeUInt16BE(name.length, 7);
  name.copy(sni, 9);
  const hello = Buffer.alloc(54 + sni.length);
  hello[0] = 22;
  hello.writeUInt16BE(hello.length - 5, 3);
  hello[5] = 1;
  hello[43] = 0;
  hello.writeUInt16BE(2, 44);
  hello[48] = 1;
  hello[49] = 0;
  hello.writeUInt16BE(sni.length, 50);
  sni.copy(hello, 52);
  expect(clientHelloServerName(hello.subarray(0, 5))).toBeUndefined();
  expect(clientHelloServerName(hello.subarray(0, 30))).toBeUndefined();
  expect(clientHelloServerName(hello)).toBe("api.openai.com");
  expect(clientHelloServerName(Buffer.from("not TLS"))).toBeNull();
});
