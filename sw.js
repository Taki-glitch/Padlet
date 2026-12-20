// Service worker : rend l'application installable et permet de l'ouvrir sans réseau.
// - Fichiers du site (même origine) : réseau d'abord, copie en cache en secours → jamais de version périmée quand on est en ligne.
// - Bibliothèques à version figée (Firebase, Supabase, pdf.js sur les CDN) : cache d'abord (leur contenu ne change jamais).
// - Jamais mis en cache : données et fichiers (Supabase, Firestore, Google), requêtes autres que GET.
// La version doit rester égale à APP_VERSION (modules/version.mjs) : vérifié par tests/offline.test.mjs.
const VERSION = "1.0.0";
const CACHE = `padlet-${VERSION}`;
const SHELL = ["./", "index.html", "style.css", "theme-init.js", "script.js", "supabase-config.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon.svg"];
const PINNED_CDN = [/^https:\/\/www\.gstatic\.com\/firebasejs\/\d/, /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[^/]+\/)?[^/@]+@\d/, /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/[^/]+\/\d/];

self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
    event.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((key) => key.startsWith("padlet-") && key !== CACHE).map((key) => caches.delete(key))))
        .then(() => self.clients.claim()));
});

async function networkFirst(request) {
    const cache = await caches.open(CACHE);
    try {
        const response = await fetch(request);
        if (response.ok && response.type === "basic") cache.put(request, response.clone());
        return response;
    } catch (error) {
        const cached = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
        if (cached) return cached;
        if (request.mode === "navigate") { const shell = await cache.match("./") || await cache.match("index.html"); if (shell) return shell; }
        throw error;
    }
}

async function cacheFirst(request) {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && (response.type === "cors" || response.type === "basic")) cache.put(request, response.clone());
    return response;
}

self.addEventListener("fetch", (event) => {
    const { request } = event;
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    if (url.origin === self.location.origin) { event.respondWith(networkFirst(request)); return; }
    if (PINNED_CDN.some((pattern) => pattern.test(request.url))) event.respondWith(cacheFirst(request));
    // Tout le reste (Supabase, Firestore, Google…) passe directement par le réseau, sans copie.
});
