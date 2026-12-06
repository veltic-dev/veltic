import { highlight } from "../../lib/code.tsx";

/* Line-level snapshot comparison rendered in the browser (mockups-mvp/diff.js). Not a Git diff. */
interface Row {
  type: "ctx" | "add" | "del";
  old?: number;
  new?: number;
  text: string;
}
type Folded = Row | { type: "fold"; rows: Row[] };

export function lineDiff(before: string, after: string): Row[] {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const rows: Row[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: "ctx", old: i + 1, new: j + 1, text: a[i]! });
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      rows.push({ type: "del", old: i + 1, text: a[i]! });
      i++;
    } else {
      rows.push({ type: "add", new: j + 1, text: b[j]! });
      j++;
    }
  }
  while (i < n) rows.push({ type: "del", old: i + 1, text: a[i++]! });
  while (j < m) rows.push({ type: "add", new: j + 1, text: b[j++]! });
  return rows;
}

export function diffStats(before: string, after: string) {
  const rows = lineDiff(before, after);
  return { added: rows.filter((r) => r.type === "add").length, removed: rows.filter((r) => r.type === "del").length };
}

function foldContext(rows: Row[], keep = 3, threshold = 8): Folded[] {
  const out: Folded[] = [];
  let run: Row[] = [];
  const flush = (last: boolean) => {
    if (run.length <= threshold) out.push(...run);
    else {
      const head = run.slice(0, keep);
      const tail = last ? [] : run.slice(-keep);
      out.push(...head, { type: "fold", rows: run.slice(head.length, run.length - tail.length) }, ...tail);
    }
    run = [];
  };
  for (const row of rows) {
    if (row.type === "ctx") run.push(row);
    else {
      if (run.length) flush(false);
      out.push(row);
    }
  }
  if (run.length) flush(true);
  return out;
}

function DiffRow({ row }: { row: Row }) {
  const sign = row.type === "add" ? "+" : row.type === "del" ? "−" : " ";
  return (
    <span className={`diff-line ${row.type}`}>
      <span className="diff-gutter" aria-hidden="true">
        {row.old ?? ""}
      </span>
      <span className="diff-gutter" aria-hidden="true">
        {row.new ?? ""}
      </span>
      <span className="diff-sign" aria-hidden="true">
        {sign}
      </span>
      <span className="line-text">{highlight(row.text)}</span>
    </span>
  );
}

export function Diff({ before, after, label = "File changes" }: { before: string; after: string; label?: string }) {
  const rows = foldContext(lineDiff(before, after));
  if (!rows.length) return <p className="diff-empty">This file is empty in both snapshots.</p>;
  return (
    <div className="diff-lines" role="region" aria-label={label} tabIndex={0}>
      {rows.map((row, i) =>
        row.type === "fold" ? (
          <details key={i} className="diff-fold">
            <summary>{row.rows.length} unchanged lines</summary>
            {row.rows.map((r, k) => (
              <DiffRow key={k} row={r} />
            ))}
          </details>
        ) : (
          <DiffRow key={i} row={row} />
        ),
      )}
    </div>
  );
}

export function StatsLabel({ before, after }: { before: string; after: string }) {
  const { added, removed } = diffStats(before, after);
  return (
    <span className="diff-stats">
      <span className="added">+{added}</span>
      <span className="removed">−{removed}</span>
    </span>
  );
}
