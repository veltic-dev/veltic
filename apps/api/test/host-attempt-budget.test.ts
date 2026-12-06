import { describe, expect, it } from "vitest";
import { hostAttemptBudget } from "../src/hosts/listener.ts";

describe("host attempt budget", () => {
  it("evicts the least recently used IP instead of locking out new clients when full", () => {
    const allowed = hostAttemptBudget(2);
    expect(allowed("192.0.2.1")).toBe(true);
    for (let index = 0; index < 4095; index++) expect(allowed(`client-${index}`)).toBe(true);
    expect(allowed("192.0.2.1")).toBe(true);
    expect(allowed("new-client")).toBe(true);
    expect(allowed("192.0.2.1")).toBe(false);
    expect(allowed("client-0")).toBe(true);
  });
  it("shares an IPv6 /64 budget across compressed and expanded addresses", () => {
    const allowed = hostAttemptBudget(2);
    expect(allowed("2001:db8:1:2::1")).toBe(true);
    expect(allowed("2001:0db8:0001:0002:ffff::2")).toBe(true);
    expect(allowed("2001:db8:1:2::3")).toBe(false);
    expect(allowed("2001:db8:1:3::1")).toBe(true);
  });
  it("uses the same budget for IPv4 and IPv4-mapped IPv6", () => {
    const allowed = hostAttemptBudget(1);
    expect(allowed("192.0.2.1")).toBe(true);
    expect(allowed("::ffff:192.0.2.1")).toBe(false);
  });
});
