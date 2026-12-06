import { useLayoutEffect, useRef, useState } from "react";
import type { RunSummaryContent } from "@veltic/shared";
import { Field } from "../../lib/ui.tsx";
import { money } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useApprovedRunSummary } from "./data.ts";

function DraftText({
  label,
  value,
  onChange,
  autoFocus = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const resize = () => {
      const style = getComputedStyle(element);
      const line = parseFloat(style.lineHeight);
      const inset = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + 2;
      element.style.height = "auto";
      const contentHeight = value ? element.scrollHeight + 2 : line * 2 + inset;
      element.style.height = `${Math.min(line * 6 + inset, Math.max(line * 2 + inset, contentHeight))}px`;
    };
    resize();
    let width = element.getBoundingClientRect().width;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      const nextWidth = element.getBoundingClientRect().width;
      if (width === nextWidth) return;
      width = nextWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [value]);
  return (
    <textarea
      aria-label={label}
      ref={ref}
      rows={2}
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function CostFacts({ content }: { content: RunSummaryContent }) {
  if (!content.cost) return null;
  return (
    <p className="meta run-summary-facts">
      Cost {money(content.cost.total)} · model {money(content.cost.model)} · compute {money(content.cost.compute)}
    </p>
  );
}

function CheckFacts({ checks }: { checks: RunSummaryContent["checks"] }) {
  const results = checks.filter((check) => check.status !== "unknown");
  return (
    <section className="run-summary-checks" aria-label="Checks">
      <h4>Checks</h4>
      {results.length ? (
        results.map((check, i) => (
          <p className={`summary-check ${check.status}`} key={i}>
            <Icon
              name={check.status === "passed" ? "checkCircle" : check.status === "failed" ? "alert" : "clock"}
              size={13}
            />
            <span>
              {check.name} · {check.status}
            </span>
          </p>
        ))
      ) : (
        <p className="meta">No checks ran yet</p>
      )}
    </section>
  );
}

export function SummaryEditor({
  value,
  onChange,
}: {
  value: RunSummaryContent;
  onChange: (value: RunSummaryContent) => void;
}) {
  const [note, setNote] = useState(value.decisions.length > 0);
  return (
    <div className="run-summary-editor">
      <CostFacts content={value} />
      <label className="check-option">
        <input
          type="checkbox"
          checked={value.includeCost ?? false}
          onChange={(e) => onChange({ ...value, includeCost: e.target.checked })}
        />
        <span>Include spend in the shared summary</span>
      </label>
      {value.plan.length > 0 && (
        <Field label="Plan">
          <DraftText
            label="Plan"
            value={value.plan.join("\n")}
            onChange={(text) => onChange({ ...value, plan: text.split("\n") })}
          />
        </Field>
      )}
      {value.commands.length > 0 && (
        <section aria-label="Commands run">
          <h4>Commands run</h4>
          <ul className="summary-commands">
            {value.commands.map((command, i) => (
              <li key={i}>
                <code className="mono">{command}</code>
                <button
                  type="button"
                  className="button small ghost"
                  aria-label={`Remove command: ${command}`}
                  onClick={() => onChange({ ...value, commands: value.commands.filter((_, index) => index !== i) })}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <CheckFacts checks={value.checks} />
      {note ? (
        <Field label="Decisions">
          <DraftText
            label="Decisions"
            autoFocus={!value.decisions.length}
            value={value.decisions.join("\n")}
            onChange={(text) => onChange({ ...value, decisions: text.split("\n") })}
          />
        </Field>
      ) : (
        <button type="button" className="button small ghost" onClick={() => setNote(true)}>
          + Add a note
        </button>
      )}
    </div>
  );
}

export function SummaryContent({ content }: { content: RunSummaryContent }) {
  return (
    <div className="run-summary-content">
      <CostFacts content={content} />
      {(
        [
          ["Plan", content.plan],
          ["Commands run", content.commands],
          ["Decisions", content.decisions],
        ] as Array<[string, string[]]>
      )
        .filter(([, values]) => values.length > 0)
        .map(([label, values]) => (
          <section key={label}>
            <h4>{label}</h4>
            {values.map((line, i) => (
              <p className={label === "Commands run" ? "mono" : ""} key={i}>
                {line}
              </p>
            ))}
          </section>
        ))}
      <CheckFacts checks={content.checks} />
    </div>
  );
}

export function ApprovedSummary({ shareId }: { shareId: string }) {
  const summary = useApprovedRunSummary(shareId);
  if (summary.isPending)
    return (
      <p className="meta" role="status">
        Loading build summary…
      </p>
    );
  if (summary.isError)
    return (
      <p className="meta" role="alert">
        Build summary couldn't load.{" "}
        <button className="text-button" onClick={() => void summary.refetch()}>
          Try again
        </button>
      </p>
    );
  if (!summary.data) return null;
  return (
    <details className="rv-disclosure">
      <summary>How it was built</summary>
      <SummaryContent content={summary.data.content} />
    </details>
  );
}
