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
import {
  DEFAULT_COLOR, applyColor, applyTheme, hasStoredColor, storedColor, storedTheme,
} from '/theme.js';

// Couleur et thème : mêmes choix que dans l’appli (stockage local,
// puis couleur du compte une fois connecté) — la page admin partage
// la palette du reste de l’application.
applyColor(storedColor());
applyTheme(storedTheme());

const $ = (id) => document.getElementById(id);
let users = [];
let me = null;

// Langue : localStorage avant connexion, puis langue du compte en base.
// Aligne chaque contrôle de langue sur la langue appliquée : puce FR
// en haut à droite et segment de l’écran de connexion. Sans ça, au
// chargement, les textes suivent la langue stockée mais les contrôles
// affichent la première option.
function syncLanguageSelects(lang) {
  const chip = $('adminLangChipLabel');
  if (chip) chip.textContent = lang === 'en' ? 'EN' : 'FR';
  for (const btn of document.querySelectorAll('#adminAuthLangSeg [data-lang]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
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
$('adminLangChip').addEventListener('click', () => {
  applyLanguage(getLanguage() === 'fr' ? 'en' : 'fr').catch(() => {});
});
$('adminAuthLangSeg').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-lang]');
  if (btn) applyLanguage(btn.dataset.lang).catch(() => {});
});
setI18nLanguage(storedLanguage());
applyStaticI18n();
syncLanguageSelects(getLanguage());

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

let toastTimer = null;
function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

function actionButton(label, className, handler) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `btn small ${className || ''}`;
  btn.textContent = label;
  btn.addEventListener('click', handler);
  return btn;
}

function iconAction(label, symbol, handler, disabled = false) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'icon-action';
  btn.textContent = symbol;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.disabled = disabled;
  btn.addEventListener('click', handler);
  return btn;
}

function renderStats() {
  $('statUsers').textContent = String(users.length);
  $('statAdmins').textContent = String(users.filter((u) => u.role === 'admin').length);
  $('statNotes').textContent = String(users.reduce((sum, u) => sum + u.notesCount, 0));
  $('statShares').textContent = String(users.reduce((sum, u) => sum + u.sharesGiven, 0));
}

function renderUsers() {
  renderStats();
  const q = $('search').value.trim().toLowerCase();
  const rows = users.filter((u) => u.username.toLowerCase().includes(q));
  $('usersBody').replaceChildren(...rows.map((user) => {
    const tr = document.createElement('tr');
    const userCell = document.createElement('td');
    const userWrap = document.createElement('div');
    userWrap.className = 'user-cell';
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.textContent = user.username.charAt(0).toUpperCase();
    const name = document.createElement('span');
    name.textContent = user.username + (me && user.id === me.id ? t('admin.you') : '');
    userWrap.append(avatar, name);
    userCell.append(userWrap);
    tr.append(userCell);
    const cells = [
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
    const isSelf = me && user.id === me.id;
    const actions = document.createElement('td');
    actions.className = 'actions';
    actions.append(
      actionButton(user.role === 'admin' ? t('admin.demote') : t('admin.promote'), '', () => act(async () => {
        if (isSelf) return;
        if (!confirm(t(user.role === 'admin' ? 'admin.confirmDemote' : 'admin.confirmPromote', { username: user.username }))) return;
        await api(`/api/admin/users/${user.id}`, {
          method: 'PATCH', body: JSON.stringify({ role: user.role === 'admin' ? 'user' : 'admin' }),
        });
      })),
      // Icône enveloppe conservée pour le renvoi d’e-mail de
      // réinitialisation (comme dans le prototype).
      iconAction(t('admin.resetEmail'), '✉', () => act(async () => {
        await api(`/api/admin/users/${user.id}/reset-email`, { method: 'POST', body: '{}' });
        showToast(t('admin.resetEmailSent', { username: user.username }));
      })),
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
    // Protection du compte propre : ni rétrogradation, ni
    // désactivation, ni suppression de soi-même.
    if (isSelf) {
      actions.children[0].disabled = true;
      actions.children[2].disabled = true;
      actions.children[5].disabled = true;
    }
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
  // Coquille Material 3 (rail + barre haute) : visible une fois
  // connecté, comme dans le reste de l’appli ; l’avatar du rail
  // porte l’initiale de l’utilisateur et mène aux paramètres.
  $('adminShell').classList.add('authed');
  $('railAvatar').textContent = me.username.charAt(0).toUpperCase();
  if (me.language) await applyLanguage(me.language, { save: false });
  // Même règle que dans l’appli pour la couleur : choix local
  // explicite prioritaire, sinon couleur du compte.
  if (hasStoredColor()) {
    if (storedColor() !== me.color) {
      try { await api('/api/auth/color', { method: 'POST', body: JSON.stringify({ color: storedColor() }) }); } catch { /* le choix local reste appliqué */ }
    }
  } else if (me.color && me.color !== DEFAULT_COLOR) {
    applyColor(me.color);
  }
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
