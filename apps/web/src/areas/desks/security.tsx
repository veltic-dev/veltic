import type { ProductFinding } from "@veltic/shared";

export function SecurityTitle({ finding }: { finding: ProductFinding }) {
  if (finding.security?.advisoryId?.startsWith("MAL-") && finding.security.package)
    return (
      <>
        Malicious package <code>{finding.security.package}</code>
      </>
    );
  if (finding.security?.kind === "secret") return <>{finding.title.replace(/ in published code$/, "")}</>;
  return <>{finding.title}</>;
}
export function SecurityDetails({ finding }: { finding: ProductFinding }) {
  const security = finding.security;
  if (!security) return null;
  const advisories = [
    ...new Set([security.advisoryId, ...(security.aliases ?? [])].filter((id): id is string => Boolean(id))),
  ];
  return (
    <div className="desk-security-details">
      {security.package && (
        <p>
          <code>
            {security.package} {security.versions?.join(", ")}
            {security.fixedVersions?.length ? ` → ${security.fixedVersions.join(", ")}` : ""}
          </code>
        </p>
      )}
      {advisories.length > 0 && (
        <p>
          {advisories.map((id) => (
            <a
              key={id}
              href={`https://osv.dev/vulnerability/${encodeURIComponent(id)}`}
              target="_blank"
              rel="noreferrer"
            >
              {id}
            </a>
          ))}
        </p>
      )}
      {security.locations?.map((location, index) => (
        <p key={index}>
          <code>
            {location.path}
            {location.line ? `:${location.line}` : ""}
          </code>
          {security.kind === "secret" && " · value hidden"}
        </p>
      ))}
    </div>
  );
}
