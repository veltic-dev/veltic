/* Replaced with a content hash and asset list by the web build. */
const BUILD = "development";
const PRECACHE = [];
const CACHE = `veltic-shell-${BUILD}`;
const SHELL = "/index.html";

function cacheStrategy(url, method = "GET", origin = self.location.origin) {
  if (method !== "GET" || url.origin !== origin) return "network";
  if (/^\/(api|v1|trpc|ask|mcp|hosts|host|health|git|github|preview-app)(\/|$)/.test(url.pathname)) return "network";
  if (url.pathname === "/favicon.svg" || /^\/icons\//.test(url.pathname) || /\.(woff2?|ttf|otf)$/.test(url.pathname))
    return "refresh";
  if (/^\/assets\/.+-[\w-]{8,}\.[^/]+$/.test(url.pathname)) return "cache";
  return "network";
}
function cacheable(response) {
  return (
    response.ok && response.type !== "opaque" && !/\bno-store\b/i.test(response.headers.get("cache-control") || "")
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      if (BUILD !== "development") {
        const cache = await caches.open(CACHE);
        for (const path of [SHELL, ...PRECACHE]) {
          const response = await fetch(new Request(path, { cache: "reload" }));
          if (!cacheable(response)) throw new Error("App shell is not cacheable");
          await cache.put(path, response);
        }
      }
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith("veltic-shell-") && key !== CACHE).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  if (BUILD === "development") return;
  const request = event.request;
  const url = new URL(request.url);
  const strategy = cacheStrategy(url, request.method);
  if (
    strategy === "network" &&
    (request.mode !== "navigate" ||
      url.origin !== self.location.origin ||
      /^\/(api|v1|trpc|ask|mcp|hosts|host|health|git|github|preview-app)(\/|$)/.test(url.pathname))
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      if (request.mode === "navigate") {
        try {
          const response = await fetch(request);
          if (response.ok) return response;
          return (await cache.match(SHELL)) || response;
        } catch {
          return (await cache.match(SHELL)) || Response.error();
        }
      }
      const cached = await cache.match(request);
      if (strategy === "cache" && cached) return cached;
      const fresh = fetch(request).then(async (response) => {
        if (cacheable(response)) await cache.put(request, response.clone());
        else if (/\bno-store\b/i.test(response.headers.get("cache-control") || "")) await cache.delete(request);
        return response;
      });
      if (strategy === "refresh" && cached) {
        event.waitUntil(fresh.catch(() => {}));
        return cached;
      }
      return fresh;
    })(),
  );
});

/* Notifications contain hints only. Opening a link loads current authorized app state. */
self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let payload = {};
      try {
        payload = event.data?.json() ?? {};
      } catch {
        /* Show a generic notification. */
      }
      await self.registration.showNotification(payload.title || "Veltic", {
        body: payload.body || "Veltic needs your attention",
        tag: payload.tag || "veltic-attention",
        data: { url: notificationTarget(payload.url) },
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
      });
    })(),
  );
});
function notificationTarget(value) {
  if (typeof value !== "string" || !value) return self.location.origin + "/";
  try {
    const url = new URL(value, self.location.origin);
    if (url.origin === self.location.origin && ["http:", "https:"].includes(url.protocol)) return url.href;
  } catch {
    /* Invalid links open Home. */
  }
  return self.location.origin + "/";
}
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = notificationTarget(event.notification.data?.url);
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing =
        windows.find((client) => client.url === url) ||
        windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (existing) {
        try {
          const navigated = existing.url === url ? existing : await existing.navigate(url);
          if (navigated) {
            await navigated.focus();
            return;
          }
        } catch {
          /* A closed window falls back to openWindow. */
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
