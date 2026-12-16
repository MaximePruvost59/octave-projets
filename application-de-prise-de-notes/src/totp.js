/**
 * Double authentification TOTP (RFC 4226 / 6238), sans dépendance
 * pour la cryptographie : HMAC-SHA1 et AES-256-GCM viennent de
 * node:crypto. Seul le rendu du QR code utilise « uqr »
 * (zéro dépendance, SVG côté serveur : le secret ne quitte jamais
 * le serveur autrement que dans la réponse d’activation, en HTTPS).
 *
 * Le secret TOTP est chiffré au repos avec une clé dérivée de la
 * variable d’environnement TOTP_ENCRYPTION_KEY. Sans cette
 * variable, l’activation et la vérification sont refusées (503) :
 * mieux vaut bloquer proprement que stocker un secret en clair.
 * Perdre la clé rend les secrets illisibles : la procédure de
 * secours est la réinitialisation 2FA par un administrateur.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { renderSVG } from 'uqr';
import { HttpError, generateRecoveryCode, hashSecret, normalizeRecoveryCode, verifySecret } from './auth.js';
import { serverT } from './i18n.js';

export const TOTP_STEP_SECONDS = 30;
export const BACKUP_CODE_COUNT = 8;
export const PENDING_LOGIN_MINUTES = 5;
export const PENDING_LOGIN_MAX_ATTEMPTS = 5;
export const TRUSTED_DEVICE_DAYS = 30;

export function totpConfigured() {
  return typeof process.env.TOTP_ENCRYPTION_KEY === 'string'
    && process.env.TOTP_ENCRYPTION_KEY.length >= 16;
}

function encryptionKey(language) {
  if (!totpConfigured()) {
    throw new HttpError(503, serverT(language, 'error.twofaNotConfigured'));
  }
  return createHash('sha256').update(process.env.TOTP_ENCRYPTION_KEY).digest();
}

export function encryptTotpSecret(secretBase32, language = 'fr') {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(language), iv);
  const data = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

export function decryptTotpSecret(stored, language = 'fr') {
  const parts = typeof stored === 'string' ? stored.split(':') : [];
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new HttpError(503, serverT(language, 'error.twofaNotConfigured'));
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(language), Buffer.from(parts[1], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[2], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // Clé changée ou donnée corrompue : on ne révèle rien de plus.
    throw new HttpError(503, serverT(language, 'error.twofaNotConfigured'));
  }
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  const clean = String(text || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret() {
  return base32Encode(randomBytes(20));
}

export function totpCodeAt(secretBase32, counter) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32Decode(secretBase32)).update(message).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24)
    | ((digest[offset + 1] & 255) << 16)
    | ((digest[offset + 2] & 255) << 8)
    | (digest[offset + 3] & 255);
  return String(binary % 1_000_000).padStart(6, '0');
}

/**
 * Vérifie un code à 6 chiffres avec une fenêtre de tolérance de
 * ±1 pas (dérive d’horloge du téléphone). Renvoie le compteur
 * accepté, ou null. L’appelant compare au dernier compteur accepté
 * pour l’anti-rejeu.
 */
export function verifyTotpCode(secretBase32, code, nowMs = Date.now()) {
  const clean = typeof code === 'string' ? code.replace(/\s/g, '') : '';
  if (!/^\d{6}$/.test(clean)) return null;
  const counter = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  for (const candidate of [counter - 1, counter, counter + 1]) {
    const expected = Buffer.from(totpCodeAt(secretBase32, candidate));
    const given = Buffer.from(clean);
    if (expected.length === given.length && timingSafeEqual(expected, given)) return candidate;
  }
  return null;
}

export function otpauthUrl(username, secretBase32) {
  const label = encodeURIComponent(`Notave:${username}`);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=Notave&algorithm=SHA1&digits=6&period=30`;
}

export function totpQrSvg(username, secretBase32) {
  return renderSVG(otpauthUrl(username, secretBase32));
}

/** 8 codes de secours lisibles, affichés une seule fois. */
export function generateBackupCodes() {
  return Array.from({ length: BACKUP_CODE_COUNT }, () => generateRecoveryCode());
}

export async function hashBackupCodes(codes) {
  return Promise.all(codes.map((code) => hashSecret(normalizeRecoveryCode(code))));
}

/**
 * Cherche un code de secours non utilisé correspondant à la saisie.
 * Renvoie la ligne (id) ou null. Chaque comparaison est en scrypt :
 * au plus 8, uniquement sur le chemin de connexion 2FA.
 */
export async function matchBackupCode(rows, input) {
  const normalized = normalizeRecoveryCode(input);
  if (normalized.length < 10) return null;
  for (const row of rows) {
    if (row.used_at) continue;
    // eslint-disable-next-line no-await-in-loop
    if (await verifySecret(normalized, row.code_hash)) return row;
  }
  return null;
}
