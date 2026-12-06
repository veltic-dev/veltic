import { createDb } from "@veltic/db";
import { backfillGit } from "@veltic/gitsvc";

const { db, pool } = createDb();
try {
  console.warn(await db.transaction((tx) => backfillGit(tx)));
} finally {
  await pool.end();
}
