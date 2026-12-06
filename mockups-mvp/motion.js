/* Opt in to page-to-page view transitions before first render. Skipped for reduced
   motion (system or Personal preference) and automated browsers. */
(() => {
  if (navigator.webdriver || !("startViewTransition" in document)) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  try {
    const saved = JSON.parse(localStorage.getItem("veltic.mvp.v1") || "null");
    if (saved?.preferences?.[saved.viewer]?.reduceMotion) return;
  } catch {}
  const style = document.createElement("style");
  style.textContent = "@view-transition { navigation: auto; }";
  document.head.append(style);
})();
