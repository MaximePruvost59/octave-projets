-- 15 couleurs source (ajout des 5 pastels du prototype Material 3)
-- : étend le CHECK de 007_color.sql aux nouveaux slugs. Les comptes
-- existants gardent leur couleur ; bordeaux reste le défaut.
ALTER TABLE users DROP CONSTRAINT users_color_check;

ALTER TABLE users
  ADD CONSTRAINT users_color_check CHECK (color IN (
    'bordeaux', 'violet', 'bleu', 'vert', 'orange',
    'turquoise', 'rose', 'dore', 'indigo', 'brun-cafe',
    'lavande', 'dragee', 'nuage', 'menthe', 'peche'
  ));
