const $ = (id) => document.getElementById(id);
let mode = 'login';
let notes = { mine: [], shared: [] };
let editing = null;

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
  article.append(pin, title, body, meta);
  article.addEventListener('click', () => openEditor(note));
  return article;
}

async function loadNotes() {
  const q = encodeURIComponent($('search').value.trim());
  notes = await api(`/api/notes?q=${q}`);
  $('mine').replaceChildren(...notes.mine.map(noteCard));
  $('shared').replaceChildren(...notes.shared.map(noteCard));
  $('mineEmpty').classList.toggle('hidden', notes.mine.length > 0);
  $('sharedEmpty').classList.toggle('hidden', notes.shared.length > 0);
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

function openEditor(note = null) {
  editing = note ? structuredClone(note) : null;
  $('editorTitle').textContent = note ? 'Modifier la note' : 'Nouvelle note';
  $('noteTitle').value = note?.title || '';
  $('noteBody').value = note?.body || '';
  $('editorError').textContent = '';
  $('shareUsername').value = '';
  $('shareBox').classList.toggle('hidden', !note || note.relation !== 'owner');
  $('deleteNoteBtn').classList.toggle('hidden', !note || note.relation !== 'owner');
  $('leaveShareBtn').classList.toggle('hidden', !note || note.relation !== 'shared');
  $('pinNoteBtn').classList.toggle('hidden', !note || note.relation !== 'owner');
  $('pinNoteBtn').textContent = note?.pinned ? 'Désépingler' : 'Épingler';
  renderSharedWith();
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
$('closeEditor').addEventListener('click', () => $('editor').close());

$('editorForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const payload = { title: $('noteTitle').value, body: $('noteBody').value };
    if (editing) await api(`/api/notes/${editing.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
    else await api('/api/notes', { method: 'POST', body: JSON.stringify(payload) });
    $('editor').close();
    await loadNotes();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('pinNoteBtn').addEventListener('click', async () => {
  try {
    await api(`/api/notes/${editing.id}`, { method: 'PATCH', body: JSON.stringify({ pinned: !editing.pinned }) });
    $('editor').close();
    await loadNotes();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('deleteNoteBtn').addEventListener('click', async () => {
  if (!confirm('Supprimer définitivement cette note ?')) return;
  try {
    await api(`/api/notes/${editing.id}`, { method: 'DELETE' });
    $('editor').close();
    await loadNotes();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('leaveShareBtn').addEventListener('click', async () => {
  if (!confirm('Quitter le partage de cette note ?')) return;
  try {
    await api(`/api/notes/${editing.id}/shares/me`, { method: 'DELETE' });
    $('editor').close();
    await loadNotes();
  } catch (error) { $('editorError').textContent = error.message; }
});

$('shareUsername').addEventListener('input', async () => {
  const q = encodeURIComponent($('shareUsername').value.trim());
  const { users } = await api(`/api/users?q=${q}`).catch(() => ({ users: [] }));
  $('userSuggestions').replaceChildren(...users.map((user) => {
    const option = document.createElement('option');
    option.value = user.username;
    return option;
  }));
});

$('addShareBtn').addEventListener('click', async () => {
  try {
    const { user } = await api(`/api/notes/${editing.id}/shares`, {
      method: 'POST',
      body: JSON.stringify({ username: $('shareUsername').value }),
    });
    if (!editing.sharedWith.some((u) => u.id === user.id)) editing.sharedWith.push(user);
    $('shareUsername').value = '';
    renderSharedWith();
    await loadNotes();
  } catch (error) { $('editorError').textContent = error.message; }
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
