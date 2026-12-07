/**
 * Sessions serveur : le cookie ne contient qu’un jeton aléatoire,
 * seul son hash SHA-256 est stocké en base. Une fuite de la base ne
 * donne donc aucune session utilisable, et révoquer une session est
 * un simple DELETE.
 */
import { randomBytes } from 'node:crypto';
import { query } from './db.js';
import { HttpError, tokenHash } from './auth.js';
import { sessionCookie, parseCookies } from './http.js';
import { sessionDays } from './config.js';

export async function createSession(res, userId) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + sessionDays * 86400_000);
  await query('INSERT INTO sessions(user_id, token_hash, expires_at) VALUES ($1,$2,$3)', [userId, tokenHash(token), expires]);
  res.setHeader('Set-Cookie', sessionCookie(token, sessionDays * 86400));
}

export async function currentUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const { rows } = await query(
    `SELECT u.id, u.username, u.role, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.disabled_at IS NULL`,
    [tokenHash(token)],
  );
  return rows[0] || null;
}

export async function requireUser(req) {
  const user = await currentUser(req);
  if (!user) throw new HttpError(401, 'Connexion requise.');
  return user;
}

export async function requireAdmin(req) {
  const user = await requireUser(req);
  if (user.role !== 'admin') throw new HttpError(403, 'Accès réservé aux administrateurs.');
  return user;
}

export function publicUser(row) {
  return { id: Number(row.id), username: row.username, role: row.role || 'user', email: row.email || null };
}
