/* HIPCO Delivery service worker: opens fast and works offline (scope: /delivery/).
   Change VERSION on every release so phones pick up the new files. */
const VERSION = "hipco-delivery-v4";
const SHELL = ["./", "index.html", "config.js", "db.js", "manifest.json", "../vendor/supabase.js",
  "../icons/icon-192.png", "../icons/icon-512.png", "../icons/apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("hipco-delivery-") && k !== VERSION && k !== VERSION + "-ext").map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
function networkFirst(req, ms = 3000) {
  return new Promise(resolve => {
    let done = false;
    const fallback = () => caches.match(req).then(r => r || (req.mode === "navigate" ? caches.match("index.html") : undefined));
    const timer = setTimeout(() => fallback().then(r => { if (r && !done) { done = true; resolve(r); } }), ms);
    fetch(req).then(res => {
      if (res && res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      if (!done) { done = true; clearTimeout(timer); resolve(res); }
    }).catch(() => fallback().then(r => { if (!done) { done = true; clearTimeout(timer); resolve(r || new Response("Offline", {status: 503})); } }));
  });
}
function staleWhileRevalidate(req) {
  return caches.open(VERSION + "-ext").then(c => c.match(req).then(hit => {
    const net = fetch(req).then(res => { if (res && (res.ok || res.type === "opaque")) c.put(req, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  }));
}
self.addEventListener("fetch", e => {
  const req = e.request; if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) { if (url.pathname.includes("/delivery/track/")) return; e.respondWith(networkFirst(req)); return; }
  if (/fonts\.(googleapis|gstatic)\.com$/.test(url.hostname) || url.hostname === "cdnjs.cloudflare.com") { e.respondWith(staleWhileRevalidate(req)); return; }
});
