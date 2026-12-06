import { useEffect, useState } from "react";
import { reconnectRealtime } from "../lib/api.ts";
import "./platform.css";

export function resumeListeners(
  page: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">,
  window: Pick<Window, "addEventListener" | "removeEventListener">,
  resume: () => void,
) {
  const visible = () => {
    if (page.visibilityState === "visible") resume();
  };
  page.addEventListener("visibilitychange", visible);
  window.addEventListener("online", resume);
  return () => {
    page.removeEventListener("visibilitychange", visible);
    window.removeEventListener("online", resume);
  };
}

export function hasFocusedDraft(element: Element | null) {
  if (element instanceof HTMLTextAreaElement) return Boolean(element.value);
  if (
    element instanceof HTMLInputElement &&
    !["checkbox", "radio", "button", "submit", "file", "hidden", "range", "color"].includes(element.type)
  )
    return Boolean(element.value);
  return element instanceof HTMLElement && element.isContentEditable && Boolean(element.textContent);
}

export function PlatformEffects() {
  const [offline, setOffline] = useState(!navigator.onLine);
  const [updateReady, setUpdateReady] = useState(false);
  useEffect(
    () =>
      resumeListeners(document, window, () => {
        void reconnectRealtime();
      }),
    [],
  );
  useEffect(() => {
    const online = () => setOffline(!navigator.onLine);
    window.addEventListener("online", online);
    window.addEventListener("offline", online);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", online);
    };
  }, []);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let controlled = Boolean(navigator.serviceWorker.controller);
    let handled = false;
    const change = () => {
      if (!controlled) {
        controlled = true;
        return;
      }
      if (handled) return;
      handled = true;
      if (hasFocusedDraft(document.activeElement)) setUpdateReady(true);
      else location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", change);
    void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
    return () => navigator.serviceWorker.removeEventListener("controllerchange", change);
  }, []);
  return (
    <>
      {offline && (
        <div className="pwa-offline" role="status">
          You're offline. What you see may be out of date.
        </div>
      )}
      {updateReady && (
        <div className="pwa-update" role="status">
          Update ready ·{" "}
          <button className="signin-text-button" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      )}
    </>
  );
}
