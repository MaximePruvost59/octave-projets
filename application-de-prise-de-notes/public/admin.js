/**
 * Panel d’administration (page /admin) : connexion, liste des
 * utilisateurs, désactivation, reset et suppression de comptes.
 * L’autorisation réelle est côté serveur (requireAdmin) ; cette
 * page ne fait qu’afficher ce que l’API accepte de lui donner.
 */
const $ = (id) => document.getElementById(id);
let users = [];
let me = null;

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Une erreur est survenue.');
  return data;
}

function show(id) {
  for (const view of ['loginView', 'forbiddenView', 'adminView']) {
    $(view).classList.toggle('hidden', view !== id);
  }
}

function showSecret(title, value) {
  $('secretTitle').textContent = title;
  $('secretValue').textContent = value;
  $('copySecretBtn').onclick = () => navigator.clipboard?.writeText(value);
  $('secretDialog').showModal();
}
$('closeSecret').addEventListener('click', () => $('secretDialog').close());

async function act(fn) {
  $('adminError').textContent = '';
  try { await fn(); await loadUsers(); }
  catch (error) { $('adminError').textContent = error.message; }
}

function actionButton(label, className, handler) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `btn small ${className || ''}`;
  btn.textContent = label;
  btn.addEventListener('click', handler);
  return btn;
}

function renderUsers() {
  const q = $('search').value.trim().toLowerCase();
  const rows = users.filter((u) => u.username.toLowerCase().includes(q));
  $('usersBody').replaceChildren(...rows.map((user) => {
    const tr = document.createElement('tr');
    const cells = [
      user.username + (me && user.id === me.id ? ' (vous)' : ''),
      user.role === 'admin' ? 'Admin' : 'Utilisateur',
      user.disabled ? 'Désactivé' : 'Actif',
      String(user.notesCount),
      String(user.sharesReceived),
      String(user.sharesGiven),
      new Date(user.createdAt).toLocaleDateString('fr-FR'),
    ];
    for (const text of cells) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.append(td);
    }
    const actions = document.createElement('td');
    actions.className = 'actions';
    actions.append(
      actionButton(user.disabled ? 'Réactiver' : 'Désactiver', '', () => act(async () => {
        if (!user.disabled && !confirm(`Désactiver le compte ${user.username} ? Ses sessions seront fermées.`)) return;
        await api(`/api/admin/users/${user.id}`, {
          method: 'PATCH', body: JSON.stringify({ disabled: !user.disabled }),
        });
      })),
      actionButton('Nouveau code de récupération', '', () => act(async () => {
        const data = await api(`/api/admin/users/${user.id}/reset-password`, {
          method: 'POST', body: JSON.stringify({ mode: 'recovery-code' }),
        });
        showSecret(`Code de récupération de ${user.username}`, data.recoveryCode);
      })),
      actionButton('Mot de passe temporaire', '', () => act(async () => {
        if (!confirm(`Réinitialiser le mot de passe de ${user.username} ?`)) return;
        const data = await api(`/api/admin/users/${user.id}/reset-password`, {
          method: 'POST', body: JSON.stringify({ mode: 'temporary-password' }),
        });
        showSecret(`Mot de passe temporaire de ${user.username}`, data.temporaryPassword);
      })),
      actionButton('Supprimer', 'danger', () => act(async () => {
        if (!confirm(`Supprimer définitivement le compte ${user.username} et ses notes ?`)) return;
        await api(`/api/admin/users/${user.id}`, { method: 'DELETE' });
      })),
    );
    tr.append(actions);
    return tr;
  }));
}

async function loadUsers() {
  const data = await api('/api/admin/users');
  users = data.users;
  renderUsers();
}

async function init() {
  try {
    const data = await api('/api/me');
    me = data.user;
  } catch {
    show('loginView');
    return;
  }
  $('sessionBox').classList.remove('hidden');
  $('currentUser').textContent = me.username;
  if (me.role !== 'admin') { show('forbiddenView'); return; }
  show('adminView');
  await loadUsers();
}

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('loginError').textContent = '';
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: $('username').value, password: $('password').value }),
    });
    await init();
  } catch (error) { $('loginError').textContent = error.message; }
});

$('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST', body: '{}' });
  location.href = '/admin';
});
$('refreshBtn').addEventListener('click', () => loadUsers().catch((e) => { $('adminError').textContent = e.message; }));
$('search').addEventListener('input', renderUsers);

init().catch((error) => { $('adminError').textContent = error.message; });
