/**
 * Sessions serveur : le cookie ne contient qu’un jeton aléatoire,
 * seul son hash SHA-256 est stocké en base. Une fuite de la base ne
 * donne donc aucune session utilisable, et révoquer une session est
 * un simple DELETE.
 *
 * Expiration glissante : une session expire après 30 jours sans
 * activité (SESSION_DAYS), mais chaque utilisation la prolonge —
 * sans écrire en base à chaque requête : on ne rafraîchit
 * expires_at que si la session expire dans moins de 7 jours
 * (une écriture par semaine et par session au plus).
 */
import { randomBytes } from 'node:crypto';
import { query } from './db.js';
import { HttpError, tokenHash } from './auth.js';
import { acceptLanguage, serverT, userLanguage } from './i18n.js';
import { userColor } from './colors.js';
import { sessionCookie, sessionToken, appendSetCookie } from './http.js';
import { sessionDays } from './config.js';

const REFRESH_WINDOW_MS = 7 * 86400_000;

export async function createSession(req, res, userId) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + sessionDays * 86400_000);
  // User-Agent stocké tel quel (512 caractères max) pour identifier
  // la session dans les paramètres ; jamais l’adresse IP.
  const userAgent = typeof req?.headers?.['user-agent'] === 'string'
    ? req.headers['user-agent'].slice(0, 512) : null;
  await query('INSERT INTO sessions(user_id, token_hash, expires_at, user_agent) VALUES ($1,$2,$3,$4)', [userId, tokenHash(token), expires, userAgent]);
  appendSetCookie(res, sessionCookie(token, sessionDays * 86400));
}

export async function currentUser(req, res) {
  const token = sessionToken(req);
  if (!token) return null;
  const { rows } = await query(
    `SELECT u.id, u.username, u.role, u.email, u.language, u.color, u.must_change_password, u.totp_enabled_at, s.id AS session_id, s.expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.disabled_at IS NULL`,
    [tokenHash(token)],
  );
  const row = rows[0];
  if (!row) return null;
  if (res && new Date(row.expires_at).getTime() - Date.now() < REFRESH_WINDOW_MS) {
    const expires = new Date(Date.now() + sessionDays * 86400_000);
    await query('UPDATE sessions SET expires_at = $1 WHERE id = $2', [expires, row.session_id]);
    appendSetCookie(res, sessionCookie(token, sessionDays * 86400));
  }
  return row;
}

export async function requireUser(req, res) {
  const user = await currentUser(req, res);
  if (!user) throw new HttpError(401, serverT(acceptLanguage(req), 'error.loginRequired'));
  return user;
}

export async function requireAdmin(req, res) {
  const user = await requireUser(req, res);
  if (user.role !== 'admin') throw new HttpError(403, serverT(userLanguage(user), 'error.adminOnly'));
  return user;
}

export function publicUser(row) {
  return {
    id: Number(row.id), username: row.username, role: row.role || 'user',
    email: row.email || null, language: userLanguage(row), color: userColor(row),
    // Vrai après un reset admin par mot de passe temporaire : le
    // front invite alors à choisir un nouveau mot de passe.
    mustChangePassword: Boolean(row.must_change_password),
    twoFactorEnabled: Boolean(row.totp_enabled_at),
  };
}
