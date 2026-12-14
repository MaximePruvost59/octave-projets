/**
 * Routes des images de notes. L’utilisateur courant est résolu par
 * le dispatch (src/server.js), qui applique aussi le contrôle CSRF
 * sur toutes les requêtes mutantes, upload compris.
 *
 * Upload : corps binaire brut (pas de multipart, aucun parseur à
 * maintenir), métadonnées en en-têtes percent-encodés
 * (X-Notave-Filename, X-Notave-Alt, et X-Notave-Title pour la
 * création de note avec première image). Le type réel est détecté
 * par les magic bytes (src/images.js) ; le Content-Type déclaré
 * n’est jamais cru.
 *
 * Accès : propriétaire ou destinataire d’un partage, comme
 * l’édition de la note. Une image d’une note en corbeille reste
 * servie à son propriétaire (vignette de la corbeille, restauration
 * intacte) mais plus aux destinataires. Aucune URL publique : sans
 * session et sans accès à la note, 401/404 neutre.
 */
import { pool, query } from '../db.js';
import { HttpError } from '../auth.js';
import { readBinary, readJson, sendJson } from '../http.js';
import { serverT, userLanguage } from '../i18n.js';
import { checkImageUploadRate } from '../rate-limit.js';
import { NOTE_SELECT, getAccessibleNote, noteRow, recordNoteVersion } from '../notes.js';
import {
  MAX_IMAGE_BYTES, MAX_IMAGES_PER_NOTE, sniffImageType, cleanImageFilename,
  cleanAltText, imageMarkdownRef, stripImageRefs, replaceImageAlt,
  imageExtension, imageRow,
} from '../images.js';

function decodeHeader(value) {
  if (typeof value !== 'string') return '';
  try { return decodeURIComponent(value); } catch { return value; }
}

async function readUpload(req, user) {
  const language = userLanguage(user);
  checkImageUploadRate(req, user.id, language);
  const buffer = await readBinary(req, MAX_IMAGE_BYTES, serverT(language, 'error.imageTooLarge'));
  if (!buffer.length) throw new HttpError(400, serverT(language, 'error.imageEmpty'));
  const mimeType = sniffImageType(buffer);
  if (!mimeType) throw new HttpError(415, serverT(language, 'error.imageTypeInvalid'));
  return {
    buffer,
    mimeType,
    filename: cleanImageFilename(decodeHeader(req.headers['x-notave-filename'])),
    altText: cleanAltText(decodeHeader(req.headers['x-notave-alt']), language),
  };
}

async function insertImage(client, noteId, user, upload, language) {
  const { rows: countRows } = await client.query(
    'SELECT count(*)::int AS count FROM note_images WHERE note_id = $1', [noteId],
  );
  if (countRows[0].count >= MAX_IMAGES_PER_NOTE) {
    throw new HttpError(400, serverT(language, 'error.imagesTooMany', { max: MAX_IMAGES_PER_NOTE }));
  }
  const { rows } = await client.query(
    `INSERT INTO note_images(note_id, uploader_id, mime_type, filename, alt_text, byte_size, data)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, note_id, mime_type, filename, alt_text, byte_size, created_at`,
    [noteId, user.id, upload.mimeType, upload.filename, upload.altText,
      upload.buffer.length, upload.buffer],
  );
  return rows[0];
}

export async function handleImages(req, res, url, user) {
  const { pathname } = url;
  const language = userLanguage(user);

  // Première image d’une note pas encore créée : la note naît avec
  // la référence Markdown comme corps, en une transaction. Sans ça,
  // insérer une image dans une note vide serait impossible (l’API
  // refuse les notes vides, et l’upload exige une note existante).
  if (req.method === 'POST' && pathname === '/api/notes/images') {
    const upload = await readUpload(req, user);
    const title = decodeHeader(req.headers['x-notave-title']).trim();
    if (title.length > 200) throw new HttpError(400, serverT(language, 'error.titleInvalid'));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: noteRows } = await client.query(
        'INSERT INTO notes(owner_id, title, body) VALUES ($1,$2,$3) RETURNING id',
        [user.id, title, ''],
      );
      const image = await insertImage(client, noteRows[0].id, user, upload, language);
      await client.query('UPDATE notes SET body = $1 WHERE id = $2',
        [imageMarkdownRef(imageRow(image)), noteRows[0].id]);
      const full = await client.query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, noteRows[0].id]);
      await client.query('COMMIT');
      return sendJson(res, 201, { note: noteRow(full.rows[0]), image: imageRow(image) });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  const listMatch = pathname.match(/^\/api\/notes\/(\d+)\/images$/);
  if (listMatch && req.method === 'GET') {
    const note = await getAccessibleNote(listMatch[1], user.id, language);
    const { rows } = await query(
      `SELECT id, note_id, mime_type, filename, alt_text, byte_size, created_at
         FROM note_images WHERE note_id = $1 ORDER BY id`,
      [note.id],
    );
    return sendJson(res, 200, { images: rows.map(imageRow) });
  }
  if (listMatch && req.method === 'POST') {
    const note = await getAccessibleNote(listMatch[1], user.id, language);
    const upload = await readUpload(req, user);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const image = await insertImage(client, note.id, user, upload, language);
      await client.query('COMMIT');
      return sendJson(res, 201, { image: imageRow(image) });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  const imageMatch = pathname.match(/^\/api\/notes\/(\d+)\/images\/(\d+)$/);
  if (imageMatch && req.method === 'GET') {
    // Lecture du binaire : propriétaire (y compris note en
    // corbeille) ou destinataire d’un partage (note active).
    // 404 neutre dans tous les autres cas, sans oracle d’existence.
    const { rows } = await query(
      `SELECT i.mime_type, i.filename, i.byte_size, i.data
         FROM note_images i JOIN notes n ON n.id = i.note_id
        WHERE i.id = $2 AND i.note_id = $1
          AND (n.owner_id = $3
               OR (n.deleted_at IS NULL AND EXISTS (
                 SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $3)))`,
      [imageMatch[1], imageMatch[2], user.id],
    );
    if (!rows[0]) throw new HttpError(404, serverT(language, 'error.imageNotFound'));
    const row = rows[0];
    const filename = row.filename || `notave-image-${imageMatch[2]}.${imageExtension(row.mime_type)}`;
    res.writeHead(200, {
      'Content-Type': row.mime_type,
      'Content-Length': row.data.length,
      'Content-Disposition': `inline; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      // Cache privé court : les vignettes ne sont pas retéléchargées
      // à chaque rendu, mais une révocation de partage prend effet
      // vite. Jamais de cache partagé (proxy) pour un contenu privé.
      'Cache-Control': 'private, max-age=3600',
      // Ouverte directement dans un onglet, l’image ne doit rien
      // pouvoir exécuter dans l’origine (polyglotte GIF/HTML) :
      // CSP la plus stricte, en plus du nosniff global.
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    return res.end(row.data);
  }

  if (imageMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    const note = await getAccessibleNote(imageMatch[1], user.id, language);
    const imageId = Number(imageMatch[2]);
    // Corps lu avant d’ouvrir la transaction (pas de connexion
    // immobilisée pendant la lecture réseau).
    const altText = req.method === 'PATCH'
      ? cleanAltText((await readJson(req)).altText, language) : null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: imageRows } = await client.query(
        `SELECT id, note_id, mime_type, filename, alt_text, byte_size, created_at
           FROM note_images WHERE id = $1 AND note_id = $2 FOR UPDATE`,
        [imageId, note.id],
      );
      if (!imageRows[0]) throw new HttpError(404, serverT(language, 'error.imageNotFound'));

      if (req.method === 'DELETE') {
        // Retrait réel : le binaire est supprimé et la référence
        // Markdown disparaît du corps, dans la même transaction.
        // L’état précédent part dans l’historique (propriétaire).
        const newBody = stripImageRefs(note.body, imageId);
        if (newBody !== note.body) {
          await recordNoteVersion(client, note, user);
          await client.query(
            'UPDATE notes SET body = $1, updated_at = now() WHERE id = $2 AND deleted_at IS NULL',
            [newBody, note.id],
          );
        }
        await client.query('DELETE FROM note_images WHERE id = $1', [imageId]);
        const full = await client.query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, note.id]);
        await client.query('COMMIT');
        return sendJson(res, 200, { ok: true, note: noteRow(full.rows[0]) });
      }

      // PATCH : texte alternatif / légende, synchronisé entre la
      // colonne (bandeau, visionneuse) et la référence Markdown.
      const { rows: updated } = await client.query(
        `UPDATE note_images SET alt_text = $1 WHERE id = $2
         RETURNING id, note_id, mime_type, filename, alt_text, byte_size, created_at`,
        [altText, imageId],
      );
      const newBody = replaceImageAlt(note.body, imageId, altText);
      if (newBody !== note.body) {
        await recordNoteVersion(client, note, user);
        await client.query(
          'UPDATE notes SET body = $1, updated_at = now() WHERE id = $2 AND deleted_at IS NULL',
          [newBody, note.id],
        );
      }
      const full = await client.query(`${NOTE_SELECT} WHERE n.id = $2`, [user.id, note.id]);
      await client.query('COMMIT');
      return sendJson(res, 200, { image: imageRow(updated[0]), note: noteRow(full.rows[0]) });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  throw new HttpError(404, serverT(language, 'error.routeNotFound'));
}
