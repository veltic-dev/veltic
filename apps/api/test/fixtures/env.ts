import type { FastifyInstance } from "fastify";
import type { Db } from "@veltic/db";
import { trpc, type Session } from "../helpers.ts";

/* Seeded ids the privacy fixtures address. Pawel owns everything referenced here; Sarah
   shares Lumen with him but not Ferryman; Olga is in another account. */
export async function loadIds(app: FastifyInstance, pawel: Session, sarah: Session) {
  const q = async <T>(s: Session, name: string, input: object) => (await trpc(app, s, "query", name, input)).data as T;
  const projects = await q<Array<{ id: string; key: string }>>(pawel, "projects.list", {});
  const lumen = projects.find((p) => p.key === "LUM")!.id;
  const ferryman = projects.find((p) => p.key === "FRY")!.id;
  const lumTasks = await q<Array<{ id: string; key: string }>>(pawel, "board.listTasks", { projectId: lumen });
  const fryTasks = await q<Array<{ id: string; key: string }>>(pawel, "board.listTasks", { projectId: ferryman });
  const mine = await q<Array<{ id: string; slug: string }>>(pawel, "agents.listMine", {});
  const hers = await q<Array<{ id: string; slug: string }>>(sarah, "agents.listMine", {});
  const fryRepos = await q<Array<{ id: string }>>(pawel, "repos.list", { projectId: ferryman });
  return {
    lumen,
    ferryman,
    ferrymanRepo: fryRepos[0]!.id,
    lum24: lumTasks.find((t) => t.key === "LUM-24")!.id,
    fry12: fryTasks.find((t) => t.key === "FRY-12")!.id,
    pawelLumen: mine.find((w) => w.slug === "email-signin")!.id,
    pawelFerryman: mine.find((w) => w.slug === "csv-import")!.id,
    sarahLumen: hers.find((w) => w.slug === "sarah-webhooks")!.id,
  };
}

export interface FixtureEnv {
  db: Db;
  app: FastifyInstance;
  pawel: Session;
  ids: Awaited<ReturnType<typeof loadIds>>;
}

/* Inputs for each of an area's operations, by contract name. For project- and owner-scoped
   operations the input must address something of Pawel's that Sarah (same account, not a
   member or owner) and Olga (another account) can't reach. */
export type Fixtures = (env: FixtureEnv) => Promise<Record<string, Record<string, unknown>>>;
