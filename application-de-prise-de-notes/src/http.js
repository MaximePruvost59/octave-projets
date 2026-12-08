/**
 * Petits utilitaires HTTP partagés par les routes : réponses JSON,
 * lecture du corps JSON (bornée), cookies.
 * Aucune logique métier ici.
 */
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

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token, maxAge) {
  return [
    `sid=${encodeURIComponent(token)}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`,
    ...(cookieSecure ? ['Secure'] : []),
  ].join('; ');
}
