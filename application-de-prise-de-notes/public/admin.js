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

function show(id) {
  for (const view of ['loginView', 'forbiddenView', 'adminView']) {
    $(view).classList.toggle('hidden', view !== id);
  }
}

// Dialogue du secret généré (code de récupération ou mot de
// passe temporaire) : le mot de passe temporaire indique sa date
// d’expiration, transmise par le serveur (48 h par défaut).
function formatExpiry(iso) {
  return new Date(iso).toLocaleString(localeFor(getLanguage()));
}
function showSecret(title, value, expiresAt) {
  $('secretTitle').textContent = title;
  $('secretValue').textContent = value;
  const expiresEl = $('secretExpires');
  if (expiresAt) {
    expiresEl.textContent = t('admin.secretExpires', { date: formatExpiry(expiresAt) });
    expiresEl.classList.remove('hidden');
  } else {
    expiresEl.textContent = '';
    expiresEl.classList.add('hidden');
  }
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

function iconAction(label, symbol, handler, disabled = false, isHtml = false) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'icon-action';
  if (isHtml) btn.innerHTML = symbol;
  else btn.textContent = symbol;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.disabled = disabled;
  btn.addEventListener('click', handler);
  return btn;
}

// Icône poubelle (suppression du compte) : même tracé que dans le
// reste de l’appli, en SVG inline pour un rendu stable.
const TRASH_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/></svg>';

// Recherche insensible aux accents et à la casse, sur le nom et
// l’e-mail (comme la recherche de notes de l’appli).
function fold(text) {
  return (text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function renderStats() {
  $('statUsers').textContent = String(users.length);
  $('statAdmins').textContent = String(users.filter((u) => u.role === 'admin').length);
  $('statNotes').textContent = String(users.reduce((sum, u) => sum + u.notesCount, 0));
  $('statShares').textContent = String(users.reduce((sum, u) => sum + u.sharesGiven, 0));
}

// Liste des utilisateurs en lignes-cartes (maquette) : avatar,
// identité, compteurs, badge de rôle, actions à droite — plus de
// tableau. Ordre des actions : promouvoir/rétrograder,
// désactiver, nouveau code, mot de passe temporaire, enveloppe,
// poubelle.
function renderUsers() {
  renderStats();
  const q = fold($('search').value.trim());
  const rows = users.filter((u) => !q || fold(u.username).includes(q) || fold(u.email).includes(q));
  $('noUsers').classList.toggle('hidden', rows.length > 0);
  $('usersList').replaceChildren(...rows.map((user) => {
    const isSelf = me && user.id === me.id;
    const row = document.createElement('div');
    row.className = 'admin-row';
    if (user.disabled) row.classList.add('disabled');

    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.textContent = user.username.charAt(0).toUpperCase();
    row.append(avatar);

    const who = document.createElement('div');
    who.className = 'who';
    // L’identité (avatar + nom) est cliquable : elle copie le nom
    // d’utilisateur dans le presse-papiers, avec confirmation.
    const copyUsername = async () => {
      try {
        await navigator.clipboard.writeText(user.username);
        showToast(t('admin.usernameCopied', { username: user.username }));
      } catch { /* presse-papiers indisponible : rien à faire */ }
    };
    for (const el of [avatar, who]) {
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('title', t('admin.copyUsername'));
      el.addEventListener('click', copyUsername);
      el.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); copyUsername(); }
      });
    }
    const nameRow = document.createElement('div');
    nameRow.className = 'name-row';
    const name = document.createElement('span');
    name.textContent = user.username;
    nameRow.append(name);
    if (isSelf) {
      const you = document.createElement('span');
      you.className = 'pill you';
      you.textContent = t('admin.you');
      nameRow.append(you);
    }
    if (user.twoFactorEnabled) {
      const twofa = document.createElement('span');
      twofa.className = 'pill';
      twofa.textContent = t('admin.twofaOn');
      nameRow.append(twofa);
    }
    if (user.disabled) {
      const off = document.createElement('span');
      off.className = 'pill disabled';
      off.textContent = t('admin.disabled');
      nameRow.append(off);
    }
    const sub = document.createElement('div');
    sub.className = 'sub';
    const since = t('admin.memberSince', { date: new Date(user.createdAt).toLocaleDateString(localeFor(getLanguage())) });
    sub.textContent = user.email ? `${user.email} · ${since}` : since;
    who.append(nameRow, sub);
    row.append(who);

    const nums = document.createElement('div');
    nums.className = 'nums';
    for (const [value, label] of [[user.notesCount, t('admin.notesLabel')], [user.sharesGiven, t('admin.sharesLabel')]]) {
      const num = document.createElement('div');
      num.className = 'num';
      const numValue = document.createElement('div');
      numValue.className = 'num-value';
      numValue.textContent = String(value);
      const numLabel = document.createElement('div');
      numLabel.className = 'num-label';
      numLabel.textContent = label;
      num.append(numValue, numLabel);
      nums.append(num);
    }
    row.append(nums);

    const badge = document.createElement('span');
    badge.className = 'role-badge' + (user.role === 'admin' ? ' admin' : '');
    badge.textContent = user.role === 'admin' ? t('admin.roleAdmin') : t('admin.roleUser');
    row.append(badge);

    const actions = document.createElement('div');
    actions.className = 'acts';
    actions.append(
      actionButton(user.role === 'admin' ? t('admin.demote') : t('admin.promote'), '', () => act(async () => {
        if (isSelf) return;
        if (!confirm(t(user.role === 'admin' ? 'admin.confirmDemote' : 'admin.confirmPromote', { username: user.username }))) return;
        await api(`/api/admin/users/${user.id}`, {
          method: 'PATCH', body: JSON.stringify({ role: user.role === 'admin' ? 'user' : 'admin' }),
        });
      })),
      actionButton(user.disabled ? t('admin.enable') : t('admin.disable'), 'outlined', () => act(async () => {
        if (isSelf) return;
        if (!user.disabled && !confirm(t('admin.confirmDisable', { username: user.username }))) return;
        await api(`/api/admin/users/${user.id}`, {
          method: 'PATCH', body: JSON.stringify({ disabled: !user.disabled }),
        });
      })),
      actionButton(t('admin.newRecovery'), 'outlined', () => act(async () => {
        const data = await api(`/api/admin/users/${user.id}/reset-password`, {
          method: 'POST', body: JSON.stringify({ mode: 'recovery-code' }),
        });
        showSecret(t('admin.secretTitleRecovery', { username: user.username }), data.recoveryCode);
      })),
      actionButton(t('admin.tempPassword'), 'outlined', () => act(async () => {
        if (!confirm(t('admin.confirmTempPassword', { username: user.username }))) return;
        const data = await api(`/api/admin/users/${user.id}/reset-password`, {
          method: 'POST', body: JSON.stringify({ mode: 'temporary-password' }),
        });
        showSecret(t('admin.secretTitleTemp', { username: user.username }), data.temporaryPassword, data.temporaryPasswordExpiresAt);
      })),
      // Icône enveloppe conservée pour le renvoi d’e-mail de
      // réinitialisation (comme dans le prototype).
      iconAction(t('admin.resetEmail'), '✉', () => act(async () => {
        await api(`/api/admin/users/${user.id}/reset-email`, { method: 'POST', body: '{}' });
        showToast(t('admin.resetEmailSent', { username: user.username }));
      })),
      actionButton(t('admin.twofaReset'), 'outlined', () => act(async () => {
        if (isSelf) return;
        if (!confirm(t('admin.twofaResetConfirm', { username: user.username }))) return;
        await api(`/api/admin/users/${user.id}/reset-2fa`, { method: 'POST', body: '{}' });
        showToast(t('admin.twofaResetDone'));
      })),
      iconAction(t('admin.delete'), TRASH_SVG, () => act(async () => {
        if (isSelf) return;
        if (!confirm(t('admin.confirmDelete', { username: user.username }))) return;
        await api(`/api/admin/users/${user.id}`, { method: 'DELETE' });
      }), false, true),
    );
    // Protection du compte propre : ni rétrogradation, ni
    // désactivation, ni suppression de soi-même.
    if (isSelf) {
      actions.children[0].disabled = true;
      actions.children[1].disabled = true;
      actions.children[6].disabled = true;
      actions.children[5].disabled = true;
    }
    row.append(actions);
    return row;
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
