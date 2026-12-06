import type { DiffRow } from "@veltic/shared";
import { highlight } from "../../lib/code.tsx";

/* The line comparison the server computed (mockups-mvp/diff.js renderDiff): long unchanged
   runs fold into a disclosure, the rest render with gutters and a sign. */
type Folded = DiffRow | { type: "fold"; rows: DiffRow[] };

function foldContext(rows: DiffRow[], keep = 3, threshold = 8): Folded[] {
  const out: Folded[] = [];
  let run: DiffRow[] = [];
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

function Row({ row }: { row: DiffRow }) {
  return (
    <span className={`diff-line ${row.type}`}>
      <span className="diff-gutter" aria-hidden="true">
        {row.old ?? ""}
      </span>
      <span className="diff-gutter" aria-hidden="true">
        {row.new ?? ""}
      </span>
      <span className="diff-sign" aria-hidden="true">
        {row.type === "add" ? "+" : row.type === "del" ? "−" : " "}
      </span>
      <span className="line-text">{highlight(row.text)}</span>
    </span>
  );
}

export function DiffLines({ rows, label = "File changes" }: { rows: DiffRow[]; label?: string }) {
  const folded = foldContext(rows);
  if (!folded.length) return <p className="diff-empty">This file is empty in both snapshots.</p>;
  return (
    <div className="diff-lines" role="region" aria-label={label} tabIndex={0}>
      {folded.map((row, i) =>
        row.type === "fold" ? (
          <details key={i} className="diff-fold">
            <summary>{row.rows.length} unchanged lines</summary>
            {row.rows.map((r, j) => (
              <Row key={j} row={r} />
            ))}
          </details>
        ) : (
          <Row key={i} row={row} />
        ),
      )}
    </div>
  );
}

export function DiffStats({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="diff-stats">
      <span className="added">+{added}</span>
      <span className="removed">−{removed}</span>
    </span>
  );
}
