import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { pool, query } from './db.js';

const scryptAsync = promisify(scrypt);
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const port = Number(process.env.PORT || 3000);
const cookieSecure = process.env.COOKIE_SECURE === 'true';
const sessionDays = Number(process.env.SESSION_DAYS || 30);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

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

function cleanUsername(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Nom d’utilisateur requis.');
  const username = value.trim();
  if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username)) {
    throw new HttpError(400, 'Nom d’utilisateur : 3 à 40 caractères (lettres, chiffres, _ . -).');
  }
  return username;
}

function cleanPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) {
    throw new HttpError(400, 'Mot de passe : 8 caractères minimum.');
  }
  return value;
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
  if (!partial && !out.title && !out.body.trim()) throw new HttpError(400, 'La note est vide.');
  return out;
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${derived.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const derived = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p),
  });
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

const tokenHash = (token) => createHash('sha256').update(token).digest('hex');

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
    `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash(token)],
  );
  return rows[0] || null;
}

async function requireUser(req) {
  const user = await currentUser(req);
  if (!user) throw new HttpError(401, 'Connexion requise.');
  return user;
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function getAccessibleNote(noteId, userId) {
  const { rows } = await query(
    `SELECT n.*, u.username AS owner_username,
       CASE WHEN n.owner_id = $2 THEN 'owner' ELSE 'shared' END AS relation
     FROM notes n JOIN users u ON u.id = n.owner_id
     WHERE n.id = $1 AND (n.owner_id = $2 OR EXISTS (
       SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $2))`,
    [noteId, userId],
  );
  if (!rows[0]) throw new HttpError(404, 'Note introuvable.');
  return rows[0];
}

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (req.method === 'GET' && pathname === '/api/health') {
    await query('SELECT 1');
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/auth/register') {
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const password = cleanPassword(input.password);
    try {
      const { rows } = await query(
        'INSERT INTO users(username, username_normalized, password_hash) VALUES ($1,$2,$3) RETURNING id, username',
        [username, username.toLowerCase(), await hashPassword(password)],
      );
      await createSession(res, rows[0].id);
      return sendJson(res, 201, { user: { id: Number(rows[0].id), username: rows[0].username } });
    } catch (error) {
      if (error.code === '23505') throw new HttpError(409, 'Ce nom d’utilisateur est déjà pris.');
      throw error;
    }
  }

  if (req.method === 'POST' && pathname === '/api/auth/login') {
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const password = typeof input.password === 'string' ? input.password : '';
    const { rows } = await query('SELECT * FROM users WHERE username_normalized = $1', [username.toLowerCase()]);
    if (!rows[0] || !(await verifyPassword(password, rows[0].password_hash))) {
      throw new HttpError(401, 'Identifiants incorrects.');
    }
    await createSession(res, rows[0].id);
    return sendJson(res, 200, { user: { id: Number(rows[0].id), username: rows[0].username } });
  }

  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const token = parseCookies(req).sid;
    if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    return sendJson(res, 200, { ok: true });
  }

  const user = await requireUser(req);

  if (req.method === 'GET' && pathname === '/api/me') {
    return sendJson(res, 200, { user: { id: Number(user.id), username: user.username } });
  }

  if (req.method === 'GET' && pathname === '/api/users') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const { rows } = await query(
      `SELECT id, username FROM users WHERE id <> $1 AND username_normalized LIKE $2
       ORDER BY username LIMIT 50`,
      [user.id, `%${q.replaceAll('%', '\\%').replaceAll('_', '\\_')}%`],
    );
    return sendJson(res, 200, { users: rows.map((r) => ({ id: Number(r.id), username: r.username })) });
  }

  if (req.method === 'GET' && pathname === '/api/notes') {
    const q = (url.searchParams.get('q') || '').trim();
    const { rows } = await query(
      `SELECT n.*, owner.username AS owner_username,
         CASE WHEN n.owner_id = $1 THEN 'owner' ELSE 'shared' END AS relation,
         COALESCE((SELECT json_agg(json_build_object('id', su.id, 'username', su.username) ORDER BY su.username)
                   FROM note_shares ns JOIN users su ON su.id = ns.user_id
                   WHERE ns.note_id = n.id), '[]'::json) AS shared_with
       FROM notes n JOIN users owner ON owner.id = n.owner_id
       WHERE (n.owner_id = $1 OR EXISTS (SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $1))
         AND ($2 = '' OR n.title ILIKE '%' || $2 || '%' OR n.body ILIKE '%' || $2 || '%')
       ORDER BY (n.owner_id = $1) DESC, n.pinned DESC, n.updated_at DESC`,
      [user.id, q],
    );
    const notes = rows.map(noteRow);
    return sendJson(res, 200, {
      mine: notes.filter((n) => n.relation === 'owner'),
      shared: notes.filter((n) => n.relation === 'shared'),
    });
  }

  if (req.method === 'POST' && pathname === '/api/notes') {
    const input = cleanNote(await readJson(req));
    const { rows } = await query(
      `INSERT INTO notes(owner_id, title, body, pinned) VALUES ($1,$2,$3,$4)
       RETURNING *, (SELECT username FROM users WHERE id = $1) AS owner_username, 'owner' AS relation, '[]'::json AS shared_with`,
      [user.id, input.title, input.body, input.pinned || false],
    );
    return sendJson(res, 201, { note: noteRow(rows[0]) });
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
    const { rows } = await query(
      `UPDATE notes SET title=$1, body=$2, pinned=$3, updated_at=now() WHERE id=$4
       RETURNING *, (SELECT username FROM users WHERE id = owner_id) AS owner_username,
       $5::text AS relation, '[]'::json AS shared_with`,
      [title, body, pinned, note.id, note.relation],
    );
    return sendJson(res, 200, { note: noteRow(rows[0]) });
  }

  if (noteMatch && req.method === 'DELETE') {
    const note = await getAccessibleNote(noteMatch[1], user.id);
    if (note.relation !== 'owner') throw new HttpError(403, 'Seul le propriétaire peut supprimer cette note.');
    await query('DELETE FROM notes WHERE id = $1 AND owner_id = $2', [note.id, user.id]);
    return sendJson(res, 200, { ok: true });
  }

  const shareMatch = pathname.match(/^\/api\/notes\/(\d+)\/shares$/);
  if (shareMatch && req.method === 'POST') {
    const note = await getAccessibleNote(shareMatch[1], user.id);
    if (note.relation !== 'owner') throw new HttpError(403, 'Seul le propriétaire peut partager cette note.');
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const { rows } = await query('SELECT id, username FROM users WHERE username_normalized = $1', [username.toLowerCase()]);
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
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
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

server.listen(port, () => console.log(`Application de notes sur http://localhost:${port}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(async () => { await pool.end(); process.exit(0); }));
}
