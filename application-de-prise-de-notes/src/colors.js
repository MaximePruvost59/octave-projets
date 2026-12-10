/**
 * Couleur source du compte : 10 couleurs, bordeaux par défaut.
 * La liste (slugs) et les hexadécimaux sont partagés avec le front
 * (public/theme.js) : toute évolution doit rester synchronisée
 * entre les deux, un test unitaire le vérifie.
 * Les hexadécimaux sont ceux du prototype Material 3 (couleur
 * primaire du thème clair de chaque seed).
 */
export const SUPPORTED_COLORS = [
  'bordeaux', 'violet', 'bleu', 'vert', 'orange',
  'turquoise', 'rose', 'dore', 'indigo', 'brun-cafe',
];

export const DEFAULT_COLOR = 'bordeaux';

export const COLOR_HEX = {
  bordeaux: '#904a57',
  violet: '#6750a4',
  bleu: '#0b57d0',
  vert: '#386a20',
  orange: '#9a4600',
  turquoise: '#00696d',
  rose: '#bc004b',
  dore: '#705d00',
  indigo: '#4353a8',
  'brun-cafe': '#8c4a32',
};

export function normalizeColor(value) {
  const color = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SUPPORTED_COLORS.includes(color) ? color : null;
}

/** Couleur d’un compte, avec repli sur le bordeaux. */
export function userColor(user) {
  return normalizeColor(user?.color) || DEFAULT_COLOR;
}
