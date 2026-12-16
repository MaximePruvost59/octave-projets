/**
 * Service worker Notave — volontairement prudent.
 *
 * Ne met en cache QUE l’app shell statique (HTML, CSS, JS, icônes,
 * manifest). Jamais de données : toute requête /api/ part toujours
 * au réseau, sans lecture ni écriture de cache — les notes ne
 * vivent donc jamais dans le cache du navigateur.
 *
 * Stratégie : réseau d’abord pour les pages et les assets (une
 * nouvelle version déployée est vue immédiatement), repli sur le
 * cache uniquement si le réseau échoue. Invalidation par version :
 * changer CACHE_VERSION purge l’ancien cache à l’activation.
 */
const CACHE_VERSION = 'notave-shell-v1';
const SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/i18n.js',
  '/theme.js',
  '/markdown.js',
  '/email-domains.js',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // API et requêtes mutantes : réseau uniquement, jamais de cache.
  if (url.origin !== self.location.origin
      || url.pathname.startsWith('/api/')
      || event.request.method !== 'GET') {
    return;
  }
  // App shell statique : réseau d’abord, cache en secours hors-ligne.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok && SHELL.includes(url.pathname)) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(url.pathname, copy));
        }
        return response;
      })
      .catch(() => caches.match(url.pathname === '/' ? '/index.html' : url.pathname)),
  );
});
