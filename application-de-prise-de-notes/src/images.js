/**
 * Domaine « images de notes » : détection du type réel par les
 * magic bytes, nettoyage des métadonnées (nom de fichier, texte
 * alternatif) et manipulation des références dans le Markdown.
 *
 * Le corps d’une note ne contient jamais le binaire : seulement une
 * référence `![légende](notave-image:<id>)`. L’image suit donc la
 * note dans le partage, la corbeille et l’historique, et l’export
 * Markdown reste lisible (l’export JSON, lui, embarque les binaires
 * en base64 — voir buildExport dans notes.js).
 *
 * Sécurité : seuls JPEG, PNG, WebP et GIF sont acceptés, d’après la
 * signature du fichier et non d’après l’extension ou le
 * Content-Type déclaré. SVG est refusé (script embarqué possible),
 * de même que tout fichier déguisé (HTML, exécutable…) renommé en
 * .png. L’accès au binaire est contrôlé par les routes : il faut
 * avoir accès à la note (propriétaire ou destinataire du partage).
 */
import { HttpError } from './auth.js';
import { serverT } from './i18n.js';

// 10 Mio par image (maquette validée) ; la contrainte SQL de la
// migration 011 applique la même borne en défense en profondeur.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// Plafond de sécurité par note : le bandeau « Images de la note »
// reste maniable et un compte ne peut pas remplir la base (offre
// gratuite) note par note. Ajustable ici si le besoin évolue.
export const MAX_IMAGES_PER_NOTE = 50;

export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/**
 * Type réel d’après les magic bytes, ou null si le fichier n’est
 * pas une image acceptée. Signatures :
 * - JPEG : FF D8 FF
 * - PNG : 89 50 4E 47 0D 0A 1A 0A
 * - GIF : « GIF87a » ou « GIF89a »
 * - WebP : « RIFF » + 4 octets de taille + « WEBP »
 */
export function sniffImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
      && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) {
    return 'image/png';
  }
  const head6 = buffer.toString('latin1', 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/** Extension canonique pour le nom de fichier servi en téléchargement. */
export function imageExtension(mimeType) {
  return { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[mimeType] || 'img';
}

/**
 * Nom de fichier d’origine, nettoyé pour l’affichage et pour
 * l’en-tête Content-Disposition : aucun séparateur de chemin, aucun
 * caractère de contrôle ni guillemet, 255 caractères maximum. Le nom
 * n’est jamais utilisé comme chemin sur disque (stockage en base).
 */
export function cleanImageFilename(value) {
  const raw = typeof value === 'string' ? value : '';
  const base = raw.split(/[\\/]/).pop() || '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f\u0022]/g, '').trim().slice(0, 255);
  return cleaned;
}

/**
 * Texte alternatif / légende : une seule ligne (les sauts de ligne
 * casseraient la référence Markdown), sans crochets (ils fermeraient
 * le texte alternatif de la référence), 500 caractères maximum.
 */
export function cleanAltText(value, language = 'fr') {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, serverT(language, 'error.imageAltInvalid'));
  const cleaned = value.replace(/\s+/g, ' ').replace(/[\[\]]/g, '').trim();
  if (cleaned.length > 500) throw new HttpError(400, serverT(language, 'error.imageAltInvalid'));
  return cleaned;
}

/** Référence Markdown d’une image, insérée dans le corps de la note. */
export function imageMarkdownRef(image) {
  return `![${image.altText || ''}](notave-image:${image.id})`;
}

const IMAGE_REF_PATTERN = /!\[([^\]]*)\]\(notave-image:(\d{1,18})\)/g;

/** Identifiants des images référencées dans un corps Markdown, dans l’ordre. */
export function imageRefIds(body) {
  const ids = [];
  for (const match of String(body ?? '').matchAll(IMAGE_REF_PATTERN)) {
    ids.push(Number(match[2]));
  }
  return ids;
}

/**
 * Retire toutes les références à une image du corps Markdown. Une
 * ligne qui ne contenait que la référence disparaît entièrement
 * (avec un éventuel double saut de ligne résiduel) ; une référence
 * au milieu d’un paragraphe est simplement enlevée.
 */
export function stripImageRefs(body, imageId) {
  const pattern = () => new RegExp(`!\\[[^\\]]*\\]\\(notave-image:${imageId}\\)`, 'g');
  const kept = [];
  for (const line of String(body ?? '').split('\n')) {
    const stripped = line.replace(pattern(), '');
    // Ligne réduite à du blanc par le retrait : elle disparaît.
    if (stripped.trim() === '' && line.trim() !== '') continue;
    kept.push(stripped);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** Met à jour le texte alternatif de toutes les références à une image. */
export function replaceImageAlt(body, imageId, altText) {
  const pattern = new RegExp(`!\\[[^\\]]*\\]\\(notave-image:${imageId}\\)`, 'g');
  return String(body ?? '').replace(pattern, `![${altText}](notave-image:${imageId})`);
}

/** Métadonnées publiques d’une image : jamais le binaire. */
export function imageRow(row) {
  return {
    id: Number(row.id),
    noteId: Number(row.note_id),
    mimeType: row.mime_type,
    filename: row.filename || '',
    altText: row.alt_text || '',
    byteSize: Number(row.byte_size),
    url: `/api/notes/${Number(row.note_id)}/images/${Number(row.id)}`,
    createdAt: row.created_at,
  };
}
