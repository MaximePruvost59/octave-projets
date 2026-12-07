/**
 * Domaine « notes » : validation des entrées, étiquettes, corbeille
 * et accès contrôlé. Les routes (src/routes/notes.js) ne font que
 * brancher ces fonctions sur HTTP.
 *
 * Règles d’accès, appliquées ici et dans les requêtes des routes :
 * une note en corbeille est invisible partout (listes, recherche,
 * partages) ; seul le propriétaire peut épingler, supprimer,
 * restaurer et partager ; un destinataire peut lire et modifier.
 */
import { query } from './db.js';
import { HttpError } from './auth.js';

export function cleanNote(input, partial = false) {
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
export function normalizeTag(value) {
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
export async function replaceNoteTags(client, noteId, tags) {
  await client.query('DELETE FROM note_tags WHERE note_id = $1', [noteId]);
  for (const tag of tags) {
    await client.query('INSERT INTO note_tags(note_id, tag) VALUES ($1,$2)', [noteId, tag]);
  }
}
export async function purgeExpiredTrash() {
  await query("DELETE FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < now() - interval '30 days'");
}

export function noteRow(row) {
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

export async function getAccessibleNote(noteId, userId) {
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

// Sélection complète d’une note pour l’API : propriétaire, relation de
// l’utilisateur courant ($1), destinataires du partage et étiquettes,
// en une seule requête pour éviter les N+1 dans les listes.
export const NOTE_SELECT = `
  SELECT n.*, owner.username AS owner_username,
    CASE WHEN n.owner_id = $1 THEN 'owner' ELSE 'shared' END AS relation,
    COALESCE((SELECT json_agg(json_build_object('id', su.id, 'username', su.username) ORDER BY su.username)
              FROM note_shares ns JOIN users su ON su.id = ns.user_id
              WHERE ns.note_id = n.id), '[]'::json) AS shared_with,
    COALESCE((SELECT json_agg(nt.tag ORDER BY nt.tag) FROM note_tags nt
              WHERE nt.note_id = n.id), '[]'::json) AS tags
  FROM notes n JOIN users owner ON owner.id = n.owner_id`;
