-- Gestion complète des utilisateurs : rôle admin, code de récupération
-- (stocké haché, jamais en clair) et désactivation de compte.
ALTER TABLE users
  ADD COLUMN role TEXT NOT NULL DEFAULT 'user',
  ADD COLUMN recovery_code_hash TEXT,
  ADD COLUMN disabled_at TIMESTAMPTZ,
  ADD COLUMN password_changed_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (role IN ('user', 'admin'));

CREATE INDEX users_role_idx ON users(role);
