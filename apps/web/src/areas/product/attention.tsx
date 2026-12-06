import { Icon } from "../../lib/icons.tsx";
import { useProductSuggestions } from "./data.ts";
import { useOpenSuggestion } from "./suggestion.tsx";

export function UrgentSuggestionChip({ projectId }: { projectId: string }) {
  const suggestions = useProductSuggestions(projectId);
  const open = useOpenSuggestion(projectId);
  const urgent = suggestions.data?.find((s) => s.status === "new" && s.severity === "p0");
  if (!urgent) return null;
  return (
    <button
      className="attention-chip product-urgent"
      aria-label="Urgent suggestion"
      onClick={() => void open(urgent.id)}
      title={urgent.title}
    >
      <Icon name="alert" size={13} />
      <span>Urgent suggestion</span>
    </button>
  );
}
