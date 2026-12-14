/**
 * Petits utilitaires HTTP partagés par les routes : réponses JSON,
 * lecture du corps JSON (bornée), cookies, jeton CSRF.
 * Aucune logique métier ici.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError } from './auth.js';
import { acceptLanguage, serverT } from './i18n.js';
import { cookieSecure } from './config.js';

export function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

export async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 128 * 1024) throw new HttpError(413, serverT(acceptLanguage(req), 'error.requestTooLarge'));
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, serverT(acceptLanguage(req), 'error.jsonInvalid')); }
}

// Corps binaire borné (upload d’image) : on compte les octets au fil
// de l’eau et on refuse dès que la limite est dépassée, sans jamais
// accumuler un fichier géant en mémoire. Le message d’erreur est
// fourni par l’appelant (limite d’image, dans la langue du compte).
export async function readBinary(req, maxBytes, tooLargeMessage) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, tooLargeMessage);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      // Un cookie mal formé (% invalide) ne doit pas faire lever
      // une 500 : on garde alors la valeur brute, non décodée.
      try {
        out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
      }
    }
  }
  return out;
}

// Ajoute un cookie sans écraser ceux déjà posés sur la réponse
// (une réponse peut poser à la fois le cookie de session et le
// cookie CSRF) : setHeader('Set-Cookie') seul écraserait.
export function appendSetCookie(res, cookie) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', cookie);
  else if (Array.isArray(prev)) res.setHeader('Set-Cookie', [...prev, cookie]);
  else res.setHeader('Set-Cookie', [prev, cookie]);
}

// Nom du cookie de session : préfixe __Host- quand Secure est actif
// (production HTTPS) — Path=/, pas de Domain, donc compatible. En
// local (HTTP), le préfixe serait refusé par les navigateurs, on
// garde alors le nom simple « sid ».
export const sessionCookieName = cookieSecure ? '__Host-sid' : 'sid';

export function sessionToken(req) {
  return parseCookies(req)[sessionCookieName];
}

export function sessionCookie(token, maxAge) {
  return [
    `${sessionCookieName}=${encodeURIComponent(token)}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`,
    ...(cookieSecure ? ['Secure'] : []),
  ].join('; ');
}

// Jeton CSRF en double-submit : le serveur pose un cookie lisible
// par le front (non httpOnly), le front renvoie sa valeur dans
// l’en-tête X-CSRF-Token sur chaque requête mutante. SameSite=Lax
// seul ne suffit pas (login CSRF possible : le Set-Cookie n’est pas
// bloqué par Lax), le jeton est la deuxième défense.
export const csrfCookieName = 'csrf';

export function csrfCookieValue(req) {
  return parseCookies(req)[csrfCookieName] || '';
}

export function ensureCsrfCookie(req, res) {
  let token = csrfCookieValue(req);
  if (!token) {
    token = randomBytes(32).toString('base64url');
    appendSetCookie(res, [
      `${csrfCookieName}=${encodeURIComponent(token)}`,
      'Path=/', 'SameSite=Lax',
      ...(cookieSecure ? ['Secure'] : []),
    ].join('; '));
  }
  return token;
}

export function checkCsrf(req) {
  // Défense en profondeur : une Origin étrangère est rejetée même
  // avec un jeton valide. L’en-tête est absent pour les clients
  // non-navigateur (curl, tests) : on laisse alors le jeton décider.
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin) {
    try {
      if (new URL(origin).host !== (req.headers.host || '')) {
        throw new HttpError(403, serverT(acceptLanguage(req), 'error.csrfInvalid'));
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
    }
  }
  const header = req.headers['x-csrf-token'];
  const cookie = csrfCookieValue(req);
  if (typeof header !== 'string' || !cookie) {
    throw new HttpError(403, serverT(acceptLanguage(req), 'error.csrfInvalid'));
  }
  const a = Buffer.from(header);
  const b = Buffer.from(cookie);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new HttpError(403, serverT(acceptLanguage(req), 'error.csrfInvalid'));
  }
}
