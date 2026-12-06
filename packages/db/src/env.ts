/* Local defaults match `pnpm db:up`. Anything else comes from the environment. */
export const databaseUrl = () => process.env.DATABASE_URL ?? "postgres://veltic:veltic@127.0.0.1:54329/veltic";
