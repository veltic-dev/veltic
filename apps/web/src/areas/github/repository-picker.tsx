import { useEffect, useId, useRef, useState, type Ref } from "react";
import { MAX_IMPORT_REPOSITORIES, npGithub } from "@veltic/shared";
import { Icon } from "../../lib/icons.tsx";
import { useGitHubRepositories } from "./data.ts";
import "./repository-picker.css";

const accessNote =
  "GitHub access lets Veltic reach these repositories. Only repositories you select here are added to this project.";

export function GitHubRepositoryPicker({
  value,
  onChange,
  inputRef,
  live,
  existing,
}: {
  value: string[];
  onChange: (value: string[]) => void;
  inputRef?: Ref<HTMLInputElement>;
  live: boolean;
  existing?: { remotes: string[]; projectName: string };
}) {
  const repos = useGitHubRepositories();
  const id = useId();
  const [search, setSearch] = useState("");
  const [manual, setManual] = useState(value.join(", "));
  const lastSelection = useRef(value);
  useEffect(() => {
    if (lastSelection.current !== value) setManual(value.join(", "));
    lastSelection.current = value;
  }, [value]);
  const [limitMessage, setLimitMessage] = useState("");
  const selected = new Set(value.map((remote) => remote.toLowerCase()));
  const unavailable = new Set(existing?.remotes.map((remote) => npGithub(remote).toLowerCase()));
  const limitHint = existing
    ? "Import these repositories, then add more from Repositories."
    : "You can add more from Repositories after creating the project.";
  const change = (next: string[]) => {
    if (next.length > MAX_IMPORT_REPOSITORIES) {
      setLimitMessage(`Choose up to 10 repositories at a time. ${limitHint}`);
      return false;
    }
    setLimitMessage("");
    lastSelection.current = next;
    onChange(next);
    return true;
  };
  const remove = (remote: string) => {
    const next = value.filter((item) => item.toLowerCase() !== remote.toLowerCase());
    change(next);
    setManual(next.join(", "));
  };
  if (repos.isPending)
    return (
      <p className="meta" role="status">
        Loading GitHub repositories…
      </p>
    );
  if (repos.isError)
    return (
      <div className="notice warn" role="alert">
        <span>GitHub repositories couldn't load.</span>
        <button type="button" className="button small" onClick={() => void repos.refetch()}>
          Try again
        </button>
      </div>
    );
  const matches = repos.data.repositories.filter((repo) =>
    repo.fullName.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div className="github-picker">
      <h3 className="github-picker-heading" id={`${id}-heading`}>
        Repositories Veltic can reach on GitHub
      </h3>
      <div className="github-selection-summary" aria-live="polite">
        <span>{value.length} selected</span>
        {value.length > 0 && (
          <>
            <span aria-hidden="true"> · </span>
            <button
              type="button"
              onClick={() => {
                change([]);
                setManual("");
              }}
            >
              Clear
            </button>
          </>
        )}
      </div>
      {value.length > 0 && (
        <ul className="github-selection-chips" aria-label="Selected repositories">
          {value.map((remote) => (
            <li key={remote}>
              <span>{remote}</span>
              <button type="button" aria-label={`Remove ${remote}`} onClick={() => remove(remote)}>
                <Icon name="close" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {repos.data.connected ? (
        <>
          <label className="field">
            <span>Search repositories</span>
            <input
              ref={inputRef}
              type="search"
              autoComplete="off"
              value={search}
              placeholder="Find an owner or repository"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <fieldset
            className="github-repositories"
            aria-labelledby={`${id}-heading`}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              const inputs = Array.from(
                event.currentTarget.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not(:disabled)'),
              );
              if (!inputs.length) return;
              event.preventDefault();
              const index = inputs.indexOf(event.target as HTMLInputElement);
              inputs[(index + (event.key === "ArrowDown" ? 1 : -1) + inputs.length) % inputs.length]?.focus();
            }}
          >
            {matches.length ? (
              matches.map((repo) => {
                const checked = selected.has(repo.fullName.toLowerCase());
                const disabled = unavailable.has(repo.fullName.toLowerCase());
                return (
                  <label className="github-repository" key={repo.fullName.toLowerCase()}>
                    <input
                      type="checkbox"
                      name="github-repository"
                      value={repo.fullName}
                      checked={checked}
                      aria-checked={checked}
                      disabled={disabled}
                      onChange={() => (checked ? remove(repo.fullName) : change([...value, repo.fullName]))}
                    />
                    <Icon name="book" size={16} />
                    <span className="github-repository-copy">
                      <strong>
                        {repo.owner}/<span>{repo.name}</span>
                      </strong>
                      <small>
                        {disabled ? `Already in ${existing?.projectName}` : `Default branch: ${repo.defaultBranch}`}
                      </small>
                    </span>
                    {repo.private && <span className="side-tag">Private</span>}
                  </label>
                );
              })
            ) : (
              <p className="meta">
                {search
                  ? "No repositories match your search."
                  : "No repositories available. Choose repositories on GitHub to import them."}
              </p>
            )}
          </fieldset>
        </>
      ) : (
        <>
          <label className="field">
            <span>GitHub repository</span>
            <input
              ref={inputRef}
              name="remote"
              autoComplete="off"
              spellCheck={false}
              placeholder="owner/repository, owner/another-repository"
              maxLength={2000}
              value={manual}
              onChange={(event) => {
                event.target.setCustomValidity("");
                const raw = event.target.value;
                const parts = raw
                  .split(/[,;\s]+/)
                  .map((part) => part.trim())
                  .filter(Boolean);
                const identities = new Set<string>();
                const next = parts.filter((part) => {
                  const identity = (npGithub(part) || part).toLowerCase();
                  if (identities.has(identity)) return false;
                  identities.add(identity);
                  return true;
                });
                if (change(next)) setManual(raw);
              }}
            />
          </label>
          <p className="meta">
            Separate repositories with commas.{" "}
            {live ? "Veltic imports their files and Git history." : "Simulated: nothing is fetched from GitHub."}
          </p>
        </>
      )}
      <p className="meta github-selection-limit" role="status">
        {limitMessage ||
          (value.length === MAX_IMPORT_REPOSITORIES
            ? `10 selected. ${limitHint}`
            : "Choose up to 10 repositories at a time.")}
      </p>
      {repos.data.manageUrls.map((installation) => (
        <p className="meta github-picker-access" key={installation.url}>
          <a
            href={installation.url}
            target="_blank"
            rel="noreferrer"
            title={accessNote}
            aria-describedby={`${id}-access`}
          >
            Repository not listed? Choose repositories on GitHub
            {repos.data.manageUrls.length > 1 ? ` (${installation.githubAccount})` : ""}
          </a>
        </p>
      ))}
      {repos.data.manageUrls.length > 0 && (
        <span className="sr-only" id={`${id}-access`}>
          {accessNote}
        </span>
      )}
    </div>
  );
}
