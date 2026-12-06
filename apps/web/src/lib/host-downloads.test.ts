import { describe, expect, it } from "vitest";
import { HOST_README_URL, HOST_RELEASES_URL, hostDownloadsUrl } from "./host-downloads.ts";

describe("Veltic Host downloads", () => {
  it("offers no download link until the first release is published", () => {
    expect(hostDownloadsUrl(false)).toBeNull();
  });

  it("links to the repository's host releases once published", () => {
    expect(hostDownloadsUrl(true)).toBe(HOST_RELEASES_URL);
    expect(new URL(HOST_RELEASES_URL).href).toMatch(/^https:\/\/github\.com\/veltic-dev\/veltic\/releases\?/);
    expect(new URL(HOST_README_URL).pathname).toBe("/veltic-dev/veltic/blob/main/apps/host/README.md");
  });
});
