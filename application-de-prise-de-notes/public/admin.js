/**
 * Panel d’administration (page /admin) : connexion, liste des
 * utilisateurs, désactivation, reset et suppression de comptes.
 * L’autorisation réelle est côté serveur (requireAdmin) ; cette
 * page ne fait qu’afficher ce que l’API accepte de lui donner.
 */
import {
  applyStaticI18n, getLanguage, localeFor, setLanguage as setI18nLanguage,
  storeLanguage, storedLanguage, t,
} from '/i18n.js';

const $ = (id) => document.getElementById(id);
let users = [];
let me = null;

// Langue : localStorage avant connexion, puis langue du compte en base.
// Aligne la valeur affichée de chaque sélecteur de langue sur la langue
// appliquée : sans ça, au chargement, les textes suivent la langue
// stockée mais le sélecteur affiche la première option (« Français »).
function syncLanguageSelects(lang) {
  for (const id of ['languageSelect', 'authLanguageSelect']) {
    const el = $(id);
    if (el) el.value = lang;
  }
}

async function applyLanguage(lang, { save = true } = {}) {
  const next = setI18nLanguage(lang);
  storeLanguage(next);
  applyStaticI18n();
  syncLanguageSelects(next);
  renderUsers();
  if (me && save) {
    try { await api('/api/auth/language', { method: 'POST', body: JSON.stringify({ language: next }) }); } catch { /* le choix local reste appliqué */ }
  }
}
function bindLanguageSelect(id) {
  const el = $(id);
  if (el) el.addEventListener('change', () => { applyLanguage(el.value).catch(() => {}); });
}
setI18nLanguage(storedLanguage());
applyStaticI18n();
syncLanguageSelects(getLanguage());
bindLanguageSelect('languageSelect');
bindLanguageSelect('authLanguageSelect');

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || t('common.error'));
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
      user.username + (me && user.id === me.id ? t('admin.you') : ''),
      user.role === 'admin' ? t('admin.roleAdmin') : t('admin.roleUser'),
      user.disabled ? t('admin.disabled') : t('admin.active'),
      String(user.notesCount),
      String(user.sharesReceived),
      String(user.sharesGiven),
      new Date(user.createdAt).toLocaleDateString(localeFor(getLanguage())),
    ];
    for (const text of cells) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.append(td);
    }
    const actions = document.createElement('td');
    actions.className = 'actions';
    actions.append(
      actionButton(user.disabled ? t('admin.enable') : t('admin.disable'), '', () => act(async () => {
        if (!user.disabled && !confirm(t('admin.confirmDisable', { username: user.username }))) return;
        await api(`/api/admin/users/${user.id}`, {
          method: 'PATCH', body: JSON.stringify({ disabled: !user.disabled }),
        });
      })),
      actionButton(t('admin.newRecovery'), '', () => act(async () => {
        const data = await api(`/api/admin/users/${user.id}/reset-password`, {
          method: 'POST', body: JSON.stringify({ mode: 'recovery-code' }),
        });
        showSecret(t('admin.secretTitleRecovery', { username: user.username }), data.recoveryCode);
      })),
      actionButton(t('admin.tempPassword'), '', () => act(async () => {
        if (!confirm(t('admin.confirmTempPassword', { username: user.username }))) return;
        const data = await api(`/api/admin/users/${user.id}/reset-password`, {
          method: 'POST', body: JSON.stringify({ mode: 'temporary-password' }),
        });
        showSecret(t('admin.secretTitleTemp', { username: user.username }), data.temporaryPassword);
      })),
      actionButton(t('admin.delete'), 'danger', () => act(async () => {
        if (!confirm(t('admin.confirmDelete', { username: user.username }))) return;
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
  if (me.language) await applyLanguage(me.language, { save: false });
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
