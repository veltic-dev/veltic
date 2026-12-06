import { deskDefinition } from "@veltic/shared";
import { useId, useState } from "react";
import { Icon } from "../../lib/icons.tsx";

export function GitHubRepositories({ values, onChange }: { values: string[]; onChange: (values: string[]) => void }) {
  const id = useId();
  const [input, setInput] = useState("");
  const [message, setMessage] = useState("");
  const add = () => {
    const additions = input.split(/[\s,]+/).filter(Boolean);
    if (!additions.length) return;
    const parsed = deskDefinition.shape.sources
      .unwrap()
      .shape.githubRepositories.safeParse([...new Set([...values, ...additions])]);
    if (!parsed.success) {
      setMessage("Use owner/repo, up to 10 repositories.");
      return;
    }
    onChange(parsed.data);
    setInput("");
    setMessage(`Added ${additions.join(", ")}`);
  };
  return (
    <div className="desk-repo-field">
      <label htmlFor={id}>GitHub repositories</label>
      <div className="desk-repo-chips">
        {values.map((repo) => (
          <span className="product-tag mono" key={repo}>
            {repo}
            <button
              type="button"
              aria-label={`Remove ${repo}`}
              onClick={() => {
                onChange(values.filter((v) => v !== repo));
                setMessage(`Removed ${repo}`);
              }}
            >
              <Icon name="close" size={12} />
            </button>
          </span>
        ))}
        <input
          id={id}
          className="mono"
          aria-describedby={`${id}-help`}
          value={input}
          placeholder="owner/repo"
          onChange={(event) => setInput(event.target.value)}
          onBlur={add}
          onKeyDown={(event) => {
            if (["Enter", ",", "Tab"].includes(event.key) && input.trim()) {
              if (event.key !== "Tab") event.preventDefault();
              add();
            }
            if (event.key === "Backspace" && !input && values.length) {
              const last = values.at(-1)!;
              onChange(values.slice(0, -1));
              setMessage(`Removed ${last}`);
            }
          }}
        />
      </div>
      <p className="meta" id={`${id}-help`}>
        Enter or comma adds a repository. Up to 10.
      </p>
      <span className="meta" role="status">
        {message}
      </span>
    </div>
  );
}
