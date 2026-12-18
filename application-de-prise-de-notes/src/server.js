/**
 * Point d’entrée HTTP, volontairement mince : en-têtes de sécurité,
 * dispatch vers les routes (src/routes/*) et service des fichiers
 * statiques de public/. Toute la logique vit dans les modules :
 *   config.js      réglages depuis l’environnement
 *   http.js        réponses JSON, corps de requête, cookies
 *   sessions.js    sessions serveur et gardes d’accès
 *   rate-limit.js  limitations anti-abus en mémoire
 *   notes.js       domaine notes (validation, étiquettes, corbeille)
 *   auth.js        validation des comptes, hash scrypt, codes
 *   mailer.js      e-mail de réinitialisation (SMTP optionnel)
 * Pas de framework : le routeur ci-dessous suffit et garde les
 * dépendances au minimum (pg + nodemailer).
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, query } from './db.js';
import { HttpError } from './auth.js';
import { port, host, cookieSecure } from './config.js';
import { sendJson, ensureCsrfCookie, checkCsrf } from './http.js';
import { requireUser } from './sessions.js';
import { purgeExpiredTrash } from './notes.js';
import { handleAuth } from './routes/auth.js';
import { handleAdmin } from './routes/admin.js';
import { handleNotes } from './routes/notes.js';
import { handleImages } from './routes/images.js';
import { acceptLanguage, serverT } from './i18n.js';
import { icons } from './icons.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Version de l'application : source unique package.json, exposée par
// /api/health pour le bloc « À propos » des Paramètres (support).
let appVersion = 'inconnue';
try {
  appVersion = JSON.parse(readFileSync(path.join(publicDir, '..', 'package.json'), 'utf8')).version || appVersion;
} catch { /* version inconnue, la santé reste répondue */ }

// Liste blanche des fichiers servis : aucun chemin construit depuis
// l’URL, donc pas de traversée de répertoire possible. /admin et
// /reset-password sont des alias vers les pages correspondantes.
const staticFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/admin': ['admin.html', 'text/html; charset=utf-8'],
  '/reset-password': ['index.html', 'text/html; charset=utf-8'],
  '/admin.html': ['admin.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/markdown.js': ['markdown.js', 'text/javascript; charset=utf-8'],
  '/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/email-domains.js': ['email-domains.js', 'text/javascript; charset=utf-8'],
  '/openapi.yaml': ['../docs/openapi.yaml', 'application/yaml; charset=utf-8'],
  // PWA : manifest et service worker. Les icônes (logo N en lignes)
  // sont servies depuis src/icons.js (base64), voir plus bas.
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
};

async function handleApi(req, res, url) {
  const { pathname } = url;

  // Toute requête mutante vers l’API exige un jeton CSRF valide
  // (double-submit cookie + contrôle Origin) — y compris le login,
  // sinon une page piégée pourrait connecter la victime au compte
  // de l’attaquant (login CSRF). Les GET ne modifient rien.
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') checkCsrf(req);

  if (req.method === 'GET' && pathname === '/api/health') {
    await query('SELECT 1');
    return sendJson(res, 200, { ok: true, version: appVersion });
  }
  // Auth et admin gèrent leurs propres gardes (routes publiques
  // d’inscription/connexion d’un côté, requireAdmin de l’autre).
  if (pathname.startsWith('/api/auth/')) return handleAuth(req, res, pathname);
  if (pathname.startsWith('/api/admin/')) return handleAdmin(req, res, pathname);

  // Tout le reste exige une session valide.
  const user = await requireUser(req, res);
  if (pathname === '/api/notes/images' || /^\/api\/notes\/\d+\/images(\/\d+)?$/.test(pathname)) {
    return handleImages(req, res, url, user);
  }
  return handleNotes(req, res, url, user);
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  // img-src 'self' couvre les images de notes servies par l’API
  // (même origine, session requise) ; data: sert aux aperçus locaux
  // du dialogue d’ajout. Aucune image distante n’est chargée.
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; worker-src 'self'; manifest-src 'self'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'");
  // HSTS en production (HTTPS) : le navigateur refuse ensuite tout
  // accès en HTTP au domaine, ce qui protège le cookie de session.
  if (cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // Le jeton CSRF est posé dès la première réponse, avant toute
  // requête mutante du front (y compris l’écran de connexion).
  ensureCsrfCookie(req, res);
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    // Icônes PWA : buffers décodés depuis le base64 de src/icons.js.
    // Cache d'un jour : elles changent rarement, et le service worker
    // versionne de toute façon son app shell.
    const icon = icons[url.pathname];
    if (icon) {
      if (req.method !== 'GET') throw new HttpError(404, serverT(acceptLanguage(req), 'error.pageNotFound'));
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      return res.end(icon);
    }
    const file = staticFiles[url.pathname];
    if (!file || req.method !== 'GET') throw new HttpError(404, serverT(acceptLanguage(req), 'error.pageNotFound'));
    const content = await readFile(path.join(publicDir, file[0]));
    // Le service worker ne doit jamais être servi depuis un cache
    // HTTP périmé, sinon ses mises à jour sont retardées.
    const cacheControl = url.pathname === '/sw.js' ? 'no-store' : 'no-cache';
    res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': cacheControl });
    res.end(content);
  } catch (error) {
    if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
    console.error(error);
    return sendJson(res, 500, { error: serverT(acceptLanguage(req), 'error.internal') });
  }
});

server.listen(port, host, () => {
  // host undefined = écoute sur toutes les adresses (« :: ») ; un hôte
  // IPv6 s’affiche entre crochets dans l’URL.
  const shownHost = host ? (host.includes(':') ? `[${host}]` : host) : 'localhost';
  console.log(`Notave on http://${shownHost}:${port}`);
  // Purge de la corbeille au démarrage, puis à la lecture des listes.
  purgeExpiredTrash().catch((error) => console.error('Trash purge failed:', error.message || error));
});

// Arrêt propre : on laisse les requêtes en cours finir, puis on
// ferme le pool PostgreSQL (important sous Docker/systemd).
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(async () => { await pool.end(); process.exit(0); }));
}
