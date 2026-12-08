-- Historique des versions : état précédent d’une note avant chaque
-- modification de contenu (titre, corps, étiquettes), conservé pour
-- restauration. Plafond de 20 versions par note appliqué côté code.
CREATE TABLE note_versions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  note_id BIGINT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  editor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  editor_username TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX note_versions_note_idx ON note_versions(note_id, created_at DESC, id DESC);

-- Étiquettes : normalisation rétroactive en minuscules. Les doublons
-- qui n’en diffèrent que par la casse sont fusionnés, puis une
-- contrainte garantit la forme canonique pour l’avenir.
DELETE FROM note_tags a USING note_tags b
 WHERE a.note_id = b.note_id AND lower(a.tag) = lower(b.tag) AND a.ctid > b.ctid;
UPDATE note_tags SET tag = lower(tag) WHERE tag <> lower(tag);
ALTER TABLE note_tags ADD CONSTRAINT note_tags_tag_lowercase CHECK (tag = lower(tag));
