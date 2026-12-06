import { isIP } from "node:net";

export const DEFAULT_ALLOWED_HOSTS = Object.freeze([
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "pypi.python.org",
  "crates.io",
  "index.crates.io",
  "static.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "storage.googleapis.com",
  "github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "nodejs.org",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "repo.maven.apache.org",
  "repo1.maven.org",
  "dl.google.com",
  "maven.google.com",
  "plugins.gradle.org",
  "services.gradle.org",
  "downloads.gradle.org",
  "api.anthropic.com",
  "claude.ai",
  "console.anthropic.com",
  "platform.claude.com",
  "auth.anthropic.com",
  "api.openai.com",
  "auth.openai.com",
  "chatgpt.com",
  "ab.chatgpt.com",
  "api.x.ai",
  "auth.x.ai",
  "accounts.x.ai",
  "x.ai",
  "api.meta.ai",
  "auth.meta.com",
  "lookaside.facebook.com",
]);

export function normalizeHost(raw) {
  if (typeof raw !== "string" || raw.length > 253) throw new Error("Invalid egress hostname");
  const host = raw.toLowerCase().replace(/\.$/, "");
  if (
    isIP(host) ||
    !host.includes(".") ||
    !host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    throw new Error("Egress allowances must be exact DNS hostnames");
  return host;
}

export function compilePolicy(input = {}) {
  if (!Array.isArray(input.allowedHosts ?? []) || !Array.isArray(input.controlPlaneOrigins ?? []))
    throw new Error("Invalid egress policy");
  if ((input.allowedHosts?.length ?? 0) > 256 || (input.controlPlaneOrigins?.length ?? 0) > 32)
    throw new Error("Egress policy is too large");
  const targets = new Map();
  const add = (host, port, protocol, privateNetwork = false) => {
    const key = `${host}:${port}:${protocol}`;
    targets.set(key, { host, port, protocol, privateNetwork });
  };
  for (const host of [...DEFAULT_ALLOWED_HOSTS, ...(input.allowedHosts ?? [])].map(normalizeHost)) {
    add(host, 80, "http:");
    add(host, 443, "https:");
  }
  for (const raw of input.controlPlaneOrigins ?? []) {
    const origin = new URL(raw);
    if (
      !["http:", "https:"].includes(origin.protocol) ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash
    )
      throw new Error("Control-plane allowances must be HTTP origins");
    const host = origin.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
    const port = Number(origin.port || (origin.protocol === "https:" ? 443 : 80));
    add(host, port, origin.protocol, true);
  }
  return targets;
}

export function organizationDefaults(input = {}) {
  const policy = {
    allowedHosts: input.organizationAllowedHosts ?? [],
    controlPlaneOrigins: input.controlPlaneOrigins ?? [],
  };
  compilePolicy(policy);
  return { ...policy, organizationAllowedHosts: policy.allowedHosts };
}

export function allowedTarget(targets, rawHost, port, protocol) {
  const host = rawHost
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  return targets.get(`${host}:${port}:${protocol}`) ?? null;
}

export const { publicAddress } = await import("./publicaddress.mjs").catch(
  () => import("../../shared/src/public-address.mjs"),
);

export function nftRules(uid = 1000, proxyAddress = null) {
  if (!Number.isSafeInteger(uid) || uid <= 0) throw new Error("Egress requires an unprivileged workspace UID");
  if (proxyAddress !== null && isIP(proxyAddress) !== 4)
    throw new Error("Docker egress proxy requires an IPv4 address");
  /* Fly's IPv6 resolver needs kernel neighbour discovery, which has no process socket UID. */
  const neighbourDiscovery =
    proxyAddress === null
      ? "ip6 hoplimit 255 icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert } accept\n    "
      : "";
  return `table inet veltic_egress {
  set denied_v4 {
    type ipv4_addr . inet_proto . inet_service; flags dynamic,timeout; timeout 1h; size 4096;
  }
  set denied_v6 {
    type ipv6_addr . inet_proto . inet_service; flags dynamic,timeout; timeout 1h; size 4096;
  }
  set denied_other_v4 {
    type ipv4_addr . inet_proto; flags dynamic,timeout; timeout 1h; size 4096;
  }
  set denied_other_v6 {
    type ipv6_addr . inet_proto; flags dynamic,timeout; timeout 1h; size 4096;
  }
  chain denied {
    meta nfproto ipv4 meta l4proto { tcp, udp } update @denied_v4 { ip daddr . meta l4proto . th dport counter }
    meta nfproto ipv6 meta l4proto { tcp, udp } update @denied_v6 { ip6 daddr . meta l4proto . th dport counter }
    meta nfproto ipv4 meta l4proto != { tcp, udp } update @denied_other_v4 { ip daddr . meta l4proto counter }
    meta nfproto ipv6 meta l4proto != { tcp, udp } update @denied_other_v6 { ip6 daddr . meta l4proto counter }
    counter reject with icmpx type admin-prohibited
  }
  chain output {
    type filter hook output priority -150; policy drop;
    ip6 daddr { ff02::/16, fe80::/10 } ip6 hoplimit 255 icmpv6 type { nd-router-solicit, nd-router-advert, nd-neighbor-solicit, nd-neighbor-advert } accept
    ip6 daddr { ff02::/16, fe80::/10 } ip6 hoplimit 1 icmpv6 type { 130, 131, 132, 143 } accept
    ip daddr 224.0.0.0/24 ip ttl 1 ip protocol igmp accept
    ${neighbourDiscovery}${proxyAddress === null ? "meta skuid 0 accept" : `ip daddr ${proxyAddress} tcp dport 18080 accept`}
    meta skuid ${uid} tcp dport 53 goto denied
    meta skuid ${uid} udp dport 53 goto denied
    meta skuid ${uid} tcp dport 8080 goto denied
    oifname "lo" accept
    ct state established,related accept
    goto denied
  }
}\n`;
}

/* Kernel sets retain one bounded counter per address, protocol and destination port. Expired
   entries disappear between polls; a recreated entry starts its count again. */
export function createFirewallCollector() {
  let previous = new Map();
  return (table) => {
    const current = new Map();
    const destinations = [];
    for (const entry of table.nftables ?? []) {
      const set = entry.set;
      if (!/^denied_(?:other_)?v[46]$/.test(set?.name ?? "")) continue;
      for (const item of set.elem ?? []) {
        const [address, rawProtocol, port] = item.elem?.val?.concat ?? [];
        const packets = item.elem?.counter?.packets;
        if (!isIP(address ?? "") || !Number.isSafeInteger(packets) || packets < 0) continue;
        const protocol = String(rawProtocol).toUpperCase();
        const key = `${address}:${protocol}:${port ?? ""}`;
        current.set(key, packets);
        const last = previous.get(key) ?? 0;
        const count = packets >= last ? packets - last : packets;
        const housekeeping =
          (protocol === "IGMP" && /^224\.0\.0\./.test(address)) ||
          (protocol === "UDP" &&
            port === 5353 &&
            (address === "224.0.0.251" ||
              (isIP(address) === 6 && new URL(`http://[${address}]`).hostname === "[ff02::fb]")));
        if (housekeeping) continue;
        if (count) destinations.push({ address, protocol, ...(port === undefined ? {} : { port }), count });
      }
    }
    previous = current;
    return destinations;
  };
}
