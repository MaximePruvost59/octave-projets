/**
 * Couleur source de l’interface (front) : 10 couleurs, bordeaux
 * par défaut. Même liste que côté serveur (src/colors.js) : toute
 * évolution doit rester synchronisée entre les deux, un test
 * unitaire le vérifie. Les hexadécimaux sont ceux du prototype
 * Material 3 (couleur primaire du thème clair de chaque seed).
 * La couleur est stockée en localStorage (« notave-color ») pour
 * l’écran de connexion, et en base (users.color) une fois connecté.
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

export const STORAGE_KEY = 'notave-color';

export function storedColor() {
  try {
    return normalizeColor(localStorage.getItem(STORAGE_KEY)) || DEFAULT_COLOR;
  } catch {
    return DEFAULT_COLOR;
  }
}

export function hasStoredColor() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function storeColor(color) {
  try { localStorage.setItem(STORAGE_KEY, normalizeColor(color) || DEFAULT_COLOR); } catch { /* stockage indisponible */ }
}

/**
 * Applique une couleur à l’interface : l’attribut data-color sur
 * <html> pilote les variables CSS de styles.css.
 */
export function applyColor(color) {
  const next = normalizeColor(color) || DEFAULT_COLOR;
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.color = next;
  }
  return next;
}
