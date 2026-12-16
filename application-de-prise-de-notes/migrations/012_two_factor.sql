-- Double authentification TOTP (RFC 6238).
-- Le secret TOTP n’est jamais stocké en clair : chiffré AES-256-GCM
-- avec une clé dérivée de la variable d’environnement
-- TOTP_ENCRYPTION_KEY (voir docs/deploy-alwaysdata.md). Sans cette
-- variable, l’activation est refusée proprement (503) et les
-- comptes sans 2FA ne sont pas affectés.
-- totp_pending_secret_encrypted : secret en cours d’activation,
-- promu en totp_secret_encrypted seulement après confirmation par
-- un code valide. totp_last_counter : anti-rejeu (un code déjà
-- accepté, ou plus ancien, est refusé).
ALTER TABLE users ADD COLUMN totp_secret_encrypted TEXT;
ALTER TABLE users ADD COLUMN totp_pending_secret_encrypted TEXT;
ALTER TABLE users ADD COLUMN totp_enabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN totp_last_counter BIGINT;

-- Codes de secours : affichés une seule fois à l’activation,
-- stockés hachés scrypt, usage unique (used_at).
CREATE TABLE totp_backup_codes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX totp_backup_codes_user_idx ON totp_backup_codes(user_id);

-- Connexion en deux temps : après le mot de passe, un jeton
-- temporaire (hash SHA-256 stocké, 5 minutes, 5 essais maximum)
-- permet de présenter le code TOTP ou un code de secours.
CREATE TABLE totp_pending_logins (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX totp_pending_logins_user_idx ON totp_pending_logins(user_id);

-- Appareils de confiance : jeton aléatoire en cookie httpOnly,
-- seul son hash est stocké ; révocable, expiration 30 jours.
CREATE TABLE trusted_devices (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX trusted_devices_user_idx ON trusted_devices(user_id);
