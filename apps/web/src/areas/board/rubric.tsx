import { AddButton } from "../../components/actions.tsx";
import { useRef, useState } from "react";
import { Icon } from "../../lib/icons.tsx";
import "./rubric.css";

export function TaskRubric({
  criteria,
  onChange,
  writable,
}: {
  criteria: string[];
  onChange: (criteria: string[]) => void;
  writable: boolean;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const [original, setOriginal] = useState("");
  const editButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  const focusRow = (index: number | null) =>
    queueMicrotask(() => {
      (index === null ? addButton.current : (editButtons.current[index] ?? addButton.current))?.focus();
    });
  const edit = (index: number) => {
    setOriginal(criteria[index] ?? "");
    setEditing(index);
  };
  const finish = () => {
    if (editing === null) return;
    const next = criteria.map((value) => value.trim());
    onChange(next.filter((value, index) => index !== editing || value));
    setEditing(null);
    focusRow(next[editing] ? editing : null);
  };
  const cancel = () => {
    onChange(criteria.flatMap((value, index) => (index === editing ? (original ? [original] : []) : [value])));
    setEditing(null);
    focusRow(original ? editing : null);
  };
  return (
    <section className="task-rubric field" aria-label="Done when">
      <h3>Done when</h3>
      {criteria.length > 0 && (
        <ul className="rubric-list">
          {criteria.map((criterion, index) => (
            <li key={index}>
              <span className="rubric-bullet" aria-hidden="true">
                •
              </span>
              {writable && editing === index ? (
                <div className="rubric-edit-row">
                  <input
                    aria-label={`Done when criterion ${index + 1}`}
                    maxLength={200}
                    value={criterion}
                    autoFocus
                    onChange={(event) =>
                      onChange(criteria.map((value, i) => (i === index ? event.target.value : value)))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        if (event.key === "Enter") finish();
                        else cancel();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Finish criterion ${index + 1}`}
                    onClick={finish}
                  >
                    <Icon name="check" size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove criterion ${index + 1}`}
                    onClick={() => {
                      onChange(criteria.filter((_, i) => i !== index));
                      setEditing(null);
                      focusRow(null);
                    }}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ) : (
                <>
                  <span className="rubric-text">{criterion}</span>
                  {writable && (
                    <button
                      className="rubric-text-action"
                      type="button"
                      aria-label={`Edit criterion ${index + 1}`}
                      ref={(element) => {
                        editButtons.current[index] = element;
                      }}
                      onClick={() => edit(index)}
                    >
                      Edit
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {writable && criteria.length < 8 && editing === null && (
        <AddButton
          ref={addButton}
          onClick={() => {
            onChange([...criteria, ""]);
            edit(criteria.length);
          }}
        >
          {criteria.length ? "Add criterion" : "Add what done means"}
        </AddButton>
      )}
      {!writable && !criteria.length && <p className="meta">No criteria added.</p>}
    </section>
  );
}
