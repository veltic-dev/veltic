import { ID_COLORS, ID_ICONS, idColor, idMonogram, type IdColor } from "@veltic/shared";
import { useRef, useState } from "react";
import { Icon } from "../../lib/icons.tsx";
import { usePopover } from "../../shell/popover.ts";

/* The identity picker (mockups-mvp/identity.js): colour and icon radio groups and a logo
   upload, resized to 96px. It lives inside the dialog that opened it, so it stays usable
   in the dialog's top layer. */
export interface Identity {
  icon: string;
  color: string;
  image: string;
}

export function IdentityGlyph({ value, name, large = true }: { value: Identity; name: string; large?: boolean }) {
  const kind = value.image ? " is-image" : value.icon ? " is-emoji" : "";
  return (
    <span className={`project-glyph${large ? " large" : ""} ${idColor(value.color)}${kind}`} aria-hidden="true">
      {value.image ? <img src={value.image} alt="" /> : value.icon || idMonogram(name)}
    </span>
  );
}

export function readLogo(file: File | undefined): Promise<string> {
  return new Promise((resolve, reject) => {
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
        if (!ctx) return reject(new Error("That image could not be read."));
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        resolve(canvas.toDataURL("image/png"));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function place(menu: HTMLElement, trigger: HTMLElement) {
  const box = trigger.getBoundingClientRect();
  const height = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${box.bottom + height + 8 > innerHeight ? Math.max(8, box.top - height - 8) : box.bottom + 8}px`;
}

export function IdentityPicker({
  anchor,
  value,
  name,
  onChange,
  onClosed,
  kind = "project",
}: {
  anchor: HTMLElement | null;
  value: Identity;
  name: string;
  onChange: (next: Identity) => void;
  onClosed: () => void;
  kind?: "project" | "org";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState("");
  usePopover(ref, anchor, { place, onClosed, focus: '[aria-checked="true"]' });
  const color = idColor(value.color);
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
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
  return (
    <div
      ref={ref}
      id="id-picker"
      className="id-picker"
      popover="auto"
      role="dialog"
      aria-label={kind === "org" ? "Organisation logo and colour" : "Project icon and colour"}
      onKeyDown={keys}
    >
      {anchor && (
        <>
          <div className="id-picker-preview">
            <IdentityGlyph value={value} name={name} />
            <div>
              <strong>{name || (kind === "org" ? "Your organisation" : "Your project")}</strong>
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
              {(Object.keys(ID_COLORS) as IdColor[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  className={`id-swatch ${id}`}
                  aria-checked={id === color}
                  aria-label={ID_COLORS[id].name}
                  title={ID_COLORS[id].name}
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
                aria-label={`Letter ${idMonogram(name)}`}
                title="Letter"
                onClick={() => onChange({ ...value, icon: "", image: "" })}
              >
                {idMonogram(name)}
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
                    setNote("");
                    onChange({ ...value, image: await readLogo(e.target.files?.[0]) });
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
        </>
      )}
    </div>
  );
}
