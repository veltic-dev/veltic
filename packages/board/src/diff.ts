import { binaryFile, isBinaryFile, type DiffRow, type ReviewChange } from "@veltic/shared";

/* Line-level comparison of a published snapshot against its recorded base (the
   mockups' diff.js, computed on the server). Not a Git diff. */
export function lineDiff(before: string, after: string): DiffRow[] {
  if (isBinaryFile(before) || isBinaryFile(after)) return [];
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: "ctx", old: i + 1, new: j + 1, text: a[i]! });
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      rows.push({ type: "del", old: i + 1, new: null, text: a[i]! });
      i++;
    } else {
      rows.push({ type: "add", old: null, new: j + 1, text: b[j]! });
      j++;
    }
  }
  while (i < n) rows.push({ type: "del", old: i + 1, new: null, text: a[i++]! });
  while (j < m) rows.push({ type: "add", old: null, new: j + 1, text: b[j++]! });
  return rows;
}

export function reviewFileDiff(before: string, after: string, file: string) {
  const binary = binaryFile(after, file) ?? binaryFile(before, file);
  if (
    !binary &&
    (Buffer.byteLength(before) > 256 * 1024 ||
      Buffer.byteLength(after) > 256 * 1024 ||
      before.split("\n").length * after.split("\n").length > 4_000_000)
  )
    return {
      rows: [{ type: "ctx" as const, old: null, new: null, text: "This text file is too large to display in a diff." }],
      added: 0,
      removed: 0,
    };
  const rows = binary ? [] : lineDiff(before, after);
  return { rows, ...diffStats(rows), ...(binary ? { binary } : {}) };
}

export function diffStats(rows: DiffRow[]) {
  return {
    added: rows.filter((r) => r.type === "add").length,
    removed: rows.filter((r) => r.type === "del").length,
  };
}

const fnv = (text: string) => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
};

/* The immutable candidate identifier: a hash of the selected content and its bases, so
   check results bind to exactly what was published. */
export function candidateOf(
  changes: Array<Pick<ReviewChange, "repo" | "file" | "content" | "baseSha" | "deleted" | "contentHash">>,
) {
  const text = JSON.stringify(
    changes
      .map(({ repo, file, content, contentHash, baseSha, deleted }) => [
        repo,
        file,
        contentHash ? `git:${contentHash}` : content,
        baseSha,
        ...(deleted ? [true] : []),
      ])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
  return `s${fnv(text)}`;
}
