import { describe, expect, it } from "vitest";
import { deskDeliveryPayload } from "./desk-delivery.ts";

const payload = { deskName: "Desk", product: "Project", title: "Ready", severity: "p2" };
describe("notification link origin", () => {
  it.each([
    "/\t/evil.com",
    "//evil.com", "//veltic.invalid/path", "///",
    "/\\evil.com",
    "/\n/evil.com",
    "/path with space",
    "/\u0085/evil.com",
    "https://evil.com",
  ])("rejects unsafe path %j", (link) => {
    expect(deskDeliveryPayload.safeParse({ ...payload, link }).success).toBe(false);
  });
  it.each(["/projects/one", "/?tab=needs-you", "/tasks/a#comments"])("accepts same-origin path %s", (link) => {
    expect(deskDeliveryPayload.safeParse({ ...payload, link }).success).toBe(true);
  });
});
