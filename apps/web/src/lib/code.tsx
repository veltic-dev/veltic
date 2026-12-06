import { useState, type ReactNode } from "react";
import { binaryFile } from "@veltic/shared";
import { BinaryFileView } from "./binary-file.tsx";
import { Icon } from "./icons.tsx";
import { RedactedText } from "../areas/secrets/redaction.tsx";

/* Code and file views shared by repositories and workspaces (mockups-mvp/app.js
   fileViewer, tree and highlight). */
const SYNTAX =
  /(\/\/.*$|#.*$)|('(?:[^'\\]|\\.)*'?|"(?:[^"\\]|\\.)*"?|`(?:[^`\\]|\\.)*`?)|(<\/?[A-Za-z][\w.]*)|\b(import|from|export|default|function|const|let|var|return|async|await|if|else|type|interface|new|for|of|in|try|catch|throw|fn|pub|use|mod|struct|impl|match|mut)\b|\b(true|false|null|undefined|\d+(?:\.\d+)?)\b|([A-Za-z_$][\w$]*)(?=\()/g;
const SYNTAX_CLASS = ["comment", "string", "tag", "keyword", "literal", "call"];

export function highlight(line: string): ReactNode[] {
  if (/\[secret:[A-Z_][A-Z0-9_]*\]/.test(line))
    return line
      .split(/(\[secret:[A-Z_][A-Z0-9_]*\])/g)
      .map((part, index) =>
        part.startsWith("[secret:") ? (
          <RedactedText key={index} text={part} />
        ) : (
          <span key={index}>{highlight(part)}</span>
        ),
      );
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of line.matchAll(SYNTAX)) {
    const kind = SYNTAX_CLASS[match.slice(1).findIndex((group) => group !== undefined)];
    const index = match.index ?? 0;
    if (kind === "comment" && match[1]?.startsWith("#") && index && /\S/.test(line.slice(0, index))) continue;
    out.push(
      line.slice(last, index),
      <span key={index} className={`syntax-${kind}`}>
        {match[0]}
      </span>,
    );
    last = index + match[0].length;
  }
  out.push(line.slice(last));
  return out;
}

export function CodeLines({ text, label = "File contents" }: { text: string; label?: string }) {
  return (
    <pre className="code-lines" tabIndex={0} aria-label={label}>
      {text.split("\n").map((line, i) => (
        <span key={i} className="code-line">
          <span className="line-number" aria-hidden="true">
            {i + 1}
          </span>
          <span className="line-text">{highlight(line)}</span>
        </span>
      ))}
    </pre>
  );
}

type Tree = { [name: string]: Tree | string };
function buildTree(files: Record<string, string>) {
  const root: Tree = {};
  for (const file of Object.keys(files)) {
    const bits = file.split("/");
    let node = root;
    bits.forEach((bit, i) => {
      if (i === bits.length - 1) node[bit] = file;
      else node = (node[bit] as Tree) ?? (node[bit] = {});
    });
  }
  return root;
}

export function FileViewer({
  files,
  repos,
  repo,
  onRepo,
  readOnlyLabel,
  modified = () => false,
  initialFile,
  renderFile,
  onLoadMore,
  loadingMore,
}: {
  files: Record<string, string>;
  repos: string[];
  repo: string;
  onRepo?: (repo: string) => void;
  readOnlyLabel: string;
  modified?: (path: string) => boolean;
  /* Opens on this file when it exists, like the mockups' ?file= parameter. */
  initialFile?: string | undefined;
  renderFile?: ((path: string) => ReactNode) | undefined;
  onLoadMore?: (() => void) | undefined;
  loadingMore?: boolean | undefined;
}) {
  const paths = Object.keys(files);
  const [chosen, setChosen] = useState<string | undefined>(initialFile);
  const file = chosen && chosen in files ? chosen : (paths.find((p) => p.endsWith("login.tsx")) ?? paths[0]);
  if (!file)
    return (
      <div className="empty">
        <h2>No files yet</h2>
        <p>Start an agent to add the first files to this repository.</p>
      </div>
    );
  const binary = binaryFile(files[file] ?? "", file);
  const branch = (node: Tree): ReactNode =>
    Object.entries(node)
      .sort(([a, x], [b, y]) => Number(typeof x === "string") - Number(typeof y === "string") || a.localeCompare(b))
      .map(([name, value]) =>
        typeof value === "string" ? (
          <button
            key={value}
            className={`file-button ${value === file ? "active" : ""}`}
            aria-label={`Open ${value}`}
            onClick={() => setChosen(value)}
          >
            <Icon name="file" size={12} />
            <span>{name}</span>
            {modified(value) && (
              <span className="modified" aria-label="Modified">
                M
              </span>
            )}
          </button>
        ) : (
          <details key={name} open>
            <summary>
              <Icon name="folder" size={12} />
              {name}
            </summary>
            {branch(value)}
          </details>
        ),
      );
  return (
    <div className="files-layout">
      <nav className="file-tree" aria-label="Repository files">
        <label>
          <span className="sr-only">Selected repository</span>
          <select id="file-repo" value={repo} disabled={!onRepo} onChange={(e) => onRepo?.(e.target.value)}>
            {repos.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        {branch(buildTree(files))}
        {onLoadMore && (
          <button className="button" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? "Loading files…" : "Load more files"}
          </button>
        )}
      </nav>
      <section className="code-pane" aria-label="File viewer">
        <div className="code-heading">
          <span>{file}</span>
          <span className="meta">{readOnlyLabel}</span>
        </div>
        {renderFile ? (
          renderFile(file)
        ) : binary ? (
          <BinaryFileView file={file} binary={binary} />
        ) : (
          <CodeLines text={files[file] ?? ""} />
        )}
      </section>
    </div>
  );
}
