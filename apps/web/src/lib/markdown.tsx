import type { ReactNode } from "react";
import { RedactedText } from "../areas/secrets/redaction.tsx";

/* A small, safe markdown subset for agent messages: paragraphs, headings, bullet and
   numbered lists, fenced code, inline code, bold, italics and http(s) links. It builds React
   elements, so nothing the agent writes is ever treated as HTML. */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^```(\w*)/.exec(line);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i++]!);
      i++;
      blocks.push(
        <pre key={blocks.length} className="md-code">
          <code>
            <RedactedText text={code.join("\n")} />
          </code>
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)/.exec(line);
    if (heading) {
      blocks.push(
        <p key={blocks.length} className="md-heading">
          <strong>{inline(heading[2]!)}</strong>
        </p>,
      );
      i++;
      continue;
    }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*([-*]|\d+[.)])\s+/, ""));
        i++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={blocks.length} className="md-list">
          {items.map((item, n) => (
            <li key={n}>{inline(item)}</li>
          ))}
        </List>,
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(```|#{1,4}\s|\s*([-*]|\d+[.)])\s+)/.test(lines[i]!))
      para.push(lines[i++]!);
    blocks.push(<p key={blocks.length}>{inline(para.join("\n"))}</p>);
  }
  return <>{blocks}</>;
}

const TOKEN = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
function inline(text: string): ReactNode[] {
  return text.split(TOKEN).map((part, i) => {
    if (!part) return null;
    if (part.startsWith("`") && part.endsWith("`"))
      return (
        <code key={i}>
          <RedactedText text={part.slice(1, -1)} />
        </code>
      );
    if ((part.startsWith("**") || part.startsWith("__")) && part.length > 4)
      return (
        <strong key={i}>
          <RedactedText text={part.slice(2, -2)} />
        </strong>
      );
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2)
      return (
        <em key={i}>
          <RedactedText text={part.slice(1, -1)} />
        </em>
      );
    const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(part);
    if (link)
      return (
        <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer">
          <RedactedText text={link[1]!} />
        </a>
      );
    return <RedactedText key={i} text={part} />;
  });
}
