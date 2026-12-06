import { ID_COLORS, ID_ICONS } from "@veltic/shared";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../lib/icons.tsx";

/* Project and organisation identity (mockups-mvp/identity.js): an icon, letter or uploaded
   logo on one of eight colours. The picker is a popover inside the settings dialog. */
export interface Identity {
  color: string;
  icon: string;
  image: string;
  name: string;
}
export const idColor = (id: string | undefined) => (id && id in ID_COLORS ? id : "violet");
export const idMonogram = (name: string) => (String(name || "?").trim()[0] || "?").toUpperCase();
export const idGlyphClass = (e: Pick<Identity, "color" | "icon" | "image">) =>
  `${idColor(e.color)}${e.image ? " is-image" : e.icon ? " is-emoji" : ""}`;
export function GlyphInner({ entity }: { entity: Pick<Identity, "icon" | "image" | "name"> & { mark?: string } }) {
  if (entity.image) return <img src={entity.image} alt="" />;
  return <>{entity.icon || entity.mark || idMonogram(entity.name)}</>;
}
/* The organisation's mark: its logo, emoji or letter on its colour (identity.js orgMark). */
export function OrgMark({
  org,
  size = "",
}: {
  org: Pick<Identity, "color" | "icon" | "image" | "name">;
  size?: string;
}) {
  return (
    <span
      className={`org-mark ${idGlyphClass({ ...org, color: org.color || "slate" })} ${size}`.trim()}
      aria-hidden="true"
    >
      <GlyphInner entity={org} />
    </span>
  );
}

/* Shrinks an uploaded logo to a 96px square PNG. */
function readLogo(file: File | undefined) {
  return new Promise<string>((resolve, reject) => {
    if (!file || !/^image\/(png|jpeg|webp|svg\+xml|gif)$/.test(file.type) || file.size > 2_000_000)
      return reject(new Error("Choose a PNG, JPEG, WebP or SVG image under 2 MB."));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("That image could not be read."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("That image could not be read."));
      img.onload = () => {
        const size = 96;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext("2d");
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx?.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        resolve(canvas.toDataURL("image/png"));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function Picker({
  value,
  kind,
  onChange,
  anchor,
  onClosed,
}: {
  value: Identity;
  kind: "project" | "org";
  onChange: (next: Identity) => void;
  anchor: HTMLElement;
  onClosed: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState("");
  const color = idColor(value.color);
  useLayoutEffect(() => {
    const picker = ref.current;
    if (!picker) return;
    picker.showPopover();
    const box = anchor.getBoundingClientRect();
    const width = picker.offsetWidth;
    const height = picker.offsetHeight;
    picker.style.left = `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
    picker.style.top = `${box.bottom + height + 8 > innerHeight ? Math.max(8, box.top - height - 8) : box.bottom + 8}px`;
    (picker.querySelector<HTMLElement>('[aria-checked="true"]') ?? picker.querySelector("button"))?.focus();
    // Placed once when it opens; later changes keep its position.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const picker = ref.current;
    if (!picker) return;
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState !== "closed") return;
      if (picker.contains(document.activeElement) || document.activeElement === document.body) anchor.focus();
      onClosed();
    };
    picker.addEventListener("toggle", onToggle);
    return () => picker.removeEventListener("toggle", onToggle);
  }, [anchor, onClosed]);
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const group = target.closest('[role="radiogroup"]');
    if (!group || !["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) return;
    const items = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    const columns = group.classList.contains("id-icons") ? 9 : items.length;
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? columns : -columns;
    const next = items[(items.indexOf(target) + step + items.length) % items.length];
    e.preventDefault();
    next?.click();
    next?.focus();
  };
  return createPortal(
    <div
      ref={ref}
      id="id-picker"
      className="id-picker"
      popover="auto"
      role="dialog"
      aria-label={kind === "org" ? "Organisation logo and colour" : "Project icon and colour"}
      onKeyDown={keys}
    >
      <div className="id-picker-preview">
        <span className={`project-glyph large ${idGlyphClass(value)}`} aria-hidden="true">
          <GlyphInner entity={value} />
        </span>
        <div>
          <strong>{value.name || (kind === "org" ? "Your organisation" : "Your project")}</strong>
          <small>
            Shown in the {kind === "org" ? "breadcrumb and settings" : "switcher, breadcrumb and browser tab"}
          </small>
        </div>
      </div>
      <div className="id-picker-section">
        <span className="id-picker-label" id="id-color-label">
          Colour
        </span>
        <div className="id-swatches" role="radiogroup" aria-labelledby="id-color-label">
          {Object.entries(ID_COLORS).map(([id, c]) => (
            <button
              key={id}
              type="button"
              role="radio"
              className={`id-swatch ${id}`}
              aria-checked={id === color}
              aria-label={c.name}
              title={c.name}
              onClick={() => onChange({ ...value, color: id })}
            />
          ))}
        </div>
      </div>
      <div className="id-picker-section">
        <span className="id-picker-label" id="id-icon-label">
          Icon
        </span>
        <div className="id-icons" role="radiogroup" aria-labelledby="id-icon-label">
          <button
            type="button"
            role="radio"
            className="id-icon id-letter"
            aria-checked={!value.icon && !value.image}
            aria-label={`Letter ${idMonogram(value.name)}`}
            title="Letter"
            onClick={() => onChange({ ...value, icon: "", image: "" })}
          >
            {idMonogram(value.name)}
          </button>
          {ID_ICONS.map((icon) => (
            <button
              key={icon}
              type="button"
              role="radio"
              className="id-icon"
              aria-checked={value.icon === icon && !value.image}
              aria-label={icon}
              onClick={() => onChange({ ...value, icon, image: "" })}
            >
              {icon}
            </button>
          ))}
        </div>
      </div>
      <div className="id-picker-foot">
        <label className="button small ghost id-upload">
          <Icon name="upload" size={13} />
          <span>{value.image ? "Replace logo" : "Upload logo"}</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            onChange={async (e) => {
              try {
                onChange({ ...value, image: await readLogo(e.target.files?.[0]) });
                setNote("");
              } catch (error) {
                setNote(error instanceof Error ? error.message : "That image could not be read.");
              }
            }}
          />
        </label>
        {value.image && (
          <button type="button" className="button small ghost" onClick={() => onChange({ ...value, image: "" })}>
            Remove logo
          </button>
        )}
        <span className="id-picker-note" role="status">
          {note}
        </span>
      </div>
    </div>,
    anchor.closest("dialog") ?? document.body,
  );
}

/* A glyph button that opens the picker; the form keeps the value (identity.js idField). */
export function IdField({
  value,
  onChange,
  kind = "project",
  label = "Icon and colour",
}: {
  value: Identity;
  onChange: (next: Identity) => void;
  kind?: "project" | "org";
  label?: string;
}) {
  const closedAt = useRef(0);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <div className="id-field">
      <button
        type="button"
        className="id-trigger"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-label={label}
        onClick={(e) => {
          const target = e.currentTarget;
          if (Date.now() - closedAt.current > 300) setAnchor((a) => (a ? null : target));
        }}
      >
        <span className={`project-glyph large ${idGlyphClass(value)}`} aria-hidden="true">
          <GlyphInner entity={value} />
        </span>
        <span className="id-trigger-edit" aria-hidden="true">
          <Icon name="edit" size={11} />
        </span>
      </button>
      <div>
        <strong>{label}</strong>
        <p>
          {kind === "org"
            ? "Upload your logo or pick a colour and letter."
            : "Pick an icon, letter or logo and a colour. It marks this project’s browser tab."}
        </p>
      </div>
      {anchor && (
        <Picker
          value={value}
          kind={kind}
          onChange={onChange}
          anchor={anchor}
          onClosed={() => {
            closedAt.current = Date.now();
            setAnchor(null);
          }}
        />
      )}
    </div>
  );
}
