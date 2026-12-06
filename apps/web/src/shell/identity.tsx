import { ID_COLORS, idColor, idMonogram } from "@veltic/shared";
import { useMe } from "../lib/session.ts";

/* Organisation and project identity in the chrome (mockups-mvp/identity.js): the org mark
   in the launcher breadcrumb, and a favicon from the project's glyph so each project's
   browser tab is recognisable. */
interface Entity {
  name?: string;
  mark?: string;
  icon?: string;
  color?: string;
  image?: string | undefined;
}
const DEFAULT_FAVICON = "/favicon.svg";
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function faviconFor(entity: Entity | undefined) {
  if (!entity) return DEFAULT_FAVICON;
  if (entity.image) return entity.image;
  const fill = ID_COLORS[idColor(entity.color)].solid;
  const glyph = entity.icon
    ? `<text x='16' y='23' font-size='19' text-anchor='middle'>${escape(entity.icon)}</text>`
    : `<text x='16' y='22.5' font-family='Arial, Helvetica, sans-serif' font-size='18' font-weight='700' text-anchor='middle' fill='white'>${escape(entity.mark || idMonogram(entity.name))}</text>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='${fill}'/>${glyph}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
export function applyFavicon(entity: Entity | undefined) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.append(link);
  }
  const next = faviconFor(entity);
  if (link.getAttribute("href") === next) return;
  link.setAttribute("href", next);
  link.type = next.startsWith("data:image/svg") || next === DEFAULT_FAVICON ? "image/svg+xml" : "";
}

export function OrgMark({ extra = "" }: { extra?: string }) {
  const me = useMe().data;
  const mark = me?.accountMark ?? { color: "slate", icon: "", image: "" };
  const kind = mark.image ? " is-image" : mark.icon ? " is-emoji" : "";
  return (
    <span className={`org-mark ${idColor(mark.color)}${kind}${extra ? ` ${extra}` : ""}`} aria-hidden="true">
      {mark.image ? <img src={mark.image} alt="" /> : mark.icon || idMonogram(me?.accountName)}
    </span>
  );
}
