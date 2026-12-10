-- Couleur source préférée du compte (10 couleurs, bordeaux par
-- défaut) : elle teinte l’interface une fois connecté, comme la
-- langue. Les comptes existants restent en bordeaux.
ALTER TABLE users
  ADD COLUMN color TEXT NOT NULL DEFAULT 'bordeaux';

ALTER TABLE users
  ADD CONSTRAINT users_color_check CHECK (color IN (
    'bordeaux', 'violet', 'bleu', 'vert', 'orange',
    'turquoise', 'rose', 'dore', 'indigo', 'brun-cafe'
  ));
