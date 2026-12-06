// Lets the app open instantly and install to the home screen.
// Always tries the network first, so updates show up straight away;
// falls back to the saved copy when there's no signal. Train data is never saved.
const CACHE = "northern-line-v2";
const FILES = ["./", "index.html", "style.css", "app.js", "trains.js", "demo.js", "layout.json",
  "manifest.webmanifest", "icon-192.png", "icon-512.png", "fonts/metropolitan-line.ttf", "fonts/dotgothic16.woff2"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, {cache: "no-cache"})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // GitHub Pages tells browsers to keep files for 10 minutes; always check for a newer copy.
  e.respondWith(fetch(e.request, {cache: "no-cache"}).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, {ignoreSearch: true})));
});
