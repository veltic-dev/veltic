import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Icon } from "../../lib/icons.tsx";
import { useMe } from "../../lib/session.ts";
import "./entry.css";

export function PhoneEntry() {
  const userId = useMe().data?.userId ?? "";
  const key = `veltic.companion.dismissed.${userId}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  if (dismissed || matchMedia("(display-mode: standalone)").matches) return null;
  return (
    <div className="phone-entry">
      <Link to="/m">
        <Icon name="phone" size={18} />
        Use Veltic as a phone app
        <Icon name="arrowR" size={14} />
      </Link>
      <button
        className="icon-button"
        aria-label="Dismiss phone app suggestion"
        onClick={() => {
          setDismissed(true);
          try {
            localStorage.setItem(key, "1");
          } catch {
            /* Dismiss for this visit. */
          }
        }}
      >
        <Icon name="close" size={15} />
      </button>
    </div>
  );
}
