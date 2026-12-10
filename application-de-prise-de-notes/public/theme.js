/**
 * Couleur source de l’interface (front) : 15 couleurs, bordeaux
 * par défaut. Même liste que côté serveur (src/colors.js) : toute
 * évolution doit rester synchronisée entre les deux, un test
 * unitaire le vérifie. Les hexadécimaux sont ceux du prototype
 * Material 3 : --primary du thème clair et du thème sombre de
 * chaque seed ; COLOR_SWATCH est la couleur d’affichage de la
 * pastille (teinte claire pour les 5 pastels).
 * La couleur est stockée en localStorage (« notave-color ») pour
 * l’écran de connexion, et en base (users.color) une fois connecté.
 *
 * Thème Clair/Sombre/Auto : choix stocké en localStorage
 * (« notave-theme », défaut « auto »), appliqué via l’attribut
 * data-theme sur <html> ; en « auto », il suit
 * prefers-color-scheme et se met à jour quand le système change.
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
 * Applique une couleur à l’interface : l’attribut data-seed sur
 * <html> pilote les variables Material 3 de styles.css (comme dans
 * le prototype). Sans seed (bordeaux), l’attribut est retiré : les
 * valeurs par défaut de :root s’appliquent.
 */
export function applyColor(color) {
  const next = normalizeColor(color) || DEFAULT_COLOR;
  if (typeof document !== 'undefined') {
    if (next === DEFAULT_COLOR) document.documentElement.removeAttribute('data-seed');
    else document.documentElement.dataset.seed = next;
  }
  return next;
}

export const SUPPORTED_THEMES = ['light', 'dark', 'auto'];
export const DEFAULT_THEME = 'auto';
export const THEME_STORAGE_KEY = 'notave-theme';

export function normalizeTheme(value) {
  const theme = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SUPPORTED_THEMES.includes(theme) ? theme : null;
}

export function storedTheme() {
  try {
    return normalizeTheme(localStorage.getItem(THEME_STORAGE_KEY)) || DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function storeTheme(theme) {
  try { localStorage.setItem(THEME_STORAGE_KEY, normalizeTheme(theme) || DEFAULT_THEME); } catch { /* stockage indisponible */ }
}

function systemTheme() {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** Thème résolu (clair ou sombre) pour un choix donné. */
export function resolveTheme(theme) {
  const next = normalizeTheme(theme) || DEFAULT_THEME;
  return next === 'auto' ? systemTheme() : next;
}

/**
 * Applique un thème : data-theme sur <html> pilote les variables
 * Material 3 de styles.css. En « auto », le thème suit le système
 * et se met à jour quand il change (écouteur enregistré une fois).
 */
export function applyTheme(theme) {
  const next = normalizeTheme(theme) || DEFAULT_THEME;
  storeTheme(next);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolveTheme(next);
  }
  return next;
}

try {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (storedTheme() === 'auto' && typeof document !== 'undefined') {
      document.documentElement.dataset.theme = resolveTheme('auto');
    }
  });
} catch { /* matchMedia indisponible */ }
