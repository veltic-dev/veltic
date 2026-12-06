/* Legacy firewall events have no ICMPv6 type, so local ICMP diagnostic notices cannot be
   distinguished from router, neighbour and multicast-listener housekeeping. */
export function isNetworkHousekeeping(destination: unknown): boolean {
  if (!destination || typeof destination !== "object") return false;
  const { address, protocol, port } = destination as Record<string, unknown>;
  if (typeof address !== "string" || typeof protocol !== "string") return false;
  const transport = protocol.toUpperCase();
  if (transport === "IGMP" && /^224\.0\.0\.(?:\d|[1-9]\d|1\d\d|2[0-4]\d|25[0-5])$/.test(address)) return true;
  if (transport === "UDP" && port === 5353 && address === "224.0.0.251") return true;
  if (!address.includes(":") || !/^[\da-f:.]+$/i.test(address)) return false;
  let ipv6;
  try {
    ipv6 = new URL(`http://[${address}]`).hostname.slice(1, -1);
  } catch {
    return false;
  }
  if (transport === "UDP") return port === 5353 && ipv6 === "ff02::fb";
  return ["IPV6-ICMP", "ICMPV6", "ICMP6"].includes(transport) && /^(?:ff02|fe[89ab][\da-f]):/.test(ipv6);
}
