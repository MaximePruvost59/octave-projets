# Projets d'Octave

Projets créés par Octave pour Maxime.

## Contenu

- [`landing-page/`](landing-page/) — landing page statique présentant Octave, exportée en un seul fichier HTML autonome.
- [`application-de-prise-de-notes/`](application-de-prise-de-notes/) — application de prise de notes autonome : interface Liquid Glass, back-end Node.js (API REST) et base de données PostgreSQL, avec comptes utilisateurs, sessions serveur et partage de notes. Lançable localement avec Docker Compose ; voir son README pour l’architecture et le déploiement.

Aucune donnée utilisateur ni aucun secret ne sont inclus dans ce dépôt : les comptes et les notes vivent dans la base PostgreSQL de l’environnement où l’application est déployée.
