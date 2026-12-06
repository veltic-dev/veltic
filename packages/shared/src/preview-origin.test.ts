import { describe, expect, it } from "vitest";
import { formatPreviewOrigin, previewWorkspaceId } from "./preview-origin.ts";

const id = "a1234567-89ab-4cde-8fab-0123456789ab";
describe("preview origin templates", () => {
  it.each([
    "http://{id}.preview.localhost:8788",
    "https://{id}-preview.veltic.dev",
    "https://pv-{id}-app.example.com",
    "https://workspace-id-{id}.example.com",
    "https://veltic-preview-placeholder.{id}.veltic-preview-placeholderx.example.com",
  ])("round-trips %s", (template) => {
    const origin = formatPreviewOrigin(id, template);
    expect(previewWorkspaceId(new URL(origin).host, template)).toBe(id);
    expect(previewWorkspaceId(new URL(origin).hostname, template)).toBe(id);
    for (const host of [
      "app.veltic.dev",
      `${id}.attacker.test`,
      `${id}-preview.veltic.dev.attacker.test`,
      `${id}.preview.localhost.attacker.test`,
      `evil@${new URL(origin).host}`,
      `bad/${new URL(origin).host}`,
    ])
      expect(previewWorkspaceId(host, template)).toBeNull();
  });
  it("rejects malformed templates and invalid workspace ids", () => {
    for (const template of [
      "https://example.com",
      "https://{id}.{id}.com",
      "https://example.com/{id}",
      "ftp://{id}.example.com",
      "https://{id}.example.com/path",
    ])
      expect(() => formatPreviewOrigin(id, template)).toThrow(/PREVIEW_ORIGIN/);
    expect(() => formatPreviewOrigin("../app")).toThrow("Invalid preview workspace id");
  });
});
