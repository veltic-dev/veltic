import { useEffect, useLayoutEffect, type RefObject } from "react";

/* Shared behaviour for the shell's popovers (account and project menus): show anchored to
   the element that opened them, light-dismiss, and hand focus back when they close with
   focus inside. The trigger is the popover's source, so pressing it again toggles. */
export function usePopover(
  ref: RefObject<HTMLElement | null>,
  trigger: HTMLElement | null,
  {
    place,
    onClosed,
    focus,
  }: { place: (menu: HTMLElement, trigger: HTMLElement) => void; onClosed: () => void; focus: string },
) {
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    if (!trigger) {
      if (menu.matches(":popover-open")) menu.hidePopover();
      return;
    }
    if (!menu.matches(":popover-open")) {
      try {
        (menu.showPopover as (options?: { source?: HTMLElement }) => void)({ source: trigger });
      } catch {
        menu.showPopover();
      }
    }
    place(menu, trigger);
    if (!menu.contains(document.activeElement))
      menu.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }, [ref, trigger, place, focus]);

  useEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState !== "closed") return;
      if (menu.contains(document.activeElement) || document.activeElement === document.body) trigger?.focus();
      onClosed();
    };
    menu.addEventListener("toggle", onToggle);
    return () => menu.removeEventListener("toggle", onToggle);
  }, [ref, trigger, onClosed]);

  useEffect(() => {
    if (!trigger) return;
    const reposition = () => ref.current && trigger.isConnected && place(ref.current, trigger);
    addEventListener("resize", reposition);
    return () => removeEventListener("resize", reposition);
  }, [ref, trigger, place]);
}

/* Arrow keys, Home and End move between the items a menu offers. */
export function moveFocus(e: React.KeyboardEvent<HTMLElement>, selector: string) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next =
    e.key === "ArrowDown"
      ? (index + 1) % items.length
      : e.key === "ArrowUp"
        ? (index - 1 + items.length) % items.length
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : null;
  if (next === null || !items.length) return false;
  e.preventDefault();
  items[next]?.focus();
  return true;
}
