-- Mot de passe temporaire (généré par un admin) : durée de
-- validité et obligation de changement à la première connexion.
ALTER TABLE users ADD COLUMN password_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
