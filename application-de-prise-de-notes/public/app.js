/**
 * Interface principale (page / et /reset-password).
 * Sans build ni framework : état global minimal, appels fetch vers
 * l’API, rendu par innerHTML échappé. Sections : authentification,
 * liste/recherche/filtres, éditeur avec sauvegarde automatique,
 * étiquettes, corbeille, partage, compte/sécurité.
 * Le helper api() est dupliqué dans admin.js à dessein : deux pages
 * indépendantes, pas de module partagé à charger.
 */
import { renderMarkdown, applyMarkdownAction } from '/markdown.js';
import {
  applyStaticI18n, getLanguage, hasStoredLanguage, localeFor, normalizeLanguage, setLanguage as setI18nLanguage,
  storeLanguage, storedLanguage, t,
} from '/i18n.js';
import {
  SUPPORTED_COLORS, applyColor, hasStoredColor, storeColor, storedColor,
} from '/theme.js';
import {
  completeEmailDomain, isCompleteEmail, suggestEmailDomains,
} from '/email-domains.js';

// Langue : stockée en localStorage pour l’écran de connexion, et en
// base (users.language) une fois connecté. La bascule est immédiate :
// les textes statiques sont réappliqués et les listes re-rendues.
// Aligne la valeur affichée de chaque sélecteur de langue sur la langue
// appliquée : sans ça, au chargement, les textes suivent la langue
// stockée mais le sélecteur affiche la première option (« Français »),
// comme observé après une déconnexion depuis /admin.
function syncLanguageSelects(lang) {
  for (const id of ['languageSelect', 'authLanguageSelect', 'accountLanguageSelect']) {
    const el = $(id);
    if (el) el.value = lang;
  }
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
  renderColorSwatches();
  // Re-rendu synchrone des listes à partir des données déjà chargées,
  // avant tout aller-retour réseau : avant, les cartes n’étaient
  // re-rendues qu’après le POST de la langue puis le GET des notes,
  // donc le badge « Privée » restait en français plusieurs secondes
  // en mode anglais (site à froid, requêtes lentes).
  renderNotes();
  if (trashOpen) renderTrash();
  if (editing) renderVersions();
  setSaveStatus(editorDirty ? t('editor.unsaved') : (editing ? t('editor.saved') : ''));
  $('editorError').textContent = '';
  $('shareResults').replaceChildren();
  if (previewOpen) {
    $('previewBtn').textContent = t('editor.previewHide');
    renderPreview();
  }
  $('trashBtn').textContent = trashOpen ? t('notes.hideTrash') : t('notes.trash');
  if (currentUser && save) {
    try { await api('/api/auth/language', { method: 'POST', body: JSON.stringify({ language: next }) }); } catch { /* le choix local reste appliqué */ }
  }
  if (currentUser) await loadNotes().catch(() => {});
  if (trashOpen) await loadTrash().catch(() => {});
  if (editing) await loadVersions().catch(() => {});
}

function bindLanguageSelect(id) {
  const el = $(id);
  if (el) el.addEventListener('change', () => { applyLanguage(el.value).catch(() => {}); });
}
setI18nLanguage(storedLanguage());


const $ = (id) => document.getElementById(id);
let mode = 'login';
let notes = { mine: [], shared: [] };
let trashNotes = [];
let currentVersions = [];
let editing = null;
let editingTags = [];
let activeTag = '';
let allTags = [];
let trashOpen = false;
// Sauvegarde automatique : état de l’éditeur.
let saveTimer = null;
let saveInFlight = null;
let editorDirty = false;
let editorVersion = 0;
// Couleur source de l’interface : appliquée dès le chargement
// (choix stocké localement), puis celle du compte une fois connecté.
let currentColor = applyColor(storedColor());

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || t('common.error'));
  return data;
}

let currentUser = null;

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

function renderColorSwatches() {
  const box = $('colorSwatches');
  if (!box) return;
  box.replaceChildren();
  for (const color of SUPPORTED_COLORS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `color-swatch swatch-${color}`;
    btn.setAttribute('aria-pressed', String(color === currentColor));
    btn.title = t(`color.${color}`);
    btn.setAttribute('aria-label', t(`color.${color}`));
    btn.addEventListener('click', async () => {
      $('colorSaved').textContent = '';
      $('accountError').textContent = '';
      const saved = await applyUserColor(color);
      $('colorSaved').textContent = saved ? t('account.colorSaved') : '';
    });
    box.append(btn);
  }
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
  $('appView').classList.remove('hidden');
  $('sessionBox').classList.remove('hidden');
  $('currentUser').textContent = user.username;
  $('accountEmail').value = user.email || '';
  $('adminLink').classList.toggle('hidden', user.role !== 'admin');
}

function showRecoveryCode(code, user) {
  $('authView').classList.add('hidden');
  $('appView').classList.add('hidden');
  $('recoveryView').classList.remove('hidden');
  $('recoveryCodeDisplay').textContent = code;
  $('recoveryDoneBtn').onclick = async () => { showApp(user); await loadNotes(); };
  $('copyRecoveryBtn').onclick = () => navigator.clipboard?.writeText(code);
}

function showAuth() {
  $('recoveryView').classList.add('hidden');
  $('authView').classList.remove('hidden');
  $('appView').classList.add('hidden');
  $('sessionBox').classList.add('hidden');
}

function noteCard(note) {
  const article = document.createElement('article');
  article.className = 'note glass';
  const pin = document.createElement('span');
  pin.className = 'pin';
  pin.textContent = note.pinned ? '📌' : '';
  const title = document.createElement('h3');
  title.textContent = note.title || t('notes.untitled');
  const body = document.createElement('p');
  body.textContent = note.body;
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
  article.append(pin, title, body, tags, meta);
  article.addEventListener('click', () => openEditor(note));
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
  $('mine').replaceChildren(...notes.mine.map(noteCard));
  $('shared').replaceChildren(...notes.shared.map(noteCard));
  $('mineEmpty').classList.toggle('hidden', notes.mine.length > 0);
  $('sharedEmpty').classList.toggle('hidden', notes.shared.length > 0);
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
  if (trashOpen) await loadTrash();
}

function trashCard(note) {
  const article = document.createElement('article');
  article.className = 'note glass';
  const title = document.createElement('h3');
  title.textContent = note.title || t('notes.untitled');
  const body = document.createElement('p');
  body.textContent = note.body;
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
    await api(`/api/notes/${note.id}/restore`, { method: 'POST', body: '{}' });
    await loadNotes();
  });
  const permanent = document.createElement('button');
  permanent.type = 'button'; permanent.className = 'btn small danger'; permanent.textContent = t('trash.deleteForever');
  permanent.addEventListener('click', async () => {
    if (!confirm(t('trash.confirmDelete'))) return;
    await api(`/api/notes/${note.id}/permanent`, { method: 'DELETE' });
    await loadNotes();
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
  if (!editing?.sharedWith?.length) box.textContent = t('editor.noRecipients');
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
      if (wasNew) { refreshEditorControls(); loadVersions().catch(() => {}); }
      if (editorVersion === version) {
        editorDirty = false;
        editingTags = [...(data.note.tags || [])];
        renderEditingTags();
        setSaveStatus(t('editor.saved'));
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
let previewOpen = false;
function renderPreview() {
  $('notePreview').innerHTML = renderMarkdown($('noteBody').value)
    || `<p class="muted">${t('editor.previewEmpty')}</p>`;
}
$('previewBtn').addEventListener('click', () => {
  previewOpen = !previewOpen;
  $('notePreview').classList.toggle('hidden', !previewOpen);
  $('previewBtn').textContent = previewOpen ? t('editor.previewHide') : t('editor.previewShow');
  if (previewOpen) renderPreview();
});
$('notePreview').addEventListener('change', (event) => {
  const box = event.target.closest('input[type="checkbox"][data-line]');
  if (!box) return;
  const lines = $('noteBody').value.split('\n');
  const i = Number(box.dataset.line);
  lines[i] = lines[i].replace(/\[([ xX])\]/, box.checked ? '[x]' : '[ ]');
  $('noteBody').value = lines.join('\n');
  markDirty();
  renderPreview();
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
$('mdToolbar').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-md]');
  if (!btn) return;
  if (previewOpen) {
    previewOpen = false;
    $('notePreview').classList.add('hidden');
    $('previewBtn').textContent = t('editor.previewShow');
  }
  const body = $('noteBody');
  const result = applyMarkdownAction(
    body.value, body.selectionStart ?? 0, body.selectionEnd ?? 0,
    btn.dataset.md, mdPlaceholders(),
  );
  body.value = result.text;
  body.focus();
  body.setSelectionRange(result.selectionStart, result.selectionEnd);
  markDirty();
});

// Historique : 20 dernières versions, restauration réversible
// (l’état courant est versionné avant restauration, côté serveur).
/** Re-rend l’historique à partir des versions déjà chargées (synchrone). */
function renderVersions() {
  const box = $('historyBox');
  const list = $('versionList');
  if (!editing) { box.classList.add('hidden'); return; }
  box.classList.toggle('hidden', currentVersions.length === 0);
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
        renderEditingTags();
        if (previewOpen) renderPreview();
        setSaveStatus(t('editor.restored'));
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
  $('editorTitle').textContent = editing ? t('editor.edit') : t('editor.new');
  $('shareBox').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('deleteNoteBtn').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('leaveShareBtn').classList.toggle('hidden', !editing || editing.relation !== 'shared');
  $('pinNoteBtn').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('pinNoteBtn').textContent = editing?.pinned ? t('editor.unpin') : t('editor.pin');
}

function openEditor(note = null) {
  editing = note ? structuredClone(note) : null;
  editingTags = [...(note?.tags || [])];
  editorDirty = false;
  clearTimeout(saveTimer);
  $('noteTitle').value = note?.title || '';
  $('noteBody').value = note?.body || '';
  $('editorError').textContent = '';
  $('shareUsername').value = '';
  $('shareResults').replaceChildren();
  $('tagInput').value = '';
  setSaveStatus(note ? t('editor.saved') : '');
  refreshEditorControls();
  renderEditingTags();
  renderSharedWith();
  if (previewOpen) renderPreview();
  loadVersions().catch(() => {});
  $('editor').showModal();
}

function setMode(next) {
  mode = next;
  const titles = {
    login: t('auth.loginTitle'), register: t('auth.registerTitle'), forgot: t('auth.forgotTitle'),
    reset: t('auth.resetTitle'), resetToken: t('auth.resetTokenTitle'),
  };
  const submits = {
    login: t('auth.submitLogin'), register: t('auth.submitRegister'), forgot: t('auth.submitForgot'),
    reset: t('auth.submitReset'), resetToken: t('auth.submitResetToken'),
  };
  const intros = {
    login: t('auth.loginIntro'),
    register: t('auth.registerIntro'),
    forgot: t('auth.forgotIntro'),
    reset: t('auth.resetIntro'),
    resetToken: t('auth.resetTokenIntro'),
  };
  $('authTitle').textContent = titles[mode];
  $('authSubmit').textContent = submits[mode];
  $('authIntro').textContent = intros[mode];
  $('usernameLabel').classList.toggle('hidden', mode === 'resetToken');
  $('usernameLabel').firstChild.textContent = mode === 'forgot' ? t('auth.usernameOrEmail') : t('auth.username');
  $('username').required = mode !== 'resetToken';
  $('emailLabel').classList.toggle('hidden', mode !== 'register');
  $('emailLabel').firstChild.textContent = t('auth.emailOptional');
  $('email').placeholder = t('auth.emailPlaceholder');
  $('recoveryLabel').firstChild.textContent = t('auth.recoveryCode');
  $('recoveryCode').placeholder = t('auth.recoveryPlaceholder');
  $('passwordLabel').classList.toggle('hidden', mode === 'forgot');
  $('password').required = mode !== 'forgot';
  $('recoveryLabel').classList.toggle('hidden', mode !== 'reset');
  $('recoveryCode').required = mode === 'reset';
  $('passwordLabel').firstChild.textContent = (mode === 'reset' || mode === 'resetToken') ? t('auth.newPassword') : t('auth.password');
  $('password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('toggleAuth').textContent = mode === 'register' ? t('auth.toLogin') : t('auth.toRegister');
  $('toggleReset').textContent = (mode === 'forgot' || mode === 'reset' || mode === 'resetToken') ? t('auth.backToLogin') : t('auth.forgot');
  $('toggleRecovery').textContent = t('auth.useRecovery');
  $('toggleRecovery').classList.toggle('hidden', mode !== 'forgot');
  $('authError').textContent = '';
  $('authOk').textContent = '';
}

$('toggleAuth').addEventListener('click', () => setMode(mode === 'register' ? 'login' : 'register'));
$('toggleReset').addEventListener('click', () => setMode(
  (mode === 'forgot' || mode === 'reset' || mode === 'resetToken') ? 'login' : 'forgot',
));
$('toggleRecovery').addEventListener('click', () => setMode('reset'));

$('authForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('authError').textContent = '';
  $('authOk').textContent = '';
  try {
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
    showApp(data.user);
    await loadNotes();
  } catch (error) { $('authError').textContent = error.message; }
});

$('accountBtn').addEventListener('click', () => {
  $('accountError').textContent = ''; $('accountOk').textContent = ''; $('colorSaved').textContent = '';
  $('newRecoveryCode').classList.add('hidden');
  $('accountEmail').value = currentUser?.email || '';
  $('accountDialog').showModal();
});
$('closeAccount').addEventListener('click', () => $('accountDialog').close());

$('changePasswordForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('accountError').textContent = ''; $('accountOk').textContent = '';
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: $('currentPassword').value, newPassword: $('newPassword').value }),
    });
    event.target.reset();
    $('accountOk').textContent = t('account.passwordChanged');
  } catch (error) { $('accountError').textContent = error.message; }
});

$('changeEmailForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('accountError').textContent = ''; $('accountOk').textContent = '';
  try {
    const data = await api('/api/auth/change-email', {
      method: 'POST',
      body: JSON.stringify({ email: $('accountEmail').value, password: $('emailPassword').value }),
    });
    currentUser = data.user;
    $('accountEmail').value = data.user.email || '';
    $('emailPassword').value = '';
    $('accountOk').textContent = data.user.email
      ? t('account.emailSaved')
      : t('account.emailRemoved');
  } catch (error) { $('accountError').textContent = error.message; }
});

$('regenRecoveryForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('accountError').textContent = ''; $('accountOk').textContent = '';
  try {
    const data = await api('/api/auth/recovery-code', {
      method: 'POST',
      body: JSON.stringify({ password: $('regenPassword').value }),
    });
    event.target.reset();
    $('newRecoveryCode').textContent = data.recoveryCode;
    $('newRecoveryCode').classList.remove('hidden');
    $('accountOk').textContent = t('account.recoveryGenerated');
  } catch (error) { $('accountError').textContent = error.message; }
});

$('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST', body: '{}' });
  currentUser = null;
  showAuth();
});

let searchTimer;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadNotes().catch(console.error), 250);
});
$('newNoteBtn').addEventListener('click', () => openEditor());
$('trashBtn').addEventListener('click', async () => {
  trashOpen = !trashOpen;
  $('trashView').classList.toggle('hidden', !trashOpen);
  $('trashBtn').textContent = trashOpen ? t('notes.hideTrash') : t('notes.trash');
  if (trashOpen) await loadTrash().catch((e) => console.error(e));
});
$('noteTitle').addEventListener('input', markDirty);
$('noteBody').addEventListener('input', () => { markDirty(); if (previewOpen) renderPreview(); });
$('addTagBtn').addEventListener('click', addTagFromInput);
$('tagInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); addTagFromInput(); }
});
$('closeEditor').addEventListener('click', async () => {
  // On tente d’enregistrer avant de fermer ; en cas d’échec on reste ouvert.
  if (editorDirty && !(await saveNote())) return;
  $('editor').close();
});

$('editorForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (await saveNote()) {
    $('editor').close();
    await loadNotes();
  }
});

$('pinNoteBtn').addEventListener('click', async () => {
  if (editorDirty && !(await saveNote())) return;
  try {
    await api(`/api/notes/${editing.id}`, { method: 'PATCH', body: JSON.stringify({ pinned: !editing.pinned }) });
    $('editor').close();
    await loadNotes();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('deleteNoteBtn').addEventListener('click', async () => {
  clearTimeout(saveTimer); editorDirty = false;
  if (!confirm(t('editor.confirmTrash'))) return;
  try {
    await api(`/api/notes/${editing.id}`, { method: 'DELETE' });
    $('editor').close();
    await loadNotes();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('leaveShareBtn').addEventListener('click', async () => {
  clearTimeout(saveTimer); editorDirty = false;
  if (!confirm(t('editor.confirmLeave'))) return;
  try {
    await api(`/api/notes/${editing.id}/shares/me`, { method: 'DELETE' });
    $('editor').close();
    await loadNotes();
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
    // Saisie d’un e-mail sans compte associé : message neutre, sans
    // révéler si l’adresse existe — même absence de résultat que
    // pour un nom inconnu, côté serveur comme côté interface.
    if (query.includes('@')) {
      box.textContent = isCompleteEmail(query)
        ? t('editor.shareNoEmailAccount', { email: query })
        : t('editor.shareEmailIncomplete');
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
  const seq = ++shareSearchSeq;
  if (query.length < 2) { renderShareResults([], query); return; }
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
syncLanguageSelects(getLanguage());
bindLanguageSelect('languageSelect');
bindLanguageSelect('authLanguageSelect');
bindLanguageSelect('accountLanguageSelect');
setMode('login');

const resetToken = new URLSearchParams(location.search).get('token');
if (resetToken) {
  showAuth();
  setMode('resetToken');
} else {
  api('/api/me')
    .then(async ({ user }) => { showApp(user); await loadNotes(); })
    .catch(showAuth);
}
