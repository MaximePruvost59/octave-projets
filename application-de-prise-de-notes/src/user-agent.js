/**
 * Description lisible d’un User-Agent (navigateur + système) pour
 * la liste des sessions : fonction pure, sans accès réseau ni base.
 * Les libellés passent par le dictionnaire serveur (session.device,
 * session.browserUnknown, session.osUnknown). L’adresse IP n’est
 * jamais stockée ni affichée.
 */
import { serverT } from './i18n.js';

function detectBrowser(ua) {
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/CriOS\//.test(ua)) return 'Chrome';
  if (/FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Safari\//.test(ua)) return 'Safari';
  return null;
}

function detectOs(ua) {
  if (/iPhone|iPad/.test(ua)) return 'iOS';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows NT/.test(ua)) return 'Windows';
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}

/** Libellé « Navigateur sur Système » pour une session, ou null sans User-Agent. */
export function describeUserAgent(userAgent, language = 'fr') {
  if (typeof userAgent !== 'string' || !userAgent) return null;
  const browser = detectBrowser(userAgent) || serverT(language, 'session.browserUnknown');
  const os = detectOs(userAgent) || serverT(language, 'session.osUnknown');
  return serverT(language, 'session.device', { browser, os });
}
