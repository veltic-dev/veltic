import { createContext, useContext, useEffect, useState, type CSSProperties } from "react";

/* Home's lists settle in once when their data first arrives (mockups-mvp/app.js
   staggerEntrance). The class comes off afterwards, so later renders never replay it;
   reduced motion turns the animation off in CSS. */
export const Entrance = createContext(false);

export function useEntrance(ready: boolean, ms = 900) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => setDone(true), ms);
    return () => clearTimeout(timer);
  }, [ready, ms]);
  return ready && !done;
}

export function useEnter() {
  const on = useContext(Entrance);
  return (i: number) =>
    on
      ? { className: " enter-item", style: { "--i": Math.min(i, 8) } as CSSProperties }
      : { className: "", style: undefined };
}
