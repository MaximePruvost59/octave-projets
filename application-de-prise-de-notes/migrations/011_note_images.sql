-- Images dans les notes : le binaire vit en base (bytea), le corps
-- Markdown ne contient qu’une référence ![légende](notave-image:<id>).
-- Choix bytea plutôt que fichiers : le déploiement alwaysdata est un
-- git pull dans le clone du dépôt (un répertoire d’uploads y serait
-- fragile et hors sauvegarde), alors que les sauvegardes de la base
-- couvrent les images avec les notes, et la purge d’une note
-- (corbeille expirée, suppression définitive, suppression de compte)
-- emporte ses images par cascade, sans nettoyage séparé.
-- Le type MIME est celui détecté par les magic bytes côté serveur,
-- jamais celui déclaré par le client ; SVG est exclu (risque XSS).
CREATE TABLE note_images (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  note_id BIGINT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  uploader_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  filename TEXT NOT NULL DEFAULT '',
  alt_text TEXT NOT NULL DEFAULT '',
  byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 10485760),
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT note_images_filename_length CHECK (char_length(filename) <= 255),
  CONSTRAINT note_images_alt_length CHECK (char_length(alt_text) <= 500)
);
CREATE INDEX note_images_note_idx ON note_images(note_id, id);
