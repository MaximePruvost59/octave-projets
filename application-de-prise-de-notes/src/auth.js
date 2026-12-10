/**
 * Primitives d’authentification, sans accès base ni HTTP :
 * validation des entrées de compte, hash scrypt des secrets
 * (mots de passe et codes de récupération), génération des codes
 * et hash SHA-256 des jetons (sessions, reset par e-mail).
 * HttpError y vit aussi : c’est l’erreur que les routes traduisent
 * en réponse JSON { error } avec le statut porté.
 */
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { serverT } from './i18n.js';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function cleanUsername(value, language = 'fr') {
  if (typeof value !== 'string') throw new HttpError(400, serverT(language, 'error.usernameRequired'));
  const username = value.trim();
  if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username)) {
    throw new HttpError(400, serverT(language, 'error.usernameFormat'));
  }
  return username;
}

// E-mail optionnel : vide/absent -> null (inscription au seul username).
// Validation de format simple ; l’unicité insensible à la casse est
// assurée en base via email_normalized.
export function cleanEmail(value, language = 'fr') {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new HttpError(400, serverT(language, 'error.emailInvalid'));
  const email = value.trim();
  if (!email) return null;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw new HttpError(400, serverT(language, 'error.emailInvalid'));
  }
  return email;
}

export function cleanPassword(value, language = 'fr') {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) {
    throw new HttpError(400, serverT(language, 'error.passwordMin'));
  }
  return value;
}

export async function hashSecret(secret) {
  const salt = randomBytes(16);
  const derived = await scryptAsync(secret, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export async function verifySecret(secret, stored) {
  if (typeof secret !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  if (!expected.length) return false;
  const derived = await scryptAsync(secret, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p),
  });
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

// Code de récupération lisible, affiché une seule fois à l’utilisateur.
// Alphabet sans caractères ambigus (0/O, 1/I/L).
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRecoveryCode() {
  const bytes = randomBytes(20);
  const chars = [...bytes].map((b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]);
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join('')).join('-');
}

export function normalizeRecoveryCode(value) {
  if (typeof value !== 'string') return '';
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function generateTemporaryPassword() {
  return randomBytes(12).toString('base64url');
}

// Hash scrypt factice, utilisé pour vérifier un secret quand le
// compte n’existe pas (ou n’a pas de code) : la comparaison prend
// alors le même temps que pour un vrai compte, sans révéler son
// existence par le temps de réponse (oracle de timing). Ce hash
// ne correspond à aucun secret connu.
export const DUMMY_SECRET_HASH = 'scrypt$16384$8$1$nRsmynDsH9n8Qeod0EWztg==$In13rNSetC4FVrV9QRjhferixcbuZOORRXgNbKQ+luvk1oK8fLkRdCLN58kgCzJw/FxAwhLL7Jp59566SRccLA==';

export const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
