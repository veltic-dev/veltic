/* Line-level snapshot comparison rendered in the browser. Not a Git diff. */
function lineDiff(before, after) {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i][j] =
        a[i] === b[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
  const rows = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: "ctx", old: i + 1, new: j + 1, text: a[i] });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push({ type: "del", old: i + 1, text: a[i] });
      i++;
    } else {
      rows.push({ type: "add", new: j + 1, text: b[j] });
      j++;
    }
  }
  while (i < n) rows.push({ type: "del", old: i + 1, text: a[i++] });
  while (j < m) rows.push({ type: "add", new: j + 1, text: b[j++] });
  return rows;
}
function diffStats(before, after) {
  const rows = lineDiff(before, after);
  return {
    added: rows.filter((r) => r.type === "add").length,
    removed: rows.filter((r) => r.type === "del").length,
  };
}
function foldContext(rows, keep = 3, threshold = 8) {
  const out = [];
  let run = [];
  const flush = (last) => {
    if (run.length <= threshold) out.push(...run);
    else {
      const head = last ? run.slice(0, keep) : run.slice(0, keep);
      const tail = last ? [] : run.slice(-keep);
      const hidden = run.slice(head.length, run.length - tail.length);
      out.push(...head, { type: "fold", rows: hidden }, ...tail);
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
function diffRow(row) {
  const sign = row.type === "add" ? "+" : row.type === "del" ? "−" : " ";
  return `<span class="diff-line ${row.type}"><span class="diff-gutter" aria-hidden="true">${row.old || ""}</span><span class="diff-gutter" aria-hidden="true">${row.new || ""}</span><span class="diff-sign" aria-hidden="true">${sign}</span><span class="line-text">${highlight(row.text)}</span></span>`;
}
function renderDiff(before, after, label = "File changes") {
  const rows = foldContext(lineDiff(before, after));
  if (!rows.length)
    return '<p class="diff-empty">This file is empty in both snapshots.</p>';
  return `<div class="diff-lines" role="region" aria-label="${esc(label)}" tabindex="0">${rows
    .map((row) =>
      row.type === "fold"
        ? `<details class="diff-fold"><summary>${row.rows.length} unchanged lines</summary>${row.rows.map(diffRow).join("")}</details>`
        : diffRow(row),
    )
    .join("")}</div>`;
}
function statsLabel(before, after) {
  const { added, removed } = diffStats(before, after);
  return `<span class="diff-stats"><span class="added">+${added}</span><span class="removed">−${removed}</span></span>`;
}
