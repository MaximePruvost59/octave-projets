import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { totpCodeAt } from '../src/totp.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pgPort = 55432;
const httpPort = 3317;
const base = `http://127.0.0.1:${httpPort}`;
const databaseUrl = `postgres://notes:notes-test@127.0.0.1:${pgPort}/notes_test`;

let pg;
let pgDir;
let server;
let seedAdmin;
let pool;
let embeddedTmpRoot;
let mailCaptureFile;

function runNode(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env } });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${out}`))));
  });
}

let csrfCache = new Map();
async function getCsrf(baseUrl) {
  if (!csrfCache.has(baseUrl)) {
    const res = await fetch(`${baseUrl}/api/auth/config`);
    let token = '';
    let cookie = '';
    for (const c of res.headers.getSetCookie()) {
      const match = c.match(/^csrf=([^;]*)/);
      if (match) { cookie = `csrf=${match[1]}`; token = decodeURIComponent(match[1]); }
    }
    assert.ok(token, 'jeton CSRF posé par le serveur');
    csrfCache.set(baseUrl, { cookie, token });
  }
  return csrfCache.get(baseUrl);
}

function sessionCookieFrom(response) {
  for (const c of response.headers.getSetCookie()) {
    if (c.startsWith('sid=') || c.startsWith('__Host-sid=')) return c.split(';')[0];
  }
  return undefined;
}

async function request(pathname, { method = 'GET', body, cookie, headers = {}, csrf = true, baseUrl = base } = {}) {
  const mutating = method !== 'GET' && method !== 'HEAD';
  let csrfHeader = '';
  let csrfCookie = '';
  if (mutating && csrf) {
    const found = await getCsrf(baseUrl);
    csrfCookie = found.cookie;
    csrfHeader = csrf === 'wrong' ? 'jeton-forge' : found.token;
  }
  const cookies = [cookie, csrfCookie].filter(Boolean).join('; ');
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookies ? { Cookie: cookies } : {}),
      ...(mutating && csrf ? { 'X-CSRF-Token': csrfHeader } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, cookie: sessionCookieFrom(response) || cookie, headers: response.headers };
}

async function capturedMails() {
  const content = await readFile(mailCaptureFile, 'utf8').catch(() => '');
  return content.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function tokenFromMail(mail) {
  const match = mail.text.match(/reset-password\?token=([A-Za-z0-9_-]+)/);
  assert.ok(match, 'lien de reset présent dans l’e-mail');
  return match[1];
}

async function loadEmbeddedPostgres() {
  // En root, embedded-postgres lance les binaires sous un utilisateur
  // « postgres » dédié, qui ne peut pas toujours traverser le répertoire du
  // projet. On copie alors les paquets embarqués dans un dossier temporaire
  // accessible, et on importe la copie.
  if (process.getuid?.() !== 0) return (await import('embedded-postgres')).default;
  process.umask(0o022);
  const tmpRoot = await mkdtemp(path.join(tmpdir(), 'notes-embedded-'));
  embeddedTmpRoot = tmpRoot;
  const modulesDir = path.join(tmpRoot, 'node_modules');
  await cp(path.join(root, 'node_modules'), modulesDir, { recursive: true, verbatimSymlinks: true });
  await chmod(tmpRoot, 0o755);
  await chmod(modulesDir, 0o755);
  const binRoot = path.join(modulesDir, '@embedded-postgres');
  const makeAccessible = async (dir) => {
    await chmod(dir, 0o755).catch(() => {});
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) await makeAccessible(target);
      else await chmod(target, 0o755).catch(() => {});
    }
  };
  await makeAccessible(binRoot);
  const entry = path.join(modulesDir, 'embedded-postgres', 'dist', 'index.js');
  return (await import(`file://${entry}`)).default;
}

before(async () => {
  const EmbeddedPostgres = await loadEmbeddedPostgres();
  pgDir = await mkdtemp(path.join(tmpdir(), 'notes-pg-'));
  pg = new EmbeddedPostgres({
    databaseDir: pgDir, user: 'notes', password: 'notes-test', port: pgPort, persistent: false,
    // Créer l'utilisateur « postgres » dédié n'est nécessaire que quand
    // les tests tournent en root (PostgreSQL refuse de tourner en root).
    // Sur un runner CI non-root, le groupe « postgres » existe déjà
    // dans l'image Ubuntu et `groupadd postgres` échoue (code 9).
    createPostgresUser: process.getuid?.() === 0,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('notes_test');
  await runNode(['src/migrate.js'], { DATABASE_URL: databaseUrl });
  // Deuxième passage : les migrations sont idempotentes.
  await runNode(['src/migrate.js'], { DATABASE_URL: databaseUrl });

  process.env.DATABASE_URL = databaseUrl;
  ({ seedAdmin } = await import('../src/seed-admin.js'));
  ({ pool } = await import('../src/db.js'));

  mailCaptureFile = path.join(await mkdtemp(path.join(tmpdir(), 'notes-mail-')), 'capture.jsonl');
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env, DATABASE_URL: databaseUrl, PORT: String(httpPort),
      // Transport de test : les e-mails sont capturés dans un fichier,
      // aucun envoi réel. APP_BASE_URL fixe le lien de reset.
      MAIL_CAPTURE_FILE: mailCaptureFile, APP_BASE_URL: base,
      SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', MAIL_FROM: '',
      // La suite inscrit des dizaines de comptes depuis une seule IP :
      // la limite d’inscription est relevée ici (le seuil de production
      // est testé sur le serveur « limites » ci-dessous).
      RATE_LIMIT_REGISTER_PER_HOUR: '1000',
      // Clé de test uniquement (chiffrement des secrets TOTP).
      TOTP_ENCRYPTION_KEY: 'cle-de-test-totp-notave-0123456789',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch { /* pas encore prêt */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Le serveur de test ne démarre pas.');
});

after(async () => {
  server?.kill('SIGTERM');
  await pool?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  if (pgDir) await rm(pgDir, { recursive: true, force: true });
  if (embeddedTmpRoot) await rm(embeddedTmpRoot, { recursive: true, force: true });
});

// Serveur « limites » : mêmes base et e-mails, mais seuils de
// production (pas de relèvement) pour tester le rate limiting.
const limitsPort = 3319;
const limitsBase = `http://127.0.0.1:${limitsPort}`;
let limitsServer;
before(async () => {
  limitsServer = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env, DATABASE_URL: databaseUrl, PORT: String(limitsPort),
      MAIL_CAPTURE_FILE: mailCaptureFile, APP_BASE_URL: limitsBase,
      SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', MAIL_FROM: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`${limitsBase}/api/health`);
      if (res.ok) return;
    } catch { /* pas encore prêt */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Le serveur de limites ne démarre pas.');
});

after(async () => {
  limitsServer?.kill('SIGTERM');
});

const suffix = Date.now().toString(36);
const alice = `Alice_${suffix}`;
const bob = `bob_${suffix}`;
const password = 'mot-de-passe-de-test';
let aliceCookie;
let aliceRecovery;
let bobCookie;
let bobId;
let noteId;

test('santé : version de l’application exposée, bloc À propos servi', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.match(data.version, /^\d+\.\d+\.\d+$/);
  const page = await (await fetch(`${base}/`)).text();
  assert.match(page, /id="settings-about"/);
  assert.match(page, /id="aboutCopyBtn"/);
  assert.ok(page.indexOf('id="settings-danger"') < page.indexOf('id="settings-about"'));
});

test('inscription : compte créé, code de récupération affiché une fois', async () => {
  const res = await request('/api/auth/register', { method: 'POST', body: { username: alice, password } });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.username, alice);
  assert.equal(res.data.user.role, 'user');
  assert.match(res.data.recoveryCode, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  aliceRecovery = res.data.recoveryCode;
  aliceCookie = res.cookie;
  assert.ok(aliceCookie);
});

test('username unique, insensible à la casse', async () => {
  const res = await request('/api/auth/register', {
    method: 'POST', body: { username: alice.toUpperCase(), password },
  });
  assert.equal(res.status, 409);
});

test('inscription invalide rejetée', async () => {
  assert.equal((await request('/api/auth/register', { method: 'POST', body: { username: 'ab', password } })).status, 400);
  assert.equal((await request('/api/auth/register', { method: 'POST', body: { username: `x_${suffix}`, password: 'court' } })).status, 400);
});

test('connexion : mauvais mot de passe refusé, bon accepté, casse libre', async () => {
  const bad = await request('/api/auth/login', { method: 'POST', body: { username: alice, password: 'mauvais-mot-de-passe' } });
  assert.equal(bad.status, 401);
  const ok = await request('/api/auth/login', { method: 'POST', body: { username: alice.toLowerCase(), password } });
  assert.equal(ok.status, 200);
  aliceCookie = ok.cookie;
  const me = await request('/api/me', { cookie: aliceCookie });
  assert.equal(me.data.user.username, alice);
});

test('routes protégées sans session : 401', async () => {
  assert.equal((await request('/api/notes')).status, 401);
  assert.equal((await request('/api/me')).status, 401);
});

test('CRUD notes, épinglage et recherche', async () => {
  const bobReg = await request('/api/auth/register', { method: 'POST', body: { username: bob, password } });
  assert.equal(bobReg.status, 201);
  bobCookie = bobReg.cookie;
  bobId = bobReg.data.user.id;

  const created = await request('/api/notes', {
    method: 'POST', cookie: aliceCookie,
    body: { title: 'Courses', body: 'Acheter des bananes' },
  });
  assert.equal(created.status, 201);
  noteId = created.data.note.id;

  const edited = await request(`/api/notes/${noteId}`, {
    method: 'PATCH', cookie: aliceCookie, body: { body: 'Acheter des bananes et du café' },
  });
  assert.equal(edited.status, 200);
  assert.match(edited.data.note.body, /café/);

  const pinned = await request(`/api/notes/${noteId}`, {
    method: 'PATCH', cookie: aliceCookie, body: { pinned: true },
  });
  assert.equal(pinned.data.note.pinned, true);

  const search = await request('/api/notes?q=banane', { cookie: aliceCookie });
  assert.ok(search.data.mine.some((n) => n.id === noteId));
  const noResult = await request('/api/notes?q=introuvable-xyz', { cookie: aliceCookie });
  assert.equal(noResult.data.mine.length, 0);

  // Isolation : Bob ne voit pas la note d’Alice.
  const bobList = await request('/api/notes', { cookie: bobCookie });
  assert.equal(bobList.data.mine.length, 0);
  assert.equal(bobList.data.shared.length, 0);
});

test('partage : visibilité, modification par le destinataire, autorisations', async () => {
  const share = await request(`/api/notes/${noteId}/shares`, {
    method: 'POST', cookie: aliceCookie, body: { username: bob.toUpperCase() },
  });
  assert.equal(share.status, 201);

  const bobList = await request('/api/notes', { cookie: bobCookie });
  assert.ok(bobList.data.shared.some((n) => n.id === noteId));

  const aliceList = await request('/api/notes', { cookie: aliceCookie });
  const mine = aliceList.data.mine.find((n) => n.id === noteId);
  assert.deepEqual(mine.sharedWith.map((u) => u.username), [bob]);

  const edit = await request(`/api/notes/${noteId}`, {
    method: 'PATCH', cookie: bobCookie, body: { body: 'Modifié par Bob' },
  });
  assert.equal(edit.status, 200);
  assert.equal((await request(`/api/notes/${noteId}`, { method: 'DELETE', cookie: bobCookie })).status, 403);
  assert.equal((await request(`/api/notes/${noteId}`, {
    method: 'PATCH', cookie: bobCookie, body: { pinned: false },
  })).status, 403);
  assert.equal((await request(`/api/notes/${noteId}/shares`, {
    method: 'POST', cookie: bobCookie, body: { username: alice },
  })).status, 403);
});

test('quitter un partage puis re-partager et retirer', async () => {
  assert.equal((await request(`/api/notes/${noteId}/shares/me`, { method: 'DELETE', cookie: bobCookie })).status, 200);
  let bobList = await request('/api/notes', { cookie: bobCookie });
  assert.equal(bobList.data.shared.length, 0);

  await request(`/api/notes/${noteId}/shares`, { method: 'POST', cookie: aliceCookie, body: { username: bob } });
  assert.equal((await request(`/api/notes/${noteId}/shares/${bobId}`, { method: 'DELETE', cookie: aliceCookie })).status, 200);
  bobList = await request('/api/notes', { cookie: bobCookie });
  assert.equal(bobList.data.shared.length, 0);
});

test('changement de mot de passe connecté : autres sessions invalidées', async () => {
  const second = await request('/api/auth/login', { method: 'POST', body: { username: alice, password } });
  const wrong = await request('/api/auth/change-password', {
    method: 'POST', cookie: aliceCookie,
    body: { currentPassword: 'pas-le-bon', newPassword: 'nouveau-mot-de-passe' },
  });
  assert.equal(wrong.status, 401);
  const ok = await request('/api/auth/change-password', {
    method: 'POST', cookie: aliceCookie,
    body: { currentPassword: password, newPassword: 'nouveau-mot-de-passe' },
  });
  assert.equal(ok.status, 200);
  assert.equal((await request('/api/me', { cookie: second.cookie })).status, 401);
  assert.equal((await request('/api/me', { cookie: aliceCookie })).status, 200);
  assert.equal((await request('/api/auth/login', {
    method: 'POST', body: { username: alice, password },
  })).status, 401);
});

test('code de récupération : invalidé après changement de mot de passe', async () => {
  const name = `recovery_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const oldCode = reg.data.recoveryCode;
  const changed = await request('/api/auth/change-password', {
    method: 'POST', cookie: reg.cookie,
    body: { currentPassword: password, newPassword: 'nouveau-mot-de-passe-long' },
  });
  assert.equal(changed.status, 200);
  // L’ancien code ne fonctionne plus.
  assert.equal((await request('/api/auth/reset-password', {
    method: 'POST',
    body: { username: name, recoveryCode: oldCode, newPassword: 'un-autre-mot-de-passe' },
  })).status, 401);
  // Le nouveau mot de passe fonctionne toujours.
  assert.equal((await request('/api/auth/login', {
    method: 'POST', body: { username: name, password: 'nouveau-mot-de-passe-long' },
  })).status, 200);
});

test('reset via code de récupération : rotation et invalidation des sessions', async () => {
  // Le changement de mot de passe du test précédent a invalidé
  // l’ancien code : on en régénère un pour ce test.
  const regen = await request('/api/auth/recovery-code', {
    method: 'POST', cookie: aliceCookie, body: { password: 'nouveau-mot-de-passe' },
  });
  assert.equal(regen.status, 200);
  aliceRecovery = regen.data.recoveryCode;

  const bad = await request('/api/auth/reset-password', {
    method: 'POST',
    body: { username: alice, recoveryCode: 'AAAAA-AAAAA-AAAAA-AAAAA', newPassword: 'encore-un-mot-de-passe' },
  });
  assert.equal(bad.status, 401);

  const ok = await request('/api/auth/reset-password', {
    method: 'POST',
    body: { username: alice, recoveryCode: aliceRecovery.toLowerCase(), newPassword: 'encore-un-mot-de-passe' },
  });
  assert.equal(ok.status, 200);
  assert.match(ok.data.recoveryCode, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  assert.notEqual(ok.data.recoveryCode, aliceRecovery);
  // Session précédente invalidée.
  assert.equal((await request('/api/me', { cookie: aliceCookie })).status, 401);
  // L’ancien code ne fonctionne plus.
  const reuse = await request('/api/auth/reset-password', {
    method: 'POST',
    body: { username: alice, recoveryCode: aliceRecovery, newPassword: 'autre-mot-de-passe' },
  });
  assert.equal(reuse.status, 401);
  aliceRecovery = ok.data.recoveryCode;
  const login = await request('/api/auth/login', {
    method: 'POST', body: { username: alice, password: 'encore-un-mot-de-passe' },
  });
  assert.equal(login.status, 200);
  aliceCookie = login.cookie;
});

test('régénération du code de récupération connecté', async () => {
  const wrong = await request('/api/auth/recovery-code', {
    method: 'POST', cookie: aliceCookie, body: { password: 'pas-le-bon' },
  });
  assert.equal(wrong.status, 401);
  const ok = await request('/api/auth/recovery-code', {
    method: 'POST', cookie: aliceCookie, body: { password: 'encore-un-mot-de-passe' },
  });
  assert.equal(ok.status, 200);
  assert.notEqual(ok.data.recoveryCode, aliceRecovery);
  aliceRecovery = ok.data.recoveryCode;
});


const carol = `tagcarol_${suffix}`;
const carolEmail = `Carol_${suffix}@Exemple.fr`;
let carolCookie;

test('inscription avec e-mail, unicité insensible à la casse, format validé', async () => {
  const res = await request('/api/auth/register', {
    method: 'POST', body: { username: carol, password, email: carolEmail },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.email, carolEmail);
  carolCookie = res.cookie;

  const dup = await request('/api/auth/register', {
    method: 'POST',
    body: { username: `tagdave_${suffix}`, password, email: carolEmail.toLowerCase() },
  });
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /e-mail/);

  const bad = await request('/api/auth/register', {
    method: 'POST', body: { username: `trasherin_${suffix}`, password, email: 'pas-un-email' },
  });
  assert.equal(bad.status, 400);

  // Sans e-mail : toujours possible (alice/bob ci-dessus), email null.
  const me = await request('/api/me', { cookie: aliceCookie });
  assert.equal(me.data.user.email, null);
});

test('inscription : conflit neutre, même message pour nom et e-mail pris', async () => {
  const name = `neutral_${suffix}z`;
  const email = `neutral_${suffix}@exemple.fr`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password, email } });
  assert.equal(reg.status, 201);
  const dupName = await request('/api/auth/register', {
    method: 'POST', body: { username: name, password, email: `autre_${suffix}@exemple.fr` },
  });
  const dupEmail = await request('/api/auth/register', {
    method: 'POST', body: { username: `autre_${suffix}z`, password, email },
  });
  assert.equal(dupName.status, 409);
  assert.equal(dupEmail.status, 409);
  // Même message dans les deux cas : impossible de savoir si c’est
  // le nom ou l’e-mail qui est déjà pris.
  assert.equal(dupName.data.error, dupEmail.data.error);
  assert.match(dupName.data.error, /déjà utilisé/);
});

test('Mon compte : modifier puis retirer puis remettre l’e-mail', async () => {
  const wrong = await request('/api/auth/change-email', {
    method: 'POST', cookie: carolCookie,
    body: { email: `autre_${suffix}@exemple.fr`, password: 'pas-le-bon' },
  });
  assert.equal(wrong.status, 401);

  const invalid = await request('/api/auth/change-email', {
    method: 'POST', cookie: carolCookie, body: { email: 'invalide', password },
  });
  assert.equal(invalid.status, 400);

  const removed = await request('/api/auth/change-email', {
    method: 'POST', cookie: carolCookie, body: { email: '', password },
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.user.email, null);

  const restored = await request('/api/auth/change-email', {
    method: 'POST', cookie: carolCookie, body: { email: carolEmail, password },
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.user.email, carolEmail);
  const me = await request('/api/me', { cookie: carolCookie });
  assert.equal(me.data.user.email, carolEmail);
});

test('Mon compte : changer d’e-mail vers une adresse prise renvoie 409, pas 500', async () => {
  const taken = `taken_${suffix}@exemple.fr`;
  const takenReg = await request('/api/auth/register', {
    method: 'POST', body: { username: `taken_${suffix}z`, password, email: taken },
  });
  assert.equal(takenReg.status, 201);
  const conflict = await request('/api/auth/change-email', {
    method: 'POST', cookie: carolCookie, body: { email: taken, password },
  });
  assert.equal(conflict.status, 409);
  assert.match(conflict.data.error, /déjà utilisée/);
  // L’e-mail de l’utilisateur n’a pas bougé.
  assert.equal((await request('/api/me', { cookie: carolCookie })).data.user.email, carolEmail);
});

test('forgot-password : réponse neutre, e-mail capturé, ancien jeton invalidé', async () => {
  const config = await request('/api/auth/config');
  assert.equal(config.data.emailResetAvailable, true);

  const unknown = await request('/api/auth/forgot-password', {
    method: 'POST', body: { identifier: `personne_${suffix}@exemple.fr` },
  });
  assert.equal(unknown.status, 200);
  // Compte sans e-mail : même réponse, aucun envoi.
  const noEmail = await request('/api/auth/forgot-password', {
    method: 'POST', body: { identifier: alice },
  });
  assert.equal(noEmail.status, 200);
  assert.equal(noEmail.data.message, unknown.data.message);
  assert.equal((await capturedMails()).length, 0);

  const byUsername = await request('/api/auth/forgot-password', {
    method: 'POST', body: { identifier: carol.toUpperCase() },
  });
  assert.equal(byUsername.status, 200);
  assert.equal(byUsername.data.message, unknown.data.message);
  let mails = await capturedMails();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, carolEmail);
  assert.equal(mails[0].subject, 'Réinitialisez votre mot de passe Notave');
  const firstToken = tokenFromMail(mails[0]);

  // Deuxième demande (par e-mail, casse libre) : le premier jeton tombe.
  const byEmail = await request('/api/auth/forgot-password', {
    method: 'POST', body: { identifier: carolEmail.toLowerCase() },
  });
  assert.equal(byEmail.status, 200);
  mails = await capturedMails();
  assert.equal(mails.length, 2);
  const secondToken = tokenFromMail(mails[1]);
  assert.notEqual(secondToken, firstToken);

  const stale = await request('/api/auth/reset-password-token', {
    method: 'POST', body: { token: firstToken, newPassword: 'mot-de-passe-carol-2' },
  });
  assert.equal(stale.status, 400);
});

test('reset par jeton e-mail : sessions invalidées, usage unique', async () => {
  const mails = await capturedMails();
  const token = tokenFromMail(mails[mails.length - 1]);

  const ok = await request('/api/auth/reset-password-token', {
    method: 'POST', body: { token, newPassword: 'mot-de-passe-carol-2' },
  });
  assert.equal(ok.status, 200);
  // Session précédente invalidée, ancien mot de passe refusé.
  assert.equal((await request('/api/me', { cookie: carolCookie })).status, 401);
  assert.equal((await request('/api/auth/login', {
    method: 'POST', body: { username: carol, password },
  })).status, 401);
  const login = await request('/api/auth/login', {
    method: 'POST', body: { username: carol, password: 'mot-de-passe-carol-2' },
  });
  assert.equal(login.status, 200);
  carolCookie = login.cookie;

  // Réutilisation du même jeton : refusée.
  const reuse = await request('/api/auth/reset-password-token', {
    method: 'POST', body: { token, newPassword: 'mot-de-passe-carol-3' },
  });
  assert.equal(reuse.status, 400);
  // Jeton inventé : refusé aussi.
  const forged = await request('/api/auth/reset-password-token', {
    method: 'POST', body: { token: 'jeton-invente', newPassword: 'mot-de-passe-carol-3' },
  });
  assert.equal(forged.status, 400);
});

test('reset par jeton e-mail : deux usages simultanés, un seul passe', async () => {
  const name = `race_${suffix}z`;
  const email = `race_${suffix}@exemple.fr`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password, email } });
  assert.equal(reg.status, 201);
  await request('/api/auth/forgot-password', { method: 'POST', body: { identifier: email } });
  const mails = await capturedMails();
  const token = tokenFromMail(mails[mails.length - 1]);
  const [first, second] = await Promise.all([
    request('/api/auth/reset-password-token', { method: 'POST', body: { token, newPassword: 'mot-de-passe-race-1' } }),
    request('/api/auth/reset-password-token', { method: 'POST', body: { token, newPassword: 'mot-de-passe-race-2' } }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 400]);
});

test('reset par jeton e-mail : message d’erreur dans la langue demandée', async () => {
  const res = await request('/api/auth/reset-password-token', {
    method: 'POST',
    body: { token: 'jeton-invente', newPassword: 'mot-de-passe-xyz' },
    headers: { 'Accept-Language': 'en' },
  });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /Reset link is invalid or expired/);
  assert.doesNotMatch(res.data.error, /Lien de réinitialisation/);
});

test('code de récupération : invalidé après reset par jeton e-mail', async () => {
  const name = `rectoken_${suffix}z`;
  const email = `rectoken_${suffix}@exemple.fr`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password, email } });
  assert.equal(reg.status, 201);
  const oldCode = reg.data.recoveryCode;
  await request('/api/auth/forgot-password', { method: 'POST', body: { identifier: email } });
  const mails = await capturedMails();
  const token = tokenFromMail(mails[mails.length - 1]);
  const ok = await request('/api/auth/reset-password-token', {
    method: 'POST', body: { token, newPassword: 'mot-de-passe-apres-jeton' },
  });
  assert.equal(ok.status, 200);
  // L’ancien code de récupération ne fonctionne plus.
  assert.equal((await request('/api/auth/reset-password', {
    method: 'POST',
    body: { username: name, recoveryCode: oldCode, newPassword: 'un-autre-mot-de-passe' },
  })).status, 401);
});

test('reset par jeton expiré : refusé', async () => {
  await request('/api/auth/forgot-password', { method: 'POST', body: { identifier: carol } });
  const mails = await capturedMails();
  const token = tokenFromMail(mails[mails.length - 1]);
  const hash = createHash('sha256').update(token).digest('hex');
  await pool.query(
    "UPDATE password_reset_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = $1",
    [hash],
  );
  const res = await request('/api/auth/reset-password-token', {
    method: 'POST', body: { token, newPassword: 'mot-de-passe-carol-3' },
  });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /expiré/);
});

test('sans SMTP : réponse neutre, aucun envoi, code de récupération intact', async () => {
  const port2 = httpPort + 1;
  const env2 = { ...process.env, DATABASE_URL: databaseUrl, PORT: String(port2) };
  delete env2.MAIL_CAPTURE_FILE;
  delete env2.SMTP_HOST; delete env2.SMTP_USER; delete env2.SMTP_PASS; delete env2.MAIL_FROM;
  const server2 = spawn(process.execPath, ['src/server.js'], {
    cwd: root, env: env2, stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    for (let i = 0; i < 50; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${port2}/api/health`);
        if (res.ok) break;
      } catch { /* pas encore prêt */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    const configRes = await fetch(`http://127.0.0.1:${port2}/api/auth/config`);
    const csrf = configRes.headers.getSetCookie().find((c) => c.startsWith('csrf='))?.split(';')[0];
    assert.ok(csrf, 'jeton CSRF posé par le 2e serveur');
    const config = await configRes.json();
    assert.equal(config.emailResetAvailable, false);

    const before = (await capturedMails()).length;
    const res = await fetch(`http://127.0.0.1:${port2}/api/auth/forgot-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Cookie: csrf,
        'X-CSRF-Token': decodeURIComponent(csrf.split('=')[1]),
      },
      body: JSON.stringify({ identifier: carol }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.match(data.message, /Si un compte correspond/);
    assert.equal((await capturedMails()).length, before);
  } finally {
    server2.kill('SIGTERM');
  }
});

test('accès admin refusé aux non-admins et aux anonymes', async () => {
  assert.equal((await request('/api/admin/users')).status, 401);
  assert.equal((await request('/api/admin/users', { cookie: aliceCookie })).status, 403);
  assert.equal((await request(`/api/admin/users/${bobId}`, {
    method: 'DELETE', cookie: aliceCookie,
  })).status, 403);
});

let adminCookie;
test('seed admin : création puis mise à jour idempotente', async () => {
  const created = await seedAdmin({ username: 'admin', password: 'mot-de-passe-admin' });
  assert.equal(created.created, true);
  assert.match(created.recoveryCode, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  const updated = await seedAdmin({ username: 'admin', password: 'mot-de-passe-admin-2' });
  assert.equal(updated.created, false);
  assert.equal(updated.recoveryCode, null);
  const login = await request('/api/auth/login', {
    method: 'POST', body: { username: 'admin', password: 'mot-de-passe-admin-2' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.role, 'admin');
  adminCookie = login.cookie;
});

test('panel admin : liste des utilisateurs avec compteurs', async () => {
  const res = await request('/api/admin/users', { cookie: adminCookie });
  assert.equal(res.status, 200);
  const aliceRow = res.data.users.find((u) => u.username === alice);
  assert.ok(aliceRow);
  assert.equal(aliceRow.notesCount, 1);
  assert.equal(aliceRow.disabled, false);
  const adminRow = res.data.users.find((u) => u.username === 'admin');
  assert.equal(adminRow.role, 'admin');
});

test('admin : désactivation bloque connexion et sessions, réactivation restaure', async () => {
  const disable = await request(`/api/admin/users/${bobId}`, {
    method: 'PATCH', cookie: adminCookie, body: { disabled: true },
  });
  assert.equal(disable.status, 200);
  assert.equal(disable.data.user.disabled, true);
  assert.equal((await request('/api/me', { cookie: bobCookie })).status, 401);
  assert.equal((await request('/api/auth/login', {
    method: 'POST', body: { username: bob, password },
  })).status, 403);

  const enable = await request(`/api/admin/users/${bobId}`, {
    method: 'PATCH', cookie: adminCookie, body: { disabled: false },
  });
  assert.equal(enable.status, 200);
  const login = await request('/api/auth/login', { method: 'POST', body: { username: bob, password } });
  assert.equal(login.status, 200);
  bobCookie = login.cookie;
});

test('admin : nouveau code de récupération pour un utilisateur', async () => {
  const res = await request(`/api/admin/users/${bobId}/reset-password`, {
    method: 'POST', cookie: adminCookie, body: { mode: 'recovery-code' },
  });
  assert.equal(res.status, 200);
  assert.match(res.data.recoveryCode, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  assert.equal((await request('/api/me', { cookie: bobCookie })).status, 401);
  const reset = await request('/api/auth/reset-password', {
    method: 'POST',
    body: { username: bob, recoveryCode: res.data.recoveryCode, newPassword: 'mot-de-passe-bob-2' },
  });
  assert.equal(reset.status, 200);
});

test('admin : mot de passe temporaire', async () => {
  const res = await request(`/api/admin/users/${bobId}/reset-password`, {
    method: 'POST', cookie: adminCookie, body: { mode: 'temporary-password' },
  });
  assert.equal(res.status, 200);
  assert.ok(res.data.temporaryPassword.length >= 12);
  assert.ok(res.data.temporaryPasswordExpiresAt);
  const login = await request('/api/auth/login', {
    method: 'POST', body: { username: bob, password: res.data.temporaryPassword },
  });
  assert.equal(login.status, 200);
  bobCookie = login.cookie;
});

test('admin : mot de passe temporaire expire après 48 h et impose un changement', async () => {
  const name = `tempexp_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const userId = reg.data.user.id;
  const res = await request(`/api/admin/users/${userId}/reset-password`, {
    method: 'POST', cookie: adminCookie, body: { mode: 'temporary-password' },
  });
  assert.equal(res.status, 200);
  // Expiration annoncée : environ 48 h dans le futur.
  const expiresInMs = new Date(res.data.temporaryPasswordExpiresAt) - Date.now();
  assert.ok(expiresInMs > 47 * 3600_000 && expiresInMs <= 48 * 3600_000, `expiresInMs=${expiresInMs}`);
  // Le compte signale qu’il doit changer de mot de passe.
  const login = await request('/api/auth/login', { method: 'POST', body: { username: name, password: res.data.temporaryPassword } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.mustChangePassword, true);
  const me = await request('/api/me', { cookie: login.cookie });
  assert.equal(me.data.user.mustChangePassword, true);
  // Mot de passe expiré : connexion refusée.
  await pool.query("UPDATE users SET password_expires_at = now() - interval '1 minute' WHERE id = $1", [userId]);
  const expired = await request('/api/auth/login', { method: 'POST', body: { username: name, password: res.data.temporaryPassword } });
  assert.equal(expired.status, 401);
  assert.match(expired.data.error, /expiré/);
  // Un nouveau mot de passe temporaire fonctionne et lève l’expiration.
  const res2 = await request(`/api/admin/users/${userId}/reset-password`, {
    method: 'POST', cookie: adminCookie, body: { mode: 'temporary-password' },
  });
  assert.equal(res2.status, 200);
  const login2 = await request('/api/auth/login', { method: 'POST', body: { username: name, password: res2.data.temporaryPassword } });
  assert.equal(login2.status, 200);
  assert.equal(login2.data.user.mustChangePassword, true);
  // Changer le mot de passe lève l’obligation de changement.
  const changed = await request('/api/auth/change-password', {
    method: 'POST', cookie: login2.cookie,
    body: { currentPassword: res2.data.temporaryPassword, newPassword: 'mot-de-passe-final-tempexp' },
  });
  assert.equal(changed.status, 200);
  const me2 = await request('/api/me', { cookie: login2.cookie });
  assert.equal(me2.data.user.mustChangePassword, false);
});

test('admin : reset invalide le code de récupération et les jetons de reset', async () => {
  const name = `adminreset_${suffix}z`;
  const email = `adminreset_${suffix}@exemple.fr`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password, email } });
  assert.equal(reg.status, 201);
  const oldCode = reg.data.recoveryCode;
  // Un jeton de reset en attente pour cet utilisateur.
  await request('/api/auth/forgot-password', { method: 'POST', body: { identifier: email } });
  const mails = await capturedMails();
  const token = tokenFromMail(mails[mails.length - 1]);

  const res = await request(`/api/admin/users/${reg.data.user.id}/reset-password`, {
    method: 'POST', cookie: adminCookie, body: { mode: 'temporary-password' },
  });
  assert.equal(res.status, 200);
  assert.ok(res.data.temporaryPassword.length >= 12);
  // L’ancien code de récupération ne fonctionne plus…
  assert.equal((await request('/api/auth/reset-password', {
    method: 'POST',
    body: { username: name, recoveryCode: oldCode, newPassword: 'un-autre-mot-de-passe' },
  })).status, 401);
  // …et le jeton de reset en attente est supprimé.
  assert.equal((await request('/api/auth/reset-password-token', {
    method: 'POST', body: { token, newPassword: 'un-autre-mot-de-passe' },
  })).status, 400);
  // Le mot de passe temporaire fonctionne.
  assert.equal((await request('/api/auth/login', {
    method: 'POST', body: { username: name, password: res.data.temporaryPassword },
  })).status, 200);
});

test('admin : ne peut ni se désactiver ni se supprimer', async () => {
  const me = await request('/api/me', { cookie: adminCookie });
  const id = me.data.user.id;
  assert.equal((await request(`/api/admin/users/${id}`, {
    method: 'PATCH', cookie: adminCookie, body: { disabled: true },
  })).status, 400);
  assert.equal((await request(`/api/admin/users/${id}`, { method: 'DELETE', cookie: adminCookie })).status, 400);
});

test('admin : PATCH applique disabled et role ensemble, corps vide et cible inconnue refusés', async () => {
  const name = `patchboth_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const userId = reg.data.user.id;
  const both = await request(`/api/admin/users/${userId}`, {
    method: 'PATCH', cookie: adminCookie, body: { disabled: true, role: 'admin' },
  });
  assert.equal(both.status, 200);
  assert.equal(both.data.user.disabled, true);
  assert.equal(both.data.user.role, 'admin');
  const back = await request(`/api/admin/users/${userId}`, {
    method: 'PATCH', cookie: adminCookie, body: { disabled: false, role: 'user' },
  });
  assert.equal(back.status, 200);
  assert.equal(back.data.user.disabled, false);
  assert.equal(back.data.user.role, 'user');
  assert.equal((await request(`/api/admin/users/${userId}`, {
    method: 'PATCH', cookie: adminCookie, body: {},
  })).status, 400);
  assert.equal((await request(`/api/admin/users/${userId}`, {
    method: 'PATCH', cookie: adminCookie, body: { role: 'superuser' },
  })).status, 400);
  assert.equal((await request('/api/admin/users/999999999', {
    method: 'PATCH', cookie: adminCookie, body: { disabled: true },
  })).status, 404);
});

test('admin : reset refusé sur soi-même et sur un compte désactivé', async () => {
  const me = await request('/api/me', { cookie: adminCookie });
  assert.equal((await request(`/api/admin/users/${me.data.user.id}/reset-password`, {
    method: 'POST', cookie: adminCookie, body: { mode: 'temporary-password' },
  })).status, 400);
  const name = `resetoff_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const userId = reg.data.user.id;
  assert.equal((await request(`/api/admin/users/${userId}`, {
    method: 'PATCH', cookie: adminCookie, body: { disabled: true },
  })).status, 200);
  assert.equal((await request(`/api/admin/users/${userId}/reset-password`, {
    method: 'POST', cookie: adminCookie, body: { mode: 'temporary-password' },
  })).status, 400);
  assert.equal((await request(`/api/admin/users/${userId}`, {
    method: 'PATCH', cookie: adminCookie, body: { disabled: false },
  })).status, 200);
});

test('suppression de compte : le dernier admin ne peut pas se supprimer', async () => {
  const name = `lastadmin_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const userId = reg.data.user.id;
  const promote = await request(`/api/admin/users/${userId}`, {
    method: 'PATCH', cookie: adminCookie, body: { role: 'admin' },
  });
  assert.equal(promote.status, 200);
  const login = await request('/api/auth/login', { method: 'POST', body: { username: name, password } });
  assert.equal(login.status, 200);
  // Deux admins : la suppression de son propre compte est autorisée.
  const deleted = await request('/api/auth/account', {
    method: 'DELETE', cookie: login.cookie, body: { password },
  });
  assert.equal(deleted.status, 200);
  assert.equal((await request('/api/me', { cookie: login.cookie })).status, 401);
  // Il ne reste que l’admin « admin » : il ne peut plus se supprimer.
  const blocked = await request('/api/auth/account', {
    method: 'DELETE', cookie: adminCookie, body: { password: 'mot-de-passe-admin-2' },
  });
  assert.equal(blocked.status, 400);
  assert.equal((await request('/api/me', { cookie: adminCookie })).status, 200);
});

test('admin : suppression de compte en cascade', async () => {
  const res = await request(`/api/admin/users/${bobId}`, { method: 'DELETE', cookie: adminCookie });
  assert.equal(res.status, 200);
  assert.equal((await request('/api/me', { cookie: bobCookie })).status, 401);
  assert.equal((await request('/api/auth/login', {
    method: 'POST', body: { username: bob, password },
  })).status, 401);
  const list = await request('/api/admin/users', { cookie: adminCookie });
  assert.ok(!list.data.users.some((u) => u.id === bobId));
  assert.equal((await request(`/api/admin/users/${bobId}`, { method: 'DELETE', cookie: adminCookie })).status, 404);
});

test('suppression de note par le propriétaire et déconnexion', async () => {
  assert.equal((await request(`/api/notes/${noteId}`, { method: 'DELETE', cookie: aliceCookie })).status, 200);
  assert.equal((await request('/api/auth/logout', { method: 'POST', cookie: aliceCookie, body: {} })).status, 200);
  assert.equal((await request('/api/me', { cookie: aliceCookie })).status, 401);
});

test('étiquettes : normalisation, dédoublonnage, filtre et limites', async () => {
  const carol = `tagcarol_${suffix}z`;
  const dave = `tagdave_${suffix}z`;
  const carolReg = await request('/api/auth/register', { method: 'POST', body: { username: carol, password } });
  const daveReg = await request('/api/auth/register', { method: 'POST', body: { username: dave, password } });
  assert.equal(carolReg.status, 201, JSON.stringify(carolReg.data));
  assert.equal(daveReg.status, 201, JSON.stringify(daveReg.data));
  const carolCookie = carolReg.cookie;
  const daveCookie = daveReg.cookie;

  const created = await request('/api/notes', {
    method: 'POST', cookie: carolCookie,
    body: { title: 'Recette', body: 'Pâtes', tags: ['  Cuisine ', 'CUISINE', 'Idées  Repas', 'perso'] },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.data.note.tags, ['cuisine', 'idées repas', 'perso']);
  const taggedId = created.data.note.id;

  const other = await request('/api/notes', {
    method: 'POST', cookie: carolCookie, body: { title: 'Travail', body: 'Rapport', tags: ['bureau'] },
  });
  assert.equal(other.status, 201);

  const filtered = await request('/api/notes?tag=%20CUISINE%20', { cookie: carolCookie });
  assert.deepEqual(filtered.data.mine.map((n) => n.id), [taggedId]);
  const tags = await request('/api/tags', { cookie: carolCookie });
  assert.deepEqual(tags.data.tags, ['bureau', 'cuisine', 'idées repas', 'perso']);

  // Remplacement complet via PATCH, y compris retrait.
  const patched = await request(`/api/notes/${taggedId}`, {
    method: 'PATCH', cookie: carolCookie, body: { tags: ['Favori'] },
  });
  assert.deepEqual(patched.data.note.tags, ['favori']);
  const cleared = await request(`/api/notes/${taggedId}`, {
    method: 'PATCH', cookie: carolCookie, body: { tags: [] },
  });
  assert.deepEqual(cleared.data.note.tags, []);

  // Limites : trop d’étiquettes, trop longue, caractères interdits.
  assert.equal((await request('/api/notes', {
    method: 'POST', cookie: carolCookie,
    body: { title: 'X', body: 'Y', tags: Array.from({ length: 11 }, (_, i) => `tag${i}`) },
  })).status, 400);
  assert.equal((await request('/api/notes', {
    method: 'POST', cookie: carolCookie,
    body: { title: 'X', body: 'Y', tags: ['a'.repeat(31)] },
  })).status, 400);
  assert.equal((await request('/api/notes', {
    method: 'POST', cookie: carolCookie,
    body: { title: 'X', body: 'Y', tags: ['<script>'] },
  })).status, 400);

  // Le destinataire d’un partage voit les étiquettes et peut filtrer dessus.
  await request(`/api/notes/${other.data.note.id}/shares`, {
    method: 'POST', cookie: carolCookie, body: { username: dave },
  });
  const daveFiltered = await request('/api/notes?tag=bureau', { cookie: daveCookie });
  assert.deepEqual(daveFiltered.data.shared.map((n) => n.id), [other.data.note.id]);
  assert.deepEqual(daveFiltered.data.shared[0].tags, ['bureau']);
});

test('corbeille : cycle complet, exclusion des listes et autorisations', async () => {
  const erin = `trasherin_${suffix}z`;
  const frank = `trashfrank_${suffix}z`;
  const erinCookie = (await request('/api/auth/register', { method: 'POST', body: { username: erin, password } })).cookie;
  const frankCookie = (await request('/api/auth/register', { method: 'POST', body: { username: frank, password } })).cookie;

  const created = await request('/api/notes', {
    method: 'POST', cookie: erinCookie, body: { title: 'À jeter', body: 'contenu unique corbeille', tags: ['temp'] },
  });
  const id = created.data.note.id;
  await request(`/api/notes/${id}/shares`, { method: 'POST', cookie: erinCookie, body: { username: frank } });

  // Suppression douce par le propriétaire.
  const trashed = await request(`/api/notes/${id}`, { method: 'DELETE', cookie: erinCookie });
  assert.equal(trashed.status, 200);
  assert.equal(trashed.data.trashed, true);

  // Exclue des listes, de la recherche, des partages et des étiquettes.
  const erinList = await request('/api/notes?q=corbeille', { cookie: erinCookie });
  assert.equal(erinList.data.mine.length, 0);
  const frankList = await request('/api/notes', { cookie: frankCookie });
  assert.equal(frankList.data.shared.length, 0);
  assert.deepEqual((await request('/api/tags', { cookie: erinCookie })).data.tags, []);
  // Le destinataire ne peut plus la modifier ni la re-partager.
  assert.equal((await request(`/api/notes/${id}`, {
    method: 'PATCH', cookie: frankCookie, body: { body: 'tentative' },
  })).status, 404);

  // Visible dans la corbeille du propriétaire seulement.
  const trash = await request('/api/trash', { cookie: erinCookie });
  assert.deepEqual(trash.data.notes.map((n) => n.id), [id]);
  assert.ok(trash.data.notes[0].deletedAt);
  assert.deepEqual(trash.data.notes[0].tags, ['temp']);
  assert.equal((await request('/api/trash', { cookie: frankCookie })).data.notes.length, 0);
  assert.equal((await request(`/api/notes/${id}/restore`, { method: 'POST', cookie: frankCookie, body: {} })).status, 404);
  assert.equal((await request(`/api/notes/${id}/permanent`, { method: 'DELETE', cookie: frankCookie })).status, 404);

  // Restauration : la note et son partage reviennent.
  const restored = await request(`/api/notes/${id}/restore`, { method: 'POST', cookie: erinCookie, body: {} });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.note.deletedAt, null);
  assert.ok((await request('/api/notes', { cookie: frankCookie })).data.shared.some((n) => n.id === id));
  assert.equal((await request('/api/trash', { cookie: erinCookie })).data.notes.length, 0);
  // Restaurer une note active : 404. Suppression définitive d’une note active : refusée.
  assert.equal((await request(`/api/notes/${id}/restore`, { method: 'POST', cookie: erinCookie, body: {} })).status, 404);
  assert.equal((await request(`/api/notes/${id}/permanent`, { method: 'DELETE', cookie: erinCookie })).status, 404);

  // Re-corbeille puis suppression définitive.
  await request(`/api/notes/${id}`, { method: 'DELETE', cookie: erinCookie });
  assert.equal((await request(`/api/notes/${id}/permanent`, { method: 'DELETE', cookie: erinCookie })).status, 200);
  assert.equal((await request('/api/trash', { cookie: erinCookie })).data.notes.length, 0);
  assert.equal((await request(`/api/notes/${id}/restore`, { method: 'POST', cookie: erinCookie, body: {} })).status, 404);
});

test('corbeille : purge automatique après 30 jours', async () => {
  const gina = `purgegina_${suffix}z`;
  const ginaCookie = (await request('/api/auth/register', { method: 'POST', body: { username: gina, password } })).cookie;
  const old = await request('/api/notes', { method: 'POST', cookie: ginaCookie, body: { title: 'Vieille', body: 'x' } });
  const recent = await request('/api/notes', { method: 'POST', cookie: ginaCookie, body: { title: 'Récente', body: 'y' } });
  await request(`/api/notes/${old.data.note.id}`, { method: 'DELETE', cookie: ginaCookie });
  await request(`/api/notes/${recent.data.note.id}`, { method: 'DELETE', cookie: ginaCookie });
  await pool.query("UPDATE notes SET deleted_at = now() - interval '31 days' WHERE id = $1", [old.data.note.id]);

  const trash = await request('/api/trash', { cookie: ginaCookie });
  assert.deepEqual(trash.data.notes.map((n) => n.id), [recent.data.note.id]);
  const { rows } = await pool.query('SELECT id FROM notes WHERE id = $1', [old.data.note.id]);
  assert.equal(rows.length, 0);
});

test('page /admin servie', async () => {
  const res = await fetch(`${base}/admin`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Administration/);
});

test('spec OpenAPI servie sur /openapi.yaml', async () => {
  const res = await fetch(`${base}/openapi.yaml`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /yaml/);
  const text = await res.text();
  assert.match(text, /^openapi: 3\.0\.3/m);
  assert.match(text, /\/api\/health/);
  assert.match(text, /required: \[ok, version\]/);
  assert.match(text, /\/api\/notes\/\{id\}\/shares/);
});

async function registerUser(name) {
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  return reg.cookie;
}

test('recherche insensible aux accents, tokens en ET, étiquettes incluses', async () => {
  const cookie = await registerUser(`search_${suffix}z`);
  const a = await request('/api/notes', {
    method: 'POST', cookie,
    body: { title: 'Idées d’été', body: 'Cathédrale et marché de Noël', tags: ['Sorties'] },
  });
  await request('/api/notes', { method: 'POST', cookie, body: { title: 'Idées d’hiver', body: 'Ski' } });
  const ids = (data) => data.mine.map((n) => n.id);
  assert.deepEqual(ids((await request('/api/notes?q=idees%20ete', { cookie })).data), [a.data.note.id]);
  assert.deepEqual(ids((await request('/api/notes?q=ID%C3%89ES%20CATHEDRALE', { cookie })).data), [a.data.note.id]);
  assert.deepEqual(ids((await request('/api/notes?q=noel', { cookie })).data), [a.data.note.id]);
  assert.deepEqual(ids((await request('/api/notes?q=sorties', { cookie })).data), [a.data.note.id]);
  assert.equal((await request('/api/notes?q=idees%20ski%20ete', { cookie })).data.mine.length, 0);
  assert.equal((await request('/api/notes?q=idees', { cookie })).data.mine.length, 2);
});

test('étiquettes accentuées en majuscules : fusion et filtre', async () => {
  const cookie = await registerUser(`tagcase_${suffix}z`);
  const created = await request('/api/notes', {
    method: 'POST', cookie, body: { title: 'Été', body: 'x', tags: ['ÉTÉ', 'été', 'Test', 'TEST'] },
  });
  assert.deepEqual(created.data.note.tags, ['test', 'été']);
  assert.deepEqual((await request('/api/tags', { cookie })).data.tags, ['test', 'été']);
  const filtered = await request(`/api/notes?tag=${encodeURIComponent('ÉTÉ')}`, { cookie });
  assert.deepEqual(filtered.data.mine.map((n) => n.id), [created.data.note.id]);
});

test('export Markdown et JSON : contenu, en-têtes, corbeille exclue, partages inclus', async () => {
  const owner = `exporter_${suffix}z`;
  const guest = `exportguest_${suffix}z`;
  const ownerCookie = await registerUser(owner);
  const guestCookie = await registerUser(guest);
  const mine = await request('/api/notes', {
    method: 'POST', cookie: ownerCookie, body: { title: 'À exporter', body: 'Contenu **gras**', tags: ['Export'] },
  });
  const trashed = await request('/api/notes', {
    method: 'POST', cookie: ownerCookie, body: { title: 'À la corbeille', body: 'secret corbeille' },
  });
  await request(`/api/notes/${trashed.data.note.id}`, { method: 'DELETE', cookie: ownerCookie });
  await request(`/api/notes/${mine.data.note.id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { username: guest },
  });

  const mdRes = await fetch(`${base}/api/notes/export?format=md`, { headers: { Cookie: ownerCookie } });
  assert.equal(mdRes.status, 200);
  assert.match(mdRes.headers.get('content-type'), /text\/markdown/);
  assert.match(mdRes.headers.get('content-disposition'), /attachment; filename="notave-\d{4}-\d{2}-\d{2}\.md"/);
  const md = await mdRes.text();
  assert.match(md, /## À exporter/);
  assert.match(md, /Étiquettes : export/);
  assert.doesNotMatch(md, /secret corbeille/);

  const jsonRes = await fetch(`${base}/api/notes/export?format=json`, { headers: { Cookie: guestCookie } });
  const parsed = await jsonRes.json();
  assert.equal(parsed.notes.length, 1);
  assert.equal(parsed.notes[0].relation, 'shared');
  assert.equal(parsed.notes[0].ownerUsername, owner);

  assert.equal((await request('/api/notes/export?format=pdf', { cookie: ownerCookie })).status, 400);
  assert.equal((await fetch(`${base}/api/notes/export`)).status, 401);
});

test('historique : version créée à la modification, auteur et état précédent', async () => {
  const name = `hist_${suffix}z`;
  const cookie = await registerUser(name);
  const created = await request('/api/notes', {
    method: 'POST', cookie, body: { title: 'V1', body: 'premier', tags: ['un'] },
  });
  const id = created.data.note.id;
  assert.deepEqual((await request(`/api/notes/${id}/versions`, { cookie })).data.versions, []);

  await request(`/api/notes/${id}`, { method: 'PATCH', cookie, body: { title: 'V2', body: 'deuxième', tags: ['deux'] } });
  const { versions } = (await request(`/api/notes/${id}/versions`, { cookie })).data;
  assert.equal(versions.length, 1);
  assert.equal(versions[0].title, 'V1');
  assert.equal(versions[0].body, 'premier');
  assert.deepEqual(versions[0].tags, ['un']);
  assert.equal(versions[0].editorUsername, name);
});

test('historique : épinglage et réenregistrement identique sans version', async () => {
  const cookie = await registerUser(`histpin_${suffix}z`);
  const created = await request('/api/notes', { method: 'POST', cookie, body: { title: 'Stable', body: 'x' } });
  const id = created.data.note.id;
  await request(`/api/notes/${id}`, { method: 'PATCH', cookie, body: { pinned: true } });
  await request(`/api/notes/${id}`, { method: 'PATCH', cookie, body: { title: 'Stable', body: 'x' } });
  assert.deepEqual((await request(`/api/notes/${id}/versions`, { cookie })).data.versions, []);
});

test('épinglage : la date de modification ne bouge pas, un vrai contenu oui', async () => {
  const cookie = await registerUser(`pinmeta_${suffix}z`);
  const created = await request('/api/notes', { method: 'POST', cookie, body: { title: 'Stable', body: 'x' } });
  const id = created.data.note.id;
  const before = created.data.note.updatedAt;
  await new Promise((r) => setTimeout(r, 1100));
  const pinned = await request(`/api/notes/${id}`, { method: 'PATCH', cookie, body: { pinned: true } });
  assert.equal(pinned.status, 200);
  assert.equal(pinned.data.note.updatedAt, before);
  const edited = await request(`/api/notes/${id}`, { method: 'PATCH', cookie, body: { body: 'y' } });
  assert.notEqual(edited.data.note.updatedAt, before);
});

test('lecture d’une note : propriétaire et destinataire, 404 neutre sinon', async () => {
  const ownerCookie = await registerUser(`deepown_${suffix}z`);
  const guestCookie = await registerUser(`deepgst_${suffix}z`);
  const strangerCookie = await registerUser(`deepstr_${suffix}z`);
  const created = await request('/api/notes', { method: 'POST', cookie: ownerCookie, body: { title: 'Profonde', body: 'x' } });
  const id = created.data.note.id;
  const shared = await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { username: `deepgst_${suffix}z` },
  });
  assert.equal(shared.status, 201);
  assert.equal((await request(`/api/notes/${id}`, { cookie: ownerCookie })).status, 200);
  const asGuest = await request(`/api/notes/${id}`, { cookie: guestCookie });
  assert.equal(asGuest.status, 200);
  assert.equal(asGuest.data.note.relation, 'shared');
  // Tiers et note inexistante : même 404, même message.
  const asStranger = await request(`/api/notes/${id}`, { cookie: strangerCookie });
  assert.equal(asStranger.status, 404);
  const missing = await request('/api/notes/999999999', { cookie: ownerCookie });
  assert.equal(missing.status, 404);
  assert.equal(asStranger.data.error, missing.data.error);
});

test('historique : restauration réversible, étiquettes restaurées', async () => {
  const cookie = await registerUser(`histrestore_${suffix}z`);
  const created = await request('/api/notes', {
    method: 'POST', cookie, body: { title: 'Original', body: 'avant', tags: ['avant'] },
  });
  const id = created.data.note.id;
  await request(`/api/notes/${id}`, { method: 'PATCH', cookie, body: { title: 'Modifié', body: 'après', tags: ['apres'] } });
  const [version] = (await request(`/api/notes/${id}/versions`, { cookie })).data.versions;
  // Hors fenêtre de regroupement pour que la restauration versionne l’état courant.
  await pool.query("UPDATE note_versions SET created_at = now() - interval '2 minutes' WHERE note_id = $1", [id]);

  const restored = await request(`/api/notes/${id}/versions/${version.id}/restore`, {
    method: 'POST', cookie, body: {},
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.note.title, 'Original');
  assert.equal(restored.data.note.body, 'avant');
  assert.deepEqual(restored.data.note.tags, ['avant']);
  const { versions } = (await request(`/api/notes/${id}/versions`, { cookie })).data;
  assert.ok(versions.some((v) => v.title === 'Modifié')); // restauration réversible
  assert.equal((await request(`/api/notes/${id}/versions/999999/restore`, {
    method: 'POST', cookie, body: {},
  })).status, 404);
});

test('historique : réservé au propriétaire, destinataire et tiers refusés', async () => {
  const owner = `histowner_${suffix}z`;
  const guest = `histguest_${suffix}z`;
  const outsider = `histout_${suffix}z`;
  const ownerCookie = await registerUser(owner);
  const guestCookie = await registerUser(guest);
  const outsiderCookie = await registerUser(outsider);
  const created = await request('/api/notes', { method: 'POST', cookie: ownerCookie, body: { title: 'Partagée', body: 'v1' } });
  const id = created.data.note.id;
  await request(`/api/notes/${id}/shares`, { method: 'POST', cookie: ownerCookie, body: { username: guest } });
  await request(`/api/notes/${id}`, { method: 'PATCH', cookie: guestCookie, body: { body: 'v2 par invité' } });

  // Le destinataire peut modifier la note, mais ne voit pas son
  // historique et ne peut pas restaurer une version.
  assert.equal((await request(`/api/notes/${id}/versions`, { cookie: guestCookie })).status, 403);
  const ownerVersions = (await request(`/api/notes/${id}/versions`, { cookie: ownerCookie })).data.versions;
  assert.equal(ownerVersions.length, 1);
  assert.equal(ownerVersions[0].editorUsername, guest);
  assert.equal((await request(`/api/notes/${id}/versions/${ownerVersions[0].id}/restore`, {
    method: 'POST', cookie: guestCookie, body: {},
  })).status, 403);
  assert.equal((await request(`/api/notes/${id}/versions`, { cookie: outsiderCookie })).status, 404);
  assert.equal((await request(`/api/notes/${id}/versions/${ownerVersions[0].id}/restore`, {
    method: 'POST', cookie: outsiderCookie, body: {},
  })).status, 404);

  await request(`/api/notes/${id}`, { method: 'DELETE', cookie: ownerCookie });
  assert.equal((await request(`/api/notes/${id}/versions`, { cookie: ownerCookie })).status, 404);
});

test('historique : plafond de 20 versions', async () => {
  const cookie = await registerUser(`histcap_${suffix}z`);
  const created = await request('/api/notes', { method: 'POST', cookie, body: { title: 'Plafond', body: 'v0' } });
  const id = created.data.note.id;
  const { rows: userRows } = await pool.query('SELECT id, username FROM users WHERE username = $1', [`histcap_${suffix}z`]);
  for (let i = 0; i < 25; i += 1) {
    await pool.query(
      `INSERT INTO note_versions(note_id, editor_id, editor_username, title, body, tags, created_at)
       VALUES ($1,$2,$3,'Plafond',$4,'[]'::jsonb, now() - ($5 || ' minutes')::interval)`,
      [id, userRows[0].id, userRows[0].username, `ancienne ${i}`, String(100 - i)],
    );
  }
  await request(`/api/notes/${id}`, { method: 'PATCH', cookie, body: { body: 'nouvelle' } });
  const { versions } = (await request(`/api/notes/${id}/versions`, { cookie })).data;
  assert.equal(versions.length, 20);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM note_versions WHERE note_id = $1', [id]);
  assert.equal(rows[0].n, 20);
});

test('interface : aperçu Markdown, export et historique servis', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /Aperçu Markdown/);
  // L'export vit dans les paramètres (« Mes données »), pas dans la
  // barre d'outils de la liste.
  const toolbar = html.slice(html.indexOf('class="search-row'), html.indexOf('id="tagFilters"'));
  assert.doesNotMatch(toolbar, /Exporter/);
  const settings = html.slice(html.indexOf('id="settings-data"'), html.indexOf('id="settings-danger"'));
  assert.match(settings, /Exporter mes notes/);
  assert.match(settings, /Exporter \(\.md\)/);
  assert.match(settings, /Exporter \(\.json\)/);
  assert.match(html, /Historique des versions/);
  const md = await fetch(`${base}/markdown.js`);
  assert.equal(md.status, 200);
  assert.match(await md.text(), /renderMarkdown/);
  const app = await (await fetch(`${base}/app.js`)).text();
  assert.match(app, /data-line/);
  assert.match(app, /\/versions/);
});

test('recherche de destinataires : filtrage, limite 8, exclusions, q court', async () => {
  const marker = `zzshare${suffix}`;
  const seekerCookie = await registerUser(`${marker}seeker`);
  for (let i = 0; i < 12; i += 1) {
    await registerUser(`${marker}a${String(i).padStart(2, '0')}`);
  }
  // Un candidat désactivé ne doit jamais apparaître.
  await pool.query('UPDATE users SET disabled_at = now() WHERE username = $1', [`${marker}a00`]);

  // Sans q ou q trop court : pas d’annuaire complet.
  assert.deepEqual((await request('/api/users', { cookie: seekerCookie })).data.users, []);
  assert.deepEqual((await request('/api/users?q=', { cookie: seekerCookie })).data.users, []);
  assert.deepEqual((await request('/api/users?q=z', { cookie: seekerCookie })).data.users, []);

  // Filtrage partiel, limite à 8, soi-même et désactivé exclus.
  const many = (await request(`/api/users?q=share${suffix}`, { cookie: seekerCookie })).data.users;
  assert.equal(many.length, 8);
  assert.ok(many.every((u) => u.username.startsWith(marker)));
  assert.ok(!many.some((u) => u.username === `${marker}seeker`));
  assert.ok(!many.some((u) => u.username === `${marker}a00`));

  // Casse et accents ignorés dans la requête.
  const one = (await request(`/api/users?q=${encodeURIComponent(`ZZSHÀRE${suffix}A07`)}`, { cookie: seekerCookie })).data.users;
  assert.deepEqual(one.map((u) => u.username), [`${marker}a07`]);

  // Aucun résultat pour une chaîne absente, et authentification requise.
  assert.deepEqual((await request('/api/users?q=introuvable-xyz', { cookie: seekerCookie })).data.users, []);
  assert.equal((await request(`/api/users?q=share${suffix}`)).status, 401);

  // Interface : champ de recherche et résultats cliquables, plus de datalist.
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /id="shareResults"/);
  assert.doesNotMatch(html, /datalist/);
  const app = await (await fetch(`${base}/app.js`)).text();
  assert.match(app, /\/api\/users\?q=/);
});

test('langue : défaut français, inscription en anglais, persistance en base', async () => {
  const frReg = await request('/api/auth/register', { method: 'POST', body: { username: `langfr_${suffix}z`, password } });
  assert.equal(frReg.status, 201);
  assert.equal(frReg.data.user.language, 'fr');

  const enReg = await request('/api/auth/register', {
    method: 'POST', body: { username: `langen_${suffix}z`, password, language: 'en' },
  });
  assert.equal(enReg.status, 201);
  assert.equal(enReg.data.user.language, 'en');
  const me = await request('/api/me', { cookie: enReg.cookie });
  assert.equal(me.data.user.language, 'en');

  // Langue invalide à l’inscription : repli sur le français.
  const badReg = await request('/api/auth/register', {
    method: 'POST', body: { username: `langbad_${suffix}z`, password, language: 'de' },
  });
  assert.equal(badReg.status, 201);
  assert.equal(badReg.data.user.language, 'fr');
});

let langCookie;
let langUser;
test('langue : bascule via l’API, langue invalide refusée, message localisé', async () => {
  langUser = `langswitch_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: langUser, password } });
  assert.equal(reg.status, 201);
  langCookie = reg.cookie;

  const toEn = await request('/api/auth/language', { method: 'POST', cookie: langCookie, body: { language: 'en' } });
  assert.equal(toEn.status, 200);
  assert.equal(toEn.data.user.language, 'en');
  assert.equal((await request('/api/me', { cookie: langCookie })).data.user.language, 'en');

  const bad = await request('/api/auth/language', { method: 'POST', cookie: langCookie, body: { language: 'xx' } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Invalid language/);
  assert.doesNotMatch(bad.data.error, /Langue invalide/);

  const back = await request('/api/auth/language', { method: 'POST', cookie: langCookie, body: { language: 'fr' } });
  assert.equal(back.status, 200);
  assert.equal(back.data.user.language, 'fr');
  assert.equal((await request('/api/auth/language', { method: 'POST', body: { language: 'en' } })).status, 401);
});

test('langue : messages d’erreur dans la langue du compte', async () => {
  await request('/api/auth/language', { method: 'POST', cookie: langCookie, body: { language: 'en' } });
  const badLogin = await request('/api/auth/login', { method: 'POST', body: { username: langUser, password: 'mauvais-mot-de-passe' } });
  assert.equal(badLogin.status, 401);
  assert.equal(badLogin.data.error, 'Incorrect username or password.');
  const badNote = await request('/api/notes/999999', { method: 'PATCH', cookie: langCookie, body: { body: 'x' } });
  assert.equal(badNote.status, 404);
  assert.equal(badNote.data.error, 'Note not found.');
  const badTag = await request('/api/notes', {
    method: 'POST', cookie: langCookie, body: { title: 'T', body: 'B', tags: ['<script>'] },
  });
  assert.equal(badTag.status, 400);
  assert.match(badTag.data.error, /Invalid tag/);
  await request('/api/auth/language', { method: 'POST', cookie: langCookie, body: { language: 'fr' } });
  const badLoginFr = await request('/api/auth/login', { method: 'POST', body: { username: langUser, password: 'mauvais-mot-de-passe' } });
  assert.equal(badLoginFr.data.error, 'Identifiants incorrects.');
});

test('langue : Accept-Language pour les visiteurs non connectés', async () => {
  const enRes = await fetch(`${base}/api/me`, { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
  assert.equal(enRes.status, 401);
  assert.equal((await enRes.json()).error, 'Sign-in required.');
  const frRes = await fetch(`${base}/api/me`, { headers: { 'Accept-Language': 'fr-FR' } });
  assert.equal((await frRes.json()).error, 'Connexion requise.');
  const noHeader = await fetch(`${base}/api/me`);
  assert.equal((await noHeader.json()).error, 'Connexion requise.');
});

test('langue : e-mail de reset en anglais quand le compte est en anglais', async () => {
  const name = `langmail_${suffix}z`;
  const email = `langmail_${suffix}@exemple.fr`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password, email } });
  assert.equal(reg.status, 201);
  const cookie = reg.cookie;
  await request('/api/auth/language', { method: 'POST', cookie, body: { language: 'en' } });

  const before = (await capturedMails()).length;
  const forgot = await request('/api/auth/forgot-password', { method: 'POST', body: { identifier: name } });
  assert.equal(forgot.status, 200);
  // Message neutre dans la langue du compte.
  assert.equal(forgot.data.message, 'If an account matches and has an email address, a reset link has just been sent.');
  const mails = await capturedMails();
  assert.equal(mails.length, before + 1);
  const mail = mails[mails.length - 1];
  assert.equal(mail.to, email);
  assert.equal(mail.subject, 'Reset your Notave password');
  assert.match(mail.text, /Hello langmail_/);
  assert.match(mail.html, />Reset my password<\/a>/);
  for (const french of ['Réinitialise', 'Bonjour', 'mot de passe', 'une seule fois', 'À très vite']) {
    assert.ok(!mail.text.includes(french), `texte: ${french}`);
    assert.ok(!mail.html.includes(french), `html: ${french}`);
  }
  // Le même compte en français reçoit l’e-mail en français.
  await request('/api/auth/language', { method: 'POST', cookie, body: { language: 'fr' } });
  await request('/api/auth/forgot-password', { method: 'POST', body: { identifier: name } });
  const frMail = (await capturedMails()).at(-1);
  assert.equal(frMail.subject, 'Réinitialisez votre mot de passe Notave');
  assert.match(frMail.text, /Bonjour langmail_/);
});

test('langue : export Markdown dans la langue du compte', async () => {
  const name = `langexport_${suffix}z`;
  const cookie = await registerUser(name);
  await request('/api/notes', { method: 'POST', cookie, body: { title: '', body: 'Shared body', tags: ['Export'] } });
  await request('/api/auth/language', { method: 'POST', cookie, body: { language: 'en' } });
  const res = await fetch(`${base}/api/notes/export?format=md`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  const md = await res.text();
  assert.match(md, /^# My notes — exported on \d{4}-\d{2}-\d{2}/);
  assert.match(md, /## Untitled/);
  assert.match(md, /Tags: export/);
  assert.match(md, /Updated on \d{4}-\d{2}-\d{2}/);
  assert.doesNotMatch(md, /Mes notes|Sans titre|Étiquettes|Modifiée/);
});

test('interface : sélecteur de langue et module i18n servis', async () => {
  const html = await (await fetch(`${base}/`)).text();
  // Un seul contrôle de langue par écran, segmenté FR/EN (maquette) :
  // plus de sélecteur natif ni sur la connexion ni sur l’admin.
  assert.match(html, /id="authLangSeg"/);
  assert.doesNotMatch(html, /authLanguageSelect/);
  assert.doesNotMatch(html, /<select/);
  // La bascule de langue de l’en-tête est une puce cliquable FR/EN
  // (refonte Material 3), plus un sélecteur dans les paramètres.
  assert.match(html, /id="langChip"/);
  assert.match(html, /id="langSeg"/);
  assert.match(html, /data-lang="en"/);
  const i18n = await fetch(`${base}/i18n.js`);
  assert.equal(i18n.status, 200);
  const i18nText = await i18n.text();
  assert.match(i18nText, /Sign in/);
  assert.match(i18nText, /My notes/);
  const adminHtml = await (await fetch(`${base}/admin`)).text();
  assert.match(adminHtml, /id="adminLangChip"/);
  assert.match(adminHtml, /id="adminAuthLangSeg"/);
  assert.doesNotMatch(adminHtml, /languageSelect/);
  assert.doesNotMatch(adminHtml, /<select/);
});

test('couleur : défaut bordeaux, bascule via l’API, persistance en base', async () => {
  const name = `coloruser_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.user.color, 'bordeaux');
  const cookie = reg.cookie;

  const toViolet = await request('/api/auth/color', { method: 'POST', cookie, body: { color: 'violet' } });
  assert.equal(toViolet.status, 200);
  assert.equal(toViolet.data.user.color, 'violet');
  assert.equal((await request('/api/me', { cookie })).data.user.color, 'violet');

  // Couleur invalide refusée, message localisé (compte en anglais).
  await request('/api/auth/language', { method: 'POST', cookie, body: { language: 'en' } });
  const bad = await request('/api/auth/color', { method: 'POST', cookie, body: { color: 'magenta' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'Invalid color.');
  assert.equal((await request('/api/me', { cookie })).data.user.color, 'violet');

  const back = await request('/api/auth/color', { method: 'POST', cookie, body: { color: '  BLEU ' } });
  assert.equal(back.status, 200);
  assert.equal(back.data.user.color, 'bleu');
  assert.equal((await request('/api/auth/language', { method: 'POST', body: { language: 'en' } })).status, 401);
});

test('partage par e-mail : réponse neutre, sans recherche par e-mail', async () => {
  const owner = `mailowner_${suffix}z`;
  const guest = `mailguest_${suffix}z`;
  const guestEmail = `mailguest_${suffix}@exemple.fr`;
  const ownerCookie = await registerUser(owner);
  const guestReg = await request('/api/auth/register', {
    method: 'POST', body: { username: guest, password, email: guestEmail },
  });
  assert.equal(guestReg.status, 201);
  const guestCookie = guestReg.cookie;

  const created = await request('/api/notes', {
    method: 'POST', cookie: ownerCookie, body: { title: 'À partager par e-mail', body: 'contenu' },
  });
  assert.equal(created.status, 201);
  const id = created.data.note.id;

  // La recherche ne porte plus sur l’e-mail : ni un fragment ni
  // l’adresse complète ne trouvent l’invité, et son adresse n’est
  // jamais renvoyée. La recherche par nom fonctionne toujours.
  const byEmail = (await request(`/api/users?q=${encodeURIComponent(`mailguest_${suffix}@exemple`)}`, { cookie: ownerCookie })).data.users;
  assert.deepEqual(byEmail, []);
  const byFullEmail = (await request(`/api/users?q=${encodeURIComponent(guestEmail.toUpperCase())}`, { cookie: ownerCookie })).data.users;
  assert.deepEqual(byFullEmail, []);
  const byName = (await request(`/api/users?q=${encodeURIComponent(`mailguest_${suffix}`)}`, { cookie: ownerCookie })).data.users;
  assert.deepEqual(byName.map((u) => u.username), [guest]);

  // Partage par e-mail : réponse neutre 201 { ok: true }, sans objet
  // user — même quand le partage a bien eu lieu.
  const share = await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { email: guestEmail.toUpperCase() },
  });
  assert.equal(share.status, 201);
  assert.equal(share.data.ok, true);
  assert.ok(!('user' in share.data));
  const guestList = await request('/api/notes', { cookie: guestCookie });
  assert.ok(guestList.data.shared.some((n) => n.id === id));

  // E-mail inconnu : même réponse neutre, sans révéler si l’adresse
  // existe ; nom inconnu : 404 ; e-mail invalide : 400 ; son propre
  // e-mail : 400.
  const unknownEmail = await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { email: `personne_${suffix}@exemple.fr` },
  });
  assert.equal(unknownEmail.status, 201);
  assert.equal(unknownEmail.data.ok, true);
  assert.ok(!('user' in unknownEmail.data));
  assert.deepEqual(unknownEmail.data, share.data);
  const unknownUser = await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { username: `personne_${suffix}` },
  });
  assert.equal(unknownUser.status, 404);
  assert.equal((await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { email: 'pas-un-email' },
  })).status, 400);
  // Recherche sans résultat pour un e-mail inconnu.
  assert.deepEqual((await request(`/api/users?q=${encodeURIComponent(`personne_${suffix}@exemple.fr`)}`, { cookie: ownerCookie })).data.users, []);
});

test('interface : fichiers couleur et domaines servis, barre Markdown présente', async () => {
  const theme = await fetch(`${base}/theme.js`);
  assert.equal(theme.status, 200);
  const themeText = await theme.text();
  assert.match(themeText, /SUPPORTED_COLORS/);
  assert.match(themeText, /#904a57/);
  assert.match(themeText, /applyColor/);

  const domains = await fetch(`${base}/email-domains.js`);
  assert.equal(domains.status, 200);
  const domainsText = await domains.text();
  assert.match(domainsText, /EMAIL_DOMAINS/);
  assert.match(domainsText, /gmail\.com/);
  assert.match(domainsText, /suggestEmailDomains/);

  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /id="mdToolbar"/);
  for (const action of ['bold', 'italic', 'strike', 'h1', 'h2', 'h3', 'ul', 'ol', 'task', 'link', 'code', 'codeblock', 'quote', 'hr']) {
    assert.ok(html.includes(`data-md="${action}"`), `bouton Markdown manquant: ${action}`);
  }
  assert.match(html, /id="colorSwatches"/);
  assert.match(html, /id="emailSuggest"/);
  const app = await (await fetch(`${base}/app.js`)).text();
  assert.match(app, /applyMarkdownAction/);
  assert.match(app, /\/api\/auth\/color/);
});

// --- Refonte Material 3 : sessions, rôles admin, reset-email, suppression de compte ---

test('sessions : liste, révocation d’une autre session, protection de la courante', async () => {
  const name = `sessuser_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const cookie1 = reg.cookie;
  const login2 = await request('/api/auth/login', { method: 'POST', body: { username: name, password } });
  assert.equal(login2.status, 200);
  const cookie2 = login2.cookie;

  const list = await request('/api/auth/sessions', { cookie: cookie2 });
  assert.equal(list.status, 200);
  assert.equal(list.data.sessions.length, 2);
  assert.equal(list.data.sessions.filter((s) => s.current).length, 1);
  const other = list.data.sessions.find((s) => !s.current);
  const current = list.data.sessions.find((s) => s.current);
  assert.ok(other.id && other.createdAt && other.expiresAt);

  // La session courante ne peut pas être fermée depuis la liste.
  assert.equal((await request(`/api/auth/sessions/${current.id}`, { method: 'DELETE', cookie: cookie2 })).status, 400);
  assert.equal((await request('/api/auth/sessions/999999999', { method: 'DELETE', cookie: cookie2 })).status, 404);
  assert.equal((await request('/api/auth/sessions')).status, 401);

  const revoked = await request(`/api/auth/sessions/${other.id}`, { method: 'DELETE', cookie: cookie2 });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.data.ok, true);
  assert.equal((await request('/api/me', { cookie: cookie1 })).status, 401);
  assert.equal((await request('/api/me', { cookie: cookie2 })).status, 200);
  assert.equal((await request('/api/auth/sessions', { cookie: cookie2 })).data.sessions.length, 1);
});

test('sessions : User-Agent stocké et libellé appareil affiché', async () => {
  const name = `sessua_${suffix}z`;
  const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
  const reg = await request('/api/auth/register', {
    method: 'POST', body: { username: name, password }, headers: { 'User-Agent': ua },
  });
  assert.equal(reg.status, 201);
  const list = await request('/api/auth/sessions', { cookie: reg.cookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.sessions.length, 1);
  const session = list.data.sessions[0];
  assert.equal(session.userAgent, ua);
  assert.equal(session.device, 'Safari sur iOS');
  assert.equal(session.current, true);
});

test('admin : promouvoir puis rétrograder, protection de l’auto-rétrogradation', async () => {
  const name = `roleuser_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const id = reg.data.user.id;
  const cookie = reg.cookie;

  // Un non-admin ne peut pas changer les rôles.
  assert.equal((await request(`/api/admin/users/${id}`, {
    method: 'PATCH', cookie, body: { role: 'admin' },
  })).status, 403);

  const promoted = await request(`/api/admin/users/${id}`, {
    method: 'PATCH', cookie: adminCookie, body: { role: 'admin' },
  });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.data.user.role, 'admin');
  // Le compte promu accède désormais au panneau admin.
  assert.equal((await request('/api/admin/users', { cookie })).status, 200);

  const demoted = await request(`/api/admin/users/${id}`, {
    method: 'PATCH', cookie: adminCookie, body: { role: 'user' },
  });
  assert.equal(demoted.status, 200);
  assert.equal(demoted.data.user.role, 'user');
  assert.equal((await request('/api/admin/users', { cookie })).status, 403);

  // Rôle invalide refusé, compte inconnu 404.
  assert.equal((await request(`/api/admin/users/${id}`, {
    method: 'PATCH', cookie: adminCookie, body: { role: 'superadmin' },
  })).status, 400);
  assert.equal((await request('/api/admin/users/999999999', {
    method: 'PATCH', cookie: adminCookie, body: { role: 'admin' },
  })).status, 404);

  // L’admin ne peut pas se rétrograder lui-même.
  const me = await request('/api/me', { cookie: adminCookie });
  assert.equal((await request(`/api/admin/users/${me.data.user.id}`, {
    method: 'PATCH', cookie: adminCookie, body: { role: 'user' },
  })).status, 400);
  assert.equal((await request('/api/me', { cookie: adminCookie })).data.user.role, 'admin');
});

test('admin : renvoi d’e-mail de réinitialisation, erreurs explicites', async () => {
  const name = `resetmail_${suffix}z`;
  const email = `resetmail_${suffix}@exemple.fr`;
  const reg = await request('/api/auth/register', {
    method: 'POST', body: { username: name, password, email },
  });
  assert.equal(reg.status, 201);
  const id = reg.data.user.id;
  const before = (await capturedMails()).length;

  const sent = await request(`/api/admin/users/${id}/reset-email`, { method: 'POST', cookie: adminCookie, body: {} });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.ok, true);
  const mails = (await capturedMails()).slice(before);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, email);
  assert.match(mails[0].subject, /Réinitialisez votre mot de passe/);
  assert.match(mails[0].text, /reset-password\?token=/);
  assert.match(mails[0].text, /expire dans 1 heure/);

  // Sans e-mail sur le compte : 400 explicite, pas de réponse neutre.
  const noEmail = await request('/api/auth/register', {
    method: 'POST', body: { username: `noemail_${suffix}z`, password },
  });
  assert.equal((await request(`/api/admin/users/${noEmail.data.user.id}/reset-email`, {
    method: 'POST', cookie: adminCookie, body: {},
  })).status, 400);
  // Compte inconnu 404, non-admin 403.
  assert.equal((await request('/api/admin/users/999999999/reset-email', {
    method: 'POST', cookie: adminCookie, body: {},
  })).status, 404);
  assert.equal((await request(`/api/admin/users/${id}/reset-email`, {
    method: 'POST', cookie: reg.cookie, body: {},
  })).status, 403);
});

test('suppression de compte : mot de passe requis, cascade, session fermée', async () => {
  const name = `deluser_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const cookie = reg.cookie;
  const created = await request('/api/notes', {
    method: 'POST', cookie, body: { title: 'À supprimer avec le compte', body: 'x' },
  });
  assert.equal(created.status, 201);

  assert.equal((await request('/api/auth/account', {
    method: 'DELETE', cookie, body: { password: 'mauvais-mot-de-passe' },
  })).status, 401);
  assert.equal((await request('/api/auth/account', { method: 'DELETE', cookie })).status, 401);
  assert.equal((await request('/api/me', { cookie })).status, 200);

  const deleted = await request('/api/auth/account', {
    method: 'DELETE', cookie, body: { password },
  });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.ok, true);
  assert.equal((await request('/api/me', { cookie })).status, 401);
  assert.equal((await request('/api/auth/login', { method: 'POST', body: { username: name, password } })).status, 401);
  const list = await request('/api/admin/users', { cookie: adminCookie });
  assert.ok(!list.data.users.some((u) => u.username === name));
});

test('couleur : les 15 couleurs acceptées via l’API, pastels inclus', async () => {
  const name = `pasteluser_${suffix}z`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const cookie = reg.cookie;
  for (const color of ['lavande', 'dragee', 'nuage', 'menthe', 'peche']) {
    const res = await request('/api/auth/color', { method: 'POST', cookie, body: { color } });
    assert.equal(res.status, 200, color);
    assert.equal(res.data.user.color, color);
  }
  assert.equal((await request('/api/me', { cookie })).data.user.color, 'peche');
  assert.equal((await request('/api/auth/color', { method: 'POST', cookie, body: { color: 'magenta' } })).status, 400);
});

test('partage : e-mail de notification capturé au partage, pas de renvoi', async () => {
  const owner = `sharemail_${suffix}z`;
  const guest = `shareguest_${suffix}z`;
  const guestEmail = `shareguest_${suffix}@exemple.fr`;
  const ownerCookie = await registerUser(owner);
  const guestReg = await request('/api/auth/register', {
    method: 'POST', body: { username: guest, password, email: guestEmail },
  });
  assert.equal(guestReg.status, 201);
  const created = await request('/api/notes', {
    method: 'POST', cookie: ownerCookie, body: { title: 'Note à notifier', body: 'contenu' },
  });
  assert.equal(created.status, 201);
  const id = created.data.note.id;

  const before = (await capturedMails()).length;
  const share = await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { username: guest },
  });
  assert.equal(share.status, 201);
  const mails = (await capturedMails()).slice(before);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, guestEmail);
  assert.equal(mails[0].subject, `${owner} a partagé une note avec vous — Notave`);
  assert.match(mails[0].text, /Note à notifier/);
  assert.match(mails[0].text, /Partagées avec moi/);
  // Le bouton (et le lien texte) mènent au lien profond de la note.
  assert.ok(mails[0].text.includes(`/#/notes/${id}`));
  assert.ok(mails[0].html.includes(`/#/notes/${id}`));

  // Deuxième partage du même destinataire : pas de nouvel e-mail.
  const again = await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { username: guest },
  });
  assert.equal(again.status, 201);
  assert.equal((await capturedMails()).length, before + 1);
});

test('interface : rail Material 3, puce de langue, vues Corbeille/Partagées et stats admin', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /class="rail-nav"/);
  assert.match(html, /id="langChip"/);
  assert.match(html, /data-i18n="nav\.notes"/);
  assert.match(html, /data-i18n="nav\.shared"/);
  assert.match(html, /data-i18n="nav\.trash"/);
  assert.match(html, /data-i18n="nav\.settings"/);
  assert.match(html, /id="view-shared"/);
  assert.match(html, /id="view-trash"/);
  assert.match(html, /id="view-settings"/);
  assert.match(html, /id="sessionList"/);
  assert.match(html, /data-i18n="settings\.twofa"/);
  assert.doesNotMatch(html, /id="trashBtn"/);
  // Alignement maquette : éditeur en page dédiée (pas une modale),
  // un seul titre par écran, sous-titre de la liste, FAB sans double +.
  assert.match(html, /id="view-editor"/);
  assert.doesNotMatch(html, /<dialog id="editor"/);
  assert.match(html, /id="modeSeg"/);
  assert.match(html, /id="backEditor"/);
  assert.match(html, /id="notesSubtitle"/);
  assert.doesNotMatch(html, /data-i18n="notes\.mine"/);
  assert.doesNotMatch(html, /id="editorTitle"/);
  assert.doesNotMatch(html, /＋/);
  const app = await (await fetch(`${base}/app.js`)).text();
  assert.match(app, /\/api\/auth\/sessions/);
  assert.match(app, /\/api\/auth\/account/);
  assert.match(app, /renderSharedView/);
  assert.match(app, /closeEditorPage/);
  assert.match(app, /markdownActionStates/);
  assert.doesNotMatch(app, /fab-on/);

  const adminHtml = await (await fetch(`${base}/admin`)).text();
  assert.match(adminHtml, /id="statUsers"/);
  assert.match(adminHtml, /data-i18n="admin\.statsUsers"/);
  assert.match(adminHtml, /data-i18n="admin\.help"/);
  const adminJs = await (await fetch(`${base}/admin.js`)).text();
  assert.match(adminJs, /reset-email/);
  assert.match(adminJs, /renderStats/);
  assert.match(adminJs, /✉/);
});

test('CSRF : sans jeton, jeton forgé ou Origin étrangère → 403 ; avec jeton → 200', async () => {
  const name = `csrf_${suffix}`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const noToken = await request('/api/auth/login', { method: 'POST', csrf: false, body: { username: name, password } });
  assert.equal(noToken.status, 403);
  assert.match(noToken.data.error, /jeton|token/i);
  const forged = await request('/api/auth/login', { method: 'POST', csrf: 'wrong', body: { username: name, password } });
  assert.equal(forged.status, 403);
  const foreign = await request('/api/auth/login', {
    method: 'POST', headers: { Origin: 'https://evil.example' }, body: { username: name, password },
  });
  assert.equal(foreign.status, 403);
  const ok = await request('/api/auth/login', { method: 'POST', body: { username: name, password } });
  assert.equal(ok.status, 200);
  // Le front envoie bien le jeton sur ses requêtes mutantes.
  const appJs = await (await fetch(`${base}/app.js`)).text();
  assert.match(appJs, /X-CSRF-Token/);
  const adminJs = await (await fetch(`${base}/admin.js`)).text();
  assert.match(adminJs, /X-CSRF-Token/);
});

test('rate limiting : inscription limitée à 10/h par IP', async () => {
  const ip = '203.0.113.10';
  for (let i = 0; i < 10; i += 1) {
    const res = await request('/api/auth/register', {
      method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': ip },
      body: { username: `rl_${suffix}_${i}`, password },
    });
    assert.equal(res.status, 201, `inscription ${i}`);
  }
  const blocked = await request('/api/auth/register', {
    method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': ip },
    body: { username: `rl_${suffix}_10`, password },
  });
  assert.equal(blocked.status, 429);
  // Une autre IP n’est pas bloquée.
  const other = await request('/api/auth/register', {
    method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': '203.0.113.11' },
    body: { username: `rl_${suffix}_autre`, password },
  });
  assert.equal(other.status, 201);
});

test('rate limiting : plafond global par IP sur les échecs de connexion', async () => {
  const ip = '203.0.113.12';
  for (let i = 0; i < 100; i += 1) {
    const res = await request('/api/auth/login', {
      method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': ip },
      body: { username: `inexistant_${suffix}_${i}`, password: 'n-importe-quoi' },
    });
    assert.equal(res.status, 401, `tentative ${i}`);
  }
  const blocked = await request('/api/auth/login', {
    method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': ip },
    body: { username: `inexistant_${suffix}_100`, password: 'n-importe-quoi' },
  });
  assert.equal(blocked.status, 429);
  // Une autre IP n’est pas bloquée (compte frais, mot de passe connu).
  const fresh = await request('/api/auth/register', {
    method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': '203.0.113.13' },
    body: { username: `cap_${suffix}`, password },
  });
  assert.equal(fresh.status, 201);
  const other = await request('/api/auth/login', {
    method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': '203.0.113.13' },
    body: { username: `cap_${suffix}`, password },
  });
  assert.equal(other.status, 200);
});

test('rate limiting : reset par lien limité à 20/15 min par IP', async () => {
  const ip = '203.0.113.14';
  for (let i = 0; i < 20; i += 1) {
    const res = await request('/api/auth/reset-password-token', {
      method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': ip },
      body: { token: 'jeton-invalide', newPassword: 'mot-de-passe-valide' },
    });
    assert.equal(res.status, 400, `tentative ${i}`);
  }
  const blocked = await request('/api/auth/reset-password-token', {
    method: 'POST', baseUrl: limitsBase, headers: { 'X-Forwarded-For': ip },
    body: { token: 'jeton-invalide', newPassword: 'mot-de-passe-valide' },
  });
  assert.equal(blocked.status, 429);
});

test('session : expiration glissante, sans écriture quand elle est loin', async () => {
  const name = `slide_${suffix}`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  const cookie = reg.cookie;
  const userId = reg.data.user.id;
  const expiresAt = async () => (await pool.query('SELECT expires_at FROM sessions WHERE user_id = $1', [userId])).rows[0].expires_at;

  // Session qui expire dans 1 jour (< 7 jours) : prolongée à la requête.
  await pool.query("UPDATE sessions SET expires_at = now() + interval '1 day' WHERE user_id = $1", [userId]);
  const before = await expiresAt();
  assert.equal((await request('/api/me', { cookie })).status, 200);
  const after = await expiresAt();
  assert.ok(new Date(after).getTime() - new Date(before).getTime() > 20 * 86400_000);

  // Session loin de l’expiration : aucune écriture.
  const steady = await expiresAt();
  assert.equal((await request('/api/me', { cookie })).status, 200);
  assert.equal(new Date(await expiresAt()).getTime(), new Date(steady).getTime());

  // Session expirée : refusée.
  await pool.query("UPDATE sessions SET expires_at = now() - interval '1 day' WHERE user_id = $1", [userId]);
  assert.equal((await request('/api/me', { cookie })).status, 401);
});

test('session : cookie Secure, préfixe __Host- et HSTS en production', async () => {
  const prodPort = 3318;
  const prodBase = `http://127.0.0.1:${prodPort}`;
  const prod = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env, DATABASE_URL: databaseUrl, PORT: String(prodPort),
      MAIL_CAPTURE_FILE: mailCaptureFile, APP_BASE_URL: 'https://notave.example',
      SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', MAIL_FROM: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    let ready = false;
    for (let i = 0; i < 50; i += 1) {
      try {
        const res = await fetch(`${prodBase}/api/health`);
        if (res.ok) { ready = true; break; }
      } catch { /* pas encore prêt */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(ready, 'le serveur de production démarre');
    const health = await fetch(`${prodBase}/api/health`);
    assert.equal(health.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');

    const config = await fetch(`${prodBase}/api/auth/config`);
    const csrf = config.headers.getSetCookie().find((c) => c.startsWith('csrf='))?.split(';')[0];
    assert.ok(csrf, 'cookie CSRF posé en production');
    const token = decodeURIComponent(csrf.split('=')[1]);
    const reg = await fetch(`${prodBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: csrf, 'X-CSRF-Token': token },
      body: JSON.stringify({ username: `prod_${suffix}`, password }),
    });
    assert.equal(reg.status, 201);
    const cookies = reg.headers.getSetCookie();
    const sid = cookies.find((c) => c.startsWith('__Host-sid='));
    assert.ok(sid && sid.includes('Secure'), 'cookie de session __Host-sid avec Secure');
    const csrfSet = cookies.find((c) => c.startsWith('csrf='));
    assert.ok(!csrfSet || csrfSet.includes('Secure'), 'cookie CSRF Secure en production');
  } finally {
    prod.kill('SIGTERM');
  }
});

// --- Images dans les notes -------------------------------------------------
// PNG 1x1 valide (signature + IHDR/IDAT/IEND), JPEG/GIF/WebP minimaux
// par signature : le serveur ne décode pas, il détecte le type réel.
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
const JPEG_MIN = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64), Buffer.from([0xff, 0xd9])]);

async function uploadImage(pathname, {
  cookie, bytes = PNG_1PX, filename = 'chat.png', alt = 'Un chat',
  csrf = true, baseUrl = base, headers = {},
} = {}) {
  let csrfHeader = '';
  let csrfCookie = '';
  if (csrf) {
    const found = await getCsrf(baseUrl);
    csrfCookie = found.cookie;
    csrfHeader = csrf === 'wrong' ? 'jeton-forge' : found.token;
  }
  const cookies = [cookie, csrfCookie].filter(Boolean).join('; ');
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      ...(cookies ? { Cookie: cookies } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrfHeader } : {}),
      'X-Notave-Filename': encodeURIComponent(filename),
      'X-Notave-Alt': encodeURIComponent(alt),
      ...headers,
    },
    body: bytes,
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, headers: response.headers };
}

test('images : upload propriétaire, lecture, liste, couverture et export', async () => {
  const cookie = await registerUser(`imgowner_${suffix}z`);
  const created = await request('/api/notes', {
    method: 'POST', cookie, body: { title: 'Avec image', body: 'Avant' },
  });
  const id = created.data.note.id;
  assert.equal(created.data.note.coverImageId, null);
  assert.equal(created.data.note.imageCount, 0);

  const up = await uploadImage(`/api/notes/${id}/images`, { cookie });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const image = up.data.image;
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.filename, 'chat.png');
  assert.equal(image.altText, 'Un chat');
  assert.equal(image.byteSize, PNG_1PX.length);
  assert.equal(image.url, `/api/notes/${id}/images/${image.id}`);
  assert.equal(image.data, undefined, 'jamais le binaire dans les métadonnées');

  // Référence insérée dans le corps, comme le fait le front.
  const patched = await request(`/api/notes/${id}`, {
    method: 'PATCH', cookie,
    body: { title: 'Avec image', body: `Avant\n\n![Un chat](notave-image:${image.id})\n\nAprès` },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.note.coverImageId, image.id);
  assert.equal(patched.data.note.imageCount, 1);

  // Liste des notes : couverture et compteur, sans binaire.
  const list = await request('/api/notes', { cookie });
  const listed = list.data.mine.find((n) => n.id === id);
  assert.equal(listed.coverImageId, image.id);
  assert.equal(listed.imageCount, 1);

  // Bandeau : métadonnées de la note.
  const strip = await request(`/api/notes/${id}/images`, { cookie });
  assert.equal(strip.status, 200);
  assert.deepEqual(strip.data.images.map((i) => i.id), [image.id]);

  // Lecture du binaire : type sûr, nosniff, CSP stricte, cache privé.
  const bin = await fetch(`${base}${image.url}`, { headers: { Cookie: cookie } });
  assert.equal(bin.status, 200);
  assert.equal(bin.headers.get('content-type'), 'image/png');
  assert.equal(bin.headers.get('x-content-type-options'), 'nosniff');
  assert.match(bin.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(bin.headers.get('cache-control'), /private/);
  assert.match(bin.headers.get('content-disposition'), /chat\.png/);
  assert.deepEqual(Buffer.from(await bin.arrayBuffer()), PNG_1PX);

  // Export JSON complet (base64), export Markdown en référence lisible.
  const json = await (await fetch(`${base}/api/notes/export?format=json`, {
    headers: { Cookie: cookie },
  })).json();
  const exported = json.notes.find((n) => n.id === id);
  assert.equal(exported.images.length, 1);
  assert.equal(exported.images[0].dataBase64, PNG_1PX.toString('base64'));
  assert.equal(exported.images[0].altText, 'Un chat');
  const md = await (await fetch(`${base}/api/notes/export?format=md`, {
    headers: { Cookie: cookie },
  })).text();
  assert.ok(md.includes(`![Un chat](notave-image:${image.id})`));
  assert.ok(!md.includes(PNG_1PX.toString('base64')));
});

test('images : refus sans session, sans CSRF, formats interdits, taille', async () => {
  const cookie = await registerUser(`imgguard_${suffix}z`);
  const created = await request('/api/notes', {
    method: 'POST', cookie, body: { title: 'Gardée', body: 'Texte' },
  });
  const id = created.data.note.id;
  const up = await uploadImage(`/api/notes/${id}/images`, { cookie });
  assert.equal(up.status, 201);
  const imageId = up.data.image.id;

  // Sans session : upload et lecture refusés.
  assert.equal((await uploadImage(`/api/notes/${id}/images`, {})).status, 401);
  assert.equal((await fetch(`${base}/api/notes/${id}/images/${imageId}`)).status, 401);
  assert.equal((await request(`/api/notes/${id}/images`)).status, 401);

  // CSRF absent ou forgé : 403, même avec une session valide.
  assert.equal((await uploadImage(`/api/notes/${id}/images`, { cookie, csrf: false })).status, 403);
  assert.equal((await uploadImage(`/api/notes/${id}/images`, { cookie, csrf: 'wrong' })).status, 403);
  assert.equal((await request(`/api/notes/${id}/images/${imageId}`, {
    method: 'DELETE', cookie, csrf: false,
  })).status, 403);

  // Formats interdits et fichiers déguisés : le nom et le type
  // déclaré ne comptent pas, seuls les magic bytes décident.
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal((await uploadImage(`/api/notes/${id}/images`, {
    cookie, bytes: svg, filename: 'chat.png',
  })).status, 415);
  const html = Buffer.from('<!doctype html><script>alert(1)</script>');
  assert.equal((await uploadImage(`/api/notes/${id}/images`, {
    cookie, bytes: html, filename: 'photo.jpg',
  })).status, 415);
  assert.equal((await uploadImage(`/api/notes/${id}/images`, {
    cookie, bytes: Buffer.alloc(0),
  })).status, 400);

  // Un JPEG nommé .png est accepté et servi comme JPEG (type réel).
  const jpeg = await uploadImage(`/api/notes/${id}/images`, {
    cookie, bytes: JPEG_MIN, filename: 'photo.png', alt: 'Photo',
  });
  assert.equal(jpeg.status, 201);
  assert.equal(jpeg.data.image.mimeType, 'image/jpeg');

  // Limite de taille : 10 Mio + 1 octet refusé, rien n’est stocké.
  const tooBig = Buffer.concat([PNG_1PX, Buffer.alloc(10 * 1024 * 1024)]);
  assert.equal((await uploadImage(`/api/notes/${id}/images`, {
    cookie, bytes: tooBig, filename: 'grosse.png',
  })).status, 413);
  const strip = await request(`/api/notes/${id}/images`, { cookie });
  assert.equal(strip.data.images.length, 2);
});

test('images : partage, tiers sans accès, révocation', async () => {
  const ownerCookie = await registerUser(`imgshare_${suffix}z`);
  const guestName = `imgguest_${suffix}z`;
  const guestCookie = await registerUser(guestName);
  const strangerCookie = await registerUser(`imgstranger_${suffix}z`);
  const created = await request('/api/notes', {
    method: 'POST', cookie: ownerCookie, body: { title: 'Partagée', body: 'Texte' },
  });
  const id = created.data.note.id;
  const up = await uploadImage(`/api/notes/${id}/images`, { cookie: ownerCookie });
  const imageId = up.data.image.id;
  const url = `/api/notes/${id}/images/${imageId}`;

  // Tiers sans accès : 404 neutre partout, aucun oracle d’existence.
  assert.equal((await fetch(`${base}${url}`, { headers: { Cookie: strangerCookie } })).status, 404);
  assert.equal((await request(`/api/notes/${id}/images`, { cookie: strangerCookie })).status, 404);
  assert.equal((await uploadImage(`/api/notes/${id}/images`, { cookie: strangerCookie })).status, 404);
  assert.equal((await request(url, { method: 'DELETE', cookie: strangerCookie })).status, 404);

  // Partage : le destinataire lit, liste et ajoute comme il édite.
  const share = await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { username: guestName },
  });
  assert.equal(share.status, 201);
  assert.equal((await fetch(`${base}${url}`, { headers: { Cookie: guestCookie } })).status, 200);
  assert.equal((await request(`/api/notes/${id}/images`, { cookie: guestCookie })).status, 200);
  const guestUp = await uploadImage(`/api/notes/${id}/images`, {
    cookie: guestCookie, filename: 'invite.png', alt: 'Par l’invité',
  });
  assert.equal(guestUp.status, 201);

  // Révocation : l’accès aux images tombe avec celui à la note.
  const guestId = share.data.user.id;
  assert.equal((await request(`/api/notes/${id}/shares/${guestId}`, {
    method: 'DELETE', cookie: ownerCookie,
  })).status, 200);
  assert.equal((await fetch(`${base}${url}`, { headers: { Cookie: guestCookie } })).status, 404);
});

test('images : légende modifiable, retrait réel et référence nettoyée', async () => {
  const cookie = await registerUser(`imgedit_${suffix}z`);
  const created = await request('/api/notes', {
    method: 'POST', cookie, body: { title: 'Édition', body: 'Début' },
  });
  const id = created.data.note.id;
  const up = await uploadImage(`/api/notes/${id}/images`, { cookie });
  const imageId = up.data.image.id;
  await request(`/api/notes/${id}`, {
    method: 'PATCH', cookie,
    body: { title: 'Édition', body: `Début\n\n![Un chat](notave-image:${imageId})\n\nFin` },
  });

  // PATCH légende : colonne et référence Markdown synchronisées.
  const patched = await request(`/api/notes/${id}/images/${imageId}`, {
    method: 'PATCH', cookie, body: { altText: 'Chat roux [détail]' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.image.altText, 'Chat roux détail');
  assert.ok(patched.data.note.body.includes(`![Chat roux détail](notave-image:${imageId})`));

  // Retrait : binaire supprimé, référence retirée, couverture effacée.
  const removed = await request(`/api/notes/${id}/images/${imageId}`, {
    method: 'DELETE', cookie,
  });
  assert.equal(removed.status, 200);
  assert.ok(!removed.data.note.body.includes('notave-image:'));
  assert.ok(removed.data.note.body.includes('Début'));
  assert.ok(removed.data.note.body.includes('Fin'));
  assert.equal(removed.data.note.coverImageId, null);
  assert.equal(removed.data.note.imageCount, 0);
  assert.equal((await fetch(`${base}/api/notes/${id}/images/${imageId}`, {
    headers: { Cookie: cookie },
  })).status, 404);
  assert.deepEqual((await request(`/api/notes/${id}/images`, { cookie })).data.images, []);
  const { rows } = await pool.query('SELECT count(*)::int AS c FROM note_images WHERE id = $1', [imageId]);
  assert.equal(rows[0].c, 0);
});

test('images : corbeille, restauration et purge définitive', async () => {
  const ownerCookie = await registerUser(`imgtrash_${suffix}z`);
  const guestName = `imgtrashguest_${suffix}z`;
  const guestCookie = await registerUser(guestName);
  const created = await request('/api/notes', {
    method: 'POST', cookie: ownerCookie, body: { title: 'Corbeille', body: 'Texte' },
  });
  const id = created.data.note.id;
  const up = await uploadImage(`/api/notes/${id}/images`, { cookie: ownerCookie });
  const imageId = up.data.image.id;
  const url = `/api/notes/${id}/images/${imageId}`;
  await request(`/api/notes/${id}`, {
    method: 'PATCH', cookie: ownerCookie,
    body: { title: 'Corbeille', body: `Texte\n\n![Un chat](notave-image:${imageId})` },
  });
  await request(`/api/notes/${id}/shares`, {
    method: 'POST', cookie: ownerCookie, body: { username: guestName },
  });

  // Corbeille : le propriétaire voit encore l’image (vignette,
  // restauration intacte), le destinataire non.
  assert.equal((await request(`/api/notes/${id}`, { method: 'DELETE', cookie: ownerCookie })).status, 200);
  assert.equal((await fetch(`${base}${url}`, { headers: { Cookie: ownerCookie } })).status, 200);
  assert.equal((await fetch(`${base}${url}`, { headers: { Cookie: guestCookie } })).status, 404);
  const trash = await request('/api/trash', { cookie: ownerCookie });
  assert.equal(trash.data.notes.find((n) => n.id === id).coverImageId, imageId);

  // Restauration : tout revient, partage compris.
  assert.equal((await request(`/api/notes/${id}/restore`, {
    method: 'POST', cookie: ownerCookie, body: {},
  })).status, 200);
  assert.equal((await fetch(`${base}${url}`, { headers: { Cookie: guestCookie } })).status, 200);

  // Purge définitive : la note et ses images disparaissent (cascade).
  await request(`/api/notes/${id}`, { method: 'DELETE', cookie: ownerCookie });
  assert.equal((await request(`/api/notes/${id}/permanent`, {
    method: 'DELETE', cookie: ownerCookie,
  })).status, 200);
  assert.equal((await fetch(`${base}${url}`, { headers: { Cookie: ownerCookie } })).status, 404);
  const { rows } = await pool.query(
    'SELECT count(*)::int AS c FROM note_images WHERE note_id = $1', [id],
  );
  assert.equal(rows[0].c, 0);
});

test('images : création de note avec première image', async () => {
  const cookie = await registerUser(`imgnew_${suffix}z`);
  const res = await uploadImage('/api/notes/images', {
    cookie, filename: 'premiere.png', alt: 'Première',
    headers: { 'X-Notave-Title': encodeURIComponent('Note photo') },
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.note.title, 'Note photo');
  assert.equal(res.data.note.body, `![Première](notave-image:${res.data.image.id})`);
  assert.equal(res.data.note.coverImageId, res.data.image.id);
  assert.equal((await fetch(`${base}${res.data.image.url}`, {
    headers: { Cookie: cookie },
  })).status, 200);
});

test('images : rate limiting des uploads (serveur limites)', async () => {
  const ip = '203.0.113.77';
  const reg = await request('/api/auth/register', {
    method: 'POST', baseUrl: limitsBase,
    headers: { 'X-Forwarded-For': ip },
    body: { username: `imgrate_${suffix}z`, password },
  });
  assert.equal(reg.status, 201);
  const created = await request('/api/notes', {
    method: 'POST', cookie: reg.cookie, baseUrl: limitsBase,
    headers: { 'X-Forwarded-For': ip },
    body: { title: 'Limites', body: 'Texte' },
  });
  const id = created.data.note.id;
  let last;
  for (let i = 0; i < 31; i += 1) {
    last = await uploadImage(`/api/notes/${id}/images`, {
      cookie: reg.cookie, baseUrl: limitsBase, headers: { 'X-Forwarded-For': ip },
    });
    if (i < 30) assert.equal(last.status, 201, `upload ${i + 1}`);
  }
  assert.equal(last.status, 429);
});

test('interface : images servies (bouton, bandeau, dialogue, visionneuse)', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /id="addImageBtn"/);
  assert.match(html, /id="imgStrip"/);
  assert.match(html, /id="imageDialog"/);
  assert.match(html, /id="imageFileInput"[^>]*accept="image\/jpeg,image\/png,image\/webp,image\/gif/);
  assert.match(html, /id="lightbox"/);
  const app = await (await fetch(`${base}/app.js`)).text();
  assert.match(app, /notave-image:/);
  assert.match(app, /addEventListener\('paste'/);
  assert.match(app, /createImageBitmap/); // conversion HEIC côté client
  const md = await (await fetch(`${base}/markdown.js`)).text();
  assert.match(md, /note-figure/);
});

// --- PWA + double authentification TOTP ---
function totpNow(secret, offset = 0) {
  return totpCodeAt(secret, Math.floor(Date.now() / 1000 / 30) + offset);
}

test('PWA : manifest, service worker et icônes servis avec les bons types', async () => {
  const manifestRes = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  assert.match(manifestRes.headers.get('content-type'), /application\/manifest\+json/);
  const manifest = await manifestRes.json();
  assert.equal(manifest.short_name, 'Notave');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192'));
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));

  const swRes = await fetch(`${base}/sw.js`);
  assert.equal(swRes.status, 200);
  assert.match(swRes.headers.get('content-type'), /text\/javascript/);
  assert.equal(swRes.headers.get('cache-control'), 'no-store');
  const sw = await swRes.text();
  assert.match(sw, /startsWith\('\/api\/'\)/); // jamais de données API en cache
  assert.match(sw, /CACHE_VERSION/);

  for (const icon of ['/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png']) {
    const res = await fetch(`${base}${icon}`);
    assert.equal(res.status, 200, icon);
    assert.match(res.headers.get('content-type'), /image\/png/);
  }
  const home = await fetch(`${base}/`);
  assert.match(home.headers.get('content-security-policy'), /worker-src 'self'/);
  assert.match(home.headers.get('content-security-policy'), /manifest-src 'self'/);
  const html = await home.text();
  assert.match(html, /rel="manifest"/);
  assert.match(html, /id="installBanner"/);
  assert.match(html, /id="installDialog"/);
  assert.match(html, /id="twofaOnBox"/);
});

test('2FA : activation, connexion en deux temps, secours, confiance, désactivation, reset admin', async () => {
  const name = `twofa_${suffix}`;
  const reg = await request('/api/auth/register', { method: 'POST', body: { username: name, password } });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.user.twoFactorEnabled, false);
  const cookie = reg.cookie;

  // Activation : mot de passe requis, puis secret + QR, confirmation par code.
  assert.equal((await request('/api/auth/2fa/setup', {
    method: 'POST', cookie, body: { password: 'mauvais-mot-de-passe' },
  })).status, 401);
  const setup = await request('/api/auth/2fa/setup', {
    method: 'POST', cookie, body: { password },
  });
  assert.equal(setup.status, 200);
  assert.match(setup.data.secret, /^[A-Z2-7]{32}$/);
  assert.match(setup.data.qrSvg, /<svg/);
  const secret = setup.data.secret;
  assert.equal((await request('/api/auth/2fa/enable', {
    method: 'POST', cookie, body: { code: '000000' },
  })).status, 401);
  const enable = await request('/api/auth/2fa/enable', {
    method: 'POST', cookie, body: { code: totpNow(secret) },
  });
  assert.equal(enable.status, 200);
  assert.equal(enable.data.backupCodes.length, 8);
  const backupCodes = enable.data.backupCodes;
  // Réactivation refusée tant que c’est actif.
  assert.equal((await request('/api/auth/2fa/setup', {
    method: 'POST', cookie, body: { password },
  })).status, 400);

  // Connexion : mot de passe seul ne donne plus de session.
  const login1 = await request('/api/auth/login', { method: 'POST', body: { username: name, password } });
  assert.equal(login1.status, 200);
  assert.equal(login1.data.twoFactorRequired, true);
  assert.ok(login1.data.pendingToken);
  assert.equal(login1.cookie, undefined);
  // Mauvais code, puis rejeu du code d’activation : refusés.
  assert.equal((await request('/api/auth/login/2fa', {
    method: 'POST', body: { pendingToken: login1.data.pendingToken, code: '000000' },
  })).status, 401);
  assert.equal((await request('/api/auth/login/2fa', {
    method: 'POST', body: { pendingToken: login1.data.pendingToken, code: totpNow(secret) },
  })).status, 401);
  // Code du pas suivant (fenêtre ±1) + appareil de confiance.
  const login2 = await request('/api/auth/login/2fa', {
    method: 'POST',
    body: { pendingToken: login1.data.pendingToken, code: totpNow(secret, 1), trustDevice: true },
  });
  assert.equal(login2.status, 200);
  assert.equal(login2.data.user.twoFactorEnabled, true);
  const trustSetCookie = login2.headers.getSetCookie().find((c) => c.includes('notave-trust='));
  assert.ok(trustSetCookie, 'cookie d’appareil de confiance posé');
  const trustCookie = trustSetCookie.split(';')[0];

  // Appareil de confiance : connexion directe, puis révocation.
  const login3 = await request('/api/auth/login', {
    method: 'POST', cookie: trustCookie, body: { username: name, password },
  });
  assert.equal(login3.data.user.username, name);
  const devices = await request('/api/auth/2fa/trusted-devices', { cookie: login2.cookie });
  assert.equal(devices.data.devices.length, 1);
  // Résumé du bloc 2FA : aucun code de secours consommé pour l’instant.
  assert.equal(devices.data.backupCodesRemaining, 8);
  assert.equal((await request(`/api/auth/2fa/trusted-devices/${devices.data.devices[0].id}`, {
    method: 'DELETE', cookie: login2.cookie,
  })).status, 200);
  const login4 = await request('/api/auth/login', {
    method: 'POST', cookie: trustCookie, body: { username: name, password },
  });
  assert.equal(login4.data.twoFactorRequired, true);

  // Code de secours : usage unique.
  const login5 = await request('/api/auth/login/2fa', {
    method: 'POST', body: { pendingToken: login4.data.pendingToken, code: backupCodes[0] },
  });
  assert.equal(login5.status, 200);
  const login6 = await request('/api/auth/login', { method: 'POST', body: { username: name, password } });
  assert.equal((await request('/api/auth/login/2fa', {
    method: 'POST', body: { pendingToken: login6.data.pendingToken, code: backupCodes[0] },
  })).status, 401);
  const login7 = await request('/api/auth/login/2fa', {
    method: 'POST', body: { pendingToken: login6.data.pendingToken, code: backupCodes[1] },
  });
  assert.equal(login7.status, 200);

  // Deux codes de secours consommés : le résumé suit.
  const devicesAfterUse = await request('/api/auth/2fa/trusted-devices', { cookie: login7.cookie });
  assert.equal(devicesAfterUse.data.backupCodesRemaining, 6);

  // Régénération des codes de secours : les anciens meurent.
  const regen = await request('/api/auth/2fa/backup-codes', {
    method: 'POST', cookie: login7.cookie, body: { password, code: backupCodes[2] },
  });
  assert.equal(regen.status, 200);
  assert.equal(regen.data.backupCodes.length, 8);
  const login8 = await request('/api/auth/login', { method: 'POST', body: { username: name, password } });
  assert.equal((await request('/api/auth/login/2fa', {
    method: 'POST', body: { pendingToken: login8.data.pendingToken, code: backupCodes[3] },
  })).status, 401);
  const login9 = await request('/api/auth/login/2fa', {
    method: 'POST', body: { pendingToken: login8.data.pendingToken, code: regen.data.backupCodes[0] },
  });
  assert.equal(login9.status, 200);

  // Désactivation protégée, puis connexion directe retrouvée.
  assert.equal((await request('/api/auth/2fa/disable', {
    method: 'POST', cookie: login9.cookie, body: { password, code: '000000' },
  })).status, 401);
  assert.equal((await request('/api/auth/2fa/disable', {
    method: 'POST', cookie: login9.cookie, body: { password, code: regen.data.backupCodes[1] },
  })).status, 200);
  const login10 = await request('/api/auth/login', { method: 'POST', body: { username: name, password } });
  assert.equal(login10.data.user.twoFactorEnabled, false);

  // Réactivation puis reset par l’admin (secours téléphone perdu).
  const setup2 = await request('/api/auth/2fa/setup', {
    method: 'POST', cookie: login10.cookie, body: { password },
  });
  const enable2 = await request('/api/auth/2fa/enable', {
    method: 'POST', cookie: login10.cookie, body: { code: totpNow(setup2.data.secret) },
  });
  assert.equal(enable2.status, 200);
  const users = await request('/api/admin/users', { cookie: adminCookie });
  const row = users.data.users.find((u) => u.username === name);
  assert.equal(row.twoFactorEnabled, true);
  assert.equal((await request(`/api/admin/users/${row.id}/reset-2fa`, {
    method: 'POST', cookie: adminCookie, body: {},
  })).status, 200);
  const login11 = await request('/api/auth/login', { method: 'POST', body: { username: name, password } });
  assert.equal(login11.data.user.twoFactorEnabled, false);
});
