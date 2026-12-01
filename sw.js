// Offline support: serve the app from the cache, and fetch a fresh copy in the background
// so updates show up the next time BigMike is opened.
const CACHE = "bigmike-v12";
const FILES = ["./", "index.html", "app.js", "program.js", "anim.js", "form.js", "formcam.js", "manifest.webmanifest", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"];
// The form check's pose library and model come from these hosts the first time it opens, then from this cache.
// The URLs carry fixed versions, so a cached copy never goes stale; this cache is kept across app updates.
const MP_CACHE = "bigmike-mediapipe-0.10.32";
const MP_PREFIXES = [
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/",
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== MP_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (MP_PREFIXES.some((p) => e.request.url.startsWith(p))) {
    e.respondWith(
      caches.open(MP_CACHE).then(async (cache) => {
        const hit = await cache.match(e.request.url);
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res && (res.ok || res.type === "opaque")) cache.put(e.request.url, res.clone()).catch(() => {});
        return res;
      })
    );
    return;
  }
  if (url.origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(e.request, { ignoreSearch: true });
      const net = fetch(e.request).then((res) => {
        if (res && res.ok) cache.put(e.request, res.clone());
        return res;
      }).catch(() => null);
      return hit || (await net) || (await cache.match("index.html"));
    })
  );
});
