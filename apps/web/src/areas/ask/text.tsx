import { Link } from "@tanstack/react-router";
import type { AskRef } from "@veltic/shared";
import type { ReactNode } from "react";
import { useProjects } from "../../lib/session.ts";
import { Glyph } from "../../lib/ui.tsx";
import { usePhoneAsk } from "./presentation.ts";

/* An answer's text (mockups-mvp/ask.js askFormat): short paragraphs and "- " lists, **bold**,
   and tokens the server resolved into links. A token without a ref renders as plain words. */
const TOKEN = /(\[(?:agent|task|project):[A-Za-z0-9_-]+\]|\*\*[^*]+\*\*)/g;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function Ref({ token, refs }: { token: string; refs: Record<string, AskRef> }) {
  const projects = useProjects();
  const phone = usePhoneAsk();
  const ref = refs[token];
  if (!ref) return <>{token.slice(1, -1).split(":")[1]}</>;
  if (ref.kind === "agent")
    return (
      <Link
        className="ask-ref"
        {...(phone
          ? { to: "/m/agents/$workspaceId" as const, params: { workspaceId: ref.id } }
          : { to: "/agents/$agentId" as const, params: { agentId: ref.id } })}
        search={{}}
      >
        <span className={`dot ${ref.status ?? ""}`} aria-hidden="true" />
        {ref.label}
      </Link>
    );
  if (ref.kind === "task")
    return (
      <Link
        className="ask-ref task"
        to={phone ? "/m/projects/$projectId" : "/projects/$projectId"}
        params={{ projectId: ref.projectId }}
        search={{ task: ref.id }}
      >
        <span className="ask-ref-id">{ref.key}</span>
        {clip(ref.label, 38)}
      </Link>
    );
  const project = projects.data?.find((p) => p.id === ref.id);
  return (
    <Link
      className="ask-ref project"
      to={phone ? "/m/projects/$projectId" : "/projects/$projectId"}
      params={{ projectId: ref.id }}
      search={{}}
    >
      {project && <Glyph project={project} size="small" />}
      {ref.label}
    </Link>
  );
}

export function AskInline({ text, refs }: { text: string; refs: Record<string, AskRef> }) {
  return (
    <>
      {text.split(TOKEN).map((part, i): ReactNode => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4)
          return <strong key={i}>{part.slice(2, -2)}</strong>;
        if (/^\[(agent|task|project):/.test(part)) return <Ref key={i} token={part} refs={refs} />;
        return part;
      })}
    </>
  );
}

export function AskText({
  text,
  refs,
  partial = false,
}: {
  text: string;
  refs: Record<string, AskRef>;
  partial?: boolean;
}) {
  let source = text;
  if (partial) {
    source = source.replace(/\[[^\]\n]*$/, "");
    if ((source.match(/\*\*/g) ?? []).length % 2) source = source.replace(/\*\*(?!.*\*\*)/, "");
  }
  const blocks: Array<{ kind: "p" | "ul"; lines: string[] }> = [];
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    const last = blocks.at(-1);
    if (!line) blocks.push({ kind: "p", lines: [] });
    else if (item) {
      if (last?.kind === "ul") last.lines.push(item[1]!);
      else blocks.push({ kind: "ul", lines: [item[1]!] });
    } else if (last?.kind === "p") last.lines.push(line);
    else blocks.push({ kind: "p", lines: [line] });
  }
  return (
    <>
      {blocks
        .filter((b) => b.lines.length)
        .map((b, i) =>
          b.kind === "ul" ? (
            <ul key={i}>
              {b.lines.map((line, j) => (
                <li key={j}>
                  <AskInline text={line} refs={partial ? {} : refs} />
                </li>
              ))}
            </ul>
          ) : (
            <p key={i}>
              <AskInline text={b.lines.join(" ")} refs={partial ? {} : refs} />
            </p>
          ),
        )}
    </>
  );
}
