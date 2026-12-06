import { browserSubscription, pushKeyBytes } from "./push-subscription.ts";
import { useState } from "react";
import { idempotencyKey, queryClient, trpc } from "../../lib/api.ts";
import { useSubscribePush } from "../desks/delivery-data.ts";

export function useBrowserPush() {
  const save = useSubscribePush();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const iphone =
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const homeScreen =
    matchMedia("(display-mode: standalone)").matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const subscribe = async () => {
    if (pending || !supported || (iphone && !homeScreen)) return;
    setPending(true);
    setStatus("");
    try {
      // Keep permission in the initiating gesture, before any network request.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setStatus("Notifications are blocked. Allow them in your browser settings, then try again.");
        return;
      }
      const { publicKey } = await queryClient.fetchQuery(trpc.deskDelivery.pushKey.queryOptions({}));
      const registration = await navigator.serviceWorker.ready;
      const key = pushKeyBytes(publicKey);
      const subscription = await browserSubscription(registration.pushManager, key);
      await save.mutateAsync({
        subscription,
        label: iphone
          ? "This iPhone (Home Screen app)"
          : `Browser · ${/Firefox/.test(navigator.userAgent) ? "Firefox" : /Edg\//.test(navigator.userAgent) ? "Edge" : /Chrome/.test(navigator.userAgent) ? "Chrome" : "Safari"}`,
        idempotencyKey: idempotencyKey(),
      });
      setStatus("Notifications are on for this device.");
    } catch {
      setStatus("Could not turn on notifications. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  };
  return { iphone, homeScreen, supported, pending, status, subscribe };
}
