import { Icon } from "../../lib/icons.tsx";
import "./agent-secrets.css";

const REDACTED = /(\[secret:[A-Z_][A-Z0-9_]*\])/g;

export function RedactedText({ text }: { text: string }) {
  return text.split(REDACTED).map((part, index) =>
    /^\[secret:[A-Z_][A-Z0-9_]*\]$/.test(part) ? (
      <span
        key={index}
        className="secret-redaction"
        title="Value hidden"
        aria-label={`${part.slice(8, -1)}, value hidden`}
      >
        <Icon name="key" size={11} />
        {part.slice(8, -1)}
      </span>
    ) : (
      part
    ),
  );
}
