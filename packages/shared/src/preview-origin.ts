export const DEFAULT_PREVIEW_ORIGIN = "http://{id}.preview.localhost:8788";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function templateUrl(template: string) {
  if (template.split("{id}").length !== 2) throw new Error("PREVIEW_ORIGIN needs one {id} hostname placeholder");
  let marker = "veltic-preview-placeholder";
  while (template.toLowerCase().includes(marker)) marker += "x";
  const url = new URL(template.replace("{id}", marker));
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.hostname.split(marker).length !== 2 ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("PREVIEW_ORIGIN must be an HTTP origin with {id} in its hostname");
  return { url, marker };
}

export function formatPreviewOrigin(workspaceId: string, template = DEFAULT_PREVIEW_ORIGIN) {
  if (!UUID.test(workspaceId)) throw new Error("Invalid preview workspace id");
  const { url, marker } = templateUrl(template);
  url.hostname = url.hostname.replace(marker, workspaceId.toLowerCase());
  return url.origin;
}

// Ports may be omitted by reverse proxies; only the configured hostname shape grants a workspace.
export function previewWorkspaceId(host: string, template = DEFAULT_PREVIEW_ORIGIN): string | null {
  const { url: configured, marker } = templateUrl(template);
  if (!/^[a-z0-9.-]+(?::\d+)?$/i.test(host)) return null;
  const hostname = host.split(":")[0]!.toLowerCase();
  const [prefix, suffix] = configured.hostname.split(marker) as [string, string];
  if (!hostname.startsWith(prefix) || !hostname.endsWith(suffix)) return null;
  const id = hostname.slice(prefix.length, suffix ? -suffix.length : undefined);
  return UUID.test(id) ? id : null;
}
