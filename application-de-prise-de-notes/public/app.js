/**
 * Interface principale (page / et /reset-password).
 * Sans build ni framework : état global minimal, appels fetch vers
 * l’API, rendu par innerHTML échappé. Sections : authentification,
 * liste/recherche/filtres, éditeur avec sauvegarde automatique,
 * étiquettes, corbeille, partage, compte/sécurité.
 * Le helper api() est dupliqué dans admin.js à dessein : deux pages
 * indépendantes, pas de module partagé à charger.
 */
import { renderMarkdown } from '/markdown.js';

const $ = (id) => document.getElementById(id);
let mode = 'login';
let notes = { mine: [], shared: [] };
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

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Une erreur est survenue.');
  return data;
}

let currentUser = null;
function showApp(user) {
  currentUser = user;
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
  title.textContent = note.title || 'Sans titre';
  const body = document.createElement('p');
  body.textContent = note.body;
  const meta = document.createElement('small');
  meta.className = 'meta';
  meta.textContent = note.relation === 'shared'
    ? `Partagée par ${note.ownerUsername}`
    : (note.sharedWith.length ? `Partagée avec ${note.sharedWith.map((u) => u.username).join(', ')}` : 'Privée');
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
  box.append(make('Toutes les étiquettes', ''));
  for (const tag of allTags) box.append(make(tag, tag));
  box.classList.toggle('hidden', allTags.length === 0);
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
  renderTagFilters();
  $('mine').replaceChildren(...notes.mine.map(noteCard));
  $('shared').replaceChildren(...notes.shared.map(noteCard));
  $('mineEmpty').classList.toggle('hidden', notes.mine.length > 0);
  $('sharedEmpty').classList.toggle('hidden', notes.shared.length > 0);
  if (trashOpen) await loadTrash();
}

function trashCard(note) {
  const article = document.createElement('article');
  article.className = 'note glass';
  const title = document.createElement('h3');
  title.textContent = note.title || 'Sans titre';
  const body = document.createElement('p');
  body.textContent = note.body;
  const meta = document.createElement('small');
  meta.className = 'meta';
  const deleted = new Date(note.deletedAt);
  const purge = new Date(deleted.getTime() + 30 * 86400_000);
  meta.textContent = `Supprimée le ${deleted.toLocaleDateString('fr-FR')} · effacement définitif le ${purge.toLocaleDateString('fr-FR')}`;
  const actions = document.createElement('div');
  actions.className = 'trash-actions';
  const restore = document.createElement('button');
  restore.type = 'button'; restore.className = 'btn small'; restore.textContent = 'Restaurer';
  restore.addEventListener('click', async () => {
    await api(`/api/notes/${note.id}/restore`, { method: 'POST', body: '{}' });
    await loadNotes();
  });
  const permanent = document.createElement('button');
  permanent.type = 'button'; permanent.className = 'btn small danger'; permanent.textContent = 'Supprimer définitivement';
  permanent.addEventListener('click', async () => {
    if (!confirm('Supprimer définitivement cette note ? Cette action est irréversible.')) return;
    await api(`/api/notes/${note.id}/permanent`, { method: 'DELETE' });
    await loadNotes();
  });
  actions.append(restore, permanent);
  article.append(title, body, meta, actions);
  return article;
}

async function loadTrash() {
  const { notes: trashed } = await api('/api/trash');
  $('trash').replaceChildren(...trashed.map(trashCard));
  $('trashEmpty').classList.toggle('hidden', trashed.length > 0);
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
    remove.title = `Retirer ${user.username}`;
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
  if (!editing?.sharedWith?.length) box.textContent = 'Aucun destinataire.';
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
    remove.title = `Retirer l’étiquette ${tag}`;
    remove.addEventListener('click', () => {
      editingTags = editingTags.filter((t) => t !== tag);
      renderEditingTags();
      markDirty();
    });
    chip.append(remove);
    box.append(chip);
  }
  if (!editingTags.length) box.textContent = 'Aucune étiquette.';
}

function addTagFromInput() {
  const raw = $('tagInput').value;
  const tag = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!tag) return;
  if (tag.length > 30) { $('editorError').textContent = 'Étiquette trop longue (30 caractères maximum).'; return; }
  if (!editingTags.includes(tag)) {
    if (editingTags.length >= 10) { $('editorError').textContent = '10 étiquettes maximum par note.'; return; }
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
  setSaveStatus('Modifications non enregistrées');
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
    setSaveStatus('Modifications non enregistrées');
    $('editorError').textContent = 'La note est vide.';
    return false;
  }
  const version = editorVersion;
  setSaveStatus('Enregistrement…');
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
        setSaveStatus('Enregistré');
      } else {
        // Le texte a changé pendant l’envoi : on ne l’écrase pas, on resauvegarde.
        setSaveStatus('Modifications non enregistrées');
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => { saveNote().catch(() => {}); }, 800);
      }
      $('editorError').textContent = '';
      await loadNotes().catch(() => {});
      return true;
    } catch (error) {
      // Le texte reste dans l’éditeur, rien n’est perdu.
      editorDirty = true;
      setSaveStatus('Échec d’enregistrement — texte conservé');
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
    || '<p class="muted">Rien à prévisualiser.</p>';
}
$('previewBtn').addEventListener('click', () => {
  previewOpen = !previewOpen;
  $('notePreview').classList.toggle('hidden', !previewOpen);
  $('previewBtn').textContent = previewOpen ? 'Masquer l’aperçu' : 'Aperçu Markdown';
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

// Historique : 20 dernières versions, restauration réversible
// (l’état courant est versionné avant restauration, côté serveur).
async function loadVersions() {
  const box = $('historyBox');
  const list = $('versionList');
  if (!editing) { box.classList.add('hidden'); return; }
  const { versions } = await api(`/api/notes/${editing.id}/versions`).catch(() => ({ versions: [] }));
  box.classList.toggle('hidden', versions.length === 0);
  list.replaceChildren(...versions.map((version) => {
    const row = document.createElement('div');
    row.className = 'version-row';
    const label = document.createElement('span');
    const when = new Date(version.createdAt).toLocaleString('fr-FR');
    label.textContent = `${when} · par ${version.editorUsername} · ${version.title || 'Sans titre'}`;
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn small'; btn.textContent = 'Restaurer';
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
        setSaveStatus('Version restaurée');
        await loadVersions();
        await loadNotes();
      } catch (error) { $('editorError').textContent = error.message; }
    });
    row.append(label, btn);
    return row;
  }));
}

function refreshEditorControls() {
  $('editorTitle').textContent = editing ? 'Modifier la note' : 'Nouvelle note';
  $('shareBox').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('deleteNoteBtn').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('leaveShareBtn').classList.toggle('hidden', !editing || editing.relation !== 'shared');
  $('pinNoteBtn').classList.toggle('hidden', !editing || editing.relation !== 'owner');
  $('pinNoteBtn').textContent = editing?.pinned ? 'Désépingler' : 'Épingler';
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
  setSaveStatus(note ? 'Enregistré' : '');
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
    login: 'Connexion', register: 'Inscription', forgot: 'Mot de passe oublié',
    reset: 'Mot de passe oublié', resetToken: 'Nouveau mot de passe',
  };
  const submits = {
    login: 'Se connecter', register: 'Créer mon compte', forgot: 'Recevoir le lien par e-mail',
    reset: 'Réinitialiser le mot de passe', resetToken: 'Choisir ce mot de passe',
  };
  const intros = {
    login: 'Retrouvez vos notes et celles partagées avec vous.',
    register: 'Un nom d’utilisateur suffit ; l’e-mail est optionnel et sert à réinitialiser le mot de passe.',
    forgot: 'Entrez votre nom d’utilisateur ou votre adresse e-mail : si un compte correspond, un lien de réinitialisation sera envoyé.',
    reset: 'Entrez votre nom d’utilisateur, votre code de récupération et un nouveau mot de passe.',
    resetToken: 'Choisissez un nouveau mot de passe pour votre compte.',
  };
  $('authTitle').textContent = titles[mode];
  $('authSubmit').textContent = submits[mode];
  $('authIntro').textContent = intros[mode];
  $('usernameLabel').classList.toggle('hidden', mode === 'resetToken');
  $('usernameLabel').firstChild.textContent = mode === 'forgot' ? 'Nom d’utilisateur ou e-mail' : 'Nom d’utilisateur';
  $('username').required = mode !== 'resetToken';
  $('emailLabel').classList.toggle('hidden', mode !== 'register');
  $('passwordLabel').classList.toggle('hidden', mode === 'forgot');
  $('password').required = mode !== 'forgot';
  $('recoveryLabel').classList.toggle('hidden', mode !== 'reset');
  $('recoveryCode').required = mode === 'reset';
  $('passwordLabel').firstChild.textContent = (mode === 'reset' || mode === 'resetToken') ? 'Nouveau mot de passe' : 'Mot de passe';
  $('password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('toggleAuth').textContent = mode === 'register' ? 'Déjà un compte ? Se connecter' : 'Pas encore de compte ? S’inscrire';
  $('toggleReset').textContent = (mode === 'forgot' || mode === 'reset' || mode === 'resetToken') ? 'Retour à la connexion' : 'Mot de passe oublié ?';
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
      $('authOk').textContent = 'Mot de passe réinitialisé. Connectez-vous avec le nouveau.';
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
      $('authError').textContent = 'Mot de passe réinitialisé. Voici votre nouveau code de récupération, notez-le : ' + data.recoveryCode;
      return;
    }
    const data = await api(`/api/auth/${mode}`, {
      method: 'POST',
      body: JSON.stringify({
        username: $('username').value,
        password: $('password').value,
        ...(mode === 'register' ? { email: $('email').value } : {}),
      }),
    });
    if (mode === 'register' && data.recoveryCode) { showRecoveryCode(data.recoveryCode, data.user); return; }
    showApp(data.user);
    await loadNotes();
  } catch (error) { $('authError').textContent = error.message; }
});

$('accountBtn').addEventListener('click', () => {
  $('accountError').textContent = ''; $('accountOk').textContent = '';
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
    $('accountOk').textContent = 'Mot de passe changé. Les autres sessions ont été fermées.';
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
      ? 'Adresse e-mail enregistrée.'
      : 'Adresse e-mail retirée. Le code de récupération reste votre moyen de réinitialisation.';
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
    $('accountOk').textContent = 'Nouveau code généré : notez-le, il ne sera plus affiché.';
  } catch (error) { $('accountError').textContent = error.message; }
});

$('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST', body: '{}' });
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
  $('trashBtn').textContent = trashOpen ? 'Masquer la corbeille' : 'Corbeille';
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
  if (!confirm('Mettre cette note à la corbeille ? Elle pourra être restaurée pendant 30 jours.')) return;
  try {
    await api(`/api/notes/${editing.id}`, { method: 'DELETE' });
    $('editor').close();
    await loadNotes();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('leaveShareBtn').addEventListener('click', async () => {
  clearTimeout(saveTimer); editorDirty = false;
  if (!confirm('Quitter le partage de cette note ?')) return;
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
    if (query.length === 1) box.textContent = 'Tapez au moins 2 caractères.';
    return;
  }
  const candidates = users.filter((u) => !editing?.sharedWith?.some((s) => s.id === u.id));
  if (!candidates.length) { box.textContent = 'Aucun utilisateur trouvé.'; return; }
  for (const candidate of candidates) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'share-result';
    btn.textContent = candidate.username;
    btn.title = `Partager avec ${candidate.username}`;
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

const resetToken = new URLSearchParams(location.search).get('token');
if (resetToken) {
  showAuth();
  setMode('resetToken');
} else {
  api('/api/me')
    .then(async ({ user }) => { showApp(user); await loadNotes(); })
    .catch(showAuth);
}
