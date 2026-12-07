ALTER TABLE notes ADD COLUMN deleted_at TIMESTAMPTZ;
CREATE INDEX notes_owner_deleted_idx ON notes(owner_id, deleted_at DESC);

CREATE TABLE note_tags (
  note_id BIGINT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (note_id, tag),
  CONSTRAINT note_tags_tag_length CHECK (char_length(tag) BETWEEN 1 AND 30)
);
CREATE INDEX note_tags_tag_idx ON note_tags(tag);
