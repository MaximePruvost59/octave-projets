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
import { serverT } from './i18n.js';

export function cleanNote(input, partial = false, language = 'fr') {
  const out = {};
  if (!partial || 'title' in input) {
    if (typeof input.title !== 'string' || input.title.length > 200) throw new HttpError(400, serverT(language, 'error.titleInvalid'));
    out.title = input.title.trim();
  }
  if (!partial || 'body' in input) {
    if (typeof input.body !== 'string' || input.body.length > 50000) throw new HttpError(400, serverT(language, 'error.bodyInvalid'));
    out.body = input.body;
  }
  if ('pinned' in input) {
    if (typeof input.pinned !== 'boolean') throw new HttpError(400, serverT(language, 'error.pinInvalid'));
    out.pinned = input.pinned;
  }
  if ('tags' in input) out.tags = cleanTags(input.tags, language);
  if (!partial && !out.title && !out.body.trim()) throw new HttpError(400, serverT(language, 'error.noteEmpty'));
  return out;
}

const MAX_TAGS_PER_NOTE = 10;
export function normalizeTag(value, language = 'fr') {
  if (typeof value !== 'string') throw new HttpError(400, serverT(language, 'error.tagInvalid'));
  const tag = value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!tag || tag.length > 30 || !/^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(tag)) {
    throw new HttpError(400, serverT(language, 'error.tagInvalid'));
  }
  return tag;
}
function cleanTags(input, language = 'fr') {
  if (!Array.isArray(input)) throw new HttpError(400, serverT(language, 'error.tagsInvalid'));
  const tags = [...new Set(input.map((t) => normalizeTag(t, language)))].sort();
  if (tags.length > MAX_TAGS_PER_NOTE) {
    throw new HttpError(400, serverT(language, 'error.tagsTooMany', { max: MAX_TAGS_PER_NOTE }));
  }
  return tags;
}
export async function replaceNoteTags(client, noteId, tags) {
  await client.query('DELETE FROM note_tags WHERE note_id = $1', [noteId]);
  for (const tag of tags) {
    await client.query('INSERT INTO note_tags(note_id, tag) VALUES ($1,$2)', [noteId, tag]);
  }
}
// Recherche insensible aux accents et à la casse : « idees ete »
// retrouve « Idées d’été ». foldText décompose les caractères
// accentués (NFD) et retire les diacritiques ; les ligatures œ/æ,
// non décomposables, sont traitées à part.
export function foldText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replaceAll('œ', 'oe').replaceAll('Œ', 'OE')
    .replaceAll('æ', 'ae').replaceAll('Æ', 'AE')
    .replaceAll('’', "'")
    .toLowerCase();
}

// Tous les mots de la requête doivent apparaître (ET logique),
// dans le titre, le corps ou les étiquettes de la note.
export function matchesSearch(note, queryText) {
  const tokens = foldText(queryText).split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = foldText(`${note.title}\n${note.body}\n${(note.tags || []).join(' ')}`);
  return tokens.every((token) => haystack.includes(token));
}

// Export des notes accessibles (hors corbeille, filtré par la route).
// JSON : export complet, images embarquées en base64 avec leurs
// métadonnées (la route les charge et les attache à chaque note).
// Markdown : le corps garde ses références lisibles
// ![légende](notave-image:<id>) ; les binaires ne sont pas embarqués
// dans le .md, qui resterait illisible et énorme — l’export JSON
// est la copie complète et restaurable.
export function buildExport(notes, format, exportedAt = new Date(), language = 'fr') {
  if (format === 'json') {
    return JSON.stringify({
      exportedAt: exportedAt.toISOString(),
      notes: notes.map((n) => ({
        id: n.id, title: n.title, body: n.body, tags: n.tags || [],
        pinned: n.pinned, relation: n.relation, ownerUsername: n.ownerUsername,
        createdAt: n.createdAt, updatedAt: n.updatedAt,
        images: n.images || [],
      })),
    }, null, 2) + '\n';
  }
  const parts = [`# ${serverT(language, 'export.title', { date: exportedAt.toISOString().slice(0, 10) })}`, ''];
  for (const n of notes) {
    parts.push(`## ${n.title || serverT(language, 'export.untitled')}`, '');
    const meta = [];
    if (n.relation === 'shared') meta.push(serverT(language, 'export.sharedBy', { username: n.ownerUsername }));
    if (n.tags?.length) meta.push(serverT(language, 'export.tags', { tags: n.tags.join(', ') }));
    meta.push(serverT(language, 'export.updated', { date: new Date(n.updatedAt).toISOString().slice(0, 10) }));
    parts.push(`_${meta.join(' · ')}_`, '', n.body, '', '---', '');
  }
  return parts.join('\n');
}

export const MAX_VERSIONS_PER_NOTE = 20;

// Enregistre l’état précédent avant modification de contenu, puis
// purge au-delà de 20 versions. Les sauvegardes automatiques d’une
// même session d’écriture (même éditeur, moins de 60 s) sont
// regroupées : la version déjà créée capture l’état d’avant session.
export async function recordNoteVersion(client, note, editor) {
  const { rows: recent } = await client.query(
    `SELECT id FROM note_versions
      WHERE note_id = $1 AND editor_id = $2 AND created_at > now() - interval '60 seconds'
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [note.id, editor.id],
  );
  if (!recent.length) {
    const { rows: tagRows } = await client.query(
      'SELECT tag FROM note_tags WHERE note_id = $1 ORDER BY tag', [note.id],
    );
    await client.query(
      `INSERT INTO note_versions(note_id, editor_id, editor_username, title, body, tags)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [note.id, editor.id, editor.username, note.title, note.body,
        JSON.stringify(tagRows.map((r) => r.tag))],
    );
  }
  await client.query(
    `DELETE FROM note_versions WHERE note_id = $1 AND id NOT IN (
       SELECT id FROM note_versions WHERE note_id = $1
       ORDER BY created_at DESC, id DESC LIMIT $2)`,
    [note.id, MAX_VERSIONS_PER_NOTE],
  );
}

export function versionRow(row) {
  return {
    id: Number(row.id),
    noteId: Number(row.note_id),
    editorUsername: row.editor_username,
    title: row.title,
    body: row.body,
    tags: row.tags || [],
    createdAt: row.created_at,
  };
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
    // Vignette de couverture des cartes : première image référencée
    // dans le Markdown qui existe encore (voir NOTE_SELECT), et
    // nombre d’images attachées pour le badge. Jamais le binaire.
    coverImageId: row.cover_image_id ? Number(row.cover_image_id) : null,
    imageCount: Number(row.image_count || 0),
    deletedAt: row.deleted_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getAccessibleNote(noteId, userId, language = 'fr') {
  const { rows } = await query(
    `SELECT n.*, u.username AS owner_username,
       CASE WHEN n.owner_id = $2 THEN 'owner' ELSE 'shared' END AS relation
     FROM notes n JOIN users u ON u.id = n.owner_id
     WHERE n.id = $1 AND n.deleted_at IS NULL AND (n.owner_id = $2 OR EXISTS (
       SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $2))`,
    [noteId, userId],
  );
  if (!rows[0]) throw new HttpError(404, serverT(language, 'error.noteNotFound'));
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
              WHERE nt.note_id = n.id), '[]'::json) AS tags,
    (SELECT ni.id
       FROM regexp_matches(n.body, 'notave-image:([0-9]{1,18})', 'g')
         WITH ORDINALITY AS m(ref, ord)
       JOIN note_images ni ON ni.id = m.ref[1]::bigint AND ni.note_id = n.id
      ORDER BY m.ord LIMIT 1) AS cover_image_id,
    (SELECT count(*)::int FROM note_images ni WHERE ni.note_id = n.id) AS image_count
  FROM notes n JOIN users owner ON owner.id = n.owner_id`;
