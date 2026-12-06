import { and, eq } from "drizzle-orm";
import type { Executor } from "../client.ts";
import { userPrefs } from "../schema/tenancy.ts";
import type { World } from "./world.ts";

/* The launcher's demo data beyond the core seed (index.ts): Pawel pins Lumen and Ferryman
   to Today, as mockups-mvp/today.js does. Sarah starts with no pins. */
export async function seedLauncher(db: Executor, world: World) {
  const userId = world.userId("pawel");
  const [row] = await db
    .select()
    .from(userPrefs)
    .where(and(eq(userPrefs.accountId, world.accountId), eq(userPrefs.userId, userId)));
  const prefs = {
    ...((row?.prefs ?? {}) as Record<string, unknown>),
    today: [world.project("lumen"), world.project("ferryman")],
  };
  if (row)
    await db
      .update(userPrefs)
      .set({ prefs })
      .where(and(eq(userPrefs.accountId, world.accountId), eq(userPrefs.userId, userId)));
  else await db.insert(userPrefs).values({ accountId: world.accountId, userId, prefs });
}
