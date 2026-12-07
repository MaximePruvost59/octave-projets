# Application de prise de notes — Node.js + PostgreSQL

Version autonome de l’application de notes : interface web en français au style **Liquid Glass**, back-end **Node.js** (API REST, sans framework) et vraie base de données **PostgreSQL** externe. La seule dépendance npm est le pilote `pg`.

## Fonctionnalités

- Inscription, connexion, déconnexion
- Mots de passe hachés avec **scrypt** (sel aléatoire par utilisateur)
- Sessions serveur stockées en base (jeton haché), cookie `httpOnly`, `SameSite=Lax`, `Secure` configurable
- Notes isolées par compte : créer, modifier, supprimer (avec confirmation), épingler, rechercher
- Partage entre utilisateurs :
  - le propriétaire ajoute/retire des destinataires et voit la liste ;
  - le destinataire voit la note dans « Partagées avec moi », peut la modifier et quitter le partage ;
  - suppression, épinglage et re-partage réservés au propriétaire, contrôlés côté serveur sur chaque route
- Validation des entrées et requêtes SQL paramétrées

## Architecture

```text
application-de-prise-de-notes/
├── compose.yaml          # App + PostgreSQL pour le développement local
├── Dockerfile
├── migrations/
│   └── 001_init.sql      # users, sessions, notes, note_shares
├── public/               # Interface Liquid Glass (HTML/CSS/JS, sans build)
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── src/
│   ├── db.js             # Pool PostgreSQL (DATABASE_URL ou variables PG*)
│   ├── migrate.js        # Applique les migrations SQL versionnées
│   └── server.js         # Serveur HTTP, API REST, authentification
└── tests/
    └── smoke.mjs         # Test HTTP de bout en bout
```

Les migrations sont suivies dans la table `schema_migrations` et appliquées sous verrou consultatif PostgreSQL, donc relancer `npm run migrate` est sans danger.

## Lancement local avec Docker (recommandé)

Prérequis : Docker avec Compose.

```bash
cd application-de-prise-de-notes
docker compose up --build
```

Puis ouvrez <http://localhost:3000>. Le conteneur applicatif lance les migrations au démarrage, puis le serveur. Les données PostgreSQL persistent dans le volume `notes-db`.

Pour changer le mot de passe de développement de la base ou le port :

```bash
POSTGRES_PASSWORD='un-mot-de-passe-local' APP_PORT=8080 docker compose up --build
```

## Lancement sans Docker

Prérequis : Node.js 20+ et un PostgreSQL accessible.

```bash
cd application-de-prise-de-notes
npm ci
cp .env.example .env   # puis ajustez DATABASE_URL
set -a; . ./.env; set +a
npm run migrate
npm start
```

L’application écoute sur `http://localhost:3000` (variable `PORT`).

## Variables d’environnement

| Variable | Rôle | Défaut |
|---|---|---|
| `DATABASE_URL` | URL PostgreSQL complète (`postgres://user:pass@host:5432/db`) | — |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | Alternative à `DATABASE_URL` | `localhost`, `5432`, `notes`, `notes`, — |
| `PORT` | Port HTTP du serveur | `3000` |
| `COOKIE_SECURE` | `true` pour n’envoyer le cookie de session qu’en HTTPS | `false` |
| `SESSION_DAYS` | Durée de vie des sessions en jours | `30` |

Ne commitez jamais de vrai secret : `.env` est ignoré par Git, seul `.env.example` est versionné.

## Déploiement externe

1. Créez une base PostgreSQL chez votre hébergeur (base managée ou serveur dédié).
2. Déployez ce dossier comme service Node.js (ou via le `Dockerfile` fourni) avec la commande de démarrage `npm run migrate && npm start`.
3. Définissez `DATABASE_URL` avec les identifiants fournis par l’hébergeur, et `COOKIE_SECURE=true` derrière HTTPS.
4. Servez l’application derrière un reverse proxy HTTPS (l’hébergeur s’en charge généralement).

Aucune donnée personnelle n’est incluse dans le code : les comptes se créent depuis l’écran d’inscription.

## Tests

Syntaxe :

```bash
npm run test:syntax
```

Test de bout en bout (serveur démarré au préalable) :

```bash
BASE_URL=http://localhost:3000 npm run test:smoke
```

Le smoke test crée deux comptes de test, puis vérifie inscription, connexion, création, épinglage, recherche, partage, modification par le destinataire, refus de suppression/épinglage au non-propriétaire, retrait du partage et suppression par le propriétaire.
