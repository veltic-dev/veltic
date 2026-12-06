import { isIP } from "node:net";

/* Shared by control-plane fetches and the separately shipped sandbox proxy. */
export function publicAddress(address) {
  const ip = address.toLowerCase();
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && [0, 88, 168].includes(b)) ||
      (a === 198 && [18, 19, 51].includes(b)) ||
      (a === 203 && b === 0)
    );
  }
  if (isIP(ip) !== 6 || !/^[23][0-9a-f]{3}:/.test(ip)) return false;
  if (/^2002:|^3fff:/.test(ip)) return false;
  const [prefix, segment = "0"] = ip.split(":");
  const second = Number.parseInt(segment || "0", 16);
  return prefix !== "2001" || (second >= 0x200 && second !== 0xdb8);
}
