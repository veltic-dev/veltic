import { describe, expect, it } from "vitest";
import { isNetworkHousekeeping } from "./network-housekeeping.ts";

describe("network housekeeping diagnostics", () => {
  it.each([
    { protocol: "IPV6-ICMP", address: "ff02::2" },
    { protocol: "ipv6-icmp", address: "FF02:0:0:0:0:0:0:2" },
    { protocol: "ICMPV6", address: "fe80::1" },
    { protocol: "ICMP6", address: "febf::1" },
    { protocol: "IGMP", address: "224.0.0.22" },
    { protocol: "UDP", port: 5353, address: "224.0.0.251" },
    { protocol: "UDP", port: 5353, address: "ff02::fb" },
    { protocol: "UDP", port: 5353, address: "FF02:0:0:0:0:0:0:FB" },
  ])("hides link housekeeping $protocol to $address", (destination) => {
    expect(isNetworkHousekeeping(destination)).toBe(true);
  });

  it.each([
    undefined,
    null,
    "ff02::2",
    {},
    { protocol: "IPV6-ICMP" },
    { protocol: "IPV6-ICMP", address: "ff02:::2" },
    { protocol: "IPV6-ICMP", address: "ff02::2]/path" },
    { protocol: "IPV6-ICMP", address: "ff05::2" },
    { protocol: "IPV6-ICMP", address: "fec0::1" },
    { protocol: "IPV6-ICMP", address: "2606:4700:4700::1111" },
    { protocol: "TCP", port: 443, address: "fe80::1" },
    { protocol: "UDP", port: 443, address: "ff02::2" },
    { protocol: "TCP", port: 5353, address: "ff02::fb" },
    { protocol: "UDP", port: 5353, address: "ff05::fb" },
    { protocol: "UDP", port: 5353, address: "224.0.0.252" },
    { protocol: "UDP", port: 53, address: "224.0.0.251" },
    { protocol: "UDP", port: 5353, address: "1.1.1.1" },
    { protocol: "IGMP", address: "224.0.1.22" },
    { protocol: "IGMP", address: "224.0.0.256" },
    { protocol: "ICMP", address: "224.0.0.22" },
  ])("retains application traffic and rejects malformed destinations %#", (destination) => {
    expect(isNetworkHousekeeping(destination)).toBe(false);
  });
});
