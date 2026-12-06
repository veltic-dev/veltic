import { useId, useRef, useState, useCallback } from "react";
import { Icon } from "../../lib/icons.tsx";
import { usePopover, moveFocus } from "../../shell/popover.ts";
import { useDeskDeliveryPreferences, useUpdateDeskDeliveryPreferences, idempotencyKey } from "./delivery-data.ts";
import { severityChoice } from "./presentation.ts";

export const DESK_NOTIFY_OPTIONS = {
  default: "Desk default",
  urgent: "Urgent only",
  high: "Urgent and high",
  every: "Every finding",
  nothing: "Nothing",
};
export function useDeskNotificationOverride(deskId: string) {
  const preferences = useDeskDeliveryPreferences();
  const update = useUpdateDeskDeliveryPreferences();
  const choice = preferences.data?.deskOverrides?.[deskId] ?? "default";
  return {
    choice,
    isPending: preferences.isPending || update.isPending,
    error: preferences.error ?? update.error,
    set: (next: keyof typeof DESK_NOTIFY_OPTIONS) => {
      if (!preferences.data) return;
      const { revision, ...settings } = preferences.data;
      update.mutate({
        settings: { ...settings, deskOverrides: { ...settings.deskOverrides, [deskId]: next } },
        expectedRevision: revision,
        idempotencyKey: idempotencyKey(),
      });
    },
  };
}
export function NotifyMenu({ deskId, defaults }: { deskId: string; defaults: string[] }) {
  const override = useDeskNotificationOverride(deskId);
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [opened, setOpened] = useState<HTMLElement | null>(null);
  const closed = useCallback(() => setOpened(null), []);
  const place = useCallback((el: HTMLElement, button: HTMLElement) => {
    const rect = button.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(rect.right - 230, innerWidth - 238))}px`;
    el.style.top = `${Math.min(rect.bottom + 6, innerHeight - el.offsetHeight - 8)}px`;
  }, []);
  usePopover(menu, opened, { place, onClosed: closed, focus: '[role="menuitemradio"]' });
  const defaultLabel =
    DESK_NOTIFY_OPTIONS[
      severityChoice(defaults) === "all"
        ? "every"
        : severityChoice(defaults) === "none"
          ? "nothing"
          : (severityChoice(defaults) as "urgent" | "high")
    ];
  return (
    <div className="desk-notify">
      <button
        ref={trigger}
        type="button"
        className="button small"
        onClick={() => setOpened(opened ? null : trigger.current)}
        disabled={override.isPending}
        aria-haspopup="menu"
        aria-expanded={Boolean(opened)}
        aria-controls={id}
      >
        Notify me{" "}
        <span className="meta">
          {override.choice === "default" ? defaultLabel : DESK_NOTIFY_OPTIONS[override.choice]}
        </span>
        <Icon name="chevronD" size={12} />
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        className="account-popover desk-notify-menu"
        role="menu"
        aria-label="Notify me about"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            menu.current?.hidePopover();
            return;
          }
          moveFocus(event, '[role="menuitemradio"]');
        }}
      >
        {(Object.entries(DESK_NOTIFY_OPTIONS) as Array<[keyof typeof DESK_NOTIFY_OPTIONS, string]>).map(
          ([value, label]) => (
            <button
              key={value}
              role="menuitemradio"
              aria-checked={override.choice === value}
              onClick={() => {
                override.set(value);
                menu.current?.hidePopover();
              }}
            >
              <span>
                {label}
                {value === "default" && ` (${defaultLabel})`}
              </span>
              {value === override.choice && <Icon name="check" size={13} />}
            </button>
          ),
        )}
        <p className="meta">Changes only your notifications.</p>
      </div>
      {override.error && (
        <span className="meta" role="alert">
          Notifications weren't saved. Try again.
        </span>
      )}
    </div>
  );
}
