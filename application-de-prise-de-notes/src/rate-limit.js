/**
 * Limitations de débit en mémoire, par instance.
 * Suffisant pour une seule instance ; à déplacer en base ou en cache
 * partagé le jour où l’application tourne en plusieurs exemplaires.
 * Les compteurs expirent d’eux-mêmes à la lecture (fenêtre de 15 min),
 * sans tâche de nettoyage.
 */
import { HttpError } from './auth.js';
import { acceptLanguage, serverT } from './i18n.js';

// Limitation simple des échecs d’authentification (par IP + nom d’utilisateur).
const authFailures = new Map();
export function checkAuthRate(req, username) {
  const key = `${req.socket.remoteAddress || '?'}:${username.toLowerCase()}`;
  const entry = authFailures.get(key);
  if (entry && entry.count >= 20 && Date.now() - entry.firstAt < 15 * 60_000) {
    throw new HttpError(429, serverT(acceptLanguage(req), 'error.tooManyAttempts'));
  }
  return key;
}
export function recordAuthFailure(key) {
  const now = Date.now();
  const entry = authFailures.get(key);
  if (!entry || now - entry.firstAt >= 15 * 60_000) authFailures.set(key, { count: 1, firstAt: now });
  else entry.count += 1;
}

// Demandes de reset par e-mail : limitation silencieuse (la réponse reste
// toujours neutre, on cesse simplement d’envoyer au-delà du seuil).
const forgotAttempts = new Map();
export function forgotAllowed(req, identifier) {
  const key = `${req.socket.remoteAddress || '?'}:${identifier.toLowerCase()}`;
  const now = Date.now();
  const entry = forgotAttempts.get(key);
  if (!entry || now - entry.firstAt >= 15 * 60_000) {
    forgotAttempts.set(key, { count: 1, firstAt: now });
    return true;
  }
  entry.count += 1;
  return entry.count <= 5;
}

// Après une authentification réussie, on repart de zéro pour cette clé.
export function clearAuthFailures(key) {
  authFailures.delete(key);
}
