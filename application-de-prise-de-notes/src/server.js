import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { pool, query } from './db.js';
import {
  HttpError, cleanEmail, cleanPassword, cleanUsername, generateRecoveryCode,
  generateTemporaryPassword, hashSecret, normalizeRecoveryCode, tokenHash, verifySecret,
} from './auth.js';
import { sendPasswordResetEmail, smtpConfigured } from './mailer.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const port = Number(process.env.PORT || 3000);
const cookieSecure = process.env.COOKIE_SECURE === 'true';
const sessionDays = Number(process.env.SESSION_DAYS || 30);
const appBaseUrl = (process.env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
const resetTokenMinutes = 30;

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 128 * 1024) throw new HttpError(413, 'Requête trop volumineuse.');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'JSON invalide.'); }
}

function cleanNote(input, partial = false) {
  const out = {};
  if (!partial || 'title' in input) {
    if (typeof input.title !== 'string' || input.title.length > 200) throw new HttpError(400, 'Titre invalide (200 caractères maximum).');
    out.title = input.title.trim();
  }
  if (!partial || 'body' in input) {
    if (typeof input.body !== 'string' || input.body.length > 50000) throw new HttpError(400, 'Contenu invalide (50 000 caractères maximum).');
    out.body = input.body;
  }
  if ('pinned' in input) {
    if (typeof input.pinned !== 'boolean') throw new HttpError(400, 'Épinglage invalide.');
    out.pinned = input.pinned;
  }
  if ('tags' in input) out.tags = cleanTags(input.tags);
  if (!partial && !out.title && !out.body.trim()) throw new HttpError(400, 'La note est vide.');
  return out;
}

const MAX_TAGS_PER_NOTE = 10;
function normalizeTag(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Étiquette invalide.');
  const tag = value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!tag || tag.length > 30 || !/^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(tag)) {
    throw new HttpError(400, 'Étiquette invalide (30 caractères maximum, lettres, chiffres, espaces, tirets et underscores).');
  }
  return tag;
}
function cleanTags(input) {
  if (!Array.isArray(input)) throw new HttpError(400, 'Étiquettes invalides.');
  const tags = [...new Set(input.map(normalizeTag))].sort();
  if (tags.length > MAX_TAGS_PER_NOTE) {
    throw new HttpError(400, `${MAX_TAGS_PER_NOTE} étiquettes maximum par note.`);
  }
  return tags;
}
async function replaceNoteTags(client, noteId, tags) {
  await client.query('DELETE FROM note_tags WHERE note_id = $1', [noteId]);
  for (const tag of tags) {
    await client.query('INSERT INTO note_tags(note_id, tag) VALUES ($1,$2)', [noteId, tag]);
  }
}
async function purgeExpiredTrash() {
  await query("DELETE FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < now() - interval '30 days'");
}

// Limitation simple des échecs d’authentification (par IP + nom d’utilisateur).
const authFailures = new Map();
function checkAuthRate(req, username) {
  const key = `${req.socket.remoteAddress || '?'}:${username.toLowerCase()}`;
  const entry = authFailures.get(key);
  if (entry && entry.count >= 20 && Date.now() - entry.firstAt < 15 * 60_000) {
    throw new HttpError(429, 'Trop de tentatives. Réessayez dans quelques minutes.');
  }
  return key;
}
function recordAuthFailure(key) {
  const now = Date.now();
  const entry = authFailures.get(key);
  if (!entry || now - entry.firstAt >= 15 * 60_000) authFailures.set(key, { count: 1, firstAt: now });
  else entry.count += 1;
}

// Demandes de reset par e-mail : limitation silencieuse (la réponse reste
// toujours neutre, on cesse simplement d’envoyer au-delà du seuil).
const forgotAttempts = new Map();
function forgotAllowed(req, identifier) {
  const key = `${req.socket.remoteAddress || '?'}:${identifier.toLowerCase()}`;
  const now = Date.now();
  const entry = forgotAttempts.get(key);
  if (!entry || now - entry.firstAt >= 15 * 60_000) {
    forgotAttempts.set(key, { count: 1, firstAt: now });
    return true;
  }
  entry.count += 1;
  return entry.count <= 5;
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionCookie(token, maxAge) {
  return [
    `sid=${encodeURIComponent(token)}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`,
    ...(cookieSecure ? ['Secure'] : []),
  ].join('; ');
}

async function createSession(res, userId) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + sessionDays * 86400_000);
  await query('INSERT INTO sessions(user_id, token_hash, expires_at) VALUES ($1,$2,$3)', [userId, tokenHash(token), expires]);
  res.setHeader('Set-Cookie', sessionCookie(token, sessionDays * 86400));
}

async function currentUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const { rows } = await query(
    `SELECT u.id, u.username, u.role, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.disabled_at IS NULL`,
    [tokenHash(token)],
  );
  return rows[0] || null;
}

async function requireUser(req) {
  const user = await currentUser(req);
  if (!user) throw new HttpError(401, 'Connexion requise.');
  return user;
}

async function requireAdmin(req) {
  const user = await requireUser(req);
  if (user.role !== 'admin') throw new HttpError(403, 'Accès réservé aux administrateurs.');
  return user;
}

function publicUser(row) {
  return { id: Number(row.id), username: row.username, role: row.role || 'user', email: row.email || null };
}

function noteRow(row) {
  return {
    id: Number(row.id),
    title: row.title,
    body: row.body,
    pinned: row.pinned,
    ownerId: Number(row.owner_id),
    ownerUsername: row.owner_username,
    relation: row.relation,
    sharedWith: row.shared_with || [],
    tags: row.tags || [],
    deletedAt: row.deleted_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function getAccessibleNote(noteId, userId) {
  const { rows } = await query(
    `SELECT n.*, u.username AS owner_username,
       CASE WHEN n.owner_id = $2 THEN 'owner' ELSE 'shared' END AS relation
     FROM notes n JOIN users u ON u.id = n.owner_id
     WHERE n.id = $1 AND n.deleted_at IS NULL AND (n.owner_id = $2 OR EXISTS (
       SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $2))`,
    [noteId, userId],
  );
  if (!rows[0]) throw new HttpError(404, 'Note introuvable.');
  return rows[0];
}

async function handleAuth(req, res, pathname) {
  if (req.method === 'POST' && pathname === '/api/auth/register') {
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const password = cleanPassword(input.password);
    const email = cleanEmail(input.email);
    const recoveryCode = generateRecoveryCode();
    try {
      const { rows } = await query(
        `INSERT INTO users(username, username_normalized, password_hash, recovery_code_hash, email, email_normalized)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, username, role, email`,
        [username, username.toLowerCase(), await hashSecret(password),
         await hashSecret(normalizeRecoveryCode(recoveryCode)),
         email, email ? email.toLowerCase() : null],
      );
      await createSession(res, rows[0].id);
      // Le code de récupération n’est retourné qu’ici, une seule fois.
      return sendJson(res, 201, { user: publicUser(rows[0]), recoveryCode });
    } catch (error) {
      if (error.code === '23505' && error.constraint === 'users_email_normalized_idx') {
        throw new HttpError(409, 'Cette adresse e-mail est déjà utilisée.');
      }
      if (error.code === '23505') throw new HttpError(409, 'Ce nom d’utilisateur est déjà pris.');
      throw error;
    }
  }

  if (req.method === 'POST' && pathname === '/api/auth/login') {
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const password = typeof input.password === 'string' ? input.password : '';
    const rateKey = checkAuthRate(req, username);
    const { rows } = await query('SELECT * FROM users WHERE username_normalized = $1', [username.toLowerCase()]);
    if (!rows[0] || !(await verifySecret(password, rows[0].password_hash))) {
      recordAuthFailure(rateKey);
      throw new HttpError(401, 'Identifiants incorrects.');
    }
    if (rows[0].disabled_at) throw new HttpError(403, 'Ce compte est désactivé. Contactez un administrateur.');
    authFailures.delete(rateKey);
    await createSession(res, rows[0].id);
    return sendJson(res, 200, { user: publicUser(rows[0]) });
  }

  if (req.method === 'POST' && pathname === '/api/auth/reset-password') {
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const newPassword = cleanPassword(input.newPassword);
    const code = normalizeRecoveryCode(input.recoveryCode);
    const rateKey = checkAuthRate(req, username);
    const { rows } = await query('SELECT * FROM users WHERE username_normalized = $1', [username.toLowerCase()]);
    const user = rows[0];
    if (!user || !user.recovery_code_hash || !code
        || !(await verifySecret(code, user.recovery_code_hash))) {
      recordAuthFailure(rateKey);
      throw new HttpError(401, 'Nom d’utilisateur ou code de récupération incorrect.');
    }
    if (user.disabled_at) throw new HttpError(403, 'Ce compte est désactivé. Contactez un administrateur.');
    // Rotation du code après usage + invalidation de toutes les sessions.
    const recoveryCode = generateRecoveryCode();
    await query(
      `UPDATE users SET password_hash = $1, recovery_code_hash = $2, password_changed_at = now()
       WHERE id = $3`,
      [await hashSecret(newPassword), await hashSecret(normalizeRecoveryCode(recoveryCode)), user.id],
    );
    await query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [user.id]);
    authFailures.delete(rateKey);
    return sendJson(res, 200, { ok: true, recoveryCode });
  }

  if (req.method === 'GET' && pathname === '/api/auth/config') {
    return sendJson(res, 200, { emailResetAvailable: smtpConfigured() });
  }

  if (req.method === 'POST' && pathname === '/api/auth/forgot-password') {
    const input = await readJson(req);
    const identifier = typeof input.identifier === 'string' ? input.identifier.trim() : '';
    // Réponse toujours neutre : impossible de savoir si le compte existe,
    // s’il a un e-mail, ou si SMTP est configuré.
    const neutral = () => sendJson(res, 200, {
      ok: true,
      message: 'Si un compte correspond et possède une adresse e-mail, un lien de réinitialisation vient d’être envoyé.',
    });
    if (!identifier || identifier.length > 254 || !forgotAllowed(req, identifier)) return neutral();
    const { rows } = await query(
      `SELECT id, username, email FROM users
       WHERE (username_normalized = $1 OR email_normalized = $1)
         AND email IS NOT NULL AND disabled_at IS NULL`,
      [identifier.toLowerCase()],
    );
    const user = rows[0];
    if (user && smtpConfigured()) {
      const token = randomBytes(32).toString('base64url');
      // Un seul jeton valide à la fois : les précédents sont invalidés.
      await query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [user.id]);
      await query(
        `INSERT INTO password_reset_tokens(user_id, token_hash, expires_at)
         VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
        [user.id, tokenHash(token), String(resetTokenMinutes)],
      );
      try {
        await sendPasswordResetEmail({
          to: user.email,
          username: user.username,
          resetUrl: `${appBaseUrl}/reset-password?token=${encodeURIComponent(token)}`,
        });
      } catch (error) {
        // Ne rien révéler à l’utilisateur ; le code de récupération reste le repli.
        console.error('Échec d’envoi de l’e-mail de réinitialisation :', error.message || error);
      }
    }
    return neutral();
  }

  if (req.method === 'POST' && pathname === '/api/auth/reset-password-token') {
    const input = await readJson(req);
    const newPassword = cleanPassword(input.newPassword);
    const token = typeof input.token === 'string' ? input.token : '';
    const invalid = () => new HttpError(400, 'Lien de réinitialisation invalide ou expiré. Demandez-en un nouveau ou utilisez votre code de récupération.');
    if (!token) throw invalid();
    const { rows } = await query(
      `SELECT t.id AS token_id, t.used_at, t.expires_at, u.id AS user_id, u.disabled_at
       FROM password_reset_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = $1`,
      [tokenHash(token)],
    );
    const row = rows[0];
    if (!row || row.used_at || new Date(row.expires_at) <= new Date()) throw invalid();
    if (row.disabled_at) throw new HttpError(403, 'Ce compte est désactivé. Contactez un administrateur.');
    await query(
      'UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2',
      [await hashSecret(newPassword), row.user_id],
    );
    // Usage unique + invalidation des autres jetons et de toutes les sessions.
    await query('UPDATE password_reset_tokens SET used_at = now() WHERE id = $1', [row.token_id]);
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [row.user_id]);
    await query('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const token = parseCookies(req).sid;
    if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    return sendJson(res, 200, { ok: true });
  }

  const user = await requireUser(req);

  if (req.method === 'POST' && pathname === '/api/auth/change-password') {
    const input = await readJson(req);
    const newPassword = cleanPassword(input.newPassword);
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.currentPassword || '', rows[0].password_hash))) {
      throw new HttpError(401, 'Mot de passe actuel incorrect.');
    }
    await query(
      'UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2',
      [await hashSecret(newPassword), user.id],
    );
    // Les autres sessions sont invalidées, la session courante reste ouverte.
    const token = parseCookies(req).sid;
    await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [user.id, tokenHash(token)]);
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [user.id]);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/auth/change-email') {
    const input = await readJson(req);
    const email = cleanEmail(input.email);
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.password || '', rows[0].password_hash))) {
      throw new HttpError(401, 'Mot de passe incorrect.');
    }
    try {
      const updated = await query(
        `UPDATE users SET email = $1, email_normalized = $2 WHERE id = $3
         RETURNING id, username, role, email`,
        [email, email ? email.toLowerCase() : null, user.id],
      );
      return sendJson(res, 200, { user: publicUser(updated.rows[0]) });
    } catch (error) {
      if (error.code === '23505') throw new HttpError(409, 'Cette adresse e-mail est déjà utilisée.');
      throw error;
    }
  }

  if (req.method === 'POST' && pathname === '/api/auth/recovery-code') {
    const input = await readJson(req);
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.password || '', rows[0].password_hash))) {
      throw new HttpError(401, 'Mot de passe incorrect.');
    }
    const recoveryCode = generateRecoveryCode();
    await query('UPDATE users SET recovery_code_hash = $1 WHERE id = $2',
      [await hashSecret(normalizeRecoveryCode(recoveryCode)), user.id]);
    return sendJson(res, 200, { recoveryCode });
  }

  throw new HttpError(404, 'Route introuvable.');
}

async function handleAdmin(req, res, pathname) {
  const admin = await requireAdmin(req);

  if (req.method === 'GET' && pathname === '/api/admin/users') {
    const { rows } = await query(
      `SELECT u.id, u.username, u.email, u.role, u.disabled_at, u.created_at,
         (SELECT count(*) FROM notes n WHERE n.owner_id = u.id AND n.deleted_at IS NULL)::int AS notes_count,
         (SELECT count(*) FROM note_shares s JOIN notes n ON n.id = s.note_id
           WHERE s.user_id = u.id AND n.deleted_at IS NULL)::int AS shares_received,
         (SELECT count(*) FROM note_shares s JOIN notes n ON n.id = s.note_id
           WHERE n.owner_id = u.id AND n.deleted_at IS NULL)::int AS shares_given
       FROM users u ORDER BY u.created_at, u.id`,
    );
    return sendJson(res, 200, {
      users: rows.map((r) => ({
        id: Number(r.id),
        username: r.username,
        email: r.email || null,
        role: r.role,
        disabled: Boolean(r.disabled_at),
        createdAt: r.created_at,
        notesCount: r.notes_count,
        sharesReceived: r.shares_received,
        sharesGiven: r.shares_given,
      })),
    });
  }

  const userMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (userMatch && req.method === 'PATCH') {
    const input = await readJson(req);
    if (typeof input.disabled !== 'boolean') throw new HttpError(400, 'Champ « disabled » booléen requis.');
    if (Number(userMatch[1]) === Number(admin.id) && input.disabled) {
      throw new HttpError(400, 'Vous ne pouvez pas désactiver votre propre compte admin.');
    }
    const { rows } = await query(
      'UPDATE users SET disabled_at = CASE WHEN $1 THEN now() ELSE NULL END WHERE id = $2 RETURNING id, username, disabled_at',
      [input.disabled, userMatch[1]],
    );
    if (!rows[0]) throw new HttpError(404, 'Utilisateur introuvable.');
    if (input.disabled) await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    return sendJson(res, 200, { user: { id: Number(rows[0].id), username: rows[0].username, disabled: Boolean(rows[0].disabled_at) } });
  }

  if (userMatch && req.method === 'DELETE') {
    if (Number(userMatch[1]) === Number(admin.id)) {
      throw new HttpError(400, 'Vous ne pouvez pas supprimer votre propre compte admin.');
    }
    const { rows } = await query('DELETE FROM users WHERE id = $1 RETURNING id, username', [userMatch[1]]);
    if (!rows[0]) throw new HttpError(404, 'Utilisateur introuvable.');
    return sendJson(res, 200, { ok: true, deleted: { id: Number(rows[0].id), username: rows[0].username } });
  }

  const resetMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/);
  if (resetMatch && req.method === 'POST') {
    const input = await readJson(req);
    const mode = input.mode === 'temporary-password' ? 'temporary-password' : 'recovery-code';
    const { rows } = await query('SELECT id, username FROM users WHERE id = $1', [resetMatch[1]]);
    if (!rows[0]) throw new HttpError(404, 'Utilisateur introuvable.');
    await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    if (mode === 'temporary-password') {
      const temporaryPassword = generateTemporaryPassword();
      await query(
        'UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2',
        [await hashSecret(temporaryPassword), rows[0].id],
      );
      return sendJson(res, 200, { ok: true, mode, temporaryPassword });
    }
    const recoveryCode = generateRecoveryCode();
    await query('UPDATE users SET recovery_code_hash = $1 WHERE id = $2',
      [await hashSecret(normalizeRecoveryCode(recoveryCode)), rows[0].id]);
    return sendJson(res, 200, { ok: true, mode, recoveryCode });
  }

  throw new HttpError(404, 'Route introuvable.');
}

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (req.method === 'GET' && pathname === '/api/health') {
    await query('SELECT 1');
    return sendJson(res, 200, { ok: true });
  }
  if (pathname.startsWith('/api/auth/')) return handleAuth(req, res, pathname);
  if (pathname.startsWith('/api/admin/')) return handleAdmin(req, res, pathname);

  const user = await requireUser(req);

  if (req.method === 'GET' && pathname === '/api/me') {
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (req.method === 'GET' && pathname === '/api/users') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const { rows } = await query(
      `SELECT id, username FROM users
       WHERE id <> $1 AND disabled_at IS NULL AND username_normalized LIKE $2
       ORDER BY username LIMIT 50`,
      [user.id, `%${q.replaceAll('%', '\\%').replaceAll('_', '\\_')}%`],
    );
    return sendJson(res, 200, { users: rows.map((r) => ({ id: Number(r.id), username: r.username })) });
  }

  const noteSelect = `
    SELECT n.*, owner.username AS owner_username,
      CASE WHEN n.owner_id = $1 THEN 'owner' ELSE 'shared' END AS relation,
      COALESCE((SELECT json_agg(json_build_object('id', su.id, 'username', su.username) ORDER BY su.username)
                FROM note_shares ns JOIN users su ON su.id = ns.user_id
                WHERE ns.note_id = n.id), '[]'::json) AS shared_with,
      COALESCE((SELECT json_agg(nt.tag ORDER BY nt.tag) FROM note_tags nt
                WHERE nt.note_id = n.id), '[]'::json) AS tags
    FROM notes n JOIN users owner ON owner.id = n.owner_id`;

  if (req.method === 'GET' && pathname === '/api/tags') {
    const { rows } = await query(
      `SELECT DISTINCT nt.tag FROM note_tags nt JOIN notes n ON n.id = nt.note_id
       WHERE n.deleted_at IS NULL AND (n.owner_id = $1 OR EXISTS (
         SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $1))
       ORDER BY nt.tag`,
      [user.id],
    );
    return sendJson(res, 200, { tags: rows.map((r) => r.tag) });
  }

  if (req.method === 'GET' && pathname === '/api/notes') {
    await purgeExpiredTrash();
    const q = (url.searchParams.get('q') || '').trim();
    const tagParam = (url.searchParams.get('tag') || '').trim();
    const tag = tagParam ? normalizeTag(tagParam) : '';
    const { rows } = await query(
      `${noteSelect}
       WHERE n.deleted_at IS NULL
         AND (n.owner_id = $1 OR EXISTS (SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $1))
         AND ($2 = '' OR n.title ILIKE '%' || $2 || '%' OR n.body ILIKE '%' || $2 || '%')
         AND ($3 = '' OR EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag = $3))
       ORDER BY (n.owner_id = $1) DESC, n.pinned DESC, n.updated_at DESC`,
      [user.id, q, tag],
    );
    const notes = rows.map(noteRow);
    return sendJson(res, 200, {
      mine: notes.filter((n) => n.relation === 'owner'),
      shared: notes.filter((n) => n.relation === 'shared'),
    });
  }

  if (req.method === 'GET' && pathname === '/api/trash') {
    await purgeExpiredTrash();
    const { rows } = await query(
      `${noteSelect}
       WHERE n.owner_id = $1 AND n.deleted_at IS NOT NULL
       ORDER BY n.deleted_at DESC`,
      [user.id],
    );
    return sendJson(res, 200, { notes: rows.map(noteRow) });
  }

  if (req.method === 'POST' && pathname === '/api/notes') {
    const input = cleanNote(await readJson(req));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO notes(owner_id, title, body, pinned) VALUES ($1,$2,$3,$4) RETURNING id`,
        [user.id, input.title, input.body, input.pinned || false],
      );
      if (input.tags) await replaceNoteTags(client, rows[0].id, input.tags);
      const full = await client.query(`${noteSelect} WHERE n.id = $2`, [user.id, rows[0].id]);
      await client.query('COMMIT');
      return sendJson(res, 201, { note: noteRow(full.rows[0]) });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  const restoreMatch = pathname.match(/^\/api\/notes\/(\d+)\/restore$/);
  if (restoreMatch && req.method === 'POST') {
    const { rows } = await query(
      `UPDATE notes SET deleted_at = NULL, updated_at = now()
       WHERE id = $1 AND owner_id = $2 AND deleted_at IS NOT NULL RETURNING id`,
      [restoreMatch[1], user.id],
    );
    if (!rows[0]) throw new HttpError(404, 'Note introuvable dans la corbeille.');
    const full = await query(`${noteSelect} WHERE n.id = $2`, [user.id, rows[0].id]);
    return sendJson(res, 200, { note: noteRow(full.rows[0]) });
  }

  const permanentMatch = pathname.match(/^\/api\/notes\/(\d+)\/permanent$/);
  if (permanentMatch && req.method === 'DELETE') {
    const { rows } = await query(
      `DELETE FROM notes WHERE id = $1 AND owner_id = $2 AND deleted_at IS NOT NULL RETURNING id`,
      [permanentMatch[1], user.id],
    );
    if (!rows[0]) throw new HttpError(404, 'Note introuvable dans la corbeille.');
    return sendJson(res, 200, { ok: true });
  }

  const noteMatch = pathname.match(/^\/api\/notes\/(\d+)$/);
  if (noteMatch && req.method === 'PATCH') {
    const note = await getAccessibleNote(noteMatch[1], user.id);
    const input = cleanNote(await readJson(req), true);
    if ('pinned' in input && note.relation !== 'owner') throw new HttpError(403, 'Seul le propriétaire peut épingler cette note.');
    const title = 'title' in input ? input.title : note.title;
    const body = 'body' in input ? input.body : note.body;
    const pinned = 'pinned' in input ? input.pinned : note.pinned;
    if (!title && !body.trim()) throw new HttpError(400, 'La note est vide.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'UPDATE notes SET title=$1, body=$2, pinned=$3, updated_at=now() WHERE id=$4 AND deleted_at IS NULL',
        [title, body, pinned, note.id],
      );
      if ('tags' in input) await replaceNoteTags(client, note.id, input.tags);
      const full = await client.query(`${noteSelect} WHERE n.id = $2`, [user.id, note.id]);
      await client.query('COMMIT');
      return sendJson(res, 200, { note: noteRow(full.rows[0]) });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  if (noteMatch && req.method === 'DELETE') {
    const note = await getAccessibleNote(noteMatch[1], user.id);
    if (note.relation !== 'owner') throw new HttpError(403, 'Seul le propriétaire peut supprimer cette note.');
    await query(
      'UPDATE notes SET deleted_at = now() WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
      [note.id, user.id],
    );
    return sendJson(res, 200, { ok: true, trashed: true });
  }

  const shareMatch = pathname.match(/^\/api\/notes\/(\d+)\/shares$/);
  if (shareMatch && req.method === 'POST') {
    const note = await getAccessibleNote(shareMatch[1], user.id);
    if (note.relation !== 'owner') throw new HttpError(403, 'Seul le propriétaire peut partager cette note.');
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const { rows } = await query(
      'SELECT id, username FROM users WHERE username_normalized = $1 AND disabled_at IS NULL',
      [username.toLowerCase()],
    );
    if (!rows[0]) throw new HttpError(404, 'Utilisateur introuvable.');
    if (Number(rows[0].id) === Number(user.id)) throw new HttpError(400, 'Vous êtes déjà propriétaire de cette note.');
    await query('INSERT INTO note_shares(note_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [note.id, rows[0].id]);
    return sendJson(res, 201, { user: { id: Number(rows[0].id), username: rows[0].username } });
  }

  const leaveMatch = pathname.match(/^\/api\/notes\/(\d+)\/shares\/me$/);
  if (leaveMatch && req.method === 'DELETE') {
    const note = await getAccessibleNote(leaveMatch[1], user.id);
    if (note.relation === 'owner') throw new HttpError(400, 'Le propriétaire ne peut pas quitter son propre partage.');
    await query('DELETE FROM note_shares WHERE note_id = $1 AND user_id = $2', [note.id, user.id]);
    return sendJson(res, 200, { ok: true });
  }

  const unshareMatch = pathname.match(/^\/api\/notes\/(\d+)\/shares\/(\d+)$/);
  if (unshareMatch && req.method === 'DELETE') {
    const note = await getAccessibleNote(unshareMatch[1], user.id);
    if (note.relation !== 'owner') throw new HttpError(403, 'Seul le propriétaire peut retirer un destinataire.');
    await query('DELETE FROM note_shares WHERE note_id = $1 AND user_id = $2', [note.id, unshareMatch[2]]);
    return sendJson(res, 200, { ok: true });
  }

  throw new HttpError(404, 'Route introuvable.');
}

const staticFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/admin': ['admin.html', 'text/html; charset=utf-8'],
  '/reset-password': ['index.html', 'text/html; charset=utf-8'],
  '/admin.html': ['admin.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
};

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'");
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    const file = staticFiles[url.pathname];
    if (!file || req.method !== 'GET') throw new HttpError(404, 'Page introuvable.');
    const content = await readFile(path.join(publicDir, file[0]));
    res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' });
    res.end(content);
  } catch (error) {
    if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
    console.error(error);
    return sendJson(res, 500, { error: 'Erreur interne du serveur.' });
  }
});

server.listen(port, () => {
  console.log(`Application de notes sur http://localhost:${port}`);
  purgeExpiredTrash().catch((error) => console.error('Purge de la corbeille impossible :', error.message || error));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(async () => { await pool.end(); process.exit(0); }));
}
