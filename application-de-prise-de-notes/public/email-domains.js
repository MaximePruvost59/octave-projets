/**
 * Autocomplétion des domaines e-mail à l’inscription (et dans
 * « Mon compte ») : après le @, les domaines courants sont
 * proposés, filtrés par le préfixe tapé. Liste reprise du
 * prototype Material 3, dans cet ordre.
 */
export const EMAIL_DOMAINS = [
  'gmail.com', 'icloud.com', 'outlook.com', 'outlook.fr',
  'hotmail.com', 'hotmail.fr', 'yahoo.com', 'yahoo.fr',
  'proton.me', 'protonmail.com', 'free.fr', 'orange.fr',
  'bbox.fr', 'laposte.net',
];

const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Vrai si la valeur est une adresse e-mail complète et valide. */
export function isCompleteEmail(value) {
  return EMAIL_FORMAT.test(typeof value === 'string' ? value.trim() : '');
}

/**
 * Domaines à suggérer pour la valeur en cours de frappe, ou []
 * quand rien ne doit s’afficher : pas de @, partie locale vide,
 * domaine déjà complet, ou aucun domaine ne correspond au préfixe.
 */
export function suggestEmailDomains(value, domains = EMAIL_DOMAINS) {
  if (typeof value !== 'string') return [];
  const at = value.indexOf('@');
  if (at <= 0) return [];
  const local = value.slice(0, at);
  const typed = value.slice(at + 1).toLowerCase();
  if (!local || !/^[^\s@]+$/.test(local)) return [];
  if (domains.includes(typed)) return [];
  return domains.filter((d) => d.startsWith(typed));
}

/** Complète la valeur avec le domaine choisi, partie locale conservée. */
export function completeEmailDomain(value, domain) {
  if (typeof value !== 'string') return domain;
  const at = value.indexOf('@');
  if (at <= 0) return value;
  return `${value.slice(0, at)}@${domain}`;
}
