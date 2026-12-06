import { expect, it } from "vitest";
import type { Agentd } from "@veltic/sandbox";
import { encodeBinaryFile } from "@veltic/shared";
import type { Draft } from "../store.ts";
import { applyFiles, workingFiles } from "./common.ts";

it("keeps binary files and warnings while advancing a pulled base without undoing an own merge", async () => {
  let baseSha = "base";
  const encoded = encodeBinaryFile("AAH/");
  const agentd = {
    changes: async () => ({
      changed: { "icon.png": encoded, "pulled.txt": "new on main\n" },
      deleted: [],
      skipped: ["large.bin"],
      baseSha,
      warnings: [{ file: "large.bin", size: 10_000_001, limit: 10_000_000, reason: "Cannot be shared" }],
    }),
  } as unknown as Agentd;
  const draft = {
    body: { files: {}, baseSha: { app: "own-merged" }, gitBaseSha: { app: "base" } },
  } as unknown as Draft;
  applyFiles(draft, await workingFiles(agentd, { app: { "base.txt": "base\n" } }, ["app"]));
  expect(draft.body.baseSha?.app).toBe("own-merged");
  expect(draft.body.files.app?.["icon.png"]).toBe(encoded);
  expect(draft.body.files.app).not.toHaveProperty("base.txt");
  expect(draft.body.fileWarnings).toMatchObject([{ repo: "app", file: "large.bin", size: 10_000_001 }]);
  baseSha = "pulled-main";
  applyFiles(draft, await workingFiles(agentd, { app: { "base.txt": "base\n" } }, ["app"]));
  expect(draft.body.baseSha?.app).toBe("pulled-main");
  expect(draft.body.files.app?.["pulled.txt"]).toBe("new on main\n");
});

it("keeps metadata for changes too large for the agentd content transport", async () => {
  const metadata = {
    size: 20_000_000,
    kind: "binary" as const,
    hash: "blob-hash",
    changed: true,
    storage: "sandbox" as const,
  };
  const agentd = {
    changes: async () => ({ changed: {}, deleted: [], skipped: ["large.bin"], metadata: { "large.bin": metadata } }),
  } as unknown as Agentd;
  const draft = { body: { files: {}, baseSha: {} } } as unknown as Draft;
  applyFiles(draft, await workingFiles(agentd, { app: { "unchanged.txt": "published" } }, ["app"]));
  expect(draft.body.files.app).toEqual({});
  expect(draft.body.fileManifest?.app?.["large.bin"]).toEqual(metadata);
});
