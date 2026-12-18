/**
 * Interface principale (page / et /reset-password), Material 3.
 * Sans build ni framework : état global minimal, appels fetch vers
 * l’API, rendu par innerHTML échappé. Sections : authentification,
 * vues Notes / Partagées / Corbeille / Paramètres (rail bureau,
 * barre basse mobile, FAB « Nouvelle note » sur les listes),
 * éditeur avec sauvegarde automatique, étiquettes, partage,
 * compte/sécurité/sessions.
 * Le helper api() est dupliqué dans admin.js à dessein : deux pages
 * indépendantes, pas de module partagé à charger.
 */
import { renderMarkdown, applyMarkdownAction, markdownActionStates, plainTextExcerpt, parseImageRefs } from '/markdown.js';
import {
  applyStaticI18n, getLanguage, hasStoredLanguage, localeFor, normalizeLanguage, setLanguage as setI18nLanguage,
  storeLanguage, storedLanguage, t,
} from '/i18n.js';
import {
  SUPPORTED_COLORS, DEFAULT_COLOR, applyColor, applyTheme, hasStoredColor, storeColor, storedColor,
  storedTheme, COLOR_SWATCH,
} from '/theme.js';
import {
  completeEmailDomain, isCompleteEmail, suggestEmailDomains,
} from '/email-domains.js';

const $ = (id) => document.getElementById(id);
let mode = 'login';
let currentView = 'notes';
let notes = { mine: [], shared: [] };
let trashNotes = [];
let currentVersions = [];
let historyOpen = null; // null = pas encore décidé pour cette note
let pendingDeepLinkId = null;
let deepLinkTried = false;

// Liens profonds (#/notes/<id>) : l’URL reflète la note ouverte,
// et naviguer directement vers un lien profond rouvre l’éditeur
// (une seule tentative par chargement). Note inaccessible ou
// inexistante : même message neutre dans les deux cas.
function parseNoteHash(hash) {
  const match = /^#\/notes\/(\d+)$/.exec(hash || '');
  return match ? Number(match[1]) : null;
}
function updateEditorHash() {
  if (currentView !== 'editor' || !editing?.id) return;
  history.replaceState(null, '', `#/notes/${editing.id}`);
}
async function tryOpenDeepLink() {
  if (pendingDeepLinkId === null || deepLinkTried) return;
  deepLinkTried = true;
  const id = pendingDeepLinkId;
  pendingDeepLinkId = null;
  const note = [...notes.mine, ...notes.shared].find((n) => n.id === id);
  if (note) { openEditor(note); return; }
  try {
    const { note: fetched } = await api(`/api/notes/${id}`);
    openEditor(fetched);
  } catch {
    showToast(t('notes.notFound'));
    history.replaceState(null, '', '#/notes');
  }
}
let editing = null;
let editingTags = [];
let activeTag = '';
let allTags = [];
// Sauvegarde automatique : état de l’éditeur.
let saveTimer = null;
let saveInFlight = null;
let editorDirty = false;
let editorVersion = 0;
let lastSavedAt = null;
// Couleur source de l’interface : appliquée dès le chargement
// (choix stocké localement), puis celle du compte une fois connecté.
let currentColor = applyColor(storedColor());
// Thème Clair/Sombre/Auto, stocké localement.
let currentTheme = applyTheme(storedTheme());
let aboutInfo = { version: null, serverOk: null }; // bloc À propos, rempli par /api/health
// Sessions actives du compte (vue Paramètres).
let sessions = [];
// Code de récupération généré : affiché une seule fois, puis oublié.
let generatedRecoveryCode = '';
// Double authentification : jeton de connexion en attente de code,
// codes de secours affichés une seule fois, disponibilité serveur.
let pendingTwoFactorToken = '';
let shownBackupCodes = [];
let twoFactorAvailable = true;
// PWA : événement d’installation différé (Android/Chrome).
let deferredInstallPrompt = null;

async function api(path, options = {}) {
  // Jeton CSRF en double-submit : le serveur pose un cookie « csrf »
  // lisible par le front, on renvoie sa valeur dans l’en-tête
  // X-CSRF-Token sur chaque requête mutante (y compris la connexion).
  const method = (options.method || 'GET').toUpperCase();
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (method !== 'GET' && method !== 'HEAD') {
    const match = document.cookie.match(/(?:^|; )csrf=([^;]*)/);
    headers['X-CSRF-Token'] = match ? decodeURIComponent(match[1]) : '';
  }
  const response = await fetch(path, {
    ...options,
    headers,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || t('common.error'));
  return data;
}

let currentUser = null;

// Toast (snackbar) : au-dessus de la barre basse mobile.
let toastTimer = null;
function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

// Langue : stockée en localStorage pour l’écran de connexion, et en
// base (users.language) une fois connecté. La bascule est immédiate :
// les textes statiques sont réappliqués et les listes re-rendues.
// Aligne chaque contrôle de langue sur la langue appliquée : puce FR
// en haut à droite, segment des Paramètres, segment de l’écran de
// connexion. Sans ça, au chargement, les textes suivent la langue
// stockée mais les contrôles affichent la première option.
function syncLanguageSelects(lang) {
  for (const btn of document.querySelectorAll('#authLangSeg [data-lang]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
  }
  $('langChipLabel').textContent = lang === 'en' ? 'EN' : 'FR';
  for (const btn of document.querySelectorAll('#langSeg [data-lang]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
  }
}

function setViewTitle() {
  if (currentView === 'editor') {
    // Page dédiée : le titre est celui de la note en cours d’édition.
    $('viewTitle').textContent = editing?.title?.trim() || t('editor.new');
    return;
  }
  const titles = {
    notes: 'app.myNotes', shared: 'nav.shared', trash: 'trash.title', settings: 'nav.settings',
  };
  $('viewTitle').textContent = t(titles[currentView] || 'app.myNotes');
}

async function applyLanguage(lang, { save = true } = {}) {
  const next = setI18nLanguage(lang);
  storeLanguage(next);
  applyStaticI18n();
  syncLanguageSelects(next);
  setMode(mode);
  refreshEditorControls();
  renderEditingTags();
  renderSharedWith();
  renderImageStrip();
  renderColorSwatches();
  renderThemeSeg();
  renderTwoFactor();
  renderInstallState();
  renderAbout();
  // Re-rendu synchrone des listes à partir des données déjà chargées,
  // avant tout aller-retour réseau : avant, les cartes n’étaient
  // re-rendues qu’après le POST de la langue puis le GET des notes,
  // donc le badge « Privée » restait en français plusieurs secondes
  // en mode anglais (site à froid, requêtes lentes).
  renderNotes();
  renderSharedView();
  if (currentView === 'trash') renderTrash();
  if (editing) renderVersions();
  setViewTitle();
  setSaveStatus(editorDirty ? t('editor.unsaved') : (editing ? t('editor.saved') : ''));
  updateWordCount();
  $('editorError').textContent = '';
  $('shareResults').replaceChildren();
  if (previewOpen) renderPreview();
  if (currentUser && save) {
    try { await api('/api/auth/language', { method: 'POST', body: JSON.stringify({ language: next }) }); } catch { /* le choix local reste appliqué */ }
  }
  if (currentUser) await loadNotes().catch(() => {});
  if (currentView === 'trash') await loadTrash().catch(() => {});
  if (currentView === 'settings') await loadSessions().catch(() => {});
  if (editing) await loadVersions().catch(() => {});
}

function bindLanguageSelect(id) {
  const el = $(id);
  if (!el) return;
  el.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-lang]');
    if (btn) applyLanguage(btn.dataset.lang).catch(() => {});
  });
}
setI18nLanguage(storedLanguage());

// Puce FR en haut à droite : bascule FR/EN, synchronisée avec le
// segment de langue des Paramètres.
$('langChip').addEventListener('click', () => {
  applyLanguage(getLanguage() === 'fr' ? 'en' : 'fr').catch(() => {});
});
$('langSeg').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-lang]');
  if (!btn) return;
  applyLanguage(btn.dataset.lang).catch(() => {});
});

function renderThemeSeg() {
  for (const btn of document.querySelectorAll('#themeSeg [data-theme]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.theme === currentTheme));
  }
}
$('themeSeg').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-theme]');
  if (!btn) return;
  currentTheme = applyTheme(btn.dataset.theme);
  renderThemeSeg();
});

// Couleur source : appliquée immédiatement, stockée localement et,
// si demandé, enregistrée sur le compte (comme la langue). En cas
// d’échec réseau, le choix local reste appliqué.
async function applyUserColor(color, { save = true } = {}) {
  currentColor = applyColor(color);
  storeColor(currentColor);
  renderColorSwatches();
  if (currentUser && save) {
    try {
      const data = await api('/api/auth/color', { method: 'POST', body: JSON.stringify({ color: currentColor }) });
      currentUser = data.user;
      return true;
    } catch { return false; }
  }
  return true;
}

const PASTEL_COLORS = ['lavande', 'dragee', 'nuage', 'menthe', 'peche'];
function renderColorSwatches() {
  const box = $('colorSwatches');
  if (!box) return;
  box.replaceChildren();
  for (const color of SUPPORTED_COLORS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch';
    // Pas de coche : la sélection se voit au fond de la case.
    btn.setAttribute('aria-pressed', String(color === currentColor));
    btn.setAttribute('aria-label', t(`color.${color}`));
    const dot = document.createElement('span');
    dot.className = `swatch-dot swatch-${color}`;
    dot.style.background = COLOR_SWATCH[color];
    // Pastille + nom sur une ligne, mention sur une seconde ligne
    // (comme dans le prototype : « Pastel », ou « Identité Notave ·
    // par défaut » pour la couleur par défaut).
    const text = document.createElement('span');
    text.className = 'swatch-text';
    const name = document.createElement('span');
    name.className = 'swatch-name';
    name.textContent = t(`color.${color}`);
    const sub = document.createElement('span');
    sub.className = 'swatch-sub';
    sub.textContent = PASTEL_COLORS.includes(color)
      ? t('color.pastel')
      : (color === DEFAULT_COLOR ? t('color.defaultNote') : '');
    text.append(name, sub);
    btn.append(dot, text);
    btn.addEventListener('click', async () => {
      $('colorSaved').textContent = '';
      $('settingsError').textContent = '';
      const saved = await applyUserColor(color);
      $('colorSaved').textContent = saved ? t('account.colorSaved') : '';
    });
    box.append(btn);
  }
}

// Navigation : vues Notes / Partagées / Corbeille / Paramètres /
// Éditeur (page dédiée, comme dans le prototype). Le FAB flottant
// « Nouvelle note » (mobile) est limité aux listes de notes : il
// recouvrait le contenu des Paramètres et de l’éditeur. Le FAB du
// rail bureau, lui, ne recouvre rien et reste toujours visible.
let editorReturnView = 'notes';
function updateFabVisibility() {
  $('fab').classList.toggle('fab-off', !['notes', 'shared'].includes(currentView));
}
function showView(name) {
  currentView = name;
  updateFabVisibility();
  for (const view of ['notes', 'shared', 'trash', 'settings', 'editor']) {
    $(`view-${view}`).classList.toggle('hidden', view !== name);
  }
  for (const btn of document.querySelectorAll('[data-nav]')) {
    btn.classList.toggle('active', btn.dataset.nav === name);
  }
  setViewTitle();
  // Ancrage profond : les liens /#notes, /#shared, /#trash, /#settings
  // (rail de la page admin) rouvrent la bonne vue au chargement.
  if (['notes', 'shared', 'trash', 'settings'].includes(name)) {
    history.replaceState(null, '', `#/${name}`);
  }
  if (name === 'trash') loadTrash().catch(() => {});
  if (name === 'shared') renderSharedView();
  if (name === 'settings') { loadSessions().catch(() => {}); loadAbout().catch(() => {}); }
  window.scrollTo({ top: 0 });
}
for (const btn of document.querySelectorAll('[data-nav]')) {
  btn.addEventListener('click', async () => {
    if (currentView === 'editor' && !(await closeEditorPage())) return;
    showView(btn.dataset.nav);
  });
}
$('railAvatar').addEventListener('click', async () => {
  if (currentView === 'editor' && !(await closeEditorPage())) return;
  showView('settings');
});

/** Sortie de l’éditeur sans perte : enregistre si le contenu n’est
 * pas vide ; une note vide (rien n’a jamais été créé) s’abandonne
 * silencieusement, sans exiger de contenu. Retourne false si la
 * sauvegarde a échoué (on reste alors dans l’éditeur). */
async function saveBeforeLeaving() {
  if (!editorDirty) return true;
  if (!$('noteTitle').value.trim() && !$('noteBody').value.trim()) {
    clearTimeout(saveTimer);
    editorDirty = false;
    return true;
  }
  return saveNote();
}

/** Quitte la page d’édition : tente d’enregistrer d’abord ; en cas
 * d’échec on reste sur l’éditeur. Retourne false si on n’a pas quitté. */
async function closeEditorPage() {
  if (!(await saveBeforeLeaving())) return false;
  $('view-editor').classList.add('hidden');
  showView(editorReturnView || 'notes');
  await loadNotes().catch(() => {});
  return true;
}

function showApp(user) {
  currentUser = user;
  // Un choix explicite fait sur l’écran de connexion prime sur la
  // langue stockée du compte : sinon le choix fait avant connexion
  // serait perdu, et il est ensuite persisté sur le compte.
  if (hasStoredLanguage()) {
    applyLanguage(storedLanguage(), { save: storedLanguage() !== user.language }).catch(() => {});
  } else if (user.language) {
    applyLanguage(user.language, { save: false }).catch(() => {});
  }
  // Même règle pour la couleur : choix local explicite prioritaire,
  // sinon couleur du compte.
  if (hasStoredColor()) {
    applyUserColor(storedColor(), { save: storedColor() !== user.color }).catch(() => {});
  } else if (user.color) {
    applyUserColor(user.color, { save: false }).catch(() => {});
  }
  $('authView').classList.add('hidden');
  $('recoveryView').classList.add('hidden');
  $('appViews').classList.remove('hidden');
  $('appShell').classList.add('authed');
  $('logoutBtn').classList.remove('hidden');
  $('railAdmin').classList.toggle('hidden', user.role !== 'admin');
  $('navAdmin').classList.toggle('hidden', user.role !== 'admin');
  // Mot de passe temporaire (posé par un admin) : invitation à
  // le changer, sans bloquer l’application.
  $('mustChangePasswordNotice').classList.toggle('hidden', !user.mustChangePassword);
  // Mot de passe temporaire : l’accordéon s’ouvre d’emblée, sinon
  // l’invitation pointerait vers un formulaire replié.
  if (user.mustChangePassword) setAccordion('passwordAccordion', true);
  $('profileUsername').textContent = user.username;
  $('profileEmail').textContent = user.email || '';
  const initial = user.username.charAt(0).toUpperCase();
  $('profileAvatar').textContent = initial;
  $('railAvatar').textContent = initial;
  $('accountEmail').value = user.email || '';
  renderColorSwatches();
  renderThemeSeg();
  renderTwoFactor();
  renderInstallState();
  renderAbout();
  const requestedView = location.hash.replace(/^#\/?/, '');
  // #/admin n’est pas une vue de l’application : c’est la vraie
  // page d’administration, on y redirige.
  if (requestedView === 'admin') { location.replace('/admin'); return; }
  // Lien profond #/notes/<id> : ouvert après le chargement des
  // listes (loadNotes → tryOpenDeepLink).
  pendingDeepLinkId = parseNoteHash(location.hash);
  showView(['notes', 'shared', 'trash', 'settings'].includes(requestedView) ? requestedView : 'notes');
}

function showRecoveryCode(code, user) {
  $('authView').classList.add('hidden');
  $('appViews').classList.add('hidden');
  $('recoveryView').classList.remove('hidden');
  $('recoveryCodeDisplay').textContent = code;
  $('recoveryDoneBtn').onclick = async () => { showApp(user); await loadNotes(); };
  $('copyRecoveryBtn').onclick = () => navigator.clipboard?.writeText(code);
}

function showAuth() {
  currentUser = null;
  $('recoveryView').classList.add('hidden');
  $('authView').classList.remove('hidden');
  $('appViews').classList.add('hidden');
  $('appShell').classList.remove('authed');
  $('logoutBtn').classList.add('hidden');
}

function noteCard(note) {
  const article = document.createElement('article');
  article.className = 'note';
  // Vignette de couverture (maquette) : première image référencée
  // dans le Markdown, servie par l’API avec la session. Si elle ne
  // charge pas (retirée entre-temps), la carte reste sans vignette.
  if (note.coverImageId) {
    const thumb = document.createElement('div');
    thumb.className = 'card-thumb';
    const img = document.createElement('img');
    img.src = `/api/notes/${note.id}/images/${note.coverImageId}`;
    img.alt = '';
    img.loading = 'lazy';
    img.addEventListener('error', () => thumb.remove());
    thumb.append(img);
    article.append(thumb);
  }
  const pin = document.createElement('span');
  pin.className = 'pin';
  pin.textContent = note.pinned ? '📌' : '';
  const title = document.createElement('h3');
  title.textContent = note.title || t('notes.untitled');
  const body = document.createElement('p');
  body.textContent = plainTextExcerpt(note.body);
  const meta = document.createElement('small');
  meta.className = 'meta';
  meta.textContent = note.relation === 'shared'
    ? t('notes.sharedBy', { username: note.ownerUsername })
    : (note.sharedWith.length ? t('notes.sharedWith', { users: note.sharedWith.map((u) => u.username).join(', ') }) : t('notes.private'));
  const tags = document.createElement('div');
  tags.className = 'note-tags';
  for (const tag of note.tags || []) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = tag;
    tags.append(chip);
  }
  article.append(pin, title, body);
  if (note.imageCount) {
    const badge = document.createElement('span');
    badge.className = 'image-badge';
    badge.textContent = note.imageCount === 1
      ? t('notes.imageBadgeOne')
      : t('notes.imageBadgeOther', { count: note.imageCount });
    article.append(badge);
  }
  article.append(tags, meta);
  article.addEventListener('click', () => openEditor(note));
  return article;
}

/** Retire un destinataire d’un partage, puis recharge les listes.
 * L’erreur est affichée en toast : elle doit être visible depuis
 * la vue Partagées, où l’élément d’erreur de l’éditeur est masqué. */
async function revokeShare(noteId, userId) {
  try {
    await api(`/api/notes/${noteId}/shares/${userId}`, { method: 'DELETE' });
    await loadNotes();
    renderSharedView();
    showToast(t('editor.unshared'));
  } catch (error) { showToast(error.message); }
}

/** Carte d’une note partagée par moi, avec destinataires et révocation. */
function sharedByMeCard(note) {
  const article = noteCard(note);
  const recipients = document.createElement('div');
  recipients.className = 'chips';
  for (const user of note.sharedWith) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = user.username;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = t('common.remove', { username: user.username });
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      revokeShare(note.id, user.id);
    });
    chip.append(remove);
    recipients.append(chip);
  }
  article.append(recipients);
  return article;
}

function renderTagFilters() {
  const box = $('tagFilters');
  box.replaceChildren();
  const make = (label, value) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip' + (activeTag === value ? ' active' : '');
    btn.textContent = label;
    btn.addEventListener('click', () => {
      activeTag = value;
      loadNotes().catch(console.error);
    });
    return btn;
  };
  box.append(make(t('notes.allTags'), ''));
  for (const tag of allTags) box.append(make(tag, tag));
  box.classList.toggle('hidden', allTags.length === 0);
}

/** Re-rend les listes de notes à partir des données déjà chargées (synchrone). */
function renderNotes() {
  renderTagFilters();
  // Sous-titre : « N note(s), dont M partagée(s) ».
  const total = notes.mine.length + notes.shared.length;
  const sharedCount = notes.shared.length
    + notes.mine.filter((n) => n.sharedWith.length).length;
  const totalText = t(total === 1 ? 'notes.totalOne' : 'notes.totalOther', { total });
  const sharedText = sharedCount === 1
    ? t('notes.sharedOne')
    : t('notes.sharedOther', { shared: sharedCount });
  $('notesSubtitle').textContent = `${totalText}, ${sharedText}`;
  $('mine').replaceChildren(...notes.mine.map(noteCard));
  $('shared').replaceChildren(...notes.shared.map(noteCard));
  // Recherche ou filtre d’étiquette actif : une liste vide signifie
  // « aucun résultat », pas « aucune note ».
  const searching = $('search').value.trim().length > 0 || activeTag !== '';
  const query = $('search').value.trim();
  const noResults = query ? t('notes.noResults', { query }) : t('notes.noResultsFilter');
  $('mineEmpty').textContent = searching ? noResults : t('notes.mineEmpty');
  $('sharedEmpty').textContent = searching ? noResults : t('notes.sharedEmpty');
  $('mineEmpty').classList.toggle('hidden', notes.mine.length > 0);
  $('sharedEmpty').classList.toggle('hidden', notes.shared.length > 0);
}

/** Re-rend la vue Partagées (par moi / avec moi) à partir des données chargées. */
function renderSharedView() {
  const byMe = notes.mine.filter((n) => n.sharedWith.length);
  $('sharedByMe').replaceChildren(...byMe.map(sharedByMeCard));
  $('sharedByMeEmpty').classList.toggle('hidden', byMe.length > 0);
  $('sharedWithMe').replaceChildren(...notes.shared.map(noteCard));
  $('sharedWithMeEmpty').classList.toggle('hidden', notes.shared.length > 0);
}

async function loadNotes() {
  const params = new URLSearchParams();
  const q = $('search').value.trim();
  if (q) params.set('q', q);
  if (activeTag) params.set('tag', activeTag);
  const [data, tagData] = await Promise.all([
    api(`/api/notes?${params}`),
    api('/api/tags').catch(() => ({ tags: allTags })),
  ]);
  notes = data;
  allTags = tagData.tags;
  if (activeTag && !allTags.includes(activeTag)) activeTag = '';
  renderNotes();
  if (currentView === 'shared') renderSharedView();
  if (currentView === 'trash') await loadTrash();
  // Lien profond en attente (#/notes/<id> au chargement, ou hash
  // modifié à la main) : une seule tentative par chargement.
  tryOpenDeepLink().catch(() => {});
}

function trashCard(note) {
  const article = document.createElement('article');
  article.className = 'note';
  if (note.coverImageId) {
    const thumb = document.createElement('div');
    thumb.className = 'card-thumb';
    const img = document.createElement('img');
    img.src = `/api/notes/${note.id}/images/${note.coverImageId}`;
    img.alt = '';
    img.loading = 'lazy';
    img.addEventListener('error', () => thumb.remove());
    thumb.append(img);
    article.append(thumb);
  }
  const title = document.createElement('h3');
  title.textContent = note.title || t('notes.untitled');
  const body = document.createElement('p');
  body.textContent = plainTextExcerpt(note.body);
  const meta = document.createElement('small');
  meta.className = 'meta';
  const deleted = new Date(note.deletedAt);
  const purge = new Date(deleted.getTime() + 30 * 86400_000);
  meta.textContent = t('trash.deletedOn', { deleted: deleted.toLocaleDateString(localeFor(getLanguage())), purge: purge.toLocaleDateString(localeFor(getLanguage())) });
  const actions = document.createElement('div');
  actions.className = 'trash-actions';
  const restore = document.createElement('button');
  restore.type = 'button'; restore.className = 'btn small'; restore.textContent = t('trash.restore');
  restore.addEventListener('click', async () => {
    try {
      await api(`/api/notes/${note.id}/restore`, { method: 'POST', body: '{}' });
      await loadNotes();
    } catch (error) { showToast(error.message); }
  });
  const permanent = document.createElement('button');
  permanent.type = 'button'; permanent.className = 'btn small danger'; permanent.textContent = t('trash.deleteForever');
  permanent.addEventListener('click', async () => {
    if (!confirm(t('trash.confirmDelete'))) return;
    try {
      await api(`/api/notes/${note.id}/permanent`, { method: 'DELETE' });
      await loadNotes();
    } catch (error) { showToast(error.message); }
  });
  actions.append(restore, permanent);
  article.append(title, body, meta, actions);
  return article;
}

/** Re-rend la corbeille à partir des données déjà chargées (synchrone). */
function renderTrash() {
  $('trash').replaceChildren(...trashNotes.map(trashCard));
  $('trashEmpty').classList.toggle('hidden', trashNotes.length > 0);
}

async function loadTrash() {
  const { notes: trashed } = await api('/api/trash');
  trashNotes = trashed;
  renderTrash();
}

// Visibilité du dialogue de partage (maquette) : à l’ouverture, on
// ne voit que le titre et le champ de recherche. La ligne
// d’explication réapparaît dès la première frappe, et la section des
// destinataires dès qu’un partage existe ou qu’une saisie a été faite.
function updateShareVisibility() {
  const typed = $('shareUsername').value.trim().length > 0;
  const hasRecipients = (editing?.sharedWith || []).length > 0;
  const showRecipients = typed || hasRecipients;
  $('shareModeText').classList.toggle('hidden', !typed);
  $('sharedWithTitle').classList.toggle('hidden', !showRecipients);
  $('sharedWith').classList.toggle('hidden', !showRecipients);
  // État vide : la section peut devenir visible à la frappe sans que
  // renderSharedWith() soit rappelé (la frappe n’appelle que cette
  // fonction) — la mention doit alors être injectée ici, sinon la
  // section visible reste vide quand la note n’a aucun destinataire.
  if (showRecipients && !hasRecipients) $('sharedWith').textContent = t('editor.noRecipients');
}

function renderSharedWith() {
  const box = $('sharedWith');
  box.replaceChildren();
  for (const user of editing?.sharedWith || []) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = user.username;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = t('common.remove', { username: user.username });
    remove.addEventListener('click', async () => {
      try {
        await api(`/api/notes/${editing.id}/shares/${user.id}`, { method: 'DELETE' });
        editing.sharedWith = editing.sharedWith.filter((u) => u.id !== user.id);
        renderSharedWith();
        await loadNotes();
      } catch (error) { $('editorError').textContent = error.message; }
    });
    chip.append(remove);
    box.append(chip);
  }
  updateShareVisibility();
  // La mention d’absence de destinataire n’est injectée que si la
  // section est visible (saisie en cours ou partage existant).
  if (!editing?.sharedWith?.length && !box.classList.contains('hidden')) box.textContent = t('editor.noRecipients');
}

function renderEditingTags() {
  const box = $('noteTags');
  box.replaceChildren();
  for (const tag of editingTags) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = tag;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.title = t('editor.removeTag', { tag });
    remove.addEventListener('click', () => {
      editingTags = editingTags.filter((t) => t !== tag);
      renderEditingTags();
      markDirty();
    });
    chip.append(remove);
    box.append(chip);
  }
  if (!editingTags.length) box.textContent = t('editor.noTags');
}

function addTagFromInput() {
  const raw = $('tagInput').value;
  const tag = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!tag) return;
  if (tag.length > 30) { $('editorError').textContent = t('editor.tagTooLong'); return; }
  if (!editingTags.includes(tag)) {
    if (editingTags.length >= 10) { $('editorError').textContent = t('editor.tagsMax'); return; }
    editingTags = [...editingTags, tag].sort();
    renderEditingTags();
    markDirty();
  }
  $('tagInput').value = '';
}

function setSaveStatus(text) { $('saveStatus').textContent = text; }

/** Compteur de mots/caractères et heure de dernière sauvegarde. */
function updateWordCount() {
  const body = $('noteBody').value;
  const words = body.trim() ? body.trim().split(/\s+/).length : 0;
  $('wordCount').textContent = t('editor.wordCount', { words, chars: body.length });
  $('lastSaved').textContent = lastSavedAt
    ? t('editor.savedAt', { time: lastSavedAt.toLocaleTimeString(localeFor(getLanguage())) })
    : '';
}

function markDirty() {
  editorDirty = true;
  editorVersion += 1;
  setSaveStatus(t('editor.unsaved'));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveNote().catch(() => {}); }, 800);
}

async function saveNote() {
  clearTimeout(saveTimer);
  if (saveInFlight) {
    const ok = await saveInFlight;
    return ok && editorDirty ? saveNote() : ok;
  }
  if (!editorDirty) return true;
  const payload = { title: $('noteTitle').value, body: $('noteBody').value, tags: [...editingTags] };
  if (!payload.title.trim() && !payload.body.trim()) {
    setSaveStatus(t('editor.unsaved'));
    $('editorError').textContent = t('editor.noteEmpty');
    return false;
  }
  const version = editorVersion;
  setSaveStatus(t('editor.saving'));
  saveInFlight = (async () => {
    try {
      const data = editing
        ? await api(`/api/notes/${editing.id}`, { method: 'PATCH', body: JSON.stringify(payload) })
        : await api('/api/notes', { method: 'POST', body: JSON.stringify(payload) });
      const wasNew = !editing;
      editing = { ...data.note, sharedWith: editing?.sharedWith || data.note.sharedWith || [] };
      updateEditorHash();
      if (wasNew) { refreshEditorControls(); loadVersions().catch(() => {}); }
      if (editorVersion === version) {
        editorDirty = false;
        editingTags = [...(data.note.tags || [])];
        renderEditingTags();
        lastSavedAt = new Date(data.note.updatedAt || Date.now());
        setSaveStatus(t('editor.saved'));
        updateWordCount();
      } else {
        // Le texte a changé pendant l’envoi : on ne l’écrase pas, on resauvegarde.
        setSaveStatus(t('editor.unsaved'));
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => { saveNote().catch(() => {}); }, 800);
      }
      $('editorError').textContent = '';
      await loadNotes().catch(() => {});
      return true;
    } catch (error) {
      // Le texte reste dans l’éditeur, rien n’est perdu.
      editorDirty = true;
      setSaveStatus(t('editor.saveFailed'));
      $('editorError').textContent = error.message;
      return false;
    } finally {
      saveInFlight = null;
    }
  })();
  return saveInFlight;
}

// Aperçu Markdown : rendu échappé (public/markdown.js), cases à
// cocher cliquables qui basculent l’état dans le texte source.
// Bascule Édition/Aperçu segmentée (maquette) : en Aperçu, le champ
// de saisie est masqué et le rendu s’affiche à la place.
let previewOpen = false;
function renderPreview() {
  $('notePreview').innerHTML = renderMarkdown($('noteBody').value, { noteId: editing?.id })
    || `<p class="muted">${t('editor.previewEmpty')}</p>`;
}
function setPreview(open) {
  previewOpen = open;
  $('noteBody').classList.toggle('hidden', open);
  $('notePreview').classList.toggle('hidden', !open);
  $('modeEditBtn').setAttribute('aria-pressed', String(!open));
  $('modePreviewBtn').setAttribute('aria-pressed', String(open));
  if (open) renderPreview();
}
$('modeEditBtn').addEventListener('click', () => setPreview(false));
$('modePreviewBtn').addEventListener('click', () => setPreview(true));
$('notePreview').addEventListener('change', (event) => {
  const box = event.target.closest('input[type="checkbox"][data-line]');
  if (!box) return;
  const lines = $('noteBody').value.split('\n');
  const i = Number(box.dataset.line);
  lines[i] = lines[i].replace(/\[([ xX])\]/, box.checked ? '[x]' : '[ ]');
  $('noteBody').value = lines.join('\n');
  markDirty();
  renderPreview();
  updateMdToolbarState();
});

// Barre d’outils Markdown : insertion dans le texte, avec aperçu
// correspondant. Cliquer un bouton en mode Aperçu rebascule en
// Édition (comme dans le prototype).
function mdPlaceholders() {
  return {
    bold: t('editor.mdBoldText'), italic: t('editor.mdItalicText'),
    strike: t('editor.mdStrikeText'), title: t('editor.mdTitleText'),
    code: t('editor.mdCodeText'), linkText: t('editor.mdLinkText'), linkUrl: t('editor.mdLinkUrl'),
  };
}
/** État actif des boutons (maquette) : le bouton du formatage sous
 * le curseur / de la sélection est surligné (aria-pressed). */
function updateMdToolbarState() {
  const body = $('noteBody');
  if (!body) return;
  const states = markdownActionStates(body.value, body.selectionStart ?? 0, body.selectionEnd ?? 0);
  for (const btn of document.querySelectorAll('#mdToolbar [data-md]')) {
    const action = btn.dataset.md;
    if (action in states) btn.setAttribute('aria-pressed', String(states[action]));
  }
}
$('mdToolbar').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-md]');
  if (!btn) return;
  if (previewOpen) setPreview(false);
  const body = $('noteBody');
  const result = applyMarkdownAction(
    body.value, body.selectionStart ?? 0, body.selectionEnd ?? 0,
    btn.dataset.md, mdPlaceholders(),
  );
  body.value = result.text;
  body.focus();
  body.setSelectionRange(result.selectionStart, result.selectionEnd);
  updateMdToolbarState();
  markDirty();
});

// Images dans les notes (maquette validée) : bouton Image de la
// barre Markdown, dialogue d’ajout (choix de fichier ou
// glisser-déposer, texte alternatif = légende), coller direct dans
// l’éditeur, glisser-déposer sur la carte, bandeau « Images de la
// note » (vignettes, légende modifiable, plein écran, retrait) et
// visionneuse. Le Markdown ne contient qu’une référence
// ![légende](notave-image:<id>) ; le binaire est envoyé en corps
// brut à l’API, qui détecte le type réel par les magic bytes.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
let editingImages = [];
let pendingImage = null; // { blob, name, objectUrl }
let imageCursorPos = null;

function formatBytes(bytes) {
  const units = getLanguage() === 'en' ? ['B', 'KB', 'MB'] : ['o', 'Ko', 'Mo'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  const shown = unit === 0 ? String(value) : value.toFixed(value >= 10 ? 0 : 1).replace('.', getLanguage() === 'en' ? '.' : ',');
  return `${shown} ${units[unit]}`;
}

function defaultAltFromName(name) {
  return (name || '').replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim().slice(0, 500);
}

function cleanAltClient(value) {
  return String(value || '').replace(/\s+/g, ' ').replace(/[\[\]]/g, '').trim().slice(0, 500);
}

async function apiBinary(path, blob, headers = {}) {
  const match = document.cookie.match(/(?:^|; )csrf=([^;]*)/);
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': blob.type || 'application/octet-stream',
      'X-CSRF-Token': match ? decodeURIComponent(match[1]) : '',
      ...headers,
    },
    body: blob,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || t('common.error'));
  return data;
}

/**
 * Prépare un fichier choisi/collé/déposé : HEIC converti en JPEG
 * via canvas quand le navigateur sait le décoder (Safari), refus
 * propre sinon ; type et taille vérifiés avant l’envoi (le serveur
 * revérifie par les magic bytes, c’est lui qui fait foi).
 */
async function prepareImageFile(file) {
  const name = file.name || 'image';
  const isHeic = ['image/heic', 'image/heif'].includes(file.type) || /\.hei[cf]$/i.test(name);
  let blob = file;
  let outName = name;
  if (isHeic) {
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      if (!blob) throw new Error('conversion');
      outName = name.replace(/\.hei[cf]$/i, '.jpg');
    } catch {
      throw new Error(t('editor.imageHeicFailed', { name }));
    }
  } else if (file.type && !IMAGE_TYPES.includes(file.type)) {
    throw new Error(t('editor.imageTypeInvalid', { name }));
  }
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error(t('editor.imageTooLarge', { name }));
  }
  return { blob, name: outName };
}

/** Insère la référence Markdown à la position du curseur, sur sa propre ligne. */
function insertImageRef(image) {
  const body = $('noteBody');
  const ref = `![${cleanAltClient(image.altText)}](notave-image:${image.id})`;
  const pos = imageCursorPos !== null && imageCursorPos <= body.value.length
    ? imageCursorPos : (body.selectionStart ?? body.value.length);
  const before = body.value.slice(0, pos);
  const after = body.value.slice(pos);
  const prefix = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
  const suffix = after && !after.startsWith('\n\n') ? (after.startsWith('\n') ? '\n' : '\n\n') : (after ? '' : '\n');
  body.value = before + prefix + ref + suffix + after;
  const cursor = before.length + prefix.length + ref.length;
  body.focus();
  body.setSelectionRange(cursor, cursor);
  imageCursorPos = null;
  markDirty();
  updateWordCount();
  renderImageStrip();
  if (previewOpen) renderPreview();
}

/**
 * Envoie une image préparée et insère sa référence. Note pas encore
 * créée : l’API crée la note avec sa première image en une fois,
 * puis l’éditeur continue sur cette note.
 */
async function uploadPreparedImage(prepared, altText) {
  const headers = {
    'X-Notave-Filename': encodeURIComponent(prepared.name),
    'X-Notave-Alt': encodeURIComponent(cleanAltClient(altText)),
  };
  let image;
  if (editing) {
    ({ image } = await apiBinary(`/api/notes/${editing.id}/images`, prepared.blob, headers));
  } else {
    const data = await apiBinary('/api/notes/images', prepared.blob, {
      ...headers,
      'X-Notave-Title': encodeURIComponent($('noteTitle').value.trim()),
    });
    editing = data.note;
    image = data.image;
    updateEditorHash();
    refreshEditorControls();
    loadVersions().catch(() => {});
  }
  editingImages = [...editingImages.filter((i) => i.id !== image.id), image];
  insertImageRef(image);
  showToast(t('editor.imageAdded'));
  loadNotes().catch(() => {});
}

async function addImageFile(file, altText) {
  const prepared = await prepareImageFile(file);
  await uploadPreparedImage(prepared, altText ?? defaultAltFromName(prepared.name));
}

async function loadEditingImages() {
  if (!editing) { editingImages = []; renderImageStrip(); return; }
  const noteId = editing.id;
  const { images } = await api(`/api/notes/${noteId}/images`).catch(() => ({ images: [] }));
  if (editing?.id !== noteId) return; // note changée entre-temps
  editingImages = images;
  renderImageStrip();
}

/** Bandeau « Images de la note » : vignettes, légende, plein écran, retrait. */
function renderImageStrip() {
  const strip = $('imgStrip');
  if (!strip) return;
  strip.classList.toggle('hidden', editingImages.length === 0);
  if (!editingImages.length) return;
  $('imgStripCount').textContent = editingImages.length === 1
    ? t('editor.imagesCountOne')
    : t('editor.imagesCountOther', { count: editingImages.length });
  const total = editingImages.reduce((sum, i) => sum + i.byteSize, 0);
  $('imgStripTotal').textContent = formatBytes(total);
  const referenced = new Set(parseImageRefs($('noteBody').value).map((r) => r.id));
  $('imgStripList').replaceChildren(...editingImages.map((image) => {
    const item = document.createElement('div');
    item.className = 'img-item';
    const thumb = document.createElement('img');
    thumb.className = 'thumb';
    thumb.src = image.url;
    thumb.alt = image.altText || '';
    thumb.loading = 'lazy';
    thumb.title = t('editor.imageView');
    thumb.addEventListener('click', () => openLightbox(image));
    const fields = document.createElement('div');
    fields.className = 'img-fields';
    const name = document.createElement('div');
    name.className = 'img-name';
    name.textContent = image.filename || `notave-image:${image.id}`;
    const size = document.createElement('div');
    size.className = 'img-size';
    size.textContent = formatBytes(image.byteSize);
    if (!referenced.has(image.id)) {
      const orphan = document.createElement('span');
      orphan.className = 'img-orphan';
      orphan.textContent = ` · ${t('editor.imageNotReferenced')}`;
      size.append(orphan);
    }
    const label = document.createElement('label');
    label.textContent = t('editor.imageAltLabel');
    const altInput = document.createElement('input');
    altInput.type = 'text';
    altInput.maxLength = 500;
    altInput.value = image.altText || '';
    altInput.placeholder = t('editor.imageAltPlaceholder');
    altInput.addEventListener('change', async () => {
      const altText = cleanAltClient(altInput.value);
      if (altText === (image.altText || '')) return;
      try {
        if (editorDirty && !(await saveNote())) return;
        const data = await api(`/api/notes/${editing.id}/images/${image.id}`, {
          method: 'PATCH', body: JSON.stringify({ altText }),
        });
        editing = { ...data.note, sharedWith: editing.sharedWith };
        $('noteBody').value = data.note.body;
        editingImages = editingImages.map((i) => (i.id === image.id ? data.image : i));
        renderImageStrip();
        if (previewOpen) renderPreview();
        loadNotes().catch(() => {});
      } catch (error) { $('editorError').textContent = error.message; }
    });
    fields.append(name, size, label, altInput);
    const acts = document.createElement('div');
    acts.className = 'img-acts';
    if (!referenced.has(image.id)) {
      const insert = document.createElement('button');
      insert.type = 'button';
      insert.className = 'btn small ghost';
      insert.textContent = t('editor.imageInsertRef');
      insert.addEventListener('click', () => insertImageRef(image));
      acts.append(insert);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.textContent = '×';
    remove.title = t('editor.imageRemove');
    remove.setAttribute('aria-label', t('editor.imageRemove'));
    remove.addEventListener('click', async () => {
      if (!confirm(t('editor.imageConfirmRemove'))) return;
      try {
        if (editorDirty && !(await saveNote())) return;
        const data = await api(`/api/notes/${editing.id}/images/${image.id}`, { method: 'DELETE' });
        editing = { ...data.note, sharedWith: editing.sharedWith };
        $('noteBody').value = data.note.body;
        editingImages = editingImages.filter((i) => i.id !== image.id);
        renderImageStrip();
        updateWordCount();
        if (previewOpen) renderPreview();
        showToast(t('editor.imageRemoved'));
        loadNotes().catch(() => {});
      } catch (error) { $('editorError').textContent = error.message; }
    });
    acts.append(remove);
    item.append(thumb, fields, acts);
    return item;
  }));
}

// Visionneuse plein écran, navigable entre toutes les images de
// la note ouverte. Ordre : celui des références dans le texte
// (première occurrence de chaque image), puis les images non
// insérées dans le texte, dans l’ordre du bandeau. Flèches,
// swipe horizontal, touches fléchées et Début/Fin, compteur.
// Pas de bouclage aux extrémités ; une seule image : ni flèches
// ni compteur.
let lightboxImages = [];
let lightboxIndex = 0;
let lightboxReturnFocus = null;

function orderedNoteImages() {
  const byId = new Map(editingImages.map((image) => [image.id, image]));
  const ordered = [];
  const seen = new Set();
  for (const ref of parseImageRefs($('noteBody').value)) {
    if (byId.has(ref.id) && !seen.has(ref.id)) {
      seen.add(ref.id);
      ordered.push(byId.get(ref.id));
    }
  }
  for (const image of editingImages) {
    if (!seen.has(image.id)) ordered.push(image);
  }
  return ordered;
}

function renderLightbox() {
  const image = lightboxImages[lightboxIndex];
  if (!image) return;
  $('lightboxName').textContent = image.filename || '';
  const img = $('lightboxImg');
  img.style.transform = '';
  img.src = image.url;
  img.alt = image.altText || '';
  $('lightboxCaption').textContent = image.altText || '';
  const download = $('lightboxDownload');
  download.href = image.url;
  download.setAttribute('download', image.filename || '');
  const multi = lightboxImages.length > 1;
  $('lightboxCounter').classList.toggle('hidden', !multi);
  $('lightboxCounter').textContent = multi
    ? `${lightboxIndex + 1} / ${lightboxImages.length}`
    : '';
  $('lightboxPrev').classList.toggle('hidden', !multi);
  $('lightboxNext').classList.toggle('hidden', !multi);
  $('lightboxPrev').disabled = lightboxIndex <= 0;
  $('lightboxNext').disabled = lightboxIndex >= lightboxImages.length - 1;
  // Préchargement discret des voisines pour un swipe sans blanc.
  for (const neighbour of [lightboxImages[lightboxIndex - 1], lightboxImages[lightboxIndex + 1]]) {
    if (neighbour) { const preload = new Image(); preload.src = neighbour.url; }
  }
}

function openLightbox(image) {
  const ordered = orderedNoteImages();
  const index = image?.id ? ordered.findIndex((i) => i.id === image.id) : -1;
  // Image hors liste (aperçu d’une image retirée, par exemple) :
  // visionneuse à une seule image, comme avant.
  lightboxImages = index >= 0 ? ordered : [image];
  lightboxIndex = index >= 0 ? index : 0;
  lightboxReturnFocus = document.activeElement;
  renderLightbox();
  $('lightbox').classList.remove('hidden');
  $('lightboxClose').focus();
}

function closeLightbox() {
  $('lightbox').classList.add('hidden');
  $('lightboxImg').removeAttribute('src');
  $('lightboxImg').style.transform = '';
  lightboxImages = [];
  lightboxIndex = 0;
  if (lightboxReturnFocus?.isConnected) lightboxReturnFocus.focus();
  lightboxReturnFocus = null;
}

function stepLightbox(delta) {
  const next = Math.min(lightboxImages.length - 1, Math.max(0, lightboxIndex + delta));
  if (next === lightboxIndex) return;
  lightboxIndex = next;
  renderLightbox();
}

$('lightboxPrev').addEventListener('click', () => stepLightbox(-1));
$('lightboxNext').addEventListener('click', () => stepLightbox(1));
$('lightboxClose').addEventListener('click', closeLightbox);
$('lightbox').addEventListener('click', (event) => {
  if (event.target === $('lightbox') || event.target.tagName === 'FIGURE') closeLightbox();
});
document.addEventListener('keydown', (event) => {
  if ($('lightbox').classList.contains('hidden')) return;
  if (event.key === 'Escape') closeLightbox();
  else if (event.key === 'ArrowLeft') { event.preventDefault(); stepLightbox(-1); }
  else if (event.key === 'ArrowRight') { event.preventDefault(); stepLightbox(1); }
  else if (event.key === 'Home') { event.preventDefault(); lightboxIndex = 0; renderLightbox(); }
  else if (event.key === 'End') {
    event.preventDefault();
    lightboxIndex = lightboxImages.length - 1;
    renderLightbox();
  }
});

// Swipe horizontal : l’image suit le doigt, résistance aux
// extrémités, seuil de déclenchement, et le clic qui suit un
// glissement ne ferme pas la visionneuse.
let swipeState = null;
let swipeSuppressClick = false;
const SWIPE_THRESHOLD = 56;
$('lightboxStage').addEventListener('pointerdown', (event) => {
  if (lightboxImages.length < 2 || event.target.closest('button')) return;
  swipeState = { id: event.pointerId, startX: event.clientX, startY: event.clientY, dx: 0 };
});
$('lightboxStage').addEventListener('pointermove', (event) => {
  if (!swipeState || event.pointerId !== swipeState.id) return;
  const dx = event.clientX - swipeState.startX;
  const dy = event.clientY - swipeState.startY;
  if (Math.abs(dy) > Math.abs(dx) && Math.abs(swipeState.dx) < 8) return;
  swipeState.dx = dx;
  const atStart = lightboxIndex === 0 && dx > 0;
  const atEnd = lightboxIndex === lightboxImages.length - 1 && dx < 0;
  const shown = (atStart || atEnd) ? dx / 3 : dx;
  $('lightboxImg').style.transform = `translateX(${shown}px)`;
});
function endSwipe(event) {
  if (!swipeState || event.pointerId !== swipeState.id) return;
  const { dx } = swipeState;
  swipeState = null;
  $('lightboxImg').style.transform = '';
  if (Math.abs(dx) >= SWIPE_THRESHOLD) {
    swipeSuppressClick = true;
    stepLightbox(dx < 0 ? 1 : -1);
  } else if (Math.abs(dx) > 8) {
    swipeSuppressClick = true;
  }
}
$('lightboxStage').addEventListener('pointerup', endSwipe);
$('lightboxStage').addEventListener('pointercancel', endSwipe);
$('lightbox').addEventListener('click', (event) => {
  if (!swipeSuppressClick) return;
  swipeSuppressClick = false;
  event.stopPropagation();
  event.preventDefault();
}, true);

// Aperçu : clic sur une image = plein écran ; image retirée =
// encadré explicite plutôt qu’une icône cassée.
$('notePreview').addEventListener('click', (event) => {
  const img = event.target.closest('img[data-image-id]');
  if (!img || !editing) return;
  const image = editingImages.find((i) => i.id === Number(img.dataset.imageId));
  openLightbox(image || { url: img.src, filename: '', altText: img.alt });
});
$('notePreview').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const img = event.target.closest?.('img[data-image-id]');
  if (!img || !editing) return;
  event.preventDefault();
  const image = editingImages.find((i) => i.id === Number(img.dataset.imageId));
  openLightbox(image || { url: img.src, filename: '', altText: img.alt });
});
$('notePreview').addEventListener('error', (event) => {
  const img = event.target.closest?.('img[data-image-id]');
  if (!img) return;
  const missing = document.createElement('div');
  missing.className = 'img-missing';
  missing.textContent = t('editor.imageMissing');
  (img.closest('figure') || img).replaceWith(missing);
}, true);

// Dialogue d’ajout d’image.
function setPendingImage(prepared) {
  if (pendingImage?.objectUrl) URL.revokeObjectURL(pendingImage.objectUrl);
  pendingImage = prepared
    ? { ...prepared, objectUrl: URL.createObjectURL(prepared.blob) } : null;
  $('imagePending').classList.toggle('hidden', !pendingImage);
  $('imageDialogInsert').disabled = !pendingImage;
  if (pendingImage) {
    $('imagePendingThumb').src = pendingImage.objectUrl;
    $('imagePendingName').textContent = pendingImage.name;
    $('imagePendingSize').textContent = formatBytes(pendingImage.blob.size);
    if (!$('imageAltInput').value) $('imageAltInput').value = defaultAltFromName(pendingImage.name);
  }
}
async function chooseImageFile(file) {
  $('imageDialogError').textContent = '';
  try {
    setPendingImage(await prepareImageFile(file));
  } catch (error) {
    setPendingImage(null);
    $('imageDialogError').textContent = error.message;
  }
}
function openImageDialog() {
  if (previewOpen) setPreview(false);
  imageCursorPos = $('noteBody').selectionStart ?? $('noteBody').value.length;
  $('imageDialogError').textContent = '';
  $('imageAltInput').value = '';
  setPendingImage(null);
  $('imageDialog').showModal();
}
function closeImageDialog() {
  setPendingImage(null);
  $('imageFileInput').value = '';
  $('imageDialog').close();
}
$('addImageBtn').addEventListener('click', openImageDialog);
$('imgStripAdd').addEventListener('click', openImageDialog);
$('imageDialogClose').addEventListener('click', closeImageDialog);
$('imageDialogCancel').addEventListener('click', closeImageDialog);
$('imageChooseBtn').addEventListener('click', () => $('imageFileInput').click());
$('imageFileInput').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) chooseImageFile(file).catch(() => {});
});
$('imagePendingRemove').addEventListener('click', () => {
  setPendingImage(null);
  $('imageFileInput').value = '';
});
for (const eventName of ['dragover', 'dragenter']) {
  $('imageDropzone').addEventListener(eventName, (event) => {
    event.preventDefault();
    $('imageDropzone').classList.add('dragging');
  });
}
for (const eventName of ['dragleave', 'drop']) {
  $('imageDropzone').addEventListener(eventName, (event) => {
    event.preventDefault();
    $('imageDropzone').classList.remove('dragging');
  });
}
$('imageDropzone').addEventListener('drop', (event) => {
  const file = event.dataTransfer?.files?.[0];
  if (file) chooseImageFile(file).catch(() => {});
});
$('imageDialogInsert').addEventListener('click', async () => {
  if (!pendingImage) return;
  const prepared = pendingImage;
  const altText = $('imageAltInput').value;
  $('imageDialogInsert').disabled = true;
  $('imageDialogInsert').textContent = t('editor.imageUploading');
  try {
    await uploadPreparedImage(prepared, altText);
    closeImageDialog();
  } catch (error) {
    $('imageDialogError').textContent = error.message;
  } finally {
    $('imageDialogInsert').disabled = !pendingImage;
    $('imageDialogInsert').textContent = t('editor.imageInsert');
  }
});

// Coller une image directement dans l’éditeur.
$('noteBody').addEventListener('paste', (event) => {
  const files = [...(event.clipboardData?.files || [])]
    .filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  event.preventDefault();
  imageCursorPos = $('noteBody').selectionStart ?? $('noteBody').value.length;
  (async () => {
    for (const file of files) await addImageFile(file);
  })().catch((error) => { $('editorError').textContent = error.message; });
});

// Glisser-déposer sur la carte éditeur, avec voile de dépôt.
let dragDepth = 0;
const editorCard = document.querySelector('.editor-card');
editorCard.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  dragDepth += 1;
  $('dropOverlay').classList.add('show');
});
editorCard.addEventListener('dragover', (event) => {
  if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
});
editorCard.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('dropOverlay').classList.remove('show');
});
editorCard.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  $('dropOverlay').classList.remove('show');
  const files = [...(event.dataTransfer?.files || [])];
  if (!files.length) return;
  imageCursorPos = $('noteBody').selectionStart ?? $('noteBody').value.length;
  (async () => {
    for (const file of files) await addImageFile(file);
  })().catch((error) => { $('editorError').textContent = error.message; });
});

// Historique : 20 dernières versions, restauration réversible
// (l’état courant est versionné avant restauration, côté serveur).
/** Re-rend l’historique à partir des versions déjà chargées (synchrone). */
function renderVersions() {
  const box = $('historyBox');
  const list = $('versionList');
  if (!editing) { box.classList.add('hidden'); return; }
  // Ouvert par défaut quand des versions existent (comportement
  // actuel conservé), fermé sinon ; le bouton Historique bascule
  // ensuite cet état, qui est conservé tant qu’on ne change pas
  // de note (ni au changement de langue).
  if (historyOpen === null) historyOpen = currentVersions.length > 0;
  box.classList.toggle('hidden', !historyOpen || currentVersions.length === 0);
  $('historyBtn').setAttribute('aria-pressed', String(historyOpen && currentVersions.length > 0));
  list.replaceChildren(...currentVersions.map((version) => {
    const row = document.createElement('div');
    row.className = 'version-row';
    const label = document.createElement('span');
    const when = new Date(version.createdAt).toLocaleString(localeFor(getLanguage()));
    label.textContent = t('editor.historyBy', { date: when, username: version.editorUsername, title: version.title || t('notes.untitled') });
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn small'; btn.textContent = t('editor.restore');
    btn.addEventListener('click', async () => {
      if (editorDirty && !(await saveNote())) return;
      try {
        const data = await api(`/api/notes/${editing.id}/versions/${version.id}/restore`, { method: 'POST', body: '{}' });
        editing = data.note;
        editingTags = [...(data.note.tags || [])];
        $('noteTitle').value = data.note.title;
        $('noteBody').value = data.note.body;
        autoGrowTitle();
        renderEditingTags();
        if (previewOpen) renderPreview();
        lastSavedAt = new Date(data.note.updatedAt || Date.now());
        setSaveStatus(t('editor.restored'));
        updateWordCount();
        updateMdToolbarState();
        await loadVersions();
        await loadNotes();
      } catch (error) { $('editorError').textContent = error.message; }
    });
    row.append(label, btn);
    return row;
  }));
}

async function loadVersions() {
  const box = $('historyBox');
  if (!editing) { box.classList.add('hidden'); return; }
  const { versions } = await api(`/api/notes/${editing.id}/versions`).catch(() => ({ versions: [] }));
  currentVersions = versions;
  renderVersions();
}

function refreshEditorControls() {
  // Le titre de l’écran est celui de la note (barre haute).
  setViewTitle();
  renderEditorMeta();
  $('shareBox').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('shareBtn').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  // L’historique est réservé au propriétaire : un destinataire ne
  // doit pas voir les versions antérieures au partage.
  $('historyBtn').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('deleteNoteBtn').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('leaveShareBtn').classList.toggle('hidden', !editing || editing.relation !== 'shared');
  $('pinNoteBtn').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('pinNoteBtn').textContent = editing?.pinned ? t('editor.unpin') : t('editor.pin');
}

/** Ligne de méta de l’éditeur (maquette) : Privée / Partagée avec… /
 * Partagée par…, et date de dernière modification. */
function renderEditorMeta() {
  const meta = $('editorMeta');
  if (!editing) { meta.textContent = ''; return; }
  const relation = editing.relation === 'shared'
    ? t('notes.sharedBy', { username: editing.ownerUsername })
    : (editing.sharedWith?.length
      ? t('notes.sharedWith', { users: editing.sharedWith.map((u) => u.username).join(', ') })
      : t('notes.private'));
  const modified = editing.updatedAt
    ? t('editor.modifiedOn', { date: new Date(editing.updatedAt).toLocaleString(localeFor(getLanguage())) })
    : '';
  meta.textContent = modified ? `${relation} · ${modified}` : relation;
}

/** Le titre est un champ qui grandit avec le texte : jamais tronqué. */
function autoGrowTitle() {
  const title = $('noteTitle');
  title.style.height = 'auto';
  title.style.height = `${title.scrollHeight}px`;
}

function openEditor(note = null) {
  if (currentView !== 'editor') editorReturnView = currentView;
  editing = note ? structuredClone(note) : null;
  editingTags = [...(note?.tags || [])];
  editorDirty = false;
  historyOpen = null; // état de l’historique décidé par note
  lastSavedAt = note?.updatedAt ? new Date(note.updatedAt) : null;
  clearTimeout(saveTimer);
  $('noteTitle').value = note?.title || '';
  $('noteBody').value = note?.body || '';
  $('editorError').textContent = '';
  $('shareUsername').value = '';
  $('shareResults').replaceChildren();
  $('tagInput').value = '';
  setSaveStatus(note ? t('editor.saved') : '');
  updateWordCount();
  refreshEditorControls();
  renderEditingTags();
  renderSharedWith();
  editingImages = [];
  renderImageStrip();
  loadEditingImages().catch(() => {});
  if (previewOpen) setPreview(false);
  loadVersions().catch(() => {});
  // Page dédiée (maquette) : on masque les autres vues, on affiche
  // l’éditeur et on remonte en haut.
  currentView = 'editor';
  updateFabVisibility();
  for (const view of ['notes', 'shared', 'trash', 'settings']) {
    $(`view-${view}`).classList.add('hidden');
  }
  for (const btn of document.querySelectorAll('[data-nav]')) {
    btn.classList.remove('active');
  }
  $('view-editor').classList.remove('hidden');
  setViewTitle();
  updateMdToolbarState();
  updateEditorHash();
  window.scrollTo({ top: 0 });
  // Après l’ouverture : le champ est visible, sa hauteur se mesure.
  autoGrowTitle();
}

function setMode(next) {
  mode = next;
  const titles = {
    login: t('auth.loginTitle'), register: t('auth.registerTitle'), forgot: t('auth.forgotTitle'),
    reset: t('auth.resetTitle'), resetToken: t('auth.resetTokenTitle'), twofa: t('auth.twofaTitle'),
  };
  const submits = {
    login: t('auth.submitLogin'), register: t('auth.submitRegister'), forgot: t('auth.submitForgot'),
    reset: t('auth.submitReset'), resetToken: t('auth.submitResetToken'), twofa: t('auth.twofaSubmit'),
  };
  const intros = {
    login: t('auth.loginIntro'),
    register: t('auth.registerIntro'),
    forgot: t('auth.forgotIntro'),
    reset: t('auth.resetIntro'),
    resetToken: t('auth.resetTokenIntro'),
    twofa: t('auth.twofaIntro'),
  };
  $('authTitle').textContent = titles[mode];
  $('authSubmit').textContent = submits[mode];
  $('authIntro').textContent = intros[mode];
  $('usernameLabel').classList.toggle('hidden', mode === 'resetToken' || mode === 'twofa');
  $('usernameLabel').firstChild.textContent = mode === 'forgot' ? t('auth.usernameOrEmail') : t('auth.username');
  $('username').required = mode !== 'resetToken' && mode !== 'twofa';
  $('emailLabel').classList.toggle('hidden', mode !== 'register');
  $('emailLabel').firstChild.textContent = t('auth.emailOptional');
  $('email').placeholder = t('auth.emailPlaceholder');
  $('recoveryLabel').firstChild.textContent = t('auth.recoveryCode');
  $('recoveryCode').placeholder = t('auth.recoveryPlaceholder');
  $('passwordLabel').classList.toggle('hidden', mode === 'forgot' || mode === 'twofa');
  $('password').required = mode !== 'forgot' && mode !== 'twofa';
  $('twofaLabel').classList.toggle('hidden', mode !== 'twofa');
  $('twofaTrustLabel').classList.toggle('hidden', mode !== 'twofa');
  $('twofaCode').required = mode === 'twofa';
  $('recoveryLabel').classList.toggle('hidden', mode !== 'reset');
  $('recoveryCode').required = mode === 'reset';
  $('passwordLabel').firstChild.textContent = (mode === 'reset' || mode === 'resetToken') ? t('auth.newPassword') : t('auth.password');
  $('password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('toggleAuth').textContent = mode === 'register' ? t('auth.toLogin') : t('auth.toRegister');
  $('toggleReset').textContent = (mode === 'forgot' || mode === 'reset' || mode === 'resetToken' || mode === 'twofa') ? t('auth.backToLogin') : t('auth.forgot');
  $('toggleRecovery').textContent = t('auth.useRecovery');
  $('toggleRecovery').classList.toggle('hidden', mode !== 'forgot');
  $('authError').textContent = '';
  $('authOk').textContent = '';
}

$('toggleAuth').addEventListener('click', () => setMode(mode === 'register' ? 'login' : 'register'));
$('toggleReset').addEventListener('click', () => setMode(
  (mode === 'forgot' || mode === 'reset' || mode === 'resetToken' || mode === 'twofa') ? 'login' : 'forgot',
));
$('toggleRecovery').addEventListener('click', () => setMode('reset'));

$('authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('authError').textContent = '';
  $('authOk').textContent = '';
  try {
    if (mode === 'twofa') {
      const data = await api('/api/auth/login/2fa', {
        method: 'POST',
        body: JSON.stringify({
          pendingToken: pendingTwoFactorToken,
          code: $('twofaCode').value,
          trustDevice: $('twofaTrust').checked,
        }),
      });
      pendingTwoFactorToken = '';
      showApp(data.user);
      await loadNotes();
      return;
    }
    if (mode === 'forgot') {
      const data = await api('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ identifier: $('username').value }),
      });
      $('authOk').textContent = data.message;
      return;
    }
    if (mode === 'resetToken') {
      await api('/api/auth/reset-password-token', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, newPassword: $('password').value }),
      });
      history.replaceState(null, '', '/');
      setMode('login');
      $('authOk').textContent = t('auth.resetDone');
      return;
    }
    if (mode === 'reset') {
      const data = await api('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          username: $('username').value,
          recoveryCode: $('recoveryCode').value,
          newPassword: $('password').value,
        }),
      });
      setMode('login');
      $('authError').textContent = t('auth.resetDoneRecovery') + data.recoveryCode;
      return;
    }
    const data = await api(`/api/auth/${mode}`, {
      method: 'POST',
      body: JSON.stringify({
        username: $('username').value,
        password: $('password').value,
        ...(mode === 'register' ? { email: $('email').value, language: getLanguage() } : {}),
      }),
    });
    if (mode === 'register' && data.recoveryCode) { showRecoveryCode(data.recoveryCode, data.user); return; }
    if (data.twoFactorRequired) {
      pendingTwoFactorToken = data.pendingToken;
      setMode('twofa');
      $('twofaCode').focus();
      return;
    }
    showApp(data.user);
    await loadNotes();
  } catch (error) { $('authError').textContent = error.message; }
});

// Paramètres : mot de passe, e-mail, code de récupération, suppression.
// Accordéons de la section Sécurité : mot de passe et code de
// récupération repliés par défaut, un seul ouvert à la fois, le
// formulaire n’apparaît qu’au tap (maquette validée le 2026-12-17).
function setAccordion(id, open) {
  for (const acc of document.querySelectorAll('#settings-security .accordion')) {
    const shouldOpen = open && acc.id === id;
    acc.querySelector('.accordion-head').setAttribute('aria-expanded', String(shouldOpen));
    acc.querySelector('.accordion-panel').classList.toggle('hidden', !shouldOpen);
  }
}
for (const acc of document.querySelectorAll('#settings-security .accordion')) {
  acc.querySelector('.accordion-head').addEventListener('click', () => {
    const isOpen = acc.querySelector('.accordion-head').getAttribute('aria-expanded') === 'true';
    setAccordion(acc.id, !isOpen);
    if (!isOpen) acc.querySelector('.accordion-panel input')?.focus();
  });
}

$('changePasswordForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settingsError').textContent = ''; $('settingsOk').textContent = '';
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: $('currentPassword').value, newPassword: $('newPassword').value }),
    });
    event.target.reset();
    $('settingsOk').textContent = t('account.passwordChanged');
    $('mustChangePasswordNotice').classList.add('hidden');
  } catch (error) { $('settingsError').textContent = error.message; }
});

$('changeEmailForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settingsError').textContent = ''; $('settingsOk').textContent = '';
  try {
    const data = await api('/api/auth/change-email', {
      method: 'POST',
      body: JSON.stringify({ email: $('accountEmail').value, password: $('emailPassword').value }),
    });
    currentUser = data.user;
    $('accountEmail').value = data.user.email || '';
    $('profileEmail').textContent = data.user.email || '';
    $('emailPassword').value = '';
    $('settingsOk').textContent = data.user.email
      ? t('account.emailSaved')
      : t('account.emailRemoved');
  } catch (error) { $('settingsError').textContent = error.message; }
});

// Code de récupération : masqué par défaut, révélé une seule fois à
// la génération, puis masquable définitivement (il faut le noter ou
// le copier avant de le masquer).
function showGeneratedRecoveryCode(visible) {
  $('newRecoveryCode').textContent = visible ? generatedRecoveryCode : '•••••-•••••-•••••-•••••';
  $('newRecoveryCode').classList.remove('hidden');
  $('copyNewRecoveryBtn').classList.toggle('hidden', !visible);
  $('hideNewRecoveryBtn').classList.toggle('hidden', !visible);
}
$('regenRecoveryForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settingsError').textContent = ''; $('settingsOk').textContent = '';
  try {
    const data = await api('/api/auth/recovery-code', {
      method: 'POST',
      body: JSON.stringify({ password: $('regenPassword').value }),
    });
    event.target.reset();
    generatedRecoveryCode = data.recoveryCode;
    showGeneratedRecoveryCode(true);
    $('settingsOk').textContent = t('account.recoveryGenerated');
  } catch (error) { $('settingsError').textContent = error.message; }
});
$('copyNewRecoveryBtn').addEventListener('click', () => navigator.clipboard?.writeText(generatedRecoveryCode));
$('hideNewRecoveryBtn').addEventListener('click', () => {
  generatedRecoveryCode = '';
  $('newRecoveryCode').classList.add('hidden');
  $('copyNewRecoveryBtn').classList.add('hidden');
  $('hideNewRecoveryBtn').classList.add('hidden');
});

$('deleteAccountForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settingsError').textContent = ''; $('settingsOk').textContent = '';
  if (!confirm(t('settings.deleteConfirm'))) return;
  try {
    await api('/api/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ password: $('deletePassword').value }),
    });
    currentUser = null;
    showAuth();
    showToast(t('settings.deleteDone'));
  } catch (error) { $('settingsError').textContent = error.message; }
});

// Sessions actives : liste, avec révocation sauf pour la courante.
// Un échec de chargement est distingué d’une liste vide : sans ça,
// une panne réseau affichait « Aucune autre session active » alors
// que la liste n’avait simplement pas pu être chargée.
let sessionsLoadFailed = false;
async function loadSessions() {
  try {
    const data = await api('/api/auth/sessions');
    sessions = data.sessions || [];
    sessionsLoadFailed = false;
  } catch {
    sessions = [];
    sessionsLoadFailed = true;
  }
  renderSessions();
}
function renderSessions() {
  const box = $('sessionList');
  box.replaceChildren();
  if (sessionsLoadFailed) {
    $('sessionsEmpty').textContent = t('settings.sessionsLoadFailed');
    $('sessionsEmpty').classList.remove('hidden');
    return;
  }
  $('sessionsEmpty').textContent = t('settings.sessionsEmpty');
  $('sessionsEmpty').classList.toggle('hidden', sessions.length > 1);
  for (const session of sessions) {
    const row = document.createElement('div');
    row.className = 'session-row';
    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = session.current ? t('settings.sessionCurrent') : t('settings.sessionOther');
    const meta = document.createElement('p');
    meta.className = 'muted';
    const created = new Date(session.createdAt).toLocaleString(localeFor(getLanguage()));
    const expires = new Date(session.expiresAt).toLocaleDateString(localeFor(getLanguage()));
    meta.textContent = t('settings.sessionMeta', { created, expires });
    info.append(title, meta);
    if (session.device) {
      const device = document.createElement('p');
      device.className = 'muted';
      device.textContent = t('settings.sessionDevice', { device: session.device });
      info.append(device);
    }
    row.append(info);
    if (!session.current) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn small danger';
      btn.textContent = t('settings.sessionRevoke');
      btn.addEventListener('click', async () => {
        if (!confirm(t('settings.sessionConfirm'))) return;
        try {
          await api(`/api/auth/sessions/${session.id}`, { method: 'DELETE' });
          await loadSessions();
          showToast(t('settings.sessionRevoked'));
        } catch (error) { $('settingsError').textContent = error.message; }
      });
      row.append(btn);
    }
    box.append(row);
  }
}

async function logout() {
  await api('/api/auth/logout', { method: 'POST', body: '{}' });
  currentUser = null;
  showAuth();
}
$('logoutBtn').addEventListener('click', () => { logout().catch(() => {}); });
$('logoutBtnSettings').addEventListener('click', () => { logout().catch(() => {}); });

let searchTimer;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadNotes().catch(console.error), 250);
});
async function openNewNote() {
  if (currentView === 'editor') {
    if (!(await saveBeforeLeaving())) return;
    $('view-editor').classList.add('hidden');
  }
  openEditor();
}
$('fab').addEventListener('click', () => { openNewNote().catch(() => {}); });
$('railFab').addEventListener('click', () => { openNewNote().catch(() => {}); });

// Le FAB flottant se replie quand on fait défiler vers le bas (il ne
// recouvre jamais le contenu en cours de lecture) et réapparaît dès
// qu’on remonte — comportement Material 3 standard.
let lastScrollY = window.scrollY;
window.addEventListener('scroll', () => {
  const y = window.scrollY;
  $('fab').classList.toggle('fab-hidden', y > lastScrollY && y > 120);
  lastScrollY = y;
}, { passive: true });
$('noteTitle').addEventListener('input', () => {
  markDirty();
  autoGrowTitle();
  if (currentView === 'editor') setViewTitle();
});
$('noteBody').addEventListener('input', () => {
  markDirty();
  updateWordCount();
  updateMdToolbarState();
  if (previewOpen) renderPreview();
});
for (const event of ['keyup', 'click', 'select']) {
  $('noteBody').addEventListener(event, updateMdToolbarState);
}
$('addTagBtn').addEventListener('click', addTagFromInput);
$('tagInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); addTagFromInput(); }
});
$('backEditor').addEventListener('click', () => { closeEditorPage().catch(() => {}); });

// En-tête de l’éditeur (maquette) : Historique, Exporter, Partager.
$('historyBtn').addEventListener('click', () => {
  if (!currentVersions.length) { showToast(t('editor.noHistory')); return; }
  historyOpen = !historyOpen;
  renderVersions();
});
$('exportNoteBtn').addEventListener('click', async () => {
  if (editorDirty && !(await saveNote())) return;
  // Le titre est un textarea : les sauts de ligne sont repliés en
  // espaces, sinon ils cassent le nom de fichier et le Markdown
  // exporté (« # ligne1 » suivi de « ligne2 » en paragraphe).
  const cleanTitle = ($('noteTitle').value || '').replace(/\s+/g, ' ').trim() || t('notes.untitled');
  const title = cleanTitle.replace(/[/\\:*?<>|]/g, '-').replaceAll('"', '-');
  const blob = new Blob(
    [`# ${cleanTitle}\n\n${$('noteBody').value}`],
    { type: 'text/markdown' },
  );
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
  showToast(t('editor.exported'));
});
$('shareBtn').addEventListener('click', () => {
  $('shareBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('shareUsername').focus();
});

$('editorForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (await saveNote()) await closeEditorPage();
});

$('pinNoteBtn').addEventListener('click', async () => {
  if (!(await saveBeforeLeaving())) return;
  try {
    await api(`/api/notes/${editing.id}`, { method: 'PATCH', body: JSON.stringify({ pinned: !editing.pinned }) });
    await closeEditorPage();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('deleteNoteBtn').addEventListener('click', async () => {
  if (!confirm(t('editor.confirmTrash'))) return;
  // L’état « modifié » n’est réinitialisé qu’après confirmation :
  // en cas d’annulation, l’autosave reprend là où il en était.
  clearTimeout(saveTimer); editorDirty = false;
  try {
    await api(`/api/notes/${editing.id}`, { method: 'DELETE' });
    await closeEditorPage();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('leaveShareBtn').addEventListener('click', async () => {
  if (!confirm(t('editor.confirmLeave'))) return;
  clearTimeout(saveTimer); editorDirty = false;
  try {
    await api(`/api/notes/${editing.id}/shares/me`, { method: 'DELETE' });
    await closeEditorPage();
  } catch (error) { $('editorError').textContent = error.message; }
});

// Recherche de destinataires : aucun annuaire complet, résultats
// au fil de la frappe (dès 2 caractères, 8 maximum côté serveur),
// clic sur un résultat pour partager. Les destinataires actuels
// restent affichés en chips au-dessus, avec retrait possible.
let shareSearchTimer = null;
let shareSearchSeq = 0;
function renderShareResults(users, query) {
  const box = $('shareResults');
  box.replaceChildren();
  if (query.length < 2) {
    if (query.length === 1) box.textContent = t('editor.shareMinChars');
    return;
  }
  const candidates = users.filter((u) => !editing?.sharedWith?.some((s) => s.id === u.id));
  if (!candidates.length) {
    // Saisie d’un e-mail complet : la recherche ne porte plus sur
    // les adresses (énumération), on propose le partage direct par
    // e-mail. La réponse du serveur est neutre — on affiche un
    // message générique sans ajouter de destinataire à la liste, et
    // sans recharger les notes (la liste révélerait si l’adresse
    // correspond à un compte).
    if (query.includes('@')) {
      if (isCompleteEmail(query)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'share-result';
        btn.textContent = t('editor.shareByEmail', { email: query });
        btn.addEventListener('click', async () => {
          try {
            await api(`/api/notes/${editing.id}/shares`, {
              method: 'POST',
              body: JSON.stringify({ email: query }),
            });
            box.textContent = t('editor.shareEmailNeutral');
            $('shareUsername').value = '';
          } catch (error) { $('editorError').textContent = error.message; }
        });
        box.append(btn);
        return;
      }
      box.textContent = t('editor.shareEmailIncomplete');
      return;
    }
    box.textContent = t('editor.shareNoUser');
    return;
  }
  for (const candidate of candidates) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'share-result';
    btn.textContent = candidate.username;
    btn.title = t('editor.shareWith', { username: candidate.username });
    btn.addEventListener('click', async () => {
      try {
        const { user } = await api(`/api/notes/${editing.id}/shares`, {
          method: 'POST',
          body: JSON.stringify({ username: candidate.username }),
        });
        if (!editing.sharedWith.some((u) => u.id === user.id)) editing.sharedWith.push(user);
        $('shareUsername').value = '';
        $('shareResults').replaceChildren();
        renderSharedWith();
        await loadNotes();
      } catch (error) { $('editorError').textContent = error.message; }
    });
    box.append(btn);
  }
}
$('shareUsername').addEventListener('input', () => {
  const query = $('shareUsername').value.trim();
  clearTimeout(shareSearchTimer);
  updateShareVisibility();
  const seq = ++shareSearchSeq;
  if (query.length < 2) { renderShareResults([], query); return; }
  // La recherche est différée (debounce 200 ms) : on efface tout de
  // suite les résultats précédents, sinon l’indice « 2 caractères »
  // affiché pour la frappe à 1 caractère resterait visible pendant
  // l’attente alors que la saisie compte déjà 2 caractères ou plus.
  $('shareResults').replaceChildren();
  shareSearchTimer = setTimeout(async () => {
    const { users } = await api(`/api/users?q=${encodeURIComponent(query)}`).catch(() => ({ users: [] }));
    if (seq !== shareSearchSeq) return; // réponse périmée, une frappe plus récente a pris le relais
    renderShareResults(users, query);
  }, 200);
});

  // Autocomplétion des domaines e-mail (inscription, « Mon compte ») :
// après le @, les domaines courants sont proposés, filtrés par le
// préfixe tapé ; sélection au clic, à Entrée/Tab ou aux flèches,
// partie locale conservée.
function attachDomainAutocomplete(input, listEl) {
  let suggestions = [];
  let activeIndex = -1;
  const close = () => {
    suggestions = [];
    activeIndex = -1;
    listEl.replaceChildren();
    listEl.classList.add('hidden');
  };
  const render = () => {
    listEl.replaceChildren();
    const local = input.value.slice(0, input.value.indexOf('@') + 1);
    suggestions.forEach((domain, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = local + domain;
      if (i === activeIndex) btn.className = 'active';
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault();
        input.value = completeEmailDomain(input.value, domain);
        close();
        input.focus();
      });
      listEl.append(btn);
    });
    listEl.classList.toggle('hidden', suggestions.length === 0);
  };
  input.addEventListener('input', () => {
    suggestions = suggestEmailDomains(input.value);
    activeIndex = suggestions.length ? 0 : -1;
    render();
  });
  input.addEventListener('keydown', (event) => {
    if (listEl.classList.contains('hidden')) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % suggestions.length;
      render();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      activeIndex = (activeIndex - 1 + suggestions.length) % suggestions.length;
      render();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      if (activeIndex >= 0 && suggestions[activeIndex]) {
        event.preventDefault();
        input.value = completeEmailDomain(input.value, suggestions[activeIndex]);
        close();
      }
    } else if (event.key === 'Escape') {
      close();
    }
  });
  input.addEventListener('blur', () => { setTimeout(close, 150); });
}
attachDomainAutocomplete($('email'), $('emailSuggest'));
attachDomainAutocomplete($('accountEmail'), $('accountEmailSuggest'));

applyStaticI18n();
renderColorSwatches();
renderThemeSeg();
syncLanguageSelects(getLanguage());
bindLanguageSelect('authLangSeg');
setMode('login');
// Code de récupération masqué par défaut dans les Paramètres.
showGeneratedRecoveryCode(false);
setViewTitle();

// Navigation par le hash : un lien profond #/notes/<id> (ou une
// modification manuelle du hash) rouvre la note ; #/admin mène à
// la page d’administration. Les vues sont déjà synchronisées par
// showView (replaceState, qui ne déclenche pas cet événement).
window.addEventListener('hashchange', async () => {
  if (!currentUser) return;
  const hash = location.hash;
  if (hash === '#/admin' || hash === '#admin') { location.replace('/admin'); return; }
  if (/^#\/?(notes|shared|trash|settings)$/.test(hash)) {
    showView(hash.replace(/^#\/?/, ''));
    return;
  }
  const id = parseNoteHash(hash);
  if (id === null) return;
  if (currentView === 'editor' && editing?.id === id) return;
  if (currentView === 'editor' && !(await saveBeforeLeaving())) {
    if (editing?.id) history.replaceState(null, '', `#/notes/${editing.id}`);
    else history.replaceState(null, '', '#/notes');
    return;
  }
  pendingDeepLinkId = id;
  deepLinkTried = false;
  tryOpenDeepLink().catch(() => {});
});

api('/api/auth/config')
  .then((data) => { twoFactorAvailable = data.twoFactorAvailable !== false; renderTwoFactor(); })
  .catch(() => {});
const resetToken = new URLSearchParams(location.search).get('token');
if (resetToken) {
  showAuth();
  setMode('resetToken');
} else {
  api('/api/me')
    .then(async ({ user }) => { showApp(user); await loadNotes(); })
    .catch(showAuth);
}


// --- À propos (Paramètres, tout en bas) ---
// Infos utiles en cas de problème, copiables dans un message de
// support : version servie par /api/health (source unique
// package.json), état du serveur, navigateur simplifié, langue,
// thème et mode d'affichage. Aucune donnée personnelle ni secret.
function aboutBrowserLabel() {
  const ua = navigator.userAgent || '';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /CriOS\/|Chrome\//.test(ua) ? 'Chrome'
    : /FxiOS\/|Firefox\//.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari'
    : t('about.browserUnknown');
  const os = /iPhone|iPad/.test(ua) ? 'iOS'
    : /Android/.test(ua) ? 'Android'
    : /Windows NT/.test(ua) ? 'Windows'
    : /Mac OS X/.test(ua) ? 'macOS'
    : /CrOS/.test(ua) ? 'ChromeOS'
    : /Linux/.test(ua) ? 'Linux'
    : t('about.osUnknown');
  return t('about.deviceOn', { browser, os });
}

function aboutThemeLabel() {
  const resolved = document.documentElement.dataset.theme === 'dark'
    ? t('settings.themeDark') : t('settings.themeLight');
  if (currentTheme === 'auto') return t('about.themeAutoResolved', { resolved });
  return currentTheme === 'dark' ? t('settings.themeDark') : t('settings.themeLight');
}

function aboutRows() {
  return [
    [t('about.version'), aboutInfo.version ? `v${aboutInfo.version}` : t('about.unknown')],
    [t('about.server'), aboutInfo.serverOk === null
      ? t('about.serverChecking')
      : t(aboutInfo.serverOk ? 'about.serverOk' : 'about.serverKo')],
    [t('about.browser'), aboutBrowserLabel()],
    [t('about.language'), t('about.languageValue')],
    [t('about.theme'), aboutThemeLabel()],
    [t('about.mode'), t(isInstalled() ? 'about.modeInstalled' : 'about.modeBrowser')],
    [t('about.api'), `${location.origin}/openapi.yaml`],
  ];
}

function renderAbout() {
  const rows = aboutRows();
  const ids = ['aboutVersion', 'aboutServer', 'aboutBrowser', 'aboutLanguage', 'aboutTheme', 'aboutMode'];
  ids.forEach((id, index) => { const el = $(id); if (el) el.textContent = rows[index][1]; });
}

async function loadAbout() {
  renderAbout();
  try {
    const res = await fetch('/api/health');
    const data = await res.json().catch(() => ({}));
    aboutInfo = {
      version: typeof data.version === 'string' ? data.version : null,
      serverOk: res.ok && data.ok === true,
    };
  } catch {
    aboutInfo = { version: aboutInfo.version, serverOk: false };
  }
  renderAbout();
}

$('aboutCopyBtn').addEventListener('click', async () => {
  await loadAbout().catch(() => {});
  const lines = [
    t('about.summaryTitle'),
    ...aboutRows().map(([label, value]) => `${label} : ${value}`),
    `${t('about.date')} : ${new Date().toLocaleString(localeFor(getLanguage()))}`,
  ];
  const text = lines.join('\n');
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    // Repli sans API presse-papiers (contexte non sécurisé, vieux navigateur).
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try { copied = document.execCommand('copy'); } catch { copied = false; }
    area.remove();
  }
  $('aboutCopyStatus').textContent = t(copied ? 'about.copied' : 'about.copyFailed');
});

// --- PWA : installation sur l’écran d’accueil ---
// Service worker prudent (app shell statique uniquement, jamais
// de données API en cache — voir public/sw.js).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
const INSTALL_DISMISSED_KEY = 'notave-install-dismissed';
function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
}
function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function installDismissed() {
  try { return localStorage.getItem(INSTALL_DISMISSED_KEY) === '1'; } catch { return false; }
}
function dismissInstall() {
  try { localStorage.setItem(INSTALL_DISMISSED_KEY, '1'); } catch { /* stockage indisponible */ }
  renderInstallState();
}
function renderInstallState() {
  const installed = isInstalled();
  const canPrompt = Boolean(deferredInstallPrompt) || isIos();
  $('installBanner').classList.toggle('hidden',
    !currentUser || installed || installDismissed() || !canPrompt);
  $('installState').classList.toggle('hidden', !installed);
  $('installSettingsBtn').classList.toggle('hidden', installed);
}
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  renderInstallState();
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  renderInstallState();
  showToast(t('install.installed'));
});
function openInstallDialog() {
  const installed = isInstalled();
  $('installDoneText').classList.toggle('hidden', !installed);
  $('installIosSteps').classList.toggle('hidden', installed || !isIos());
  $('installAndroidText').classList.toggle('hidden', installed || isIos() || !deferredInstallPrompt);
  $('installUnavailableText').classList.toggle('hidden',
    installed || isIos() || Boolean(deferredInstallPrompt));
  $('installDialogBtn').classList.toggle('hidden', installed || !deferredInstallPrompt);
  $('installDialog').showModal();
}
async function promptInstall() {
  if (!deferredInstallPrompt) { openInstallDialog(); return; }
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice.catch(() => null);
  deferredInstallPrompt = null;
  if (choice?.outcome !== 'accepted') dismissInstall();
  $('installDialog').close();
  renderInstallState();
}
$('installBannerBtn').addEventListener('click', () => {
  if (deferredInstallPrompt) promptInstall().catch(() => {});
  else openInstallDialog();
});
$('installBannerLater').addEventListener('click', dismissInstall);
$('installSettingsBtn').addEventListener('click', openInstallDialog);
$('installDialogBtn').addEventListener('click', () => promptInstall().catch(() => {}));
$('installDialogLater').addEventListener('click', () => { dismissInstall(); $('installDialog').close(); });
$('installDialogClose').addEventListener('click', () => $('installDialog').close());

// --- Double authentification (Paramètres → Sécurité) ---
// Bloc dédié (maquette) : badge d’état, résumé chiffré (codes de
// secours restants et appareils de confiance, données réelles de
// l’API), actions regroupées, formulaires sensibles en dialogues.
let twoFactorSummary = null; // { backupCodesRemaining, trustedDevices }
function renderTwoFactorSummary() {
  const enabled = Boolean(currentUser?.twoFactorEnabled);
  const el = $('twofaSummary');
  if (!enabled || !twoFactorSummary) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  const backup = twoFactorSummary.backupCodesRemaining;
  const devices = twoFactorSummary.trustedDevices;
  const backupText = backup === 0
    ? t('settings.twofaSummaryBackupNone')
    : backup === 1
      ? t('settings.twofaSummaryBackupOne')
      : t('settings.twofaSummaryBackupOther', { count: backup });
  const devicesText = devices === 0
    ? t('settings.twofaSummaryDevicesNone')
    : devices === 1
      ? t('settings.twofaSummaryDevicesOne')
      : t('settings.twofaSummaryDevicesOther', { count: devices });
  el.textContent = `${backupText} · ${devicesText}`;
  el.classList.remove('hidden');
}
function renderTwoFactor() {
  const enabled = Boolean(currentUser?.twoFactorEnabled);
  $('twofaBadge').textContent = t(enabled ? 'settings.twofaOn' : 'settings.twofaOff');
  $('twofaBadge').classList.toggle('is-off', !enabled);
  $('twofaUnavailable').classList.toggle('hidden', twoFactorAvailable || enabled);
  $('twofaOffBox').classList.toggle('hidden', enabled || !twoFactorAvailable);
  $('twofaOnBox').classList.toggle('hidden', !enabled);
  if (!enabled) twoFactorSummary = null;
  renderTwoFactorSummary();
  if (enabled) loadTrustedDevices().catch(() => {});
}
function showBackupCodes(codes) {
  shownBackupCodes = codes;
  const list = $('twofaBackupList');
  list.replaceChildren();
  for (const code of codes) {
    const item = document.createElement('li');
    item.textContent = code;
    list.append(item);
  }
  $('twofaBackupBox').classList.remove('hidden');
}
$('twofaEnableBtn').addEventListener('click', () => {
  $('twofaEnableBtn').classList.add('hidden');
  $('twofaSetupForm').classList.remove('hidden');
  $('twofaSetupPassword').focus();
});
$('twofaSetupForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settingsError').textContent = ''; $('settingsOk').textContent = '';
  try {
    const data = await api('/api/auth/2fa/setup', {
      method: 'POST',
      body: JSON.stringify({ password: $('twofaSetupPassword').value }),
    });
    event.target.reset();
    $('twofaSetupForm').classList.add('hidden');
    // QR généré côté serveur (SVG) : aucun secret ne transite par
    // un service tiers.
    $('twofaQr').innerHTML = data.qrSvg;
    $('twofaManualKey').textContent = data.secret;
    $('twofaConfirmForm').classList.remove('hidden');
    $('twofaConfirmCode').focus();
  } catch (error) { $('settingsError').textContent = error.message; }
});
$('twofaConfirmForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settingsError').textContent = ''; $('settingsOk').textContent = '';
  try {
    const data = await api('/api/auth/2fa/enable', {
      method: 'POST',
      body: JSON.stringify({ code: $('twofaConfirmCode').value }),
    });
    event.target.reset();
    $('twofaConfirmForm').classList.add('hidden');
    if (currentUser) currentUser.twoFactorEnabled = true;
    renderTwoFactor();
    showBackupCodes(data.backupCodes);
    $('settingsOk').textContent = t('settings.twofaEnabledDone');
  } catch (error) { $('settingsError').textContent = error.message; }
});
function openTwoFactorDialog(dialogId, errorId, firstFieldId) {
  $(errorId).textContent = '';
  $(dialogId).showModal();
  $(firstFieldId).focus();
}
$('twofaRegenBtn').addEventListener('click', () => {
  openTwoFactorDialog('twofaRegenDialog', 'twofaRegenError', 'twofaRegenPassword');
});
$('twofaDisableBtn').addEventListener('click', () => {
  openTwoFactorDialog('twofaDisableDialog', 'twofaDisableError', 'twofaDisablePassword');
});
for (const [dialogId, formId, closeIds] of [
  ['twofaRegenDialog', 'twofaRegenForm', ['twofaRegenDialogClose', 'twofaRegenCancel']],
  ['twofaDisableDialog', 'twofaDisableForm', ['twofaDisableDialogClose', 'twofaDisableCancel']],
]) {
  for (const closeId of closeIds) {
    $(closeId).addEventListener('click', () => $(dialogId).close());
  }
  // Fermeture (bouton, Échap) : on vide les champs sensibles.
  $(dialogId).addEventListener('close', () => $(formId).reset());
}
$('twofaRegenForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settingsError').textContent = ''; $('settingsOk').textContent = '';
  $('twofaRegenError').textContent = '';
  try {
    const data = await api('/api/auth/2fa/backup-codes', {
      method: 'POST',
      body: JSON.stringify({
        password: $('twofaRegenPassword').value,
        code: $('twofaRegenCode').value,
      }),
    });
    event.target.reset();
    $('twofaRegenDialog').close();
    showBackupCodes(data.backupCodes);
    loadTrustedDevices().catch(() => {});
  } catch (error) { $('twofaRegenError').textContent = error.message; }
});
$('twofaDisableForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('settingsError').textContent = ''; $('settingsOk').textContent = '';
  $('twofaDisableError').textContent = '';
  try {
    await api('/api/auth/2fa/disable', {
      method: 'POST',
      body: JSON.stringify({
        password: $('twofaDisablePassword').value,
        code: $('twofaDisableCode').value,
      }),
    });
    event.target.reset();
    $('twofaDisableDialog').close();
    if (currentUser) currentUser.twoFactorEnabled = false;
    $('twofaBackupBox').classList.add('hidden');
    shownBackupCodes = [];
    renderTwoFactor();
    $('settingsOk').textContent = t('settings.twofaDisabledDone');
  } catch (error) { $('twofaDisableError').textContent = error.message; }
});
$('twofaBackupCopy').addEventListener('click', () => {
  navigator.clipboard?.writeText(shownBackupCodes.join('\n'));
});
$('twofaBackupDownload').addEventListener('click', () => {
  const blob = new Blob([`${shownBackupCodes.join('\n')}\n`], { type: 'text/plain' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'notave-codes-de-secours.txt';
  link.click();
  URL.revokeObjectURL(link.href);
});
$('twofaBackupDone').addEventListener('click', () => {
  shownBackupCodes = [];
  $('twofaBackupBox').classList.add('hidden');
});
async function loadTrustedDevices() {
  const data = await api('/api/auth/2fa/trusted-devices');
  twoFactorSummary = {
    backupCodesRemaining: data.backupCodesRemaining ?? 0,
    trustedDevices: data.devices.length,
  };
  renderTwoFactorSummary();
  const box = $('trustedDeviceList');
  box.replaceChildren();
  $('trustedDevicesEmpty').classList.toggle('hidden', data.devices.length > 0);
  for (const device of data.devices) {
    const row = document.createElement('div');
    row.className = 'session-row';
    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = device.current ? t('settings.twofaTrustedCurrent') : (device.device || '');
    const meta = document.createElement('p');
    meta.className = 'muted';
    meta.textContent = t('settings.sessionMeta', {
      created: new Date(device.createdAt).toLocaleString(localeFor(getLanguage())),
      expires: new Date(device.expiresAt).toLocaleDateString(localeFor(getLanguage())),
    });
    info.append(title, meta);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn small danger';
    btn.textContent = t('settings.twofaTrustedRevoke');
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/auth/2fa/trusted-devices/${device.id}`, { method: 'DELETE' });
        await loadTrustedDevices();
      } catch (error) { $('settingsError').textContent = error.message; }
    });
    row.append(info, btn);
    box.append(row);
  }
}
