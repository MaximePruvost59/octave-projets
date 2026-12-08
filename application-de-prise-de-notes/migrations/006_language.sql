-- Langue préférée du compte (français par défaut, anglais
-- disponible) : elle détermine la langue de l’interface une fois
-- connecté et celle de l’e-mail de réinitialisation.
-- Les comptes existants restent en français.
ALTER TABLE users
  ADD COLUMN language TEXT NOT NULL DEFAULT 'fr';

ALTER TABLE users
  ADD CONSTRAINT users_language_check CHECK (language IN ('fr', 'en'));
