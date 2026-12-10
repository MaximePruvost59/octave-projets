/**
 * Couleur source du compte : 15 couleurs, bordeaux par défaut.
 * La liste (slugs) et les hexadécimaux sont partagés avec le front
 * (public/theme.js) : toute évolution doit rester synchronisée
 * entre les deux, un test unitaire le vérifie.
 * Les hexadécimaux sont ceux du prototype Material 3 : --primary
 * du thème clair et du thème sombre de chaque seed. COLOR_SWATCH
 * est la couleur d’affichage de la pastille : pour les 5 pastels,
 * c’est une teinte plus claire que le primaire (comme dans le
 * prototype), pour les 10 autres c’est le primaire clair.
 */
export const SUPPORTED_COLORS = [
  'bordeaux', 'violet', 'bleu', 'vert', 'orange',
  'turquoise', 'rose', 'dore', 'indigo', 'brun-cafe',
  'lavande', 'dragee', 'nuage', 'menthe', 'peche',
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
  lavande: '#7763a3',
  dragee: '#a25474',
  nuage: '#4d6f9b',
  menthe: '#3f7a5e',
  peche: '#9c5f2c',
};

export const COLOR_HEX_DARK = {
  bordeaux: '#ffb2be',
  violet: '#d0bcff',
  bleu: '#a8c7fa',
  vert: '#9cd67e',
  orange: '#ffb786',
  turquoise: '#80d4d8',
  rose: '#ffb2c5',
  dore: '#dbc66e',
  indigo: '#bac3ff',
  'brun-cafe': '#ffb59b',
  lavande: '#d2bdfb',
  dragee: '#ffb0c8',
  nuage: '#a9c8f5',
  menthe: '#97d5b1',
  peche: '#f5bb82',
};

export const COLOR_SWATCH = {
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
  lavande: '#c9b8e8',
  dragee: '#f3c3d3',
  nuage: '#b3d2ee',
  menthe: '#aeddc4',
  peche: '#f5cba6',
};

export function normalizeColor(value) {
  const color = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SUPPORTED_COLORS.includes(color) ? color : null;
}

/** Couleur d’un compte, avec repli sur le bordeaux. */
export function userColor(user) {
  return normalizeColor(user?.color) || DEFAULT_COLOR;
}
