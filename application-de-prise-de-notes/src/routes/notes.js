/**
 * Routes authentifiées hors auth/admin : profil, annuaire
 * d’utilisateurs (pour le partage), étiquettes, notes, corbeille
 * et partages. L’utilisateur courant est résolu par le dispatch
 * (src/server.js) et passé en paramètre.
 */
import { pool, query } from '../db.js';
import { HttpError, cleanUsername } from '../auth.js';
import { readJson, sendJson } from '../http.js';
import { publicUser } from '../sessions.js';
import {
  NOTE_SELECT, cleanNote, normalizeTag, replaceNoteTags,
  purgeExpiredTrash, noteRow, getAccessibleNote,
} from '../notes.js';

export async function handleNotes(req, res, url, user) {
  const { pathname } = url;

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
    `${NOTE_SELECT}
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
    `${NOTE_SELECT}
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
    const full = await client.query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, rows[0].id]);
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
  const full = await query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, rows[0].id]);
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
    const full = await client.query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, note.id]);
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
