import Fastify from "fastify";
import { schema } from "@veltic/db";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { registerPreviewTls } from "../src/runner/preview-tls.ts";
import { cloneDatabase } from "./database.ts";

let f: Awaited<ReturnType<typeof cloneDatabase>>;
const app = Fastify();
let workspaceId: string;
beforeAll(async () => {
  f = await cloneDatabase();
  const [row] = await f.db.select().from(schema.agentWorkspaces).limit(1);
  workspaceId = row!.id;
  const { eq } = await import("drizzle-orm");
  await f.db
    .update(schema.agentWorkspaces)
    .set({ body: { engine: "live" } })
    .where(eq(schema.agentWorkspaces.id, workspaceId));
  registerPreviewTls(app, f.db, "https://{id}.preview.example.test");
});
afterAll(async () => {
  await app.close();
  await f?.drop();
});
it("keeps unknown SNI requests out of the valid workspace certificate budget (L10)", async () => {
  const ask = (id: string) => app.inject(`/internal/preview-tls/ask?domain=${id}.preview.example.test`);
  for (let n = 0; n < 121; n++) await ask(randomUUID());
  expect((await ask(workspaceId)).statusCode).toBe(200);
  const unknown = randomUUID();
  await ask(unknown);
  expect((await ask(unknown)).statusCode).toBe(404);
});
