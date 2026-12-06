import { nodePgCodecs } from "drizzle-orm/node-postgres";

/* JSON for jsonb. A JavaScript string can hold half of a surrogate pair (an emoji cut by a
   slice); JSON.stringify writes that half as an escape Postgres's jsonb rejects, which fails
   the whole write. Halves become U+FFFD instead. */
export const jsonText = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === "string" ? v.toWellFormed() : v));

/* drizzle's node-postgres codecs with every json and jsonb parameter written by jsonText. */
export const codecs = {
  ...nodePgCodecs,
  json: { ...nodePgCodecs.json, normalizeParam: jsonText },
  jsonb: { ...nodePgCodecs.jsonb, normalizeParam: jsonText },
};
