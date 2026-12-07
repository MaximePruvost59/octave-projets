-- Réinitialisation de mot de passe par e-mail, en complément du code de
-- récupération : e-mail optionnel (unique si renseigné, insensible à la
-- casse) et jetons de reset stockés hachés, à usage unique et expiration
-- courte.
ALTER TABLE users
  ADD COLUMN email TEXT,
  ADD COLUMN email_normalized TEXT;

ALTER TABLE users
  ADD CONSTRAINT users_email_length CHECK (email IS NULL OR char_length(email) <= 254);

CREATE UNIQUE INDEX users_email_normalized_idx
  ON users(email_normalized)
  WHERE email_normalized IS NOT NULL;

CREATE TABLE password_reset_tokens (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX password_reset_tokens_user_id_idx ON password_reset_tokens(user_id);
CREATE INDEX password_reset_tokens_expires_at_idx ON password_reset_tokens(expires_at);
