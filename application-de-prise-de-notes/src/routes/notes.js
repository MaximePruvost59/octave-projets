/**
 * Routes authentifiées hors auth/admin : profil, annuaire
 * d’utilisateurs (pour le partage), étiquettes, notes, corbeille
 * et partages. L’utilisateur courant est résolu par le dispatch
 * (src/server.js) et passé en paramètre.
 */
import { pool, query } from '../db.js';
import { HttpError, cleanEmail, cleanUsername } from '../auth.js';
import { readJson, sendJson } from '../http.js';
import { publicUser } from '../sessions.js';
import { serverT, userLanguage } from '../i18n.js';
import { sendShareNotificationEmail, smtpConfigured } from '../mailer.js';
import { appBaseUrl } from '../config.js';
import {
  NOTE_SELECT, cleanNote, normalizeTag, replaceNoteTags,
  purgeExpiredTrash, noteRow, getAccessibleNote,
  matchesSearch, buildExport, recordNoteVersion, versionRow, foldText,
} from '../notes.js';

export async function handleNotes(req, res, url, user) {
  const { pathname } = url;

if (req.method === 'GET' && pathname === '/api/me') {
  return sendJson(res, 200, { user: publicUser(user) });
}

// Recherche de destinataires pour le partage : jamais l’annuaire
// complet. En dessous de 2 caractères, aucun résultat ; au-delà,
// correspondance partielle sur le nom d’utilisateur uniquement —
// jamais sur l’adresse e-mail, pour ne pas permettre de valider
// l’existence d’une adresse (seul le nom est renvoyé, jamais
// l’e-mail), insensible à la casse et aux accents via foldText,
// 8 résultats maximum, préfixes d’abord. L’utilisateur courant et
// les comptes désactivés sont exclus.
if (req.method === 'GET' && pathname === '/api/users') {
  const q = foldText((url.searchParams.get('q') || '').trim());
  if (q.length < 2) return sendJson(res, 200, { users: [] });
  const escaped = q.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
  const { rows } = await query(
    `SELECT id, username FROM users
     WHERE id <> $1 AND disabled_at IS NULL
       AND username_normalized LIKE $2 ESCAPE '\\'
     ORDER BY (username_normalized LIKE $3 ESCAPE '\\') DESC, username LIMIT 8`,
    [user.id, `%${escaped}%`, `${escaped}%`],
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
  const tag = tagParam ? normalizeTag(tagParam, userLanguage(user)) : '';
  const { rows } = await query(
    `${NOTE_SELECT}
     WHERE n.deleted_at IS NULL
       AND (n.owner_id = $1 OR EXISTS (SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $1))
       AND ($2 = '' OR EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = n.id AND nt.tag = $2))
     ORDER BY (n.owner_id = $1) DESC, n.pinned DESC, n.updated_at DESC LIMIT 500`,
    [user.id, tag],
  );
  // Recherche texte en mémoire : insensible aux accents/casse, mots
  // en ET logique (voir matchesSearch). Volume personnel, pas de
  // besoin d’index plein texte ni de l’extension unaccent. La liste
  // est plafonnée à 500 notes côté serveur (le tri précède la limite,
  // donc ce sont les 500 plus récentes/épinglées qui sont renvoyées).
  const notes = rows.map(noteRow).filter((n) => matchesSearch(n, q));
  return sendJson(res, 200, {
    mine: notes.filter((n) => n.relation === 'owner'),
    shared: notes.filter((n) => n.relation === 'shared'),
  });
}

if (req.method === 'GET' && pathname === '/api/notes/export') {
  const format = (url.searchParams.get('format') || 'md').toLowerCase();
  if (format !== 'md' && format !== 'json') throw new HttpError(400, serverT(userLanguage(user), 'error.exportFormatInvalid'));
  await purgeExpiredTrash();
  const { rows } = await query(
    `${NOTE_SELECT}
     WHERE n.deleted_at IS NULL
       AND (n.owner_id = $1 OR EXISTS (SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $1))
     ORDER BY (n.owner_id = $1) DESC, n.pinned DESC, n.updated_at DESC`,
    [user.id],
  );
  const notes = rows.map(noteRow);
  if (format === 'json' && notes.length) {
    // Export complet : binaires embarqués en base64, rattachés à
    // leur note. Chargés uniquement pour le JSON, jamais pour les
    // listes ni pour l’export Markdown (références lisibles).
    const { rows: imageRows } = await query(
      `SELECT id, note_id, mime_type, filename, alt_text, byte_size, data
         FROM note_images WHERE note_id = ANY($1::bigint[]) ORDER BY note_id, id`,
      [notes.map((n) => n.id)],
    );
    const byNote = new Map(notes.map((n) => [n.id, n]));
    for (const n of notes) n.images = [];
    for (const img of imageRows) {
      byNote.get(Number(img.note_id))?.images.push({
        id: Number(img.id), filename: img.filename || '', altText: img.alt_text || '',
        mimeType: img.mime_type, byteSize: Number(img.byte_size),
        dataBase64: img.data.toString('base64'),
      });
    }
  }
  const body = buildExport(notes, format, new Date(), userLanguage(user));
  const day = new Date().toISOString().slice(0, 10);
  res.writeHead(200, {
    'Content-Type': format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
    'Content-Disposition': `attachment; filename="notave-${day}.${format}"`,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  return res.end(body);
}

const versionsMatch = pathname.match(/^\/api\/notes\/(\d+)\/versions$/);
if (versionsMatch && req.method === 'GET') {
  const note = await getAccessibleNote(versionsMatch[1], user.id, userLanguage(user));
  // Historique réservé au propriétaire : un destinataire ne doit
  // pas lire les versions antérieures au partage.
  if (note.relation !== 'owner') throw new HttpError(403, serverT(userLanguage(user), 'error.onlyOwnerHistory'));
  const { rows } = await query(
    `SELECT * FROM note_versions WHERE note_id = $1
     ORDER BY created_at DESC, id DESC LIMIT 20`,
    [note.id],
  );
  return sendJson(res, 200, { versions: rows.map(versionRow) });
}

const restoreVersionMatch = pathname.match(/^\/api\/notes\/(\d+)\/versions\/(\d+)\/restore$/);
if (restoreVersionMatch && req.method === 'POST') {
  const note = await getAccessibleNote(restoreVersionMatch[1], user.id, userLanguage(user));
  // Restauration réservée au propriétaire : un destinataire ne doit
  // pas écraser le contenu avec une ancienne version.
  if (note.relation !== 'owner') throw new HttpError(403, serverT(userLanguage(user), 'error.onlyOwnerHistory'));
  const { rows } = await query(
    'SELECT * FROM note_versions WHERE id = $1 AND note_id = $2',
    [restoreVersionMatch[2], note.id],
  );
  if (!rows[0]) throw new HttpError(404, serverT(userLanguage(user), 'error.versionNotFound'));
  const version = versionRow(rows[0]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // L’état courant est lui-même versionné : restaurer est réversible.
    await recordNoteVersion(client, note, user);
    await client.query(
      'UPDATE notes SET title=$1, body=$2, updated_at=now() WHERE id=$3 AND deleted_at IS NULL',
      [version.title, version.body, note.id],
    );
    await replaceNoteTags(client, note.id, version.tags);
    const full = await client.query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, note.id]);
    await client.query('COMMIT');
    return sendJson(res, 200, { note: noteRow(full.rows[0]) });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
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
  const input = cleanNote(await readJson(req), false, userLanguage(user));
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
  if (!rows[0]) throw new HttpError(404, serverT(userLanguage(user), 'error.trashNoteNotFound'));
  const full = await query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, rows[0].id]);
  return sendJson(res, 200, { note: noteRow(full.rows[0]) });
}

const permanentMatch = pathname.match(/^\/api\/notes\/(\d+)\/permanent$/);
if (permanentMatch && req.method === 'DELETE') {
  const { rows } = await query(
    `DELETE FROM notes WHERE id = $1 AND owner_id = $2 AND deleted_at IS NOT NULL RETURNING id`,
    [permanentMatch[1], user.id],
  );
  if (!rows[0]) throw new HttpError(404, serverT(userLanguage(user), 'error.trashNoteNotFound'));
  return sendJson(res, 200, { ok: true });
}

const noteMatch = pathname.match(/^\/api\/notes\/(\d+)$/);
// Lecture d’une note accessible (propriétaire ou destinataire) :
// le lien profond du front (#/notes/<id>) repose dessus. 404
// neutre pour une note inexistante ou inaccessible.
if (noteMatch && req.method === 'GET') {
  const note = await getAccessibleNote(noteMatch[1], user.id, userLanguage(user));
  const { rows } = await query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, note.id]);
  return sendJson(res, 200, { note: noteRow(rows[0]) });
}
if (noteMatch && req.method === 'PATCH') {
  const note = await getAccessibleNote(noteMatch[1], user.id, userLanguage(user));
  const input = cleanNote(await readJson(req), true, userLanguage(user));
  if ('pinned' in input && note.relation !== 'owner') throw new HttpError(403, serverT(userLanguage(user), 'error.onlyOwnerPin'));
  const title = 'title' in input ? input.title : note.title;
  const body = 'body' in input ? input.body : note.body;
  const pinned = 'pinned' in input ? input.pinned : note.pinned;
  if (!title && !body.trim()) throw new HttpError(400, serverT(userLanguage(user), 'error.noteEmpty'));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Historique : seul un changement de contenu crée une version
    // (épingler ou réenregistrer à l’identique n’en crée pas).
    const { rows: tagRows } = await client.query(
      'SELECT tag FROM note_tags WHERE note_id = $1 ORDER BY tag', [note.id],
    );
    const currentTags = tagRows.map((r) => r.tag);
    const tagsChanged = 'tags' in input
      && JSON.stringify([...input.tags].sort()) !== JSON.stringify(currentTags);
    const contentChanged = title !== note.title || body !== note.body || tagsChanged;
    if (contentChanged) {
      await recordNoteVersion(client, note, user);
    }
    // L’épinglage seul ne touche ni au contenu ni à la date de
    // modification : updated_at ne bouge que si le contenu change.
    await client.query(
      'UPDATE notes SET title=$1, body=$2, pinned=$3, updated_at = CASE WHEN $5::boolean THEN now() ELSE updated_at END WHERE id=$4 AND deleted_at IS NULL',
      [title, body, pinned, note.id, contentChanged],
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
  const note = await getAccessibleNote(noteMatch[1], user.id, userLanguage(user));
  if (note.relation !== 'owner') throw new HttpError(403, serverT(userLanguage(user), 'error.onlyOwnerDelete'));
  await query(
    'UPDATE notes SET deleted_at = now() WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL',
    [note.id, user.id],
  );
  return sendJson(res, 200, { ok: true, trashed: true });
}

const shareMatch = pathname.match(/^\/api\/notes\/(\d+)\/shares$/);
if (shareMatch && req.method === 'POST') {
  const note = await getAccessibleNote(shareMatch[1], user.id, userLanguage(user));
  if (note.relation !== 'owner') throw new HttpError(403, serverT(userLanguage(user), 'error.onlyOwnerShare'));
  const input = await readJson(req);
  // Destinataire par nom d’utilisateur OU par adresse e-mail
  // renseignée sur le compte. Par e-mail, la réponse est neutre :
  // même 201 { ok: true } que l’adresse corresponde ou non à un
  // compte, sans objet user — on ne révèle pas si l’adresse existe.
  // Par nom d’utilisateur, un nom inconnu renvoie 404, le nom étant
  // déjà découvrable via la recherche de destinataires. Aucun
  // e-mail n’est jamais renvoyé.
  let rows;
  let byEmail = false;
  if (typeof input.email === 'string' && input.email.trim()) {
    byEmail = true;
    const email = cleanEmail(input.email, userLanguage(user));
    ({ rows } = await query(
      'SELECT id, username, email, language FROM users WHERE email_normalized = $1 AND disabled_at IS NULL',
      [email.toLowerCase()],
    ));
  } else {
    const username = cleanUsername(input.username, userLanguage(user));
    ({ rows } = await query(
      'SELECT id, username, email, language FROM users WHERE username_normalized = $1 AND disabled_at IS NULL',
      [username.toLowerCase()],
    ));
  }
  if (!rows[0]) {
    if (byEmail) return sendJson(res, 201, { ok: true });
    throw new HttpError(404, serverT(userLanguage(user), 'error.userNotFound'));
  }
  if (Number(rows[0].id) === Number(user.id)) throw new HttpError(400, serverT(userLanguage(user), 'error.alreadyOwner'));
  // Notification par e-mail uniquement quand le partage est nouveau
  // (pas de renvoi si la note était déjà partagée) et que le
  // destinataire a renseigné une adresse. Un échec d’envoi ne fait
  // jamais échouer le partage : il est journalisé, c’est tout.
  const alreadyShared = await query(
    'SELECT 1 FROM note_shares WHERE note_id = $1 AND user_id = $2',
    [note.id, rows[0].id],
  );
  if (!alreadyShared.rows.length) {
    await query('INSERT INTO note_shares(note_id, user_id) VALUES ($1,$2)', [note.id, rows[0].id]);
    if (rows[0].email && smtpConfigured()) {
      try {
        await sendShareNotificationEmail({
          to: rows[0].email,
          sharerUsername: user.username,
          recipientUsername: rows[0].username,
          noteTitle: note.title || '',
          noteId: note.id,
          appUrl: appBaseUrl,
          language: userLanguage(rows[0]),
        });
      } catch (error) {
        console.error('Failed to send the share notification email:', error.message || error);
      }
    }
  }
  // Par e-mail, la réponse reste neutre même quand le partage a
  // bien eu lieu : l’objet user révélerait que l’adresse existe.
  if (byEmail) return sendJson(res, 201, { ok: true });
  return sendJson(res, 201, { user: { id: Number(rows[0].id), username: rows[0].username } });
}

const leaveMatch = pathname.match(/^\/api\/notes\/(\d+)\/shares\/me$/);
if (leaveMatch && req.method === 'DELETE') {
  const note = await getAccessibleNote(leaveMatch[1], user.id, userLanguage(user));
  if (note.relation === 'owner') throw new HttpError(400, serverT(userLanguage(user), 'error.ownerCannotLeave'));
  await query('DELETE FROM note_shares WHERE note_id = $1 AND user_id = $2', [note.id, user.id]);
  return sendJson(res, 200, { ok: true });
}

const unshareMatch = pathname.match(/^\/api\/notes\/(\d+)\/shares\/(\d+)$/);
if (unshareMatch && req.method === 'DELETE') {
  const note = await getAccessibleNote(unshareMatch[1], user.id, userLanguage(user));
  if (note.relation !== 'owner') throw new HttpError(403, serverT(userLanguage(user), 'error.onlyOwnerUnshare'));
  await query('DELETE FROM note_shares WHERE note_id = $1 AND user_id = $2', [note.id, unshareMatch[2]]);
  return sendJson(res, 200, { ok: true });
}

throw new HttpError(404, serverT(userLanguage(user), 'error.routeNotFound'));
}
