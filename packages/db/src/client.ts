import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { databaseUrl } from "./env.ts";
import { codecs } from "./json.ts";

export function createDb(url = databaseUrl()) {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return { db: drizzle({ client: pool, codecs }), pool };
}

export type Db = ReturnType<typeof createDb>["db"];
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/* Operations accept either, so the ledger can run them inside its transaction. */
export type Executor = Db | Tx;

// Realtime: a dedicated direct connection, never a borrowed transaction connection.
export const notificationClient = (db: Db) => new pg.Client({ connectionString: db.$client.options.connectionString });
