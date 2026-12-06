import { expect, it, vi } from "vitest";
import { resumeListeners } from "./platform.tsx";

it("refreshes on visible and online, never on hiding, and removes listeners", () => {
  const page = Object.assign(new EventTarget(), { visibilityState: "hidden" }) as unknown as Document;
  const window = new EventTarget() as unknown as Window;
  const refresh = vi.fn<() => void>();
  const remove = resumeListeners(page, window, refresh);
  page.dispatchEvent(new Event("visibilitychange"));
  expect(refresh).not.toHaveBeenCalled();
  Object.assign(page, { visibilityState: "visible" });
  page.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("online"));
  expect(refresh).toHaveBeenCalledTimes(2);
  remove();
  page.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("online"));
  expect(refresh).toHaveBeenCalledTimes(2);
});
