import { describe, expect, it } from "vitest";
import { phoneRedirect, phoneRouteFor } from "./phone-routes.ts";

describe("phone destinations", () => {
  it.each([
    ["/", "/m"],
    ["/?ask=1", "/m?ask=1"],
    ["/?start=1&project=p&task=t", "/m?start=1&project=p&task=t"],
    ["/agents", "/m/agents"],
    ["/agents?project=p", "/m/agents?project=p"],
    ["/projects/p/agents", "/m/agents?project=p"],
    ["/agents/w", "/m/agents/w"],
    ["/agents/w?question=23#question-23", "/m/agents/w?question=23#question-23"],
    ["/agents/w?pane=preview", "/m/agents/w?tab=preview"],
    ["/agents/w?panel=changes", "/m/agents/w?tab=changes"],
    ["/agents/w?tab=progress", "/m/agents/w?tab=progress"],
    ["/agents/w/preview", "/m/agents/w?tab=preview"],
    ["/agents/w/changes", "/m/agents/w?tab=changes"],
    ["/projects/p", "/m/projects/p"],
    ["/projects/p/?task=t", "/m/projects/p?task=t"],
    ["/m/agents/w?tab=preview", "/m/agents/w?tab=preview"],
  ])("maps %s", (input, expected) => expect(phoneRouteFor(input)).toBe(expected));
  it.each([
    "/settings/personal/sessions",
    "/settings/organization",
    "/projects/p/reviews",
    "/projects/p/repositories",
    "/repos/r",
    "/desks/d",
    "/administration",
    "//elsewhere.test",
    "https://elsewhere.test/",
  ])("has no equivalent for %s", (input) => expect(phoneRouteFor(input)).toBeNull());
});

describe("phone routing policy", () => {
  it("keeps full sessions in regular browser tabs", () =>
    expect(phoneRedirect("/agents/w", false, false, true)).toBeNull());
  it("redirects phone-only sessions on every screen and size", () => {
    expect(phoneRedirect("/agents/w", true, false, false)).toBe("/m/agents/w");
    expect(phoneRedirect("/settings/personal/sessions", true, false, false)).toBe("/m");
  });
  it("maps standalone narrow windows, leaving desktop-only routes available to full sessions", () => {
    expect(phoneRedirect("/projects/p?task=t", false, true, true)).toBe("/m/projects/p?task=t");
    expect(phoneRedirect("/settings/personal/sessions", false, true, true)).toBeNull();
    expect(phoneRedirect("/agents/w", false, true, false)).toBeNull();
  });
  it("handles install launches without losing a deep link", () => {
    expect(phoneRedirect("/agents/w?source=pwa&tab=preview", false, false, true)).toBe("/m/agents/w?tab=preview");
    expect(phoneRedirect("/m?source=pwa&ask=1", false, false, true)).toBe("/m?ask=1");
    expect(phoneRedirect("/?source=pwa", false, false, false)).toBe("/");
  });
});
