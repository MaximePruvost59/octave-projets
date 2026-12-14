/**
 * Limitations de débit en mémoire, par instance.
 * Suffisant pour une seule instance ; à déplacer en base ou en cache
 * partagé le jour où l’application tourne en plusieurs exemplaires.
 * Les compteurs expirent d’eux-mêmes à la lecture (fenêtres fixes),
 * sans tâche de nettoyage.
 *
 * Adresse du client : l’application tourne derrière le reverse-proxy
 * d’alwaysdata, qui supprime les en-têtes X-Forwarded-For et
 * X-Real-IP entrants et les repose avec la vraie IP de l’utilisateur.
 * On peut donc leur faire confiance en production ; en local (sans
 * proxy), on retombe sur l’adresse de la socket.
 */
import { HttpError } from './auth.js';
import { acceptLanguage, serverT } from './i18n.js';

export function clientIp(req) {
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim() || req.socket.remoteAddress || '?';
  }
  return req.socket.remoteAddress || '?';
}

const WINDOW_15M = 15 * 60_000;
const WINDOW_1H = 60 * 60_000;

// Seuils : inscription 10/h par IP, reset par lien 20 tentatives /
// 15 min par IP, échecs d’authentification 20/15 min par IP+compte
// et 100/15 min par IP (plafond global anti-bourrage multi-comptes).
// Les deux premiers seuils sont surchargeables par l’environnement
// (tests : la suite inscrit beaucoup de comptes depuis une seule IP).
const REGISTER_PER_HOUR = Number(process.env.RATE_LIMIT_REGISTER_PER_HOUR || 10);
const RESET_TOKEN_PER_15M = Number(process.env.RATE_LIMIT_RESET_TOKEN_PER_15M || 20);
const IMAGE_UPLOADS_PER_HOUR = Number(process.env.RATE_LIMIT_IMAGE_UPLOADS_PER_HOUR || 30);
const AUTH_PER_USER_15M = 20;
const AUTH_GLOBAL_PER_15M = 100;

function recordFailure(map, key, windowMs) {
  const now = Date.now();
  const entry = map.get(key);
  if (!entry || now - entry.firstAt >= windowMs) map.set(key, { count: 1, firstAt: now });
  else entry.count += 1;
}

function overLimit(map, key, limit, windowMs) {
  const entry = map.get(key);
  return !!entry && entry.count >= limit && Date.now() - entry.firstAt < windowMs;
}

// Échecs d’authentification : par IP + nom d’utilisateur, et plafond
// global par IP (un attaquant qui bourre N comptes est bloqué même
// s’il reste sous le seuil par compte).
const authFailures = new Map();
const authFailuresByIp = new Map();
export function checkAuthRate(req, username) {
  const ip = clientIp(req);
  const userKey = `${ip}:${username.toLowerCase()}`;
  if (overLimit(authFailuresByIp, ip, AUTH_GLOBAL_PER_15M, WINDOW_15M)
      || overLimit(authFailures, userKey, AUTH_PER_USER_15M, WINDOW_15M)) {
    throw new HttpError(429, serverT(acceptLanguage(req), 'error.tooManyAttempts'));
  }
  return { userKey, ipKey: ip };
}
export function recordAuthFailure(rate) {
  recordFailure(authFailures, rate.userKey, WINDOW_15M);
  recordFailure(authFailuresByIp, rate.ipKey, WINDOW_15M);
}

// Après une authentification réussie, on repart de zéro pour ce
// compte (le compteur global par IP, lui, n’est pas effacé : il
// comptabilise les échecs sur tous les comptes).
export function clearAuthFailures(rate) {
  authFailures.delete(rate.userKey);
}

// Inscription : 10 comptes par heure et par IP (création de masse).
const registerAttempts = new Map();
export function checkRegisterRate(req) {
  const key = clientIp(req);
  if (overLimit(registerAttempts, key, REGISTER_PER_HOUR, WINDOW_1H)) {
    throw new HttpError(429, serverT(acceptLanguage(req), 'error.tooManyAttempts'));
  }
  recordFailure(registerAttempts, key, WINDOW_1H);
}

// Reset par lien e-mail : 20 tentatives par 15 min et par IP.
// Le jeton fait 32 octets aléatoires (non devinable) ; la limite
// est une défense en profondeur, pas la protection principale.
const resetTokenAttempts = new Map();
export function checkResetTokenRate(req) {
  const key = clientIp(req);
  if (overLimit(resetTokenAttempts, key, RESET_TOKEN_PER_15M, WINDOW_15M)) {
    throw new HttpError(429, serverT(acceptLanguage(req), 'error.tooManyAttempts'));
  }
  recordFailure(resetTokenAttempts, key, WINDOW_15M);
}

// Demandes de reset par e-mail : limitation silencieuse (la réponse reste
// toujours neutre, on cesse simplement d’envoyer au-delà du seuil).
const forgotAttempts = new Map();
export function forgotAllowed(req, identifier) {
  const key = `${clientIp(req)}:${identifier.toLowerCase()}`;
  const now = Date.now();
  const entry = forgotAttempts.get(key);
  if (!entry || now - entry.firstAt >= WINDOW_15M) {
    forgotAttempts.set(key, { count: 1, firstAt: now });
    return true;
  }
  entry.count += 1;
  return entry.count <= 5;
}

// Uploads d’images : 30 par heure et par compte+IP. Chaque image
// peut peser 10 Mio en base : sans plafond, un compte (ou un compte
// compromis) remplirait le stockage de l’offre gratuite. Le seuil
// est surchargeable par l’environnement, comme l’inscription.
const imageUploads = new Map();
export function checkImageUploadRate(req, userId, language) {
  const key = `${clientIp(req)}:${userId}`;
  if (overLimit(imageUploads, key, IMAGE_UPLOADS_PER_HOUR, WINDOW_1H)) {
    throw new HttpError(429, serverT(language || acceptLanguage(req), 'error.tooManyAttempts'));
  }
  recordFailure(imageUploads, key, WINDOW_1H);
}
