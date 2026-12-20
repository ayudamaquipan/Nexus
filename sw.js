/**
 * NEXUS Técnico · Service Worker Offline-First
 * Permite abrir la app móvil en sótanos, cámaras o zonas sin señal.
 * Funciona en HTTPS (ej: GitHub Pages) o localhost.
 */
const CACHE_VERSION = "nexus-tecnico-v2";
const APP_SHELL = [
  "./tecnico.html",
  "./erp-ui.css",
  "./erp-core.js",
  "./manifest.json"
];
const SDK_ASSETS = [
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js"
];

// Hosts que nunca deben ser cacheados por el Service Worker (tráfico de BD / auth en vivo)
const BYPASS_HOSTS = [
  "firestore.googleapis.com",
  "firebase.googleapis.com",
  "firebaseinstallations.googleapis.com",
  "identitytoolkit.googleapis.com",
  "securetoken.googleapis.com"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async (cache) => {
      // Cachear shell local (si alguno falla no aborta todo)
      await Promise.allSettled(
        APP_SHELL.map((url) => cache.add(new Request(url, { cache: "reload" })))
      );
      // Cachear SDK de Firebase (CORS/opaque permitido)
      await Promise.allSettled(
        SDK_ASSETS.map((url) => cache.add(new Request(url, { mode: "no-cors" })))
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith("nexus-tecnico-") && k !== CACHE_VERSION)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

// Helper: fetch con timeout para no quedarse colgado cuando la señal es débil
function fetchWithTimeout(request, ms = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    fetch(request)
      .then((res) => { clearTimeout(timer); resolve(res); })
      .catch((err) => { clearTimeout(timer); reject(err); });
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try { url = new URL(req.url); } catch { return; }

  // Ignorar esquemas no HTTP/HTTPS y APIs de Firebase en vivo
  if (!url.protocol.startsWith("http")) return;
  if (BYPASS_HOSTS.some((h) => url.hostname.includes(h))) return;

  // 1) Navegación a tecnico.html (con o sin ?ot=... / ?eq=...): network-first rápido, fallback caché
  const isTecnicoNav = req.mode === "navigate" && (
    url.pathname.endsWith("/tecnico.html") || url.pathname.endsWith("tecnico.html")
  );
  if (isTecnicoNav) {
    event.respondWith(
      fetchWithTimeout(req, 4000)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put("./tecnico.html", copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match("./tecnico.html");
          return cached || caches.match(req);
        })
    );
    return;
  }

  // 2) SDK de Firebase versionado (gstatic): cache-first
  if (url.hostname === "www.gstatic.com" && url.pathname.includes("/firebasejs/")) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && (res.ok || res.type === "opaque")) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  // 3) Archivos locales del shell (css, js, manifest) y fuentes Google: stale-while-revalidate
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com";
  if (sameOrigin || isFont) {
    event.respondWith(
      caches.match(req, { ignoreSearch: sameOrigin }).then((cached) => {
        const netPromise = fetchWithTimeout(req, 5000)
          .then((res) => {
            if (res && (res.ok || res.type === "opaque")) {
              const copy = res.clone();
              caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => cached);
        return cached || netPromise;
      })
    );
  }
});

// Permitir actualizar inmediatamente si la app lo pide
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});
