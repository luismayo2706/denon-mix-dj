/* Service worker de Denon Mix DJ: la app se abre sin conexión y se
   puede instalar en el móvil/escritorio como PWA.
   Sube el numero de version cuando cambies los archivos de la app. */
const CACHE = "denon-mix-dj-v1";
const ARCHIVOS = ["./", "index.html", "styles.css", "app.js", "lame.min.js",
                  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(claves.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Estrategia: red primero para el HTML (para ver antes las novedades),
   y caché para el resto de archivos de la app. */
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).catch(() => caches.match("index.html")));
    return;
  }
  e.respondWith(
    caches.match(e.request).then((enCache) => enCache || fetch(e.request).then((resp) => {
      const copia = resp.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copia));
      return resp;
    }))
  );
});
