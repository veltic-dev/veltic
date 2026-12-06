/* Project and organisation identity: an icon, letter or uploaded logo, a colour, and the
   browser-tab favicon that makes each project tab recognisable. Browser-local only. */
const ID_COLORS = {
  violet: { name: "Lavender", solid: "#8e8be3" },
  sage: { name: "Sage", solid: "#5fa47f" },
  clay: { name: "Clay", solid: "#c4865f" },
  sky: { name: "Sky", solid: "#5b9bd5" },
  rose: { name: "Rose", solid: "#d0708f" },
  amber: { name: "Amber", solid: "#d2a040" },
  teal: { name: "Teal", solid: "#45a79e" },
  slate: { name: "Slate", solid: "#8a90a0" },
};
const ID_ICONS = ["🚀", "📊", "🛒", "📚", "🎨", "🧭", "⚡", "🌱", "🧪", "🎧", "💬", "🏠", "🧘", "🍳", "🎮", "📦", "🔒", "💡", "🌊", "🛰️", "📅", "✈️", "🩺", "🎓"];
const ID_DEFAULT_FAVICON = "favicon.svg";
let idPickerState = null;

function idColor(id) {
  return ID_COLORS[id] ? id : "violet";
}
function idMonogram(name) {
  return (String(name || "?").trim()[0] || "?").toUpperCase();
}
/* Letters are the default; an emoji or an uploaded logo replaces them. */
function idGlyphInner(entity) {
  if (entity.image) return `<img src="${esc(entity.image)}" alt="">`;
  return esc(entity.icon || entity.mark || idMonogram(entity.name));
}
function idGlyphClass(entity) {
  return `${idColor(entity.color)}${entity.image ? " is-image" : entity.icon ? " is-emoji" : ""}`;
}
function orgIdentity() {
  const org = typeof stOrganization === "function" ? stOrganization() : { name: "Veltic" };
  org.color ||= "slate";
  return org;
}
function orgMark(extra = "") {
  const org = orgIdentity();
  return `<span class="org-mark ${idGlyphClass(org)} ${extra}" aria-hidden="true">${idGlyphInner(org)}</span>`;
}
function idFavicon(entity) {
  if (!entity) return ID_DEFAULT_FAVICON;
  if (entity.image) return entity.image;
  const fill = ID_COLORS[idColor(entity.color)].solid;
  const glyph = entity.icon
    ? `<text x='16' y='23' font-size='19' text-anchor='middle'>${entity.icon}</text>`
    : `<text x='16' y='22.5' font-family='Arial, Helvetica, sans-serif' font-size='18' font-weight='700' text-anchor='middle' fill='white'>${esc(entity.mark || idMonogram(entity.name))}</text>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='${fill}'/>${glyph}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
function idApplyFavicon(entity) {
  let link = document.querySelector('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.append(link);
  }
  const next = idFavicon(entity);
  if (link.getAttribute("href") !== next) {
    link.setAttribute("href", next);
    link.type = next.startsWith("data:image/svg") || next === ID_DEFAULT_FAVICON ? "image/svg+xml" : "";
  }
}
/* Shrinks an uploaded logo to a small square so demo storage stays light. */
function idReadLogo(file) {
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
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        resolve(canvas.toDataURL("image/png"));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* The picker is one popover shared by New project, Project settings and Organisation
   settings. The caller passes the current value and receives every change. */
function idPickerMarkup(value, { kind = "project" } = {}) {
  const color = idColor(value.color);
  return `<div class="id-picker-preview"><span class="project-glyph large ${idGlyphClass(value)}" aria-hidden="true">${idGlyphInner(value)}</span><div><strong>${esc(value.name || (kind === "org" ? "Your organisation" : "Your project"))}</strong><small>Shown in the ${kind === "org" ? "breadcrumb and settings" : "switcher, breadcrumb and browser tab"}</small></div></div>
    <div class="id-picker-section"><span class="id-picker-label" id="id-color-label">Colour</span><div class="id-swatches" role="radiogroup" aria-labelledby="id-color-label">${Object.entries(ID_COLORS)
      .map(([id, c]) => `<button type="button" role="radio" class="id-swatch ${id}" data-id-color="${id}" aria-checked="${id === color}" aria-label="${c.name}" title="${c.name}"></button>`)
      .join("")}</div></div>
    <div class="id-picker-section"><span class="id-picker-label" id="id-icon-label">Icon</span><div class="id-icons" role="radiogroup" aria-labelledby="id-icon-label"><button type="button" role="radio" class="id-icon id-letter" data-id-icon="" aria-checked="${!value.icon && !value.image}" aria-label="Letter ${esc(idMonogram(value.name))}" title="Letter">${esc(idMonogram(value.name))}</button>${ID_ICONS.map((icon) => `<button type="button" role="radio" class="id-icon" data-id-icon="${icon}" aria-checked="${value.icon === icon && !value.image}" aria-label="${icon}">${icon}</button>`).join("")}</div></div>
    <div class="id-picker-foot"><label class="button small ghost id-upload">${ico("upload", 13)}<span>${value.image ? "Replace logo" : "Upload logo"}</span><input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" data-id-upload></label>${value.image ? '<button type="button" class="button small ghost" data-id-remove-image>Remove logo</button>' : ""}<span class="id-picker-note" role="status"></span></div>`;
}
function idOpenPicker(trigger, value, onChange, options = {}) {
  let picker = document.getElementById("id-picker");
  if (!picker) {
    picker = document.createElement("div");
    picker.id = "id-picker";
    picker.className = "id-picker";
    picker.setAttribute("popover", "auto");
    picker.setAttribute("role", "dialog");
    picker.addEventListener("click", idPickerClick);
    picker.addEventListener("change", idPickerUpload);
    picker.addEventListener("keydown", idPickerKeys);
    picker.addEventListener("toggle", (e) => {
      if (e.newState === "closed" && picker.contains(document.activeElement)) idPickerState?.trigger?.focus();
      idPickerState?.trigger?.setAttribute("aria-expanded", String(e.newState === "open"));
    });
    /* Inside a modal dialog the popover must live in the dialog's top layer to be clickable. */
  }
  const host = trigger.closest("dialog") || document.body;
  if (picker.parentElement !== host) host.append(picker);
  if (picker.matches(":popover-open") && idPickerState?.trigger === trigger) return picker.hidePopover();
  idPickerState = { trigger, value: { ...value }, onChange, options };
  picker.setAttribute("aria-label", options.kind === "org" ? "Organisation logo and colour" : "Project icon and colour");
  picker.innerHTML = idPickerMarkup(idPickerState.value, options);
  picker.showPopover();
  const box = trigger.getBoundingClientRect();
  const width = picker.offsetWidth;
  const height = picker.offsetHeight;
  picker.style.left = `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
  picker.style.top = `${box.bottom + height + 8 > innerHeight ? Math.max(8, box.top - height - 8) : box.bottom + 8}px`;
  (picker.querySelector('[aria-checked="true"]') || picker.querySelector("button"))?.focus();
}
function idPickerUpdate(patch, keepFocus) {
  const picker = document.getElementById("id-picker");
  Object.assign(idPickerState.value, patch);
  idPickerState.onChange({ ...idPickerState.value });
  const focusKey = keepFocus?.dataset.idColor !== undefined ? `[data-id-color="${keepFocus.dataset.idColor}"]` : keepFocus?.dataset.idIcon !== undefined ? `[data-id-icon="${keepFocus.dataset.idIcon}"]` : null;
  picker.innerHTML = idPickerMarkup(idPickerState.value, idPickerState.options);
  if (focusKey) picker.querySelector(focusKey)?.focus();
}
function idPickerClick(e) {
  const swatch = e.target.closest("[data-id-color]");
  if (swatch) return idPickerUpdate({ color: swatch.dataset.idColor }, swatch);
  const icon = e.target.closest("[data-id-icon]");
  if (icon) return idPickerUpdate({ icon: icon.dataset.idIcon, image: "" }, icon);
  if (e.target.closest("[data-id-remove-image]")) idPickerUpdate({ image: "" });
}
async function idPickerUpload(e) {
  if (!e.target.matches("[data-id-upload]")) return;
  const note = document.querySelector("#id-picker .id-picker-note");
  try {
    const image = await idReadLogo(e.target.files[0]);
    idPickerUpdate({ image });
  } catch (error) {
    if (note) note.textContent = error.message;
  }
}
function idPickerKeys(e) {
  const group = e.target.closest('[role="radiogroup"]');
  if (!group || !["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) return;
  const items = [...group.querySelectorAll('[role="radio"]')];
  const columns = group.classList.contains("id-icons") ? 9 : items.length;
  const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? columns : -columns;
  const next = items[(items.indexOf(e.target) + step + items.length) % items.length];
  e.preventDefault();
  next?.click();
}
/* A glyph button that opens the picker and mirrors the value into hidden inputs. */
function idField(entity, { kind = "project", label = "Icon and colour" } = {}) {
  return `<div class="id-field"><button type="button" class="id-trigger" data-action="id-open" data-id-kind="${kind}" aria-haspopup="dialog" aria-expanded="false" aria-label="${esc(label)}"><span class="project-glyph large ${idGlyphClass(entity)}" aria-hidden="true">${idGlyphInner(entity)}</span><span class="id-trigger-edit" aria-hidden="true">${ico("edit", 11)}</span></button><div><strong>${esc(label)}</strong><p>${kind === "org" ? "Upload your logo or pick a colour and letter." : "Pick an icon, letter or logo and a colour. It marks this project’s browser tab."}</p></div><input type="hidden" name="icon" value="${esc(entity.icon || "")}"><input type="hidden" name="color" value="${esc(idColor(entity.color))}"><input type="hidden" name="image" value="${esc(entity.image || "")}"></div>`;
}
function idFieldOpen(trigger) {
  const form = trigger.closest("form");
  const read = (name) => form?.elements.namedItem(name)?.value || "";
  const nameInput = form?.elements.namedItem("name");
  const value = { icon: read("icon"), color: read("color"), image: read("image"), name: nameInput?.value || "" };
  idOpenPicker(
    trigger,
    value,
    (next) => {
      for (const key of ["icon", "color", "image"]) if (form?.elements.namedItem(key)) form.elements.namedItem(key).value = next[key] || "";
      trigger.querySelector(".project-glyph").outerHTML = `<span class="project-glyph large ${idGlyphClass(next)}" aria-hidden="true">${idGlyphInner(next)}</span>`;
      form?.dispatchEvent(new Event("input", { bubbles: true }));
    },
    { kind: trigger.dataset.idKind },
  );
}

function idRender() {
  const project = currentProject();
  idApplyFavicon(route === "agent" || route === "repository" ? project : route === "index" || route === "companion" ? null : project);
}
function idAction(el) {
  if (el.dataset.action !== "id-open") return false;
  idFieldOpen(el);
  return true;
}
/* Keep letter glyphs in step with a renamed project or organisation. */
function idInput(e) {
  const form = e.target.closest?.("form");
  if (!form || e.target.name !== "name") return;
  const trigger = form.querySelector(".id-trigger");
  if (!trigger || form.elements.namedItem("icon")?.value || form.elements.namedItem("image")?.value) return;
  const glyph = trigger.querySelector(".project-glyph");
  if (glyph) glyph.textContent = idMonogram(e.target.value);
}
document.addEventListener("input", idInput);
(window.MVP_FEATURES ||= []).push({ render: idRender, action: idAction });
