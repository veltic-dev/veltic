import type { Person, Project } from "@veltic/shared";
import { useEffect, useId, useState, type ReactElement, type ReactNode } from "react";
import { shortSha, statusLabel } from "./format.ts";

export function CommitSha({ sha }: { sha: string | null | undefined }) {
  return sha ? (
    <span className="mono commit-sha" title={sha}>
      {shortSha(sha)}
    </span>
  ) : null;
}

/* A page waiting for its first data. The line appears after a moment, so fast loads don't
   flash; a failed request says so and offers Try again instead of waiting forever. */
export function PageLoading({ label, failed, retry }: { label: string; failed?: boolean; retry?: () => void }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 300);
    return () => clearTimeout(timer);
  }, []);
  if (failed)
    return (
      <section className="empty" role="alert">
        <h1>This page didn’t load</h1>
        <p>Check your connection, then try again.</p>
        {retry && (
          <button type="button" className="button" onClick={retry}>
            Try again
          </button>
        )}
      </section>
    );
  return (
    <section className="empty page-loading" role="status" aria-busy="true">
      {shown && <p>{label}</p>}
    </section>
  );
}

/* The mockups' small building blocks (mockups-mvp/app.js), with the same markup and classes. */
export function Avatar({ person }: { person?: Person | undefined }) {
  if (!person) return null;
  const alt = person.id.endsWith("sarah") ? " sarah" : "";
  return (
    <span className={`avatar${alt}`} title={person.name} aria-label={person.name}>
      {person.initials}
    </span>
  );
}

export function Glyph({
  project,
  size = "",
}: {
  project: Pick<Project, "color" | "mark"> & { icon?: string; image?: string };
  size?: string;
}) {
  const kind = project.image ? " is-image" : project.icon ? " is-emoji" : "";
  return (
    <span className={`project-glyph ${project.color}${kind}${size ? ` ${size}` : ""}`} aria-hidden="true">
      {project.image ? <img src={project.image} alt="" /> : project.icon || project.mark}
    </span>
  );
}

export function StatePill({ status, label }: { status: string; label?: string }) {
  return (
    <span className="state">
      <span className={`dot ${status}`} />
      {label ?? statusLabel[status] ?? status}
    </span>
  );
}

export const TabIndicator = () => <span className="tab-indicator" aria-hidden="true" />;

/* A labelled field: the label wraps the control, as the mockups' field() helper does. */
export function Field({
  label,
  children,
  className = "",
}: {
  label: ReactNode;
  children: ReactElement;
  className?: string;
}) {
  const id = useId();
  return (
    <label className={`field ${className}`.trim()}>
      <span id={id}>{label}</span>
      {children}
    </label>
  );
}

export const PrototypeTag = ({ onClick }: { onClick?: () => void }) => (
  <button type="button" className="demo-tag" title="What is simulated in this build" onClick={onClick}>
    Prototype
  </button>
);
