import { replaceEqualDeep } from "@tanstack/react-query";

const revision = (value: unknown) =>
  value && typeof value === "object" && "revision" in value && typeof value.revision === "number"
    ? value.revision
    : undefined;

/* A delayed query or mutation response cannot undo an acknowledged server revision. */
export function preserveRevision(previous: unknown, next: unknown) {
  const before = revision(previous);
  const after = revision(next);
  if (before !== undefined && after !== undefined && before > after) return previous;
  return replaceEqualDeep(previous, next);
}
