const CACHE_NAME = "ai-council-local-shell-v1";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./command-deck.css",
  "./app.js",
  "./command-deck.js",
  "./local-engine.js",
  "./local-engine-ui.js",
  "./local-engine.css",
  "./manifest.webmanifest",
  "./icon.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith("ai-council-local-shell-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  const isAppShellAsset = APP_SHELL.some((asset) => {
    const assetUrl = new URL(asset, self.registration.scope);
    return assetUrl.pathname === url.pathname;
  });
  const isNavigation = request.mode === "navigate";
  if (!isAppShellAsset && !isNavigation) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(isNavigation ? "./index.html" : request);
    if (cached) return cached;

    try {
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        await cache.put(isNavigation ? "./index.html" : request, response.clone());
      }
      return response;
    } catch {
      const fallback = await cache.match("./index.html");
      return fallback || new Response("AI Council is offline.", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }
  })());
});