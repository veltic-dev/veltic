/* cleanup area: split out of palette.tsx so the shell can render the search trigger
   without loading the palette (and Ask) until it first opens. */
import { Icon } from "../lib/icons.tsx";

export const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "");
export const shortcutLabel = () => (MAC ? "⌘K" : "Ctrl K");

export function PaletteTrigger({ kind, onOpen }: { kind: "sidebar" | "mobile"; onOpen: () => void }) {
  if (kind === "mobile")
    return (
      <button
        type="button"
        className="icon-button cmdk-mobile-trigger"
        aria-label="Search or jump to"
        aria-keyshortcuts="Control+K Meta+K"
        title={`Search or jump to (${shortcutLabel()})`}
        onClick={onOpen}
      >
        <Icon name="search" size={15} />
      </button>
    );
  return (
    <button
      type="button"
      className="cmdk-trigger"
      aria-label="Search or jump to"
      aria-keyshortcuts="Control+K Meta+K"
      onClick={onOpen}
    >
      <Icon name="search" size={13} />
      <span>Search</span>
      <kbd>{shortcutLabel()}</kbd>
    </button>
  );
}
